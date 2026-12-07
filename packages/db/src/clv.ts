import { AnalysisResultSchema, type BetRecommendation, type ClosingLineValueReport } from "@match-analyze/contracts";

type MatchStatsForClv = {
  homeGoals: number | null;
  awayGoals: number | null;
};

type OddsSnapshotForClv = {
  source: string;
  bookmaker: string | null;
  market: string;
  selection: string;
  phase: string | null;
  lineValue: number | null;
  oddsValue: number;
  impliedProbability: number | null;
  fairProbability: number | null;
  capturedAt: Date;
};

export type ClvAnalysisJobRecord = {
  id: string;
  matchId: string;
  completedAt: Date | null;
  result: unknown;
  match: {
    stats: MatchStatsForClv | null;
    oddsSnapshots: OddsSnapshotForClv[];
  };
};

export type ClosingLineValueSample = {
  jobId: string;
  matchId: string;
  market: "1x2" | "goals_total" | "btts" | "asian_handicap" | "joint";
  selection: string;
  lineValue: number | null;
  entryOdds: number;
  closingOdds: number;
  modelProbability: number;
  entryMarketFairProbability: number | null;
  closingFairProbability: number | null;
  /**
   * Primary CLV. Measured against the de-vigged FAIR closing probability
   * (entryOdds * fairCloseProb - 1) whenever >=2 closing snapshots carry a
   * fairProbability — the expected-CLV gate uses the same fair basis, and
   * raw-close CLV is systematically biased down by the closing vig. Falls
   * back to the legacy raw-close formula otherwise (clvBasis says which).
   */
  clvPercent: number;
  clvBasis: "fair_close" | "raw_close";
  /** Legacy raw-close CLV (entryOdds / rawAverageClosingOdds - 1), always kept. */
  rawClvPercent: number;
  clvProbability: number | null;
  expectedClvPercent: number | null;
  clvHit: boolean;
  outcome: "won" | "lost" | "push";
  returnOnStake: number;
  completedAt: string | null;
  closingCapturedAt: string | null;
};

type AggregatedClvStats = {
  sampleSize: number;
  clvMean: number | null;
  clvStd: number | null;
  rawClvMean: number | null;
  fairBasisShare: number | null;
  clvHitRate: number | null;
  expectedClvMean: number | null;
  averageEntryOdds: number | null;
  averageClosingOdds: number | null;
  averageEntryEdge: number | null;
  averageClosingEdge: number | null;
  edgeRetentionRate: number | null;
  roi: number | null;
  winRate: number | null;
};

export function buildClosingLineValueReport(
  jobs: ClvAnalysisJobRecord[],
  generatedAt = new Date()
): ClosingLineValueReport {
  const samples = jobs.flatMap((job) => samplesFromJob(job));
  const marketNames = ["1x2", "goals_total", "btts", "asian_handicap", "joint"] as const;
  const markets = marketNames.map((market) => ({
    market,
    ...aggregateSamples(samples.filter((sample) => sample.market === market))
  }));

  return {
    generatedAt: generatedAt.toISOString(),
    sampleSize: samples.length,
    global: aggregateSamples(samples),
    markets
  };
}

export function samplesFromJob(job: ClvAnalysisJobRecord): ClosingLineValueSample[] {
  const parsed = AnalysisResultSchema.safeParse(job.result);
  const stats = job.match.stats;
  if (!parsed.success || !stats) {
    return [];
  }

  const recommendations = uniquePlayRecommendations([
    ...parsed.data.explanation.betRecommendations,
    ...(parsed.data.explanation.betRecommendation ? [parsed.data.explanation.betRecommendation] : [])
  ]);

  return recommendations.flatMap((recommendation) => {
    const market = canonicalRecommendationMarket(recommendation.market);
    const selection = normalizeSelection(recommendation.selection);
    // Best captured price is the price the value gate was judged on; use it
    // as the entry when present so realized CLV matches the decision basis.
    const entryPrice = isFinitePositive(recommendation.bestOdds ?? null)
      ? (recommendation.bestOdds as number)
      : recommendation.averageOdds;
    if (!market || !selection || !isFinitePositive(entryPrice)) {
      return [];
    }
    if (!isFiniteProbability(recommendation.modelProbability)) {
      return [];
    }

    const settlement = settleRecommendation(market, selection, recommendation.lineValue ?? null, stats, entryPrice);
    if (!settlement) {
      return [];
    }

    const closingQuote = closingQuoteForRecommendation(job.match.oddsSnapshots, market, selection, recommendation.lineValue ?? null,
      new Date(parsed.data.match.kickoffAt));
    if (!closingQuote) {
      return [];
    }

    const entryOdds = entryPrice;
    const rawClvPercent = entryOdds / closingQuote.averageOdds - 1;
    // Fair-close basis when enough closing snapshots carry a de-vigged
    // probability; matches the basis of the ex-ante expectedClvPercent gate.
    const useFairBasis =
      closingQuote.fairSampleCount >= 2 && closingQuote.averageFairProbability !== null;
    const clvPercent = useFairBasis
      ? entryOdds * (closingQuote.averageFairProbability as number) - 1
      : rawClvPercent;
    const entryImpliedProbability = 1 / entryOdds;
    const clvProbability =
      closingQuote.averageFairProbability === null ? null : closingQuote.averageFairProbability - entryImpliedProbability;

    return [
      {
        jobId: job.id,
        matchId: job.matchId,
        market,
        selection,
        lineValue: recommendation.lineValue ?? null,
        entryOdds: roundTo(entryOdds, 4),
        closingOdds: roundTo(closingQuote.averageOdds, 4),
        modelProbability: roundTo(recommendation.modelProbability, 4),
        entryMarketFairProbability: roundNullable(recommendation.marketFairProbability, 4),
        closingFairProbability: roundNullable(closingQuote.averageFairProbability, 4),
        clvPercent: roundTo(clvPercent, 6),
        clvBasis: useFairBasis ? ("fair_close" as const) : ("raw_close" as const),
        rawClvPercent: roundTo(rawClvPercent, 6),
        clvProbability: roundNullable(clvProbability, 6),
        expectedClvPercent: roundNullable(recommendation.expectedClvPercent ?? null, 6),
        clvHit: clvPercent > 0,
        outcome: settlement.outcome,
        returnOnStake: roundTo(settlement.returnOnStake, 4),
        completedAt: job.completedAt?.toISOString() ?? null,
        closingCapturedAt: closingQuote.latestCapturedAt?.toISOString() ?? null
      }
    ];
  });
}

function aggregateSamples(samples: ClosingLineValueSample[]): AggregatedClvStats {
  const clvProbabilitySamples = samples.filter((sample) => sample.closingFairProbability !== null);
  const entryEdgeSamples = samples.filter((sample) => sample.entryMarketFairProbability !== null);
  const closingEdgeSamples = samples.filter((sample) => sample.closingFairProbability !== null);
  const positiveEntryEdgeSamples = entryEdgeSamples.filter(
    (sample) => sample.entryMarketFairProbability !== null && sample.modelProbability - sample.entryMarketFairProbability > 0
  );
  const retainedEdgeSamples = positiveEntryEdgeSamples.filter(
    (sample) => sample.closingFairProbability !== null && sample.modelProbability - sample.closingFairProbability > 0
  );

  const expectedClvSamples = samples.filter((sample) => sample.expectedClvPercent !== null);

  return {
    sampleSize: samples.length,
    clvMean: meanOrNull(samples.map((sample) => sample.clvPercent), 6),
    clvStd: stdOrNull(samples.map((sample) => sample.clvPercent), 6),
    rawClvMean: meanOrNull(samples.map((sample) => sample.rawClvPercent), 6),
    fairBasisShare: rateOrNull(
      samples.filter((sample) => sample.clvBasis === "fair_close").length,
      samples.length
    ),
    clvHitRate: rateOrNull(samples.filter((sample) => sample.clvHit).length, samples.length),
    expectedClvMean: meanOrNull(
      expectedClvSamples.map((sample) => sample.expectedClvPercent ?? 0),
      6
    ),
    averageEntryOdds: meanOrNull(samples.map((sample) => sample.entryOdds), 4),
    averageClosingOdds: meanOrNull(samples.map((sample) => sample.closingOdds), 4),
    averageEntryEdge: meanOrNull(
      entryEdgeSamples.map((sample) => sample.modelProbability - (sample.entryMarketFairProbability ?? 0)),
      6
    ),
    averageClosingEdge: meanOrNull(
      closingEdgeSamples.map((sample) => sample.modelProbability - (sample.closingFairProbability ?? 0)),
      6
    ),
    edgeRetentionRate: rateOrNull(retainedEdgeSamples.length, positiveEntryEdgeSamples.length),
    roi: meanOrNull(samples.map((sample) => sample.returnOnStake), 6),
    winRate: rateOrNull(samples.filter((sample) => sample.outcome === "won").length, samples.length)
  };
}

function uniquePlayRecommendations(recommendations: BetRecommendation[]) {
  const seen = new Set<string>();
  const unique: BetRecommendation[] = [];
  for (const recommendation of recommendations) {
    if (recommendation.status !== "play") {
      continue;
    }
    const key = [
      recommendation.id ?? "",
      recommendation.market ?? "",
      recommendation.selection ?? "",
      recommendation.lineValue ?? ""
    ].join("|");
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(recommendation);
  }
  return unique;
}

function closingQuoteForRecommendation(
  snapshots: OddsSnapshotForClv[],
  market: ClosingLineValueSample["market"],
  selection: string,
  lineValue: number | null,
  kickoffAt: Date
) {
  const matching = snapshots.filter(
    (snapshot) =>
      isClosingSnapshot(snapshot) &&
      snapshot.capturedAt < kickoffAt &&
      marketMatches(snapshot.market, market) &&
      normalizeSelection(snapshot.selection) === selection &&
      lineMatches(market, selection, snapshot.lineValue, lineValue) &&
      isFinitePositive(snapshot.oddsValue) &&
      isRealOddsSource(snapshot.source)
  );
  if (matching.length === 0) {
    return null;
  }

  const latestByBook = new Map<string, OddsSnapshotForClv>();
  for (const snapshot of matching) {
    const key = [snapshot.source, snapshot.bookmaker ?? "", snapshot.lineValue ?? ""].join("|");
    const previous = latestByBook.get(key);
    if (!previous || snapshot.capturedAt > previous.capturedAt) latestByBook.set(key, snapshot);
  }
  const latest = [...latestByBook.values()];
  const averageOdds = latest.reduce((sum, snapshot) => sum + snapshot.oddsValue, 0) / latest.length;
  // Fair values come ONLY from snapshots that actually carry a de-vigged
  // fairProbability. Falling back to impliedProbability here would silently
  // re-contaminate the "fair" close with the vig this basis exists to remove.
  const fairValues = latest
    .map((snapshot) => snapshot.fairProbability)
    .filter((value): value is number => isFiniteProbability(value));
  const latestCapturedAt = latest
    .map((snapshot) => snapshot.capturedAt)
    .sort((left, right) => right.getTime() - left.getTime())[0] ?? null;

  return {
    averageOdds,
    averageFairProbability: fairValues.length > 0 ? fairValues.reduce((sum, value) => sum + value, 0) / fairValues.length : null,
    fairSampleCount: fairValues.length,
    latestCapturedAt
  };
}

function settleRecommendation(
  market: ClosingLineValueSample["market"],
  selection: string,
  lineValue: number | null,
  stats: MatchStatsForClv,
  entryOdds: number
): { outcome: "won" | "lost" | "push"; returnOnStake: number } | null {
  if (stats.homeGoals === null || stats.awayGoals === null) {
    return null;
  }
  if (market === "1x2") {
    const result = stats.homeGoals > stats.awayGoals ? "home" : stats.homeGoals < stats.awayGoals ? "away" : "draw";
    return selection === result
      ? { outcome: "won", returnOnStake: entryOdds - 1 }
      : { outcome: "lost", returnOnStake: -1 };
  }
  if (market === "goals_total") {
    const totalGoals = stats.homeGoals + stats.awayGoals;
    const line = lineValue ?? 2.5;
    if (totalGoals === line) {
      return { outcome: "push", returnOnStake: 0 };
    }
    const won = selection === "over" ? totalGoals > line : totalGoals < line;
    return won
      ? { outcome: "won", returnOnStake: entryOdds - 1 }
      : { outcome: "lost", returnOnStake: -1 };
  }
  if (market === "btts") {
    const didBothScore = stats.homeGoals > 0 && stats.awayGoals > 0;
    return (selection === "yes") === didBothScore
      ? { outcome: "won", returnOnStake: entryOdds - 1 }
      : { outcome: "lost", returnOnStake: -1 };
  }
  if (market === "asian_handicap" && lineValue !== null) {
    const margin = selection === "home"
      ? stats.homeGoals - stats.awayGoals
      : stats.awayGoals - stats.homeGoals;
    const returnOnStake = handicapReturnOnStake(margin, lineValue, entryOdds);
    return {
      outcome: returnOnStake > 0 ? "won" : returnOnStake < 0 ? "lost" : "push",
      returnOnStake
    };
  }
  if (market === "joint") {
    const won = settleJointSelection(selection, stats.homeGoals, stats.awayGoals);
    if (won === null) {
      return null;
    }
    return won
      ? { outcome: "won", returnOnStake: entryOdds - 1 }
      : { outcome: "lost", returnOnStake: -1 };
  }
  return null;
}

/** Joint (same-match conjunction) settlement: AND of the legs. */
function settleJointSelection(selection: string, homeGoals: number, awayGoals: number): boolean | null {
  const over25 = homeGoals + awayGoals >= 3;
  const btts = homeGoals > 0 && awayGoals > 0;
  const homeWin = homeGoals > awayGoals;
  if (selection === "over25_btts_yes") {
    return over25 && btts;
  }
  if (selection === "home_over25") {
    return homeWin && over25;
  }
  if (selection === "home_btts_yes") {
    return homeWin && btts;
  }
  return null;
}

function canonicalRecommendationMarket(market: BetRecommendation["market"]): ClosingLineValueSample["market"] | null {
  if (market === "1x2" || market === "btts" || market === "asian_handicap" || market === "joint") {
    return market;
  }
  if (market === "goals_total" || market === "totals_2_5") {
    return "goals_total";
  }
  return null;
}

function marketMatches(snapshotMarket: string, recommendationMarket: ClosingLineValueSample["market"]) {
  if (recommendationMarket === "goals_total") {
    return snapshotMarket === "totals" || snapshotMarket === "ou_2_5";
  }
  if (recommendationMarket === "asian_handicap") {
    return snapshotMarket === "asian_handicap" || snapshotMarket === "spreads";
  }
  return snapshotMarket === recommendationMarket;
}

function lineMatches(
  market: ClosingLineValueSample["market"],
  selection: string,
  snapshotLine: number | null,
  recommendationLine: number | null
) {
  if (recommendationLine === null) {
    return true;
  }
  if (snapshotLine === null) {
    return true;
  }
  if (Math.abs(snapshotLine - recommendationLine) < 0.001) {
    return true;
  }
  return market === "asian_handicap" && selection === "away" && Math.abs(snapshotLine + recommendationLine) < 0.001;
}

function isClosingSnapshot(snapshot: OddsSnapshotForClv) {
  return (snapshot.phase ?? "closing") === "closing";
}

function isRealOddsSource(source: string) {
  return (
    source.startsWith("opticodds-sgp:") ||
    source.startsWith("the-odds-api:") ||
    source.startsWith("api-football-odds:") ||
    source.startsWith("historical:") ||
    source.startsWith("football-data:")
  );
}

function normalizeSelection(selection: string | null) {
  return selection?.replace("_2_5", "") ?? null;
}

function handicapReturnOnStake(margin: number, lineValue: number, entryOdds: number) {
  const components = handicapLineComponents(lineValue);
  const componentStake = 1 / components.length;
  return components.reduce((total, line) => {
    const result = margin + line;
    if (result > 0) {
      return total + componentStake * (entryOdds - 1);
    }
    if (result < 0) {
      return total - componentStake;
    }
    return total;
  }, 0);
}

function handicapLineComponents(lineValue: number) {
  const doubled = lineValue * 2;
  if (Math.abs(doubled - Math.round(doubled)) < 0.001) {
    return [roundTo(lineValue, 2)];
  }
  return [roundTo(lineValue - 0.25, 2), roundTo(lineValue + 0.25, 2)];
}

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 1;
}

function isFiniteProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function meanOrNull(values: number[], decimals: number) {
  if (values.length === 0) {
    return null;
  }
  return roundTo(values.reduce((sum, value) => sum + value, 0) / values.length, decimals);
}

function stdOrNull(values: number[], decimals: number) {
  if (values.length < 2) {
    return null;
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return roundTo(Math.sqrt(variance), decimals);
}

function rateOrNull(count: number, total: number) {
  if (total === 0) {
    return null;
  }
  return roundTo(count / total, 4);
}

function roundNullable(value: number | null | undefined, decimals: number) {
  return typeof value === "number" && Number.isFinite(value) ? roundTo(value, decimals) : null;
}

function roundTo(value: number, decimals: number) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

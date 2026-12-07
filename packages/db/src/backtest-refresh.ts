export type Outcome = "home" | "draw" | "away";
export type PrimaryMarket = "winner" | "over25" | "btts";
export type EngineSampleMode = "chronological" | "recent" | "stratified-recent";

export type ProbabilityTriplet = {
  home: number;
  draw: number;
  away: number;
};

export type HistoricalBacktestRow = {
  id: string;
  date: Date | string;
  season?: number | null;
  league: string;
  homeTeam: string;
  awayTeam: string;
  homeGoals: number | null;
  awayGoals: number | null;
  homeOdds: number | null;
  drawOdds: number | null;
  awayOdds: number | null;
  fairHomeProbability: number | null;
  fairDrawProbability: number | null;
  fairAwayProbability: number | null;
  fairOver25Probability?: number | null;
  fairUnder25Probability?: number | null;
  fairBttsProbability?: number | null;
  totalCorners?: number | null;
  totalCards?: number | null;
  homeFormXgDiff?: number | null;
  awayFormXgDiff?: number | null;
  homeXgFor?: number | null;
  homeXgAgainst?: number | null;
  awayXgFor?: number | null;
  awayXgAgainst?: number | null;
  formSampleSize?: number | null;
  homeStrengthRating?: number | null;
  awayStrengthRating?: number | null;
  homeAvgGoalsScored?: number | null;
  awayAvgGoalsScored?: number | null;
  homeAvgGoalsConceded?: number | null;
  awayAvgGoalsConceded?: number | null;
};

export type CalibrationBin = {
  lower: number;
  upper: number;
  count: number;
  averageConfidence: number;
  accuracy: number;
};

export type MarketMetricSummary = {
  sampleSize: number;
  brierScore: number;
  logLoss: number;
  expectedCalibrationError: number;
  brierSkillVsClimatology: number;
  brierSkillVsMarket: number | null;
  logLossSkillVsMarket: number | null;
  /** Top-label confidence versus correctness bins used only for confidence ECE. */
  bins: CalibrationBin[];
  /** Raw event probability versus observed event-rate bins used for binary reliability curves. */
  eventProbabilityBins: CalibrationBin[];
};

export type OddsHistoryBacktestReport = {
  market: MarketMetricSummary;
  empirical: MarketMetricSummary;
  kernel: MarketMetricSummary;
  blend: MarketMetricSummary;
  odds_only_current: MarketMetricSummary;
  hybrid_similarity_v1: MarketMetricSummary;
};

export type BinaryHistoryBacktestReport = OddsHistoryBacktestReport;

export type MarketConfidenceDistribution = {
  sampleSize: number;
  p25: number | null;
  median: number | null;
  p75: number | null;
  shareAtOrAbove50: number | null;
};

export type BacktestGateResult = {
  passed: boolean;
  failures: string[];
  warnings: string[];
};

export type ResidualGateStatus = {
  status: "passed" | "failed";
  passed: boolean;
  sampleSize: number;
  brierDelta: number | null;
  logLossDelta: number | null;
  eceDelta: number | null;
  maxAllowedTilt: number;
  confidenceCap: number;
  reason: string;
};

export type HistoricalSimilarityGateStatus = {
  status: "passed" | "failed";
  passed: boolean;
  model: "hybrid_similarity_v1";
  sampleSize: number;
  brierDelta: number | null;
  logLossDelta: number | null;
  eceDelta: number | null;
  reason: string;
  metrics: MarketMetricSummary;
  baseline: MarketMetricSummary;
};

export type ResidualFeatureRow = {
  id: string;
  date: Date | string;
  league: string;
  seasonBand: string;
  market: PrimaryMarket;
  group: string;
  actual: Outcome | 0 | 1;
  marketProbabilities?: ProbabilityTriplet | null;
  marketProbability?: number | null;
  features: Record<string, number | null | undefined>;
  coverage?: Record<string, unknown>;
  derivedMarketBaseline?: boolean;
  auditOnly?: boolean | undefined;
};

export type ResidualFeatureSchema = {
  group: string;
  features: string[];
  auditOnly?: boolean;
  expectedSparse?: boolean;
  maxAllowedTilt?: Partial<Record<PrimaryMarket, number>>;
  confidenceCap?: Partial<Record<PrimaryMarket, number>>;
};

export type ResidualModelArtifact = {
  schemaVersion: 1 | 2;
  status: "passed" | "failed";
  market: PrimaryMarket;
  group: string;
  modelType: "winner_softmax_log_market_plus_residual" | "binary_logit_market_plus_residual";
  features: string[];
  coefficients: Record<string, { intercept: number; weights: Record<string, number> }>;
  normalization: Record<string, { mean: number; std: number; missingValue: number }>;
  regularization: { ridgeLambda: number; coefficientFloor: number; targetClip: number };
  maxAllowedTilt: number;
  training: {
    sampleSize: number;
    oofSampleSize: number;
    minTrainRows: number;
    firstTrainDate: string | null;
    lastTrainDate: string | null;
    firstEvaluationDate: string | null;
    lastEvaluationDate: string | null;
    leagueCoverage: Record<string, number>;
    seasonBands: Record<string, number>;
  };
  calibration: {
    brierDelta: number | null;
    logLossDelta: number | null;
    eceDelta: number | null;
    marketBrierScore: number | null;
    residualBrierScore: number | null;
    marketLogLoss: number | null;
    residualLogLoss: number | null;
    expectedCalibrationError: number | null;
  };
  disabledReason?: string;
};

export type ResidualTrainingCandidate = {
  market: PrimaryMarket;
  group: string;
  status: "passed" | "failed";
  gate: ResidualGateStatus;
  model: ResidualModelArtifact;
  marketMetrics: MarketMetricSummary;
  residualMetrics: MarketMetricSummary;
  featureCoverage: {
    rows: number;
    completeRows: number;
    completeShare: number;
  };
};

export type ResidualPromotionGate = {
  schemaVersion: 1;
  requested: boolean;
  passed: boolean;
  promotedCount: number;
  candidateCount: number;
  failures: string[];
  warnings: string[];
  promotedGates: Partial<Record<PrimaryMarket, Record<string, ResidualGateStatus>>>;
  promotedModels: Partial<Record<PrimaryMarket, Record<string, ResidualModelArtifact>>>;
  notes: string[];
};

export type PhaseResidualMarketReport = {
  status: "eligible_for_manual_review" | "keep_capped" | "insufficient_coverage";
  recommendation: string;
  sampleSize: number;
  coverage: {
    rows: number;
    completeRows: number;
    completeShare: number;
    denseRows: number;
    sparseRows: number;
    missingRows: number;
    skippedSignals: Record<string, number>;
  };
  marketMetrics: MarketMetricSummary;
  residualMetrics: MarketMetricSummary;
  deltas: {
    brierDelta: number | null;
    logLossDelta: number | null;
    eceDelta: number | null;
  };
  gate: ResidualGateStatus;
};

export type PhaseResidualGroupReport = {
  group: string;
  label: string;
  features: string[];
  markets: Record<PrimaryMarket, PhaseResidualMarketReport>;
};

export type PhaseResidualBacktestReport = {
  schemaVersion: 1;
  scope: "phase1-3-residuals";
  rowCount: number;
  chronological: boolean;
  leakageViolations: Array<{ id: string; previousDate: string; currentDate: string }>;
  groups: Record<string, PhaseResidualGroupReport>;
  notes: string[];
};

export type EngineReplaySampleManifest = {
  mode: EngineSampleMode;
  seed: number;
  requestedRows: number;
  selectedRows: number;
  totalEligibleRows: number;
  dateRange: { start: string | null; end: string | null };
  leagueCoverage: Record<string, number>;
  seasonBands: Record<string, number>;
  selected: Array<{ id: string; date: string; league: string; seasonBand: string }>;
};

const OUTCOMES: Outcome[] = ["home", "draw", "away"];
const EPS = 1e-9;

export function parseDotEnv(content: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separator = line.indexOf("=");
    if (separator <= 0) {
      continue;
    }

    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value.replace(/\\n/g, "\n");
  }

  return values;
}

export function actualWinner(row: Pick<HistoricalBacktestRow, "homeGoals" | "awayGoals">): Outcome | null {
  if (row.homeGoals === null || row.awayGoals === null) {
    return null;
  }
  if (row.homeGoals > row.awayGoals) {
    return "home";
  }
  if (row.awayGoals > row.homeGoals) {
    return "away";
  }
  return "draw";
}

export function isEligibleHistoricalRow(row: HistoricalBacktestRow) {
  return (
    actualWinner(row) !== null &&
    isProbability(row.fairHomeProbability) &&
    isProbability(row.fairDrawProbability) &&
    isProbability(row.fairAwayProbability)
  );
}

export function summarizeHistoricalEligibility(
  rows: HistoricalBacktestRow[],
  options: { minPriorMatches: number }
) {
  const ordered = [...rows].sort(compareRowsByDate);
  const skippedReasons: Record<string, number> = {};
  const eligible: Array<HistoricalBacktestRow & { priorEligibleCount: number }> = [];
  let priorEligible = 0;

  for (const row of ordered) {
    const reason = skippedReason(row);
    if (reason) {
      skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
      continue;
    }

    const rowWithPrior = { ...row, priorEligibleCount: priorEligible };
    if (priorEligible < options.minPriorMatches) {
      skippedReasons.insufficient_prior_history = (skippedReasons.insufficient_prior_history ?? 0) + 1;
    } else {
      eligible.push(rowWithPrior);
    }
    priorEligible += 1;
  }

  return {
    totalRows: rows.length,
    eligibleRows: eligible.length,
    skippedReasons,
    rows: eligible
  };
}

export function runOddsHistoryBacktest(
  rows: HistoricalBacktestRow[],
  options: {
    minPriorMatches?: number;
    maxTrainMatches?: number;
    calibrationBins?: number;
    evaluationLimit?: number;
    evaluationSampleMode?: EngineSampleMode;
    evaluationSeed?: number;
  } = {}
): OddsHistoryBacktestReport {
  const minPriorMatches = options.minPriorMatches ?? 500;
  const maxTrainMatches = options.maxTrainMatches ?? 4000;
  const calibrationBins = options.calibrationBins ?? 10;
  const ordered = [...rows].filter(isEligibleHistoricalRow).sort(compareRowsByDate);
  const targetIds = selectedEvaluationTargetIds(ordered, minPriorMatches, options);
  const estimates = {
    market: [] as MulticlassSample[],
    empirical: [] as MulticlassSample[],
    kernel: [] as MulticlassSample[],
    blend: [] as MulticlassSample[],
    hybrid: [] as MulticlassSample[]
  };

  for (let index = minPriorMatches; index < ordered.length; index += 1) {
    const target = ordered[index]!;
    if (targetIds && !targetIds.has(target.id)) {
      continue;
    }
    const actual = actualWinner(target);
    const market = marketTriplet(target);
    if (!actual || !market) {
      continue;
    }

    const train = ordered.slice(Math.max(0, index - maxTrainMatches), index);
    const oddsPeers = train
      .flatMap((row) => {
        const rowMarket = marketTriplet(row);
        const rowActual = actualWinner(row);
        if (!rowMarket || !rowActual) {
          return [];
        }
        return [{ distance: tripletDistance(rowMarket, market), actual: rowActual }];
      })
      .sort((left, right) => left.distance - right.distance);

    const empirical = empiricalDistribution(oddsPeers.slice(0, chooseK(oddsPeers.length)), market);
    const bandwidth = selectBandwidth(oddsPeers);
    const weights = oddsPeers.map((peer) => gaussianKernel(peer.distance, bandwidth));
    const kernel = weightedDistribution(oddsPeers, weights, market);
    const stability = neighborhoodStability(oddsPeers, weights, empirical, kernel, bandwidth);
    const blend = mixTriplets(market, kernel, stability);
    const hybrid = historicalWinnerEstimate(train, target, market);

    estimates.market.push({ probabilities: market, actual });
    estimates.empirical.push({ probabilities: empirical, actual });
    estimates.kernel.push({ probabilities: kernel, actual });
    estimates.blend.push({ probabilities: blend, actual });
    estimates.hybrid.push({ probabilities: hybrid, actual });
  }

  const marketSummary = summarizeMulticlassSamples(estimates.market, calibrationBins);
  const blendSummary = summarizeMulticlassSamples(estimates.blend, calibrationBins, estimates.market);
  return {
    market: marketSummary,
    empirical: summarizeMulticlassSamples(estimates.empirical, calibrationBins, estimates.market),
    kernel: summarizeMulticlassSamples(estimates.kernel, calibrationBins, estimates.market),
    blend: blendSummary,
    odds_only_current: blendSummary,
    hybrid_similarity_v1: summarizeMulticlassSamples(estimates.hybrid, calibrationBins, estimates.market)
  };
}

export function runBinaryHistoryBacktest(
  rows: HistoricalBacktestRow[],
  target: "over25" | "btts",
  options: {
    minPriorMatches?: number;
    maxTrainMatches?: number;
    calibrationBins?: number;
    evaluationLimit?: number;
    evaluationSampleMode?: EngineSampleMode;
    evaluationSeed?: number;
  } = {}
): BinaryHistoryBacktestReport {
  const minPriorMatches = options.minPriorMatches ?? 500;
  const maxTrainMatches = options.maxTrainMatches ?? 4000;
  const calibrationBins = options.calibrationBins ?? 10;
  const ordered = [...rows].filter(isEligibleHistoricalRow).sort(compareRowsByDate);
  const targetIds = selectedEvaluationTargetIds(ordered, minPriorMatches, options);
  const estimates = {
    market: [] as BinarySample[],
    empirical: [] as BinarySample[],
    kernel: [] as BinarySample[],
    blend: [] as BinarySample[],
    hybrid: [] as BinarySample[]
  };

  for (let index = minPriorMatches; index < ordered.length; index += 1) {
    const targetRow = ordered[index]!;
    if (targetIds && !targetIds.has(targetRow.id)) {
      continue;
    }
    const market = marketTriplet(targetRow);
    const actual = binaryActual(targetRow, target);
    if (!market || actual === null) {
      continue;
    }

    const train = ordered.slice(Math.max(0, index - maxTrainMatches), index);
    const oddsPeers = train
      .flatMap((row) => {
        const rowMarket = marketTriplet(row);
        const rowActual = binaryActual(row, target);
        if (!rowMarket || rowActual === null) {
          return [];
        }
        return [{ distance: tripletDistance(rowMarket, market), actual: rowActual }];
      })
      .sort((left, right) => left.distance - right.distance);

    const marketProbability = targetMarketProbability(targetRow, target);
    const eventRate = binaryEventRate(oddsPeers, 0.5);
    const bandwidth = selectBandwidth(oddsPeers);
    const weights = oddsPeers.map((peer) => gaussianKernel(peer.distance, bandwidth));
    const kernel = weightedBinaryProbability(oddsPeers, weights, eventRate);
    const stability = binaryNeighborhoodStability(oddsPeers, weights, eventRate, kernel, bandwidth);
    const blendAnchor = marketProbability ?? eventRate;
    const historyWeight = clamp(0.1 + 0.45 * stability, 0.1, 0.55);
    const blend = clamp((1 - historyWeight) * blendAnchor + historyWeight * kernel);
    const hybrid = historicalBinaryEstimate(train, targetRow, target, market, marketProbability);

    if (marketProbability !== null) {
      estimates.market.push({ probability: marketProbability, actual, marketProbability });
    }
    estimates.empirical.push({ probability: eventRate, actual, marketProbability });
    estimates.kernel.push({ probability: kernel, actual, marketProbability });
    estimates.blend.push({ probability: blend, actual, marketProbability });
    estimates.hybrid.push({ probability: hybrid, actual, marketProbability });
  }

  const blendSummary = summarizeBinarySamples(estimates.blend, calibrationBins);
  return {
    market: summarizeBinarySamples(estimates.market, calibrationBins),
    empirical: summarizeBinarySamples(estimates.empirical, calibrationBins),
    kernel: summarizeBinarySamples(estimates.kernel, calibrationBins),
    blend: blendSummary,
    odds_only_current: blendSummary,
    hybrid_similarity_v1: summarizeBinarySamples(estimates.hybrid, calibrationBins)
  };
}

type HistoricalPeer<TActual extends Outcome | 0 | 1> = {
  oddsDistance: number;
  contextDistance: number;
  distance: number;
  actual: TActual;
};

const HYBRID_FEATURES: Array<{ key: string; weight: number }> = [
  { key: "market_entropy", weight: 0.08 },
  { key: "favorite_strength", weight: 0.1 },
  { key: "over25", weight: 0.12 },
  { key: "btts", weight: 0.1 },
  { key: "league_match", weight: 0.08 },
  { key: "season_recency", weight: 0.06 },
  { key: "xg_form_delta", weight: 0.12 },
  { key: "strength_delta", weight: 0.1 },
  { key: "expected_total_goals", weight: 0.12 },
  { key: "corners_profile", weight: 0.06 },
  { key: "cards_profile", weight: 0.06 }
];

export function historicalHybridDistance(
  candidate: HistoricalBacktestRow,
  target: HistoricalBacktestRow,
  targetMarket = marketTriplet(target)
) {
  const candidateMarket = marketTriplet(candidate);
  if (!candidateMarket || !targetMarket) {
    return null;
  }
  const targetFeatures = hybridFeatureMap(target, targetMarket, target);
  const candidateFeatures = hybridFeatureMap(candidate, candidateMarket, target);
  const scales = buildHybridFeatureScales([targetFeatures, candidateFeatures]);
  return hybridPeerDistance(candidate, target, targetMarket, targetFeatures, candidateFeatures, scales);
}

function historicalWinnerEstimate(
  train: HistoricalBacktestRow[],
  target: HistoricalBacktestRow,
  market: ProbabilityTriplet
) {
  const peers = hybridPeers(train, target, market, actualWinner);
  const empirical = empiricalDistribution(peers.slice(0, chooseK(peers.length)), market);
  const bandwidth = selectBandwidth(peers);
  const weights = peers.map((peer) => gaussianKernel(peer.distance, bandwidth));
  const kernel = weightedDistribution(peers, weights, market);
  const stability = neighborhoodStability(peers, weights, empirical, kernel, bandwidth);
  return mixTriplets(market, kernel, stability);
}

function historicalBinaryEstimate(
  train: HistoricalBacktestRow[],
  targetRow: HistoricalBacktestRow,
  target: "over25" | "btts",
  targetMarket: ProbabilityTriplet,
  targetMarketProbability: number | null
) {
  const peers = hybridPeers(train, targetRow, targetMarket, (row) => binaryActual(row, target));
  const eventRate = binaryEventRate(peers, 0.5);
  const bandwidth = selectBandwidth(peers);
  const weights = peers.map((peer) => gaussianKernel(peer.distance, bandwidth));
  const kernel = weightedBinaryProbability(peers, weights, eventRate);
  const stability = binaryNeighborhoodStability(peers, weights, eventRate, kernel, bandwidth);
  const historyWeight = clamp(0.1 + 0.45 * stability, 0.1, 0.55);
  return clamp((1 - historyWeight) * (targetMarketProbability ?? eventRate) + historyWeight * kernel);
}

function hybridPeers<TActual extends Outcome | 0 | 1>(
  rows: HistoricalBacktestRow[],
  target: HistoricalBacktestRow,
  targetMarket: ProbabilityTriplet,
  actualForRow: (row: HistoricalBacktestRow) => TActual | null
): Array<HistoricalPeer<TActual>> {
  const targetFeatures = hybridFeatureMap(target, targetMarket, target);
  const prepared = rows.flatMap((row) => {
    const market = marketTriplet(row);
    if (!market) {
      return [];
    }
    return [{
      row,
      market,
      features: hybridFeatureMap(row, market, target)
    }];
  });
  const preparedById = new Map(prepared.map((item) => [item.row.id, item]));
  const scales = buildHybridFeatureScales([targetFeatures, ...prepared.map((item) => item.features)]);
  return rows
    .flatMap((row) => {
      const actual = actualForRow(row);
      if (actual === null) {
        return [];
      }
      const preparedRow = preparedById.get(row.id);
      if (!preparedRow) {
        return [];
      }
      const peer = hybridPeerDistance(row, target, targetMarket, targetFeatures, preparedRow.features, scales);
      return peer ? [{ ...peer, actual }] : [];
    })
    .sort((left, right) => left.distance - right.distance);
}

function hybridPeerDistance(
  candidate: HistoricalBacktestRow,
  target: HistoricalBacktestRow,
  targetMarket: ProbabilityTriplet,
  targetFeatures: Record<string, number | null>,
  candidateFeatures: Record<string, number | null>,
  scales: Record<string, number>
) {
  const candidateMarket = marketTriplet(candidate);
  if (!candidateMarket) {
    return null;
  }
  const oddsDistance = tripletDistance(candidateMarket, targetMarket);
  const contextDistance = weightedContextDistance(targetFeatures, candidateFeatures, scales);
  const missingPenalty = missingFeaturePenalty(targetFeatures, candidateFeatures);
  return {
    oddsDistance,
    contextDistance,
    distance: round4(0.82 * oddsDistance + 0.18 * contextDistance + missingPenalty)
  };
}

function hybridFeatureMap(
  row: HistoricalBacktestRow,
  market: ProbabilityTriplet,
  target: HistoricalBacktestRow
): Record<string, number | null> {
  return {
    market_entropy: normalizedMarketEntropy(market),
    favorite_strength: Math.max(market.home, market.draw, market.away),
    over25: probabilityOrNull(row.fairOver25Probability),
    btts: probabilityOrNull(row.fairBttsProbability),
    league_match: row.league === target.league ? 1 : 0,
    season_recency: seasonRecency(row, target),
    xg_form_delta: nullableDifference(row.homeFormXgDiff, row.awayFormXgDiff),
    strength_delta: nullableDifference(row.homeStrengthRating, row.awayStrengthRating),
    expected_total_goals: expectedGoalsProxy(row),
    corners_profile: row.id === target.id ? null : nullableNumber(row.totalCorners),
    cards_profile: row.id === target.id ? null : nullableNumber(row.totalCards)
  };
}

function weightedContextDistance(
  left: Record<string, number | null>,
  right: Record<string, number | null>,
  scales: Record<string, number>
) {
  let totalWeight = 0;
  let weightedSquared = 0;
  for (const feature of HYBRID_FEATURES) {
    const leftValue = left[feature.key];
    const rightValue = right[feature.key];
    if (leftValue === null || leftValue === undefined || rightValue === null || rightValue === undefined) {
      continue;
    }
    const scale = scales[feature.key] ?? 1;
    const diff = (leftValue - rightValue) / scale;
    weightedSquared += feature.weight * diff * diff;
    totalWeight += feature.weight;
  }
  if (totalWeight <= 0) {
    return 0;
  }
  return Math.sqrt(weightedSquared / totalWeight);
}

function missingFeaturePenalty(left: Record<string, number | null>, right: Record<string, number | null>) {
  const missingWeight = HYBRID_FEATURES.reduce((sum, feature) => (
    left[feature.key] === null || left[feature.key] === undefined || right[feature.key] === null || right[feature.key] === undefined ? sum + feature.weight : sum
  ), 0);
  return Math.min(0.035, missingWeight * 0.012);
}

function buildHybridFeatureScales(featureRows: Array<Record<string, number | null>>) {
  const scales: Record<string, number> = {};
  for (const feature of HYBRID_FEATURES) {
    const values = featureRows.flatMap((row) => {
      const value = row[feature.key];
      return value === null || value === undefined ? [] : [value];
    });
    scales[feature.key] = values.length < 2 ? 1 : Math.max(Math.sqrt(variance(values)), 0.05);
  }
  return scales;
}

function probabilityOrNull(value: number | null | undefined) {
  return isProbability(value) ? value : null;
}

function nullableNumber(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nullableDifference(left: number | null | undefined, right: number | null | undefined) {
  const leftValue = nullableNumber(left);
  const rightValue = nullableNumber(right);
  return leftValue === null || rightValue === null ? null : leftValue - rightValue;
}

function normalizedMarketEntropy(market: ProbabilityTriplet) {
  return -OUTCOMES.reduce((sum, outcome) => sum + market[outcome] * Math.log(Math.max(market[outcome], EPS)), 0) / Math.log(3);
}

function expectedGoalsProxy(row: HistoricalBacktestRow) {
  const components = [
    row.homeXgFor,
    row.awayXgFor,
    row.homeAvgGoalsScored,
    row.awayAvgGoalsScored,
    row.homeAvgGoalsConceded,
    row.awayAvgGoalsConceded
  ].flatMap((value) => {
    const numericValue = nullableNumber(value);
    return numericValue === null ? [] : [numericValue];
  });
  if (components.length >= 2) {
    return average(components.slice(0, 4));
  }
  const over25 = probabilityOrNull(row.fairOver25Probability);
  return over25 === null ? null : 2.45 + (over25 - 0.5) * 2.2;
}

function seasonRecency(row: HistoricalBacktestRow, target: HistoricalBacktestRow) {
  const rowTime = new Date(row.date).getTime();
  const targetTime = new Date(target.date).getTime();
  if (!Number.isFinite(rowTime) || !Number.isFinite(targetTime) || rowTime >= targetTime) {
    return null;
  }
  return Math.exp(-((targetTime - rowTime) / 86400000) / 540);
}

export function summarizeMulticlassSamples(
  samples: MulticlassSample[],
  calibrationBins = 10,
  marketSamples?: MulticlassSample[]
): MarketMetricSummary {
  if (samples.length === 0) {
    return emptyMetricSummary();
  }

  const brier = average(samples.map((sample) => multiclassBrier(sample.probabilities, sample.actual)));
  const loss = average(samples.map((sample) => multiclassLogLoss(sample.probabilities, sample.actual)));
  const climatology = outcomeClimatology(samples);
  const climatologyBrier = average(samples.map((sample) => multiclassBrier(climatology, sample.actual)));
  const marketBrier =
    marketSamples && marketSamples.length > 0
      ? average(
          samples.flatMap((sample, index) => {
            const market = marketSamples[index];
            return market ? [multiclassBrier(market.probabilities, sample.actual)] : [];
          })
        )
      : null;
  const marketLogLoss =
    marketSamples && marketSamples.length > 0
      ? average(
          samples.flatMap((sample, index) => {
            const market = marketSamples[index];
            return market ? [multiclassLogLoss(market.probabilities, sample.actual)] : [];
          })
        )
      : null;
  const bins = multiclassCalibrationBins(samples, calibrationBins);

  return {
    sampleSize: samples.length,
    brierScore: round4(brier),
    logLoss: round4(loss),
    expectedCalibrationError: round4(expectedCalibrationError(bins, samples.length)),
    brierSkillVsClimatology: round4(skillScore(brier, climatologyBrier)),
    brierSkillVsMarket: marketBrier === null ? null : round4(skillScore(brier, marketBrier)),
    logLossSkillVsMarket: marketLogLoss === null ? null : round4(skillScore(loss, marketLogLoss)),
    bins,
    eventProbabilityBins: []
  };
}

export function summarizeBinarySamples(
  samples: BinarySample[],
  calibrationBins = 10
): MarketMetricSummary {
  if (samples.length === 0) {
    return emptyMetricSummary();
  }

  const brier = average(samples.map((sample) => binaryBrier(sample.probability, sample.actual)));
  const loss = average(samples.map((sample) => binaryLogLoss(sample.probability, sample.actual)));
  const eventRate = average(samples.map((sample) => sample.actual));
  const climatologyBrier = average(samples.map((sample) => binaryBrier(eventRate, sample.actual)));
  const marketRows = samples.filter((sample) => sample.marketProbability !== null && sample.marketProbability !== undefined);
  const marketBrier =
    marketRows.length > 0
      ? average(marketRows.map((sample) => binaryBrier(sample.marketProbability ?? 0.5, sample.actual)))
      : null;
  const modelBrierOnMarketRows =
    marketRows.length > 0
      ? average(marketRows.map((sample) => binaryBrier(sample.probability, sample.actual)))
      : null;
  const marketLogLoss =
    marketRows.length > 0
      ? average(marketRows.map((sample) => binaryLogLoss(sample.marketProbability ?? 0.5, sample.actual)))
      : null;
  const modelLogLossOnMarketRows =
    marketRows.length > 0
      ? average(marketRows.map((sample) => binaryLogLoss(sample.probability, sample.actual)))
      : null;
  const bins = binaryCalibrationBins(samples, calibrationBins);
  const eventProbabilityBins = binaryEventProbabilityBins(samples, calibrationBins);

  return {
    sampleSize: samples.length,
    brierScore: round4(brier),
    logLoss: round4(loss),
    expectedCalibrationError: round4(expectedCalibrationError(bins, samples.length)),
    brierSkillVsClimatology: round4(skillScore(brier, climatologyBrier)),
    brierSkillVsMarket: marketBrier === null || modelBrierOnMarketRows === null
      ? null
      : round4(skillScore(modelBrierOnMarketRows, marketBrier)),
    logLossSkillVsMarket: marketLogLoss === null || modelLogLossOnMarketRows === null
      ? null
      : round4(skillScore(modelLogLossOnMarketRows, marketLogLoss)),
    bins,
    eventProbabilityBins
  };
}

export function trainChronologicalResidualModels(
  rows: ResidualFeatureRow[],
  schemas: ResidualFeatureSchema[],
  options: {
    minTrainRows?: number;
    minSamples?: number;
    calibrationBins?: number;
    ridgeLambda?: number;
    coefficientFloor?: number;
    targetClip?: number;
    eceTolerance?: number;
  } = {}
): {
  schemaVersion: 1;
  rowCount: number;
  chronological: boolean;
  leakageViolations: Array<{ id: string; previousDate: string; currentDate: string }>;
  candidates: Record<PrimaryMarket, Record<string, ResidualTrainingCandidate>>;
  residualModels: Partial<Record<PrimaryMarket, Record<string, ResidualModelArtifact>>>;
  notes: string[];
} {
  const minTrainRows = options.minTrainRows ?? 120;
  const minSamples = options.minSamples ?? 300;
  const calibrationBins = options.calibrationBins ?? 10;
  const ridgeLambda = options.ridgeLambda ?? 18;
  const coefficientFloor = options.coefficientFloor ?? 0.0005;
  const targetClip = options.targetClip ?? 1.25;
  const eceTolerance = options.eceTolerance ?? 0.01;
  const leakageViolations = residualChronologyViolations(rows);
  const orderedRows = [...rows].sort(compareResidualRows);
  const candidates: Record<PrimaryMarket, Record<string, ResidualTrainingCandidate>> = {
    winner: {},
    over25: {},
    btts: {}
  };
  const residualModels: Partial<Record<PrimaryMarket, Record<string, ResidualModelArtifact>>> = {
    winner: {},
    over25: {},
    btts: {}
  };

  for (const schema of schemas) {
    for (const market of ["winner", "over25", "btts"] as const) {
      const marketRows = orderedRows.filter(
        (row) => row.group === schema.group && row.market === market && residualRowHasBaseline(row)
      );
      const candidate = trainSingleResidualCandidate(marketRows, schema, market, {
        minTrainRows,
        minSamples,
        calibrationBins,
        ridgeLambda,
        coefficientFloor,
        targetClip,
        eceTolerance
      });
      candidates[market][schema.group] = candidate;
      residualModels[market]![schema.group] = candidate.model;
    }
  }

  return {
    schemaVersion: 1,
    rowCount: rows.length,
    chronological: leakageViolations.length === 0,
    leakageViolations,
    candidates,
    residualModels,
    notes: [
      "Schema 1 residual candidates are report-only and cannot be promoted; a validated likelihood-based schema 2 trainer is required before runtime regeneration.",
      "Residual candidates are trained with expanding chronological out-of-fold splits.",
      "Winner models apply centered bounded residual tilts to log market 1X2 probabilities.",
      "Binary models apply bounded residual tilts to logit market probabilities.",
      "Audit-only or sparse groups can be reported but cannot pass runtime gates."
    ]
  };
}

export function buildResidualPromotionGate(input: {
  requested: boolean;
  engineReplayCompleted: boolean;
  engineSampleMode: EngineSampleMode;
  evaluatedRows: number;
  minSamples: number;
  leakageViolations: unknown[];
  candidates: Record<PrimaryMarket, Record<string, ResidualTrainingCandidate>>;
}): ResidualPromotionGate {
  const failures: string[] = [];
  const warnings: string[] = [];
  const promotedGates: Partial<Record<PrimaryMarket, Record<string, ResidualGateStatus>>> = {
    winner: {},
    over25: {},
    btts: {}
  };
  const promotedModels: Partial<Record<PrimaryMarket, Record<string, ResidualModelArtifact>>> = {
    winner: {},
    over25: {},
    btts: {}
  };
  let candidateCount = 0;
  let promotedCount = 0;

  if (!input.requested) {
    warnings.push("Residual model promotion was not requested; trained candidates remain report-only.");
  } else if (!input.engineReplayCompleted) {
    failures.push("current-engine-replay: residual promotion requires a completed ML replay layer");
  }
  if (input.requested && input.engineSampleMode !== "chronological") {
    failures.push("engine-sample: residual promotion requires chronological sampling");
  }
  if (input.requested && input.evaluatedRows < input.minSamples) {
    failures.push(`engine replay rows ${input.evaluatedRows} below residual artifact minimum ${input.minSamples}`);
  }
  if (input.requested && input.leakageViolations.length > 0) {
    failures.push(`residual chronology leakage violations detected (${input.leakageViolations.length})`);
  }

  if (input.requested) {
    for (const market of ["winner", "over25", "btts"] as const) {
      for (const [group, candidate] of Object.entries(input.candidates[market] ?? {})) {
        if (candidate.gate.passed && candidate.model.status === "passed" && candidate.model.schemaVersion !== 2) {
          failures.push(
            `${market}/${group}: unsupported residual model schema ${candidate.model.schemaVersion}; expected 2`
          );
        }
      }
    }
  }

  const canPromote = input.requested && failures.length === 0;
  for (const market of ["winner", "over25", "btts"] as const) {
    for (const [group, candidate] of Object.entries(input.candidates[market] ?? {})) {
      candidateCount += 1;
      if (!candidate.gate.passed || candidate.model.status !== "passed") {
        continue;
      }
      if (candidate.model.schemaVersion !== 2) {
        continue;
      }
      if (candidate.gate.brierDelta === null || candidate.gate.brierDelta <= 0) {
        continue;
      }
      if (candidate.gate.logLossDelta === null || candidate.gate.logLossDelta <= 0) {
        continue;
      }
      if (candidate.gate.eceDelta !== null && candidate.gate.eceDelta < -0.01) {
        continue;
      }
      if (canPromote) {
        promotedGates[market]![group] = candidate.gate;
        promotedModels[market]![group] = candidate.model;
        promotedCount += 1;
      }
    }
  }

  if (input.requested && failures.length === 0 && promotedCount === 0) {
    failures.push("no residual model candidates passed the promotion gate");
  }

  return {
    schemaVersion: 1,
    requested: input.requested,
    passed: input.requested && failures.length === 0 && promotedCount > 0,
    promotedCount,
    candidateCount,
    failures,
    warnings,
    promotedGates,
    promotedModels,
    notes: [
      "Residual model promotion is separate from training; candidates stay report-only unless explicitly requested.",
      "The current schema 1 ridge pseudo-logit fitter is intentionally incompatible with runtime; promotion remains disabled until a validated schema 2 likelihood fitter exists.",
      "Promotion requires chronological replay, enough evaluated rows, no leakage violations, and positive Brier/log-loss deltas versus the same-row market baseline."
    ]
  };
}

export function buildPhaseResidualBacktestReport(
  rows: ResidualFeatureRow[],
  schemas: ResidualFeatureSchema[],
  options: {
    minTrainRows?: number;
    minSamples?: number;
    calibrationBins?: number;
    ridgeLambda?: number;
    coefficientFloor?: number;
    targetClip?: number;
    eceTolerance?: number;
  } = {}
): PhaseResidualBacktestReport {
  const training = trainChronologicalResidualModels(rows, schemas, options);
  const groups = Object.fromEntries(
    schemas.map((schema) => {
      const markets = Object.fromEntries(
        (["winner", "over25", "btts"] as const).map((market) => {
          const candidate = training.candidates[market][schema.group]!;
          return [market, phaseResidualMarketReport(rows, schema, candidate)];
        })
      ) as Record<PrimaryMarket, PhaseResidualMarketReport>;

      return [
        schema.group,
        {
          group: schema.group,
          label: phaseResidualLabel(schema.group),
          features: schema.features,
          markets
        }
      ];
    })
  );

  return {
    schemaVersion: 1,
    scope: "phase1-3-residuals",
    rowCount: rows.length,
    chronological: training.chronological,
    leakageViolations: training.leakageViolations.slice(0, 20),
    groups,
    notes: [
      "Report-only Phase 1-3 residual evaluation; passing groups are candidates for manual review, not runtime promotion.",
      "Every market is judged against the same-row market baseline with chronological out-of-fold residual training.",
      "Sparse, missing, or derived-only coverage keeps a group capped even when point metrics look useful."
    ]
  };
}

function phaseResidualMarketReport(
  rows: ResidualFeatureRow[],
  schema: ResidualFeatureSchema,
  candidate: ResidualTrainingCandidate
): PhaseResidualMarketReport {
  const groupRows = rows.filter((row) => row.group === schema.group && row.market === candidate.market);
  const coverage = phaseResidualCoverage(groupRows, schema.features);
  const status = phaseResidualStatus(candidate, coverage);
  return {
    status,
    recommendation: phaseResidualRecommendation(status, candidate),
    sampleSize: groupRows.length,
    coverage,
    marketMetrics: candidate.marketMetrics,
    residualMetrics: candidate.residualMetrics,
    deltas: {
      brierDelta: candidate.gate.brierDelta,
      logLossDelta: candidate.gate.logLossDelta,
      eceDelta: candidate.gate.eceDelta
    },
    gate: {
      ...candidate.gate,
      ...(candidate.gate.passed
        ? { reason: "Report-only pass: eligible for manual review; runtime residual gates are not updated by this report." }
        : {})
    }
  };
}

function phaseResidualCoverage(rows: ResidualFeatureRow[], features: string[]) {
  const complete = residualFeatureCoverage(rows, features);
  const skippedSignals: Record<string, number> = {};
  let denseRows = 0;
  let sparseRows = 0;
  let missingRows = 0;

  for (const row of rows) {
    const coverage = row.coverage ?? {};
    const status = String(coverage.status ?? "");
    if (status === "dense") {
      denseRows += 1;
    } else if (status === "sparse") {
      sparseRows += 1;
    } else {
      missingRows += 1;
    }
    const skipped = Array.isArray(coverage.skippedSignals) ? coverage.skippedSignals : [];
    for (const signal of skipped) {
      if (typeof signal === "string" && signal.length > 0) {
        skippedSignals[signal] = (skippedSignals[signal] ?? 0) + 1;
      }
    }
  }

  return {
    ...complete,
    denseRows,
    sparseRows,
    missingRows,
    skippedSignals
  };
}

function phaseResidualStatus(
  candidate: ResidualTrainingCandidate,
  coverage: PhaseResidualMarketReport["coverage"]
): PhaseResidualMarketReport["status"] {
  if (candidate.gate.sampleSize === 0 || coverage.completeShare < 0.5 || coverage.denseRows + coverage.sparseRows === 0) {
    return "insufficient_coverage";
  }
  return candidate.gate.passed ? "eligible_for_manual_review" : "keep_capped";
}

function phaseResidualRecommendation(status: PhaseResidualMarketReport["status"], candidate: ResidualTrainingCandidate) {
  if (status === "eligible_for_manual_review") {
    return "Residual group beat the same-row market baseline out-of-fold; keep report-only and require manual review before changing caps.";
  }
  if (status === "insufficient_coverage") {
    return "Collect more chronological coverage before considering any cap or runtime-weight change.";
  }
  return candidate.gate.reason || "Keep the residual capped because it did not beat the market gate.";
}

function phaseResidualLabel(group: string) {
  return ({
    phase1_competition_venue_referee_reversion: "Phase 1 competition, venue, referee, and xG reversion",
    phase2_travel_tactical_regime: "Phase 2 travel, tactical matchup, and regime continuity",
    phase3a_h2h_open_play_set_piece: "Phase 3A H2H continuity and open-play/set-piece split",
    low_impact_crowd_logistics: "Low-impact crowd and logistics"
  } as Record<string, string>)[group] ?? group;
}

export function residualChronologyViolations(rows: ResidualFeatureRow[]) {
  const violations: Array<{ id: string; previousDate: string; currentDate: string }> = [];
  let previousMs = Number.NEGATIVE_INFINITY;
  let previousDate: string | null = null;
  for (const row of rows) {
    const currentDate = isoDate(row.date);
    const currentMs = new Date(currentDate).getTime();
    if (Number.isFinite(currentMs) && currentMs < previousMs) {
      violations.push({
        id: row.id,
        previousDate: previousDate ?? "",
        currentDate
      });
    }
    if (Number.isFinite(currentMs)) {
      previousMs = currentMs;
      previousDate = currentDate;
    }
  }
  return violations;
}

function trainSingleResidualCandidate(
  rows: ResidualFeatureRow[],
  schema: ResidualFeatureSchema,
  market: PrimaryMarket,
  options: Required<Pick<
    NonNullable<Parameters<typeof trainChronologicalResidualModels>[2]>,
    "minTrainRows" | "minSamples" | "calibrationBins" | "ridgeLambda" | "coefficientFloor" | "targetClip" | "eceTolerance"
  >>
): ResidualTrainingCandidate {
  const oofWinner: MulticlassSample[] = [];
  const marketWinner: MulticlassSample[] = [];
  const oofBinary: BinarySample[] = [];
  const marketBinary: BinarySample[] = [];
  const sortedRows = [...rows].sort(compareResidualRows);
  const rowTimes = sortedRows.map((row) => new Date(isoDate(row.date)).getTime());

  for (let index = options.minTrainRows; index < sortedRows.length; index += 1) {
    const target = sortedRows[index]!;
    // Exclude same-day rows from the training slice: simultaneous fixtures are not
    // "past" relative to each other, so they must not inform each other's fold.
    let trainEnd = index;
    while (trainEnd > 0 && rowTimes[trainEnd - 1] === rowTimes[index]) {
      trainEnd -= 1;
    }
    if (trainEnd < options.minTrainRows) {
      continue;
    }
    const trainRows = sortedRows.slice(0, trainEnd);
    const fitted = fitResidualModel(trainRows, schema.features, market, options);
    if (market === "winner") {
      const baseline = target.marketProbabilities;
      if (!baseline || !isOutcome(target.actual)) {
        continue;
      }
      oofWinner.push({
        probabilities: predictWinnerResidual(baseline, target.features, fitted, options.targetClip),
        actual: target.actual
      });
      marketWinner.push({ probabilities: baseline, actual: target.actual });
    } else {
      const baseline = target.marketProbability;
      if (!isProbability(baseline) || typeof target.actual !== "number") {
        continue;
      }
      oofBinary.push({
        probability: predictBinaryResidual(baseline, target.features, fitted, options.targetClip),
        actual: target.actual,
        marketProbability: baseline
      });
      marketBinary.push({ probability: baseline, actual: target.actual, marketProbability: baseline });
    }
  }

  const residualMetrics = market === "winner"
    ? summarizeMulticlassSamples(oofWinner, options.calibrationBins, marketWinner)
    : summarizeBinarySamples(oofBinary, options.calibrationBins);
  const marketMetrics = market === "winner"
    ? summarizeMulticlassSamples(marketWinner, options.calibrationBins)
    : summarizeBinarySamples(marketBinary, options.calibrationBins);
  const brierDelta = residualMetrics.sampleSize > 0 ? round4(marketMetrics.brierScore - residualMetrics.brierScore) : null;
  const logLossDelta = residualMetrics.sampleSize > 0 ? round4(marketMetrics.logLoss - residualMetrics.logLoss) : null;
  const eceDelta = residualMetrics.sampleSize > 0 ? round4(marketMetrics.expectedCalibrationError - residualMetrics.expectedCalibrationError) : null;
  const reasons: string[] = [];
  if (rows.length < options.minSamples) {
    reasons.push(`sample size ${rows.length} below ${options.minSamples}`);
  }
  if (residualMetrics.sampleSize < Math.max(1, options.minSamples - options.minTrainRows)) {
    reasons.push(`out-of-fold sample size ${residualMetrics.sampleSize} below ${Math.max(1, options.minSamples - options.minTrainRows)}`);
  }
  if (brierDelta !== null && brierDelta <= 0) {
    reasons.push(`Brier delta ${brierDelta} does not beat market`);
  }
  if (logLossDelta !== null && logLossDelta <= 0) {
    reasons.push(`log-loss delta ${logLossDelta} does not beat market`);
  }
  if (eceDelta !== null && eceDelta < -options.eceTolerance) {
    reasons.push(`ECE delta ${eceDelta} worsens beyond tolerance`);
  }
  if (schema.auditOnly) {
    reasons.push("feature group is audit-only until historical coverage improves");
  }
  const derivedOnlyBtts = market === "btts" && rows.length > 0 && rows.every((row) => row.derivedMarketBaseline);
  if (derivedOnlyBtts) {
    reasons.push("BTTS baseline is derived-only; confidence remains capped until direct odds coverage improves");
  }
  const passed = reasons.length === 0;
  const maxAllowedTilt = passed
    ? round4(Math.min(schema.maxAllowedTilt?.[market] ?? (market === "winner" ? 0.35 : 0.5), residualTiltFromSkill(market, brierDelta)))
    : 0;
  const confidenceCap = passed
    ? round4(Math.min(schema.confidenceCap?.[market] ?? (market === "btts" ? 0.42 : 0.6), residualConfidenceCapFromSkill(market, rows.length, brierDelta, eceDelta, schema.expectedSparse)))
    : market === "btts"
      ? 0.2
      : 0.2;
  const gate: ResidualGateStatus = {
    status: passed ? "passed" : "failed",
    passed,
    sampleSize: rows.length,
    brierDelta,
    logLossDelta,
    eceDelta,
    maxAllowedTilt,
    confidenceCap,
    reason: passed
      ? "Chronological residual model beat the same-row market baseline out-of-fold."
      : reasons.join("; ")
  };
  const fullFit = fitResidualModel(sortedRows, schema.features, market, options);
  const firstRow = sortedRows[0];
  const lastRow = sortedRows.at(-1);
  const firstEvalRow = sortedRows[options.minTrainRows];
  const model: ResidualModelArtifact = {
    schemaVersion: 1,
    status: passed ? "passed" : "failed",
    market,
    group: schema.group,
    modelType: market === "winner" ? "winner_softmax_log_market_plus_residual" : "binary_logit_market_plus_residual",
    features: schema.features,
    coefficients: fullFit.coefficients,
    normalization: fullFit.normalization,
    regularization: {
      ridgeLambda: options.ridgeLambda,
      coefficientFloor: options.coefficientFloor,
      targetClip: options.targetClip
    },
    maxAllowedTilt,
    training: {
      sampleSize: rows.length,
      oofSampleSize: residualMetrics.sampleSize,
      minTrainRows: options.minTrainRows,
      firstTrainDate: firstRow ? isoDate(firstRow.date) : null,
      lastTrainDate: lastRow ? isoDate(lastRow.date) : null,
      firstEvaluationDate: firstEvalRow ? isoDate(firstEvalRow.date) : null,
      lastEvaluationDate: lastRow ? isoDate(lastRow.date) : null,
      leagueCoverage: countBy(sortedRows, (row) => row.league),
      seasonBands: countBy(sortedRows, (row) => row.seasonBand)
    },
    calibration: {
      brierDelta,
      logLossDelta,
      eceDelta,
      marketBrierScore: residualMetrics.sampleSize > 0 ? marketMetrics.brierScore : null,
      residualBrierScore: residualMetrics.sampleSize > 0 ? residualMetrics.brierScore : null,
      marketLogLoss: residualMetrics.sampleSize > 0 ? marketMetrics.logLoss : null,
      residualLogLoss: residualMetrics.sampleSize > 0 ? residualMetrics.logLoss : null,
      expectedCalibrationError: residualMetrics.sampleSize > 0 ? residualMetrics.expectedCalibrationError : null
    },
    ...(passed ? {} : { disabledReason: gate.reason })
  };

  return {
    market,
    group: schema.group,
    status: passed ? "passed" : "failed",
    gate,
    model,
    marketMetrics,
    residualMetrics,
    featureCoverage: residualFeatureCoverage(rows, schema.features)
  };
}

function fitResidualModel(
  rows: ResidualFeatureRow[],
  features: string[],
  market: PrimaryMarket,
  options: Pick<Required<NonNullable<Parameters<typeof trainChronologicalResidualModels>[2]>>, "ridgeLambda" | "coefficientFloor" | "targetClip">
) {
  const normalization = residualNormalization(rows, features);
  const outcomes = market === "winner" ? OUTCOMES : (["yes"] as const);
  const coefficients: Record<string, { intercept: number; weights: Record<string, number> }> = {};
  for (const outcome of outcomes) {
    const y = rows.map((row) => residualTarget(row, market, outcome, options.targetClip));
    const x = rows.map((row) => [1, ...features.map((feature) => normalizedFeatureValue(row.features[feature], normalization[feature]!))]);
    const beta = ridgeSolve(x, y, options.ridgeLambda);
    const weights = Object.fromEntries(
      features.map((feature, index) => {
        const value = Math.abs(beta[index + 1] ?? 0) < options.coefficientFloor ? 0 : round6(beta[index + 1] ?? 0);
        return [feature, value];
      })
    );
    const hasSignal = Object.values(weights).some((value) => Math.abs(value) > 0);
    coefficients[outcome] = {
      intercept: hasSignal ? round6(beta[0] ?? 0) : 0,
      weights
    };
  }
  return { coefficients, normalization };
}

function predictWinnerResidual(
  marketProbabilities: ProbabilityTriplet,
  features: Record<string, number | null | undefined>,
  fit: ReturnType<typeof fitResidualModel>,
  targetClip: number
): ProbabilityTriplet {
  const rawTilts = Object.fromEntries(
    OUTCOMES.map((outcome) => [
      outcome,
      linearResidualTilt(fit.coefficients[outcome]!, fit.normalization, features)
    ])
  ) as ProbabilityTriplet;
  const center = average(OUTCOMES.map((outcome) => rawTilts[outcome]));
  const scores = Object.fromEntries(
    OUTCOMES.map((outcome) => [
      outcome,
      Math.log(clamp(marketProbabilities[outcome], EPS, 1 - EPS)) + clamp(rawTilts[outcome] - center, -targetClip, targetClip)
    ])
  ) as ProbabilityTriplet;
  return softmaxTriplet(scores);
}

function predictBinaryResidual(
  marketProbability: number,
  features: Record<string, number | null | undefined>,
  fit: ReturnType<typeof fitResidualModel>,
  targetClip: number
) {
  const tilt = clamp(linearResidualTilt(fit.coefficients.yes!, fit.normalization, features), -targetClip, targetClip);
  return clamp(sigmoid(logit(clamp(marketProbability, EPS, 1 - EPS)) + tilt), EPS, 1 - EPS);
}

function residualTarget(
  row: ResidualFeatureRow,
  market: PrimaryMarket,
  outcome: Outcome | "yes",
  targetClip: number
) {
  if (market === "winner") {
    const probabilities = row.marketProbabilities ?? { home: 1 / 3, draw: 1 / 3, away: 1 / 3 };
    const actualProbability = row.actual === outcome ? 0.96 : 0.02;
    return clamp(Math.log(actualProbability) - Math.log(clamp(probabilities[outcome as Outcome], EPS, 1 - EPS)), -targetClip, targetClip);
  }
  const marketProbability = clamp(row.marketProbability ?? 0.5, EPS, 1 - EPS);
  const actualProbability = row.actual === 1 ? 0.98 : 0.02;
  return clamp(logit(actualProbability) - logit(marketProbability), -targetClip, targetClip);
}

function residualNormalization(rows: ResidualFeatureRow[], features: string[]) {
  return Object.fromEntries(
    features.map((feature) => {
      const values = rows.flatMap((row) => {
        const value = row.features[feature];
        return typeof value === "number" && Number.isFinite(value) ? [value] : [];
      });
      const mean = values.length > 0 ? average(values) : 0;
      const std = values.length > 1 ? Math.sqrt(variance(values)) : 1;
      return [
        feature,
        {
          mean: round6(mean),
          std: round6(std > 1e-6 ? std : 1),
          missingValue: round6(mean)
        }
      ];
    })
  );
}

function normalizedFeatureValue(value: number | null | undefined, stats: { mean: number; std: number; missingValue: number }) {
  const raw = typeof value === "number" && Number.isFinite(value) ? value : stats.missingValue;
  return (raw - stats.mean) / Math.max(stats.std, 1e-6);
}

function linearResidualTilt(
  coefficients: { intercept: number; weights: Record<string, number> },
  normalization: Record<string, { mean: number; std: number; missingValue: number }>,
  features: Record<string, number | null | undefined>
) {
  let total = coefficients.intercept;
  for (const [feature, weight] of Object.entries(coefficients.weights)) {
    total += weight * normalizedFeatureValue(features[feature], normalization[feature] ?? { mean: 0, std: 1, missingValue: 0 });
  }
  return total;
}

function ridgeSolve(x: number[][], y: number[], lambda: number) {
  const columns = x[0]?.length ?? 0;
  if (columns === 0 || x.length === 0) {
    return [];
  }
  const matrix = Array.from({ length: columns }, () => Array.from({ length: columns }, () => 0));
  const vector = Array.from({ length: columns }, () => 0);
  for (const [rowIndex, row] of x.entries()) {
    for (let column = 0; column < columns; column += 1) {
      vector[column] = (vector[column] ?? 0) + (row[column] ?? 0) * (y[rowIndex] ?? 0);
      const matrixRow = matrix[column]!;
      for (let inner = 0; inner < columns; inner += 1) {
        matrixRow[inner] = (matrixRow[inner] ?? 0) + (row[column] ?? 0) * (row[inner] ?? 0);
      }
    }
  }
  for (let index = 1; index < columns; index += 1) {
    const matrixRow = matrix[index]!;
    matrixRow[index] = (matrixRow[index] ?? 0) + lambda;
  }
  return gaussianElimination(matrix, vector);
}

function gaussianElimination(matrix: number[][], vector: number[]) {
  const size = vector.length;
  const augmented = matrix.map((row, index) => [...row, vector[index] ?? 0]);
  for (let pivot = 0; pivot < size; pivot += 1) {
    let maxRow = pivot;
    for (let row = pivot + 1; row < size; row += 1) {
      if (Math.abs(augmented[row]![pivot] ?? 0) > Math.abs(augmented[maxRow]![pivot] ?? 0)) {
        maxRow = row;
      }
    }
    [augmented[pivot], augmented[maxRow]] = [augmented[maxRow]!, augmented[pivot]!];
    const divisor = augmented[pivot]![pivot] ?? 0;
    if (Math.abs(divisor) < 1e-12) {
      continue;
    }
    for (let column = pivot; column <= size; column += 1) {
      augmented[pivot]![column] = (augmented[pivot]![column] ?? 0) / divisor;
    }
    for (let row = 0; row < size; row += 1) {
      if (row === pivot) {
        continue;
      }
      const factor = augmented[row]![pivot] ?? 0;
      for (let column = pivot; column <= size; column += 1) {
        augmented[row]![column] = (augmented[row]![column] ?? 0) - factor * (augmented[pivot]![column] ?? 0);
      }
    }
  }
  return augmented.map((row) => row[size] ?? 0);
}

function residualFeatureCoverage(rows: ResidualFeatureRow[], features: string[]) {
  const completeRows = rows.filter((row) => features.every((feature) => typeof row.features[feature] === "number" && Number.isFinite(row.features[feature]))).length;
  return {
    rows: rows.length,
    completeRows,
    completeShare: round4(completeRows / Math.max(rows.length, 1))
  };
}

function residualRowHasBaseline(row: ResidualFeatureRow) {
  if (row.market === "winner") {
    return !!row.marketProbabilities && isOutcome(row.actual);
  }
  return isProbability(row.marketProbability) && typeof row.actual === "number";
}

function compareResidualRows(left: ResidualFeatureRow, right: ResidualFeatureRow) {
  const dateDiff = new Date(left.date).getTime() - new Date(right.date).getTime();
  if (dateDiff !== 0) {
    return dateDiff;
  }
  return left.id.localeCompare(right.id) || left.market.localeCompare(right.market) || left.group.localeCompare(right.group);
}

function residualTiltFromSkill(market: PrimaryMarket, brierDelta: number | null) {
  const base = market === "winner" ? 0.35 : market === "btts" ? 0.35 : 0.5;
  const skill = Math.max(brierDelta ?? 0, 0);
  return Math.min(base, base * (0.30 + Math.min(skill * 20, 0.70)));
}

function residualConfidenceCapFromSkill(
  market: PrimaryMarket,
  sampleSize: number,
  brierDelta: number | null,
  eceDelta: number | null,
  sparse = false
) {
  const sampleSupport = clamp(sampleSize / 2000, 0, 1);
  const skillSupport = clamp((brierDelta ?? 0) * 22, 0, 1);
  const calibrationSupport = clamp(0.65 + Math.max(eceDelta ?? 0, 0) * 6, 0, 1);
  const cap = 0.2 + 0.18 * sampleSupport + 0.14 * skillSupport + 0.08 * calibrationSupport;
  return Math.min(cap, sparse ? 0.25 : market === "btts" ? 0.42 : 0.6);
}

function softmaxTriplet(scores: ProbabilityTriplet): ProbabilityTriplet {
  const maximum = Math.max(scores.home, scores.draw, scores.away);
  const values = {
    home: Math.exp(scores.home - maximum),
    draw: Math.exp(scores.draw - maximum),
    away: Math.exp(scores.away - maximum)
  };
  return normalizeTriplet(values);
}

function logit(probability: number) {
  const bounded = clamp(probability, EPS, 1 - EPS);
  return Math.log(bounded / (1 - bounded));
}

function sigmoid(value: number) {
  return 1 / (1 + Math.exp(-value));
}

function isOutcome(value: unknown): value is Outcome {
  return value === "home" || value === "draw" || value === "away";
}

function isoDate(value: Date | string) {
  return new Date(value).toISOString();
}

function round6(value: number) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function confidenceDistribution(values: number[]): MarketConfidenceDistribution {
  const bounded = values.filter((value) => Number.isFinite(value)).map((value) => clamp(value));
  if (bounded.length === 0) {
    return {
      sampleSize: 0,
      p25: null,
      median: null,
      p75: null,
      shareAtOrAbove50: null
    };
  }

  const sorted = [...bounded].sort((left, right) => left - right);
  return {
    sampleSize: sorted.length,
    p25: round4(quantile(sorted, 0.25)),
    median: round4(quantile(sorted, 0.5)),
    p75: round4(quantile(sorted, 0.75)),
    shareAtOrAbove50: round4(sorted.filter((value) => value >= 0.5).length / sorted.length)
  };
}

export function selectEngineReplayRows<T extends Pick<HistoricalBacktestRow, "id" | "date" | "league">>(
  rows: T[],
  options: { limit: number; mode?: EngineSampleMode; seed?: number }
): T[] {
  const limit = Math.max(0, Math.floor(options.limit));
  if (limit === 0 || rows.length === 0) {
    return [];
  }

  const mode = options.mode ?? "stratified-recent";
  const ordered = [...rows].sort(compareRowsByDate);
  if (mode === "chronological") {
    // Chronological replay must remain contiguous, but should train/evaluate on
    // the newest evidence available rather than anchoring forever to the first
    // rows in the historical archive.
    return ordered.slice(Math.max(0, ordered.length - limit));
  }
  if (mode === "recent") {
    return ordered.slice(Math.max(0, ordered.length - limit));
  }

  const groups = new Map<string, T[]>();
  for (const row of ordered) {
    const key = `${row.league}::${seasonBand(row.date)}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  const seed = options.seed ?? 20260518;
  const groupKeys = [...groups.keys()].sort((left, right) => {
    const leftDate = latestDateInGroup(groups.get(left) ?? []);
    const rightDate = latestDateInGroup(groups.get(right) ?? []);
    if (leftDate !== rightDate) {
      return rightDate - leftDate;
    }
    return seededHash(`${seed}:${left}`) - seededHash(`${seed}:${right}`);
  });
  for (const key of groupKeys) {
    groups.get(key)?.sort((left, right) => compareRowsByDate(right, left));
  }

  const selected: T[] = [];
  const selectedIds = new Set<string>();
  const offsets = new Map<string, number>();
  while (selected.length < limit) {
    let advanced = false;
    for (const key of groupKeys) {
      if (selected.length >= limit) {
        break;
      }
      const group = groups.get(key) ?? [];
      const offset = offsets.get(key) ?? 0;
      const row = group[offset];
      offsets.set(key, offset + 1);
      if (!row) {
        continue;
      }
      advanced = true;
      if (!selectedIds.has(row.id)) {
        selected.push(row);
        selectedIds.add(row.id);
      }
    }
    if (!advanced) {
      break;
    }
  }

  return selected.sort(compareRowsByDate);
}

export function buildEngineSampleManifest<T extends Pick<HistoricalBacktestRow, "id" | "date" | "league">>(
  selectedRows: T[],
  options: { mode: EngineSampleMode; seed: number; requestedRows: number; totalEligibleRows: number }
): EngineReplaySampleManifest {
  const ordered = [...selectedRows].sort(compareRowsByDate);
  return {
    mode: options.mode,
    seed: options.seed,
    requestedRows: options.requestedRows,
    selectedRows: ordered.length,
    totalEligibleRows: options.totalEligibleRows,
    dateRange: {
      start: ordered[0] ? new Date(ordered[0].date).toISOString() : null,
      end: ordered.at(-1) ? new Date(ordered.at(-1)!.date).toISOString() : null
    },
    leagueCoverage: countBy(ordered, (row) => row.league),
    seasonBands: countBy(ordered, (row) => seasonBand(row.date)),
    selected: ordered.map((row) => ({
      id: row.id,
      date: new Date(row.date).toISOString(),
      league: row.league,
      seasonBand: seasonBand(row.date)
    }))
  };
}

export function filterRowsBeforeCutoff<T extends { id?: string; date?: Date | string | null }>(
  rows: T[],
  cutoff: Date | string
) {
  const cutoffMs = new Date(cutoff).getTime();
  const kept: T[] = [];
  const removedIds: string[] = [];
  for (const row of rows) {
    const rowTime = row.date === null || row.date === undefined ? Number.NaN : new Date(row.date).getTime();
    if (Number.isFinite(rowTime) && rowTime < cutoffMs) {
      kept.push(row);
    } else {
      removedIds.push(row.id ?? "<unknown>");
    }
  }
  return {
    kept,
    removedCount: rows.length - kept.length,
    removedIds
  };
}

export function buildCalibrationArtifactPatch(input: {
  generatedAt?: string;
  currentArtifact: Record<string, unknown>;
  markets: Record<PrimaryMarket, MarketMetricSummary>;
  historicalSimilarityV1?: Partial<Record<PrimaryMarket, HistoricalSimilarityGateStatus>>;
  residualGates?: Partial<Record<PrimaryMarket, Record<string, ResidualGateStatus>>>;
  residualModels?: Partial<Record<PrimaryMarket, Record<string, ResidualModelArtifact>>>;
}) {
  const current = input.currentArtifact;
  const over25Reliability = binaryReliabilityCurveFromBins(input.markets.over25.eventProbabilityBins);
  const bttsReliability = binaryReliabilityCurveFromBins(input.markets.btts.eventProbabilityBins);
  return {
    version: `historical-${(input.generatedAt ?? new Date().toISOString()).slice(0, 10)}`,
    winnerTemperature: numeric(current.winnerTemperature, 0.94),
    winnerExpectedCalibrationError: stableCalibrationError(input.markets.winner, numeric(current.winnerExpectedCalibrationError, 0.065)),
    winnerReliabilityMix: numeric(current.winnerReliabilityMix, 0.18),
    over25Temperature: numeric(current.over25Temperature, 0.96),
    over25ExpectedCalibrationError: stableCalibrationError(input.markets.over25, numeric(current.over25ExpectedCalibrationError, 0.07)),
    over25ReliabilityMix: over25Reliability.ready
      ? compatibleBinaryReliabilityMix(current, "over25", 0.16)
      : 0,
    bttsTemperature: numeric(current.bttsTemperature, 0.98),
    bttsExpectedCalibrationError: stableCalibrationError(input.markets.btts, numeric(current.bttsExpectedCalibrationError, 0.075)),
    bttsReliabilityMix: bttsReliability.ready
      ? compatibleBinaryReliabilityMix(current, "btts", 0.12)
      : 0,
    winnerReliability: reliabilityCurveFromBins(input.markets.winner.bins, curve(current.winnerReliability, [[0, 0.08], [1, 0.96]])),
    over25Reliability: over25Reliability.curve,
    bttsReliability: bttsReliability.curve,
    reliabilityCurveMetadata: {
      schemaVersion: 2,
      winner: {
        basis: "top_class_confidence",
        bins: "confidence_correctness"
      },
      over25: {
        basis: "event_probability",
        bins: "event_probability_outcome"
      },
      btts: {
        basis: "event_probability",
        bins: "event_probability_outcome"
      }
    },
    marketSkill: {
      winner: {
        priorEffectiveSampleSize: 24,
        global: marketSkillFromSummary(input.markets.winner, 0.22, 0.025),
        bands: marketSkillBands(input.markets.winner, 0.22, 0.025)
      },
      over25: {
        priorEffectiveSampleSize: 20,
        global: marketSkillFromSummary(input.markets.over25, 0.22, 0.025),
        bands: marketSkillBands(input.markets.over25, 0.22, 0.025)
      },
      btts: {
        priorEffectiveSampleSize: 20,
        global: marketSkillFromSummary(input.markets.btts, 0.2, 0.02),
        bands: marketSkillBands(input.markets.btts, 0.2, 0.02)
      }
    },
    marketGates: {
      winner: marketGateFromSummary("winner", input.markets.winner, { requireMarketBaseline: true }),
      over25: marketGateFromSummary("over25", input.markets.over25, { requireMarketBaseline: true }),
      btts: marketGateFromSummary("btts", input.markets.btts, { requireMarketBaseline: true, copyMarketWhenFailed: false })
    },
    historicalSimilarityV1: input.historicalSimilarityV1 ?? {
      winner: missingHistoricalSimilarityGate("winner"),
      over25: missingHistoricalSimilarityGate("over25"),
      btts: missingHistoricalSimilarityGate("btts")
    },
    residualGates: input.residualGates ?? {},
    residualModels: input.residualModels ?? {}
  };
}

export function evaluateArtifactWriteGate(input: {
  currentArtifact: Record<string, unknown>;
  markets: Record<PrimaryMarket, MarketMetricSummary>;
  currentMetrics?: Partial<Record<PrimaryMarket, Partial<Pick<MarketMetricSummary, "brierScore" | "logLoss" | "expectedCalibrationError">>>>;
  minSamples?: number;
  eceTolerance?: number;
  requireMarketNonRegression?: PrimaryMarket[];
}) {
  const minSamples = input.minSamples ?? 30;
  const eceTolerance = input.eceTolerance ?? 0.01;
  const failures: string[] = [];
  const warnings: string[] = [];
  const currentEce: Record<PrimaryMarket, number> = {
    winner: numeric(input.currentArtifact.winnerExpectedCalibrationError, 0.065),
    over25: numeric(input.currentArtifact.over25ExpectedCalibrationError, 0.07),
    btts: numeric(input.currentArtifact.bttsExpectedCalibrationError, 0.075)
  };

  for (const market of ["winner", "over25", "btts"] as const) {
    const summary = input.markets[market];
    if (summary.sampleSize < minSamples) {
      failures.push(`${market}: sample size ${summary.sampleSize} below ${minSamples}`);
      continue;
    }
    if (summary.expectedCalibrationError > currentEce[market] + eceTolerance) {
      failures.push(
        `${market}: ECE ${summary.expectedCalibrationError} exceeds current artifact ${currentEce[market]} by more than ${eceTolerance}`
      );
    }
    const currentMetric = input.currentMetrics?.[market];
    if (typeof currentMetric?.brierScore === "number" && summary.brierScore > currentMetric.brierScore + EPS) {
      failures.push(`${market}: Brier score ${summary.brierScore} worsens current ${currentMetric.brierScore}`);
    }
    if (typeof currentMetric?.logLoss === "number" && summary.logLoss > currentMetric.logLoss + EPS) {
      failures.push(`${market}: log loss ${summary.logLoss} worsens current ${currentMetric.logLoss}`);
    }
    if (
      typeof currentMetric?.expectedCalibrationError === "number" &&
      summary.expectedCalibrationError > currentMetric.expectedCalibrationError + eceTolerance
    ) {
      failures.push(
        `${market}: ECE ${summary.expectedCalibrationError} worsens current metric ${currentMetric.expectedCalibrationError} by more than ${eceTolerance}`
      );
    }
    if (summary.brierSkillVsClimatology < -0.001) {
      failures.push(`${market}: Brier skill vs climatology is negative (${summary.brierSkillVsClimatology})`);
    }
    if (
      input.requireMarketNonRegression?.includes(market)
    ) {
      if (summary.brierSkillVsMarket === null) {
        failures.push(`${market}: same-row market baseline is missing`);
      } else if (summary.brierSkillVsMarket < -0.001) {
        failures.push(`${market}: model Brier skill trails market (${summary.brierSkillVsMarket})`);
      }
    } else if (summary.brierSkillVsMarket !== null && summary.brierSkillVsMarket < -0.001) {
      warnings.push(`${market}: model Brier skill trails market (${summary.brierSkillVsMarket})`);
    }
  }

  return {
    passed: failures.length === 0,
    failures,
    warnings
  } satisfies BacktestGateResult;
}

export function gateReviewRecommendation(input: {
  gate: BacktestGateResult;
  winnerConfidence: MarketConfidenceDistribution;
  clvSampleSize?: number;
}) {
  if (
    input.gate.passed &&
    (input.winnerConfidence.median ?? 0) >= 0.5 &&
    (input.clvSampleSize ?? 0) >= 30
  ) {
    return "Market-confidence betting gates are eligible for review; do not raise them without a separate betting-policy change.";
  }

  return "Keep betting gates unchanged; confidence or CLV evidence is not mature enough for a gate increase.";
}

export function compareRowsByDate(left: Pick<HistoricalBacktestRow, "date">, right: Pick<HistoricalBacktestRow, "date">) {
  return new Date(left.date).getTime() - new Date(right.date).getTime();
}

export type MulticlassSample = {
  probabilities: ProbabilityTriplet;
  actual: Outcome;
};

export type BinarySample = {
  probability: number;
  actual: 0 | 1;
  marketProbability?: number | null;
};

function skippedReason(row: HistoricalBacktestRow) {
  if (actualWinner(row) === null) {
    return "missing_result";
  }
  const triplet = marketTriplet(row);
  if (!triplet) {
    return "missing_1x2_fair_probabilities";
  }
  return null;
}

function marketTriplet(row: HistoricalBacktestRow): ProbabilityTriplet | null {
  if (
    !isProbability(row.fairHomeProbability) ||
    !isProbability(row.fairDrawProbability) ||
    !isProbability(row.fairAwayProbability)
  ) {
    return null;
  }
  return normalizeTriplet({
    home: row.fairHomeProbability,
    draw: row.fairDrawProbability,
    away: row.fairAwayProbability
  });
}

function chooseK(count: number) {
  if (count <= 0) {
    return 0;
  }
  return Math.max(12, Math.min(96, Math.round(Math.sqrt(count) * 2)));
}

function empiricalDistribution(peers: Array<{ actual: Outcome }>, fallback: ProbabilityTriplet): ProbabilityTriplet {
  if (peers.length === 0) {
    return fallback;
  }
  const counts = { home: 0, draw: 0, away: 0 };
  for (const peer of peers) {
    counts[peer.actual] += 1;
  }
  return normalizeTriplet(counts);
}

function weightedDistribution(
  peers: Array<{ actual: Outcome }>,
  weights: number[],
  fallback: ProbabilityTriplet
): ProbabilityTriplet {
  const counts = { home: 0, draw: 0, away: 0 };
  let total = 0;
  for (const [index, peer] of peers.entries()) {
    const weight = weights[index] ?? 0;
    counts[peer.actual] += weight;
    total += weight;
  }
  return total > 0 ? normalizeTriplet(counts) : fallback;
}

function binaryActual(row: HistoricalBacktestRow, target: "over25" | "btts"): 0 | 1 | null {
  if (row.homeGoals === null || row.awayGoals === null) {
    return null;
  }
  if (target === "over25") {
    return row.homeGoals + row.awayGoals >= 3 ? 1 : 0;
  }
  return row.homeGoals > 0 && row.awayGoals > 0 ? 1 : 0;
}

function targetMarketProbability(row: HistoricalBacktestRow, target: "over25" | "btts") {
  const probability = target === "over25" ? row.fairOver25Probability : row.fairBttsProbability;
  return isProbability(probability) ? probability : null;
}

function binaryEventRate(peers: Array<{ actual: 0 | 1 }>, fallback: number) {
  if (peers.length === 0) {
    return fallback;
  }
  return clamp(average(peers.map((peer) => peer.actual)));
}

function weightedBinaryProbability(
  peers: Array<{ actual: 0 | 1 }>,
  weights: number[],
  fallback: number
) {
  let weightedSum = 0;
  let total = 0;
  for (const [index, peer] of peers.entries()) {
    const weight = weights[index] ?? 0;
    weightedSum += peer.actual * weight;
    total += weight;
  }
  return total > 0 ? clamp(weightedSum / total) : fallback;
}

function binaryNeighborhoodStability(
  peers: Array<{ distance: number }>,
  weights: number[],
  empirical: number,
  kernel: number,
  bandwidth: number
) {
  if (peers.length === 0) {
    return 0;
  }
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const ess = totalWeight > 0
    ? totalWeight ** 2 / Math.max(weights.reduce((sum, value) => sum + value ** 2, 0), EPS)
    : 0;
  const meanDistance =
    totalWeight > 0
      ? peers.reduce((sum, peer, index) => sum + peer.distance * (weights[index] ?? 0), 0) / totalWeight
      : 1;
  const agreement = 1 - Math.abs(empirical - kernel);
  const support = clamp(Math.log1p(ess) / Math.log(49));
  const locality = clamp(1 - meanDistance / Math.max(bandwidth * 3, 0.001));
  return clamp(0.45 * agreement + 0.35 * support + 0.2 * locality);
}

function selectBandwidth(peers: Array<{ distance: number }>) {
  if (peers.length === 0) {
    return 0.12;
  }
  const distances = peers.map((peer) => peer.distance).sort((left, right) => left - right);
  return Math.max(0.025, quantile(distances, 0.25));
}

function gaussianKernel(distance: number, bandwidth: number) {
  const safeBandwidth = Math.max(bandwidth, 0.001);
  return Math.exp(-0.5 * (distance / safeBandwidth) ** 2);
}

function neighborhoodStability(
  peers: Array<{ distance: number }>,
  weights: number[],
  empirical: ProbabilityTriplet,
  kernel: ProbabilityTriplet,
  bandwidth: number
) {
  if (peers.length === 0) {
    return 0;
  }
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const ess = totalWeight > 0
    ? totalWeight ** 2 / Math.max(weights.reduce((sum, value) => sum + value ** 2, 0), EPS)
    : 0;
  const meanDistance =
    totalWeight > 0
      ? peers.reduce((sum, peer, index) => sum + peer.distance * (weights[index] ?? 0), 0) / totalWeight
      : 1;
  const agreement = 1 - 0.5 * OUTCOMES.reduce((sum, outcome) => sum + Math.abs(empirical[outcome] - kernel[outcome]), 0);
  const support = clamp(Math.log1p(ess) / Math.log(49));
  const locality = clamp(1 - meanDistance / Math.max(bandwidth * 3, 0.001));
  return clamp(0.45 * agreement + 0.35 * support + 0.2 * locality);
}

function mixTriplets(market: ProbabilityTriplet, kernel: ProbabilityTriplet, stability: number) {
  const historicalWeight = clamp(0.1 + 0.45 * stability, 0.1, 0.55);
  return normalizeTriplet({
    home: (1 - historicalWeight) * market.home + historicalWeight * kernel.home,
    draw: (1 - historicalWeight) * market.draw + historicalWeight * kernel.draw,
    away: (1 - historicalWeight) * market.away + historicalWeight * kernel.away
  });
}

function tripletDistance(left: ProbabilityTriplet, right: ProbabilityTriplet) {
  return Math.sqrt(
    (left.home - right.home) ** 2 +
    (left.draw - right.draw) ** 2 +
    (left.away - right.away) ** 2
  );
}

function normalizeTriplet(values: ProbabilityTriplet): ProbabilityTriplet {
  const total = OUTCOMES.reduce((sum, outcome) => sum + Math.max(values[outcome], 0), 0);
  if (total <= 0) {
    return { home: 1 / 3, draw: 1 / 3, away: 1 / 3 };
  }
  return {
    home: Math.max(values.home, 0) / total,
    draw: Math.max(values.draw, 0) / total,
    away: Math.max(values.away, 0) / total
  };
}

function multiclassBrier(probabilities: ProbabilityTriplet, actual: Outcome) {
  return OUTCOMES.reduce(
    (sum, outcome) => sum + (clamp(probabilities[outcome]) - (outcome === actual ? 1 : 0)) ** 2,
    0
  );
}

function multiclassLogLoss(probabilities: ProbabilityTriplet, actual: Outcome) {
  return -Math.log(clamp(probabilities[actual], EPS, 1 - EPS));
}

function binaryBrier(probability: number, actual: 0 | 1) {
  return (clamp(probability) - actual) ** 2;
}

function binaryLogLoss(probability: number, actual: 0 | 1) {
  const bounded = clamp(probability, EPS, 1 - EPS);
  return -(actual * Math.log(bounded) + (1 - actual) * Math.log(1 - bounded));
}

function outcomeClimatology(samples: MulticlassSample[]) {
  const counts = { home: 1, draw: 1, away: 1 };
  for (const sample of samples) {
    counts[sample.actual] += 1;
  }
  return normalizeTriplet(counts);
}

function multiclassCalibrationBins(samples: MulticlassSample[], bucketCount: number): CalibrationBin[] {
  const buckets = Array.from({ length: bucketCount }, () => [] as Array<[number, number]>);
  for (const sample of samples) {
    const entries = OUTCOMES.map((outcome) => [outcome, sample.probabilities[outcome]] as const);
    const [predicted, confidence] = entries.sort((left, right) => right[1] - left[1])[0]!;
    const index = Math.min(Math.floor(clamp(confidence) * bucketCount), bucketCount - 1);
    buckets[index]!.push([confidence, predicted === sample.actual ? 1 : 0]);
  }
  return summarizeBins(buckets);
}

function binaryCalibrationBins(samples: BinarySample[], bucketCount: number): CalibrationBin[] {
  const buckets = Array.from({ length: bucketCount }, () => [] as Array<[number, number]>);
  for (const sample of samples) {
    const probability = clamp(sample.probability);
    const confidence = Math.max(probability, 1 - probability);
    const predicted = probability >= 0.5 ? 1 : 0;
    const index = Math.min(Math.floor(confidence * bucketCount), bucketCount - 1);
    buckets[index]!.push([confidence, predicted === sample.actual ? 1 : 0]);
  }
  return summarizeBins(buckets);
}

function binaryEventProbabilityBins(samples: BinarySample[], bucketCount: number): CalibrationBin[] {
  const buckets = Array.from({ length: bucketCount }, () => [] as Array<[number, number]>);
  for (const sample of samples) {
    const probability = clamp(sample.probability);
    const index = Math.min(Math.floor(probability * bucketCount), bucketCount - 1);
    buckets[index]!.push([probability, sample.actual]);
  }
  return summarizeBins(buckets);
}

function summarizeBins(buckets: Array<Array<[number, number]>>): CalibrationBin[] {
  return buckets.flatMap((bucket, index) => {
    if (bucket.length === 0) {
      return [];
    }
    return [{
      lower: round4(index / buckets.length),
      upper: round4((index + 1) / buckets.length),
      count: bucket.length,
      averageConfidence: round4(average(bucket.map(([confidence]) => confidence))),
      accuracy: round4(average(bucket.map(([, actual]) => actual)))
    }];
  });
}

function expectedCalibrationError(bins: CalibrationBin[], sampleSize: number) {
  if (sampleSize <= 0) {
    return 0;
  }
  return bins.reduce(
    (sum, bin) => sum + Math.abs(bin.averageConfidence - bin.accuracy) * bin.count,
    0
  ) / sampleSize;
}

function emptyMetricSummary(): MarketMetricSummary {
  return {
    sampleSize: 0,
    brierScore: 0,
    logLoss: 0,
    expectedCalibrationError: 0,
    brierSkillVsClimatology: 0,
    brierSkillVsMarket: null,
    logLossSkillVsMarket: null,
    bins: [],
    eventProbabilityBins: []
  };
}

function reliabilityCurveFromBins(bins: CalibrationBin[], fallback: number[][]) {
  const sampleSize = bins.reduce((sum, bin) => sum + bin.count, 0);
  if (bins.length === 0 || sampleSize < 30) {
    return fallback;
  }
  const curve = bins.map((bin) => [bin.averageConfidence, bin.accuracy]);
  curve[0]![0] = 0;
  curve[curve.length - 1]![0] = 1;
  return enforceMonotonicCurve(curve);
}

function binaryReliabilityCurveFromBins(bins: CalibrationBin[]) {
  const sampleSize = bins.reduce((sum, bin) => sum + bin.count, 0);
  if (bins.length === 0 || sampleSize < 30) {
    return { curve: [[0, 0], [1, 1]], ready: false };
  }

  const curve = weightedIsotonicCurve(bins);
  if ((curve[0]?.[0] ?? 0) > 0) {
    curve.unshift([0, 0]);
  }
  if ((curve[curve.length - 1]?.[0] ?? 1) < 1) {
    curve.push([1, 1]);
  }
  return { curve, ready: true };
}

function weightedIsotonicCurve(bins: CalibrationBin[]) {
  const blocks: Array<{ weight: number; weightedX: number; weightedY: number }> = [];
  for (const bin of bins) {
    const weight = Math.max(1, bin.count);
    blocks.push({
      weight,
      weightedX: bin.averageConfidence * weight,
      weightedY: bin.accuracy * weight
    });

    while (blocks.length > 1) {
      const right = blocks[blocks.length - 1]!;
      const left = blocks[blocks.length - 2]!;
      if (left.weightedY / left.weight <= right.weightedY / right.weight) {
        break;
      }
      blocks.splice(blocks.length - 2, 2, {
        weight: left.weight + right.weight,
        weightedX: left.weightedX + right.weightedX,
        weightedY: left.weightedY + right.weightedY
      });
    }
  }

  return blocks.map((block) => [
    round4(block.weightedX / block.weight),
    round4(block.weightedY / block.weight)
  ]);
}

function compatibleBinaryReliabilityMix(
  artifact: Record<string, unknown>,
  market: "over25" | "btts",
  regeneratedDefault: number
) {
  const metadata = artifact.reliabilityCurveMetadata;
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) {
    return regeneratedDefault;
  }
  const record = metadata as Record<string, unknown>;
  const marketMetadata = record[market];
  const isCompatible = numeric(record.schemaVersion, 0) === 2
    && typeof marketMetadata === "object"
    && marketMetadata !== null
    && !Array.isArray(marketMetadata)
    && (marketMetadata as Record<string, unknown>).basis === "event_probability";
  return isCompatible
    ? numeric(artifact[`${market}ReliabilityMix`], regeneratedDefault)
    : regeneratedDefault;
}

function enforceMonotonicCurve(curve: number[][]) {
  const fixed: number[][] = [];
  for (const point of curve) {
    const previous = fixed[fixed.length - 1];
    fixed.push([
      round4(point[0] ?? 0),
      round4(Math.max(point[1] ?? 0, previous?.[1] ?? 0))
    ]);
  }
  return fixed;
}

function selectedEvaluationTargetIds(
  orderedRows: HistoricalBacktestRow[],
  minPriorMatches: number,
  options: {
    evaluationLimit?: number;
    evaluationSampleMode?: EngineSampleMode;
    evaluationSeed?: number;
  }
) {
  if (options.evaluationLimit === undefined) {
    return null;
  }
  const limit = Math.max(0, Math.floor(options.evaluationLimit));
  const candidates = orderedRows.slice(minPriorMatches);
  if (limit === 0 || candidates.length <= limit) {
    return null;
  }
  const selected = selectEngineReplayRows(candidates, {
    limit,
    mode: options.evaluationSampleMode ?? "stratified-recent",
    seed: options.evaluationSeed ?? 20260518
  });
  return new Set(selected.map((row) => row.id));
}

function marketSkillFromSummary(summary: MarketMetricSummary, _fallbackSkill: number, _fallbackEdge: number) {
  const measuredForecastSkill = summary.sampleSize >= 30
    ? clamp(summary.brierSkillVsClimatology, 0, 0.7)
    : 0;
  const measuredMarketEdge = summary.sampleSize >= 30
    ? summary.brierSkillVsMarket === null
      ? 0
      : clamp(summary.brierSkillVsMarket, 0, 0.4)
    : 0;
  return {
    forecastBrierSkill: round4(measuredForecastSkill),
    marketEdgeSkill: round4(measuredMarketEdge),
    sampleSize: summary.sampleSize,
    effectiveSampleSize: round4(Math.sqrt(Math.max(summary.sampleSize, 0)))
  };
}

function marketGateFromSummary(
  market: PrimaryMarket,
  summary: MarketMetricSummary,
  options: { requireMarketBaseline?: boolean; copyMarketWhenFailed?: boolean } = {}
) {
  const reasons: string[] = [];
  if (summary.sampleSize < 30) {
    reasons.push(`sample size ${summary.sampleSize} below 30`);
  }
  if (summary.expectedCalibrationError > 0.08) {
    reasons.push(`ECE ${round4(summary.expectedCalibrationError)} above 0.08`);
  }
  if (summary.brierSkillVsClimatology < -0.001) {
    reasons.push(`Brier skill vs climatology is negative (${round4(summary.brierSkillVsClimatology)})`);
  }
  if (options.requireMarketBaseline && summary.brierSkillVsMarket === null) {
    reasons.push("same-row market baseline is missing");
  }
  if (summary.brierSkillVsMarket !== null && summary.brierSkillVsMarket < -0.001) {
    reasons.push(`Brier skill trails same-row market (${round4(summary.brierSkillVsMarket)})`);
  }
  const passed = reasons.length === 0;
  return {
    status: passed ? "passed" : "failed",
    passed,
    copyMarketWhenFailed: options.copyMarketWhenFailed ?? market !== "btts",
    reason: passed
      ? "Chronological out-of-fold gate passed without market or climatology regression."
      : reasons.join("; "),
    sampleSize: summary.sampleSize,
    expectedCalibrationError: round4(summary.expectedCalibrationError),
    brierSkillVsClimatology: round4(summary.brierSkillVsClimatology),
    brierSkillVsMarket: summary.brierSkillVsMarket === null ? null : round4(summary.brierSkillVsMarket)
  };
}

export function buildHistoricalSimilarityGates(input: {
  winner: OddsHistoryBacktestReport;
  over25: BinaryHistoryBacktestReport;
  btts: BinaryHistoryBacktestReport;
  minSamples?: number;
  eceTolerance?: number;
}): Record<PrimaryMarket, HistoricalSimilarityGateStatus> {
  return {
    winner: historicalSimilarityGateFromSummary("winner", input.winner.hybrid_similarity_v1, input.winner.odds_only_current, input.minSamples, input.eceTolerance),
    over25: historicalSimilarityGateFromSummary("over25", input.over25.hybrid_similarity_v1, input.over25.odds_only_current, input.minSamples, input.eceTolerance),
    btts: historicalSimilarityGateFromSummary("btts", input.btts.hybrid_similarity_v1, input.btts.odds_only_current, input.minSamples, input.eceTolerance)
  };
}

function historicalSimilarityGateFromSummary(
  market: PrimaryMarket,
  hybrid: MarketMetricSummary,
  baseline: MarketMetricSummary,
  minSamples = 300,
  eceTolerance = 0.01
): HistoricalSimilarityGateStatus {
  const failures: string[] = [];
  if (hybrid.sampleSize < minSamples) {
    failures.push(`sample size ${hybrid.sampleSize} below ${minSamples}`);
  }
  if (hybrid.brierSkillVsMarket === null || hybrid.brierSkillVsMarket <= 0) {
    failures.push("hybrid Brier score does not beat the same-row market baseline");
  }
  if (hybrid.logLossSkillVsMarket === null || hybrid.logLossSkillVsMarket <= 0) {
    failures.push("hybrid log loss does not beat the same-row market baseline");
  }
  if (hybrid.expectedCalibrationError > baseline.expectedCalibrationError + eceTolerance) {
    failures.push(`hybrid ECE ${hybrid.expectedCalibrationError} regresses odds-only ECE ${baseline.expectedCalibrationError} by more than ${eceTolerance}`);
  }
  const brierDelta = round4(baseline.brierScore - hybrid.brierScore);
  const logLossDelta = round4(baseline.logLoss - hybrid.logLoss);
  const eceDelta = round4(hybrid.expectedCalibrationError - baseline.expectedCalibrationError);
  const passed = failures.length === 0;
  return {
    status: passed ? "passed" : "failed",
    passed,
    model: "hybrid_similarity_v1",
    sampleSize: hybrid.sampleSize,
    brierDelta,
    logLossDelta,
    eceDelta,
    reason: passed
      ? `${market}: hybrid similarity passed chronological Brier/log-loss market-skill gate.`
      : `${market}: ${failures.join("; ")}`,
    metrics: hybrid,
    baseline
  };
}

function missingHistoricalSimilarityGate(market: PrimaryMarket): HistoricalSimilarityGateStatus {
  const empty = emptyMetricSummary();
  return {
    status: "failed",
    passed: false,
    model: "hybrid_similarity_v1",
    sampleSize: 0,
    brierDelta: null,
    logLossDelta: null,
    eceDelta: null,
    reason: `${market}: missing historicalSimilarityV1 chronological gate metadata.`,
    metrics: empty,
    baseline: empty
  };
}

function marketSkillBands(summary: MarketMetricSummary, fallbackSkill: number, fallbackEdge: number) {
  if (summary.bins.length === 0) {
    return [];
  }
  const globalSkill = marketSkillFromSummary(summary, fallbackSkill, fallbackEdge);
  return summary.bins.map((bin) => ({
    lower: bin.lower,
    upper: bin.upper,
    forecastBrierSkill: globalSkill.forecastBrierSkill,
    marketEdgeSkill: globalSkill.marketEdgeSkill,
    sampleSize: bin.count,
    effectiveSampleSize: round4(Math.sqrt(bin.count))
  }));
}

function stableCalibrationError(summary: MarketMetricSummary, fallback: number) {
  return summary.sampleSize >= 30 ? summary.expectedCalibrationError : fallback;
}

function skillScore(modelScore: number, baselineScore: number) {
  if (baselineScore <= EPS) {
    return 0;
  }
  return clamp(1 - modelScore / baselineScore, -1, 1);
}

function average(values: number[]) {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function variance(values: number[]) {
  if (values.length <= 1) {
    return 0;
  }
  const mean = average(values);
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
}

function quantile(sortedValues: number[], q: number) {
  if (sortedValues.length === 0) {
    return 0;
  }
  const position = (sortedValues.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) {
    return sortedValues[lower] ?? 0;
  }
  const mix = position - lower;
  return (sortedValues[lower] ?? 0) * (1 - mix) + (sortedValues[upper] ?? 0) * mix;
}

function curve(value: unknown, fallback: number[][]) {
  if (!Array.isArray(value)) {
    return fallback;
  }
  const parsed = value.flatMap((point) => {
    if (!Array.isArray(point) || point.length < 2) {
      return [];
    }
    const x = Number(point[0]);
    const y = Number(point[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? [[x, y]] : [];
  });
  return parsed.length > 0 ? parsed : fallback;
}

function numeric(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function clamp(value: number, minimum = 0, maximum = 1) {
  return Math.min(Math.max(value, minimum), maximum);
}

function round4(value: number) {
  return Number(value.toFixed(4));
}

function seasonBand(date: Date | string) {
  const year = new Date(date).getUTCFullYear();
  if (!Number.isFinite(year)) {
    return "unknown";
  }
  const start = Math.floor(year / 5) * 5;
  return `${start}-${start + 4}`;
}

function latestDateInGroup<T extends Pick<HistoricalBacktestRow, "date">>(rows: T[]) {
  return rows.reduce((latest, row) => Math.max(latest, new Date(row.date).getTime()), 0);
}

function countBy<T>(rows: T[], key: (row: T) => string) {
  return rows.reduce<Record<string, number>>((counts, row) => {
    const value = key(row);
    counts[value] = (counts[value] ?? 0) + 1;
    return counts;
  }, {});
}

function seededHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

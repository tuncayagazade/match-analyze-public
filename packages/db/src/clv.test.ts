import { describe, expect, it } from "vitest";
import { buildClosingLineValueReport, samplesFromJob, type ClvAnalysisJobRecord } from "./clv.js";

describe("closing line value reporting", () => {
  it("accepts direct OpticOdds SGP quotes without inventing fair-close CLV", () => {
    const closing = { ...closingSnapshot("joint", "over25_btts_yes", null, 2.5, 0),
      source: "opticodds-sgp:betmgm", fairProbability: null };
    const job = buildJob({
      betRecommendation: playRecommendation("joint_over25_btts", "joint", "over25_btts_yes", null, 2.8, .43, .43),
      homeGoals: 2, awayGoals: 1, closingOdds: [closing,
        { ...closing, oddsValue: 9, capturedAt: new Date("2026-05-17T08:40:00Z") },
        { ...closing, oddsValue: 8, capturedAt: new Date("2026-05-17T09:05:00Z") }]
    });
    const sample = samplesFromJob(job)[0];
    expect(sample?.outcome).toBe("won");
    expect(sample?.clvBasis).toBe("raw_close");
    expect(sample?.closingFairProbability).toBeNull();
    expect(sample?.clvPercent).toBeCloseTo(.12);
  });
  it("evaluates play recommendations against stored closing odds snapshots", () => {
    const job = buildJob({
      betRecommendation: {
        id: "goals_total_over_2_5",
        status: "play",
        market: "goals_total",
        selection: "over",
        label: "Over 2.5 goals",
        lineValue: 2.5,
        averageOdds: 2.1,
        modelProbability: 0.58,
        marketFairProbability: 0.48,
        edge: 0.1,
        expectedValue: 0.218,
        confidence: 0.72,
        rationale: [],
        riskNotes: []
      },
      homeGoals: 2,
      awayGoals: 1,
      closingOdds: [
        closingSnapshot("totals", "over", 2.5, 1.9, 0.5263),
        closingSnapshot("totals", "under", 2.5, 1.95, 0.4737)
      ]
    });

    const samples = samplesFromJob(job);
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({
      market: "goals_total",
      selection: "over",
      lineValue: 2.5,
      entryOdds: 2.1,
      closingOdds: 1.9,
      clvHit: true,
      outcome: "won",
      returnOnStake: 1.1
    });
    expect(samples[0]?.clvPercent).toBeCloseTo(0.105263, 6);
    expect(samples[0]?.clvProbability).toBeCloseTo(0.05011, 5);
  });

  it("aggregates market and global before/after edge diagnostics", () => {
    const report = buildClosingLineValueReport(
      [
        buildJob({
          betRecommendation: playRecommendation("1x2_home", "1x2", "home", null, 2.2, 0.55, 0.47),
          homeGoals: 1,
          awayGoals: 0,
          closingOdds: [closingSnapshot("1x2", "home", null, 2.0, 0.5)]
        }),
        buildJob({
          betRecommendation: playRecommendation("btts_no", "btts", "no", null, 1.8, 0.6, 0.54),
          homeGoals: 2,
          awayGoals: 1,
          closingOdds: [closingSnapshot("btts", "no", null, 1.95, 0.49)]
        })
      ],
      new Date("2026-05-17T12:00:00.000Z")
    );

    expect(report.generatedAt).toBe("2026-05-17T12:00:00.000Z");
    expect(report.sampleSize).toBe(2);
    expect(report.global.sampleSize).toBe(2);
    expect(report.global.clvHitRate).toBe(0.5);
    expect(report.global.averageEntryEdge).toBeCloseTo(0.07, 6);
    expect(report.global.averageClosingEdge).toBeCloseTo(0.08, 6);
    expect(report.global.edgeRetentionRate).toBe(1);
    expect(report.markets.find((market) => market.market === "1x2")?.sampleSize).toBe(1);
    expect(report.markets.find((market) => market.market === "goals_total")?.sampleSize).toBe(0);
  });

  it("uses the fair-close basis when >=2 closing snapshots carry fairProbability", () => {
    const job = buildJob({
      betRecommendation: playRecommendation("1x2_home", "1x2", "home", null, 2.2, 0.55, 0.47),
      homeGoals: 1,
      awayGoals: 0,
      closingOdds: [
        closingSnapshot("1x2", "home", null, 2.0, 0.48),
        { ...closingSnapshot("1x2", "home", null, 2.1, 0.5), source: "the-odds-api:bet365" }
      ]
    });

    const samples = samplesFromJob(job);
    expect(samples).toHaveLength(1);
    // Fair basis: entryOdds * mean(fairProbability) - 1 = 2.2 * 0.49 - 1.
    expect(samples[0]?.clvBasis).toBe("fair_close");
    expect(samples[0]?.clvPercent).toBeCloseTo(2.2 * 0.49 - 1, 6);
    // Raw basis kept for continuity: 2.2 / 2.05 - 1.
    expect(samples[0]?.rawClvPercent).toBeCloseTo(2.2 / 2.05 - 1, 6);
  });

  it("falls back to the raw-close basis when closing snapshots lack fairProbability", () => {
    const bareSnapshot = { ...closingSnapshot("1x2", "home", null, 2.0, 0), fairProbability: null };
    const job = buildJob({
      betRecommendation: playRecommendation("1x2_home", "1x2", "home", null, 2.2, 0.55, 0.47),
      homeGoals: 1,
      awayGoals: 0,
      closingOdds: [bareSnapshot, { ...bareSnapshot, source: "the-odds-api:bet365" }]
    });

    const samples = samplesFromJob(job);
    expect(samples).toHaveLength(1);
    expect(samples[0]?.clvBasis).toBe("raw_close");
    expect(samples[0]?.clvPercent).toBeCloseTo(2.2 / 2.0 - 1, 6);
    expect(samples[0]?.closingFairProbability).toBeNull();
  });

  it("settles joint (same-match conjunction) recommendations as AND of legs", () => {
    const settle = (homeGoals: number, awayGoals: number) => {
      const job = buildJob({
        betRecommendation: playRecommendation(
          "joint_over25_btts",
          "joint",
          "over25_btts_yes",
          null,
          3.4,
          0.43,
          0.29
        ),
        homeGoals,
        awayGoals,
        closingOdds: [
          closingSnapshot("joint", "over25_btts_yes", null, 3.1, 0.4),
          { ...closingSnapshot("joint", "over25_btts_yes", null, 3.2, 0.41), source: "the-odds-api:bet365" }
        ]
      });
      return samplesFromJob(job)[0];
    };

    expect(settle(2, 1)?.outcome).toBe("won"); // 3 goals, both scored
    expect(settle(3, 0)?.outcome).toBe("lost"); // over but no BTTS
    expect(settle(1, 1)?.outcome).toBe("lost"); // BTTS but under 2.5
    expect(settle(2, 1)?.market).toBe("joint");
  });

  it("settles Asian handicap CLV samples with split-line return", () => {
    const job = buildJob({
      betRecommendation: playRecommendation("asian_handicap_home_-0_25", "asian_handicap", "home", -0.25, 2.4, 0.61, 0.48),
      homeGoals: 1,
      awayGoals: 1,
      closingOdds: [
        closingSnapshot("spreads", "home", -0.25, 2.1, 0.5),
        closingSnapshot("spreads", "away", 0.25, 1.8, 0.5)
      ]
    });

    const samples = samplesFromJob(job);

    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({
      market: "asian_handicap",
      selection: "home",
      lineValue: -0.25,
      outcome: "lost",
      returnOnStake: -0.5
    });
  });
});

function buildJob(input: {
  betRecommendation: Record<string, unknown>;
  homeGoals: number;
  awayGoals: number;
  closingOdds: ClvAnalysisJobRecord["match"]["oddsSnapshots"];
}): ClvAnalysisJobRecord {
  return {
    id: "job-1",
    matchId: "match-1",
    completedAt: new Date("2026-05-17T10:00:00.000Z"),
    result: baseAnalysisResult(input.betRecommendation),
    match: {
      stats: {
        homeGoals: input.homeGoals,
        awayGoals: input.awayGoals
      },
      oddsSnapshots: input.closingOdds
    }
  };
}

function playRecommendation(
  id: string,
  market: string,
  selection: string,
  lineValue: number | null,
  averageOdds: number,
  modelProbability: number,
  marketFairProbability: number
) {
  return {
    id,
    status: "play",
    market,
    selection,
    label: id,
    lineValue,
    averageOdds,
    modelProbability,
    marketFairProbability,
    edge: modelProbability - marketFairProbability,
    expectedValue: modelProbability * averageOdds - 1,
    confidence: 0.7,
    rationale: [],
    riskNotes: []
  };
}

function closingSnapshot(
  market: string,
  selection: string,
  lineValue: number | null,
  oddsValue: number,
  fairProbability: number
) {
  return {
    source: "the-odds-api:pinnacle",
    bookmaker: "Pinnacle",
    market,
    selection,
    phase: "closing",
    lineValue,
    oddsValue,
    impliedProbability: 1 / oddsValue,
    fairProbability,
    capturedAt: new Date("2026-05-17T08:55:00.000Z")
  };
}

function baseAnalysisResult(betRecommendation: Record<string, unknown>) {
  const teamProfile = {
    attackRating: 0.5,
    defenseRating: 0.5,
    tempoRating: 0.5,
    aggressionRating: 0.5,
    setPieceRating: 0.5
  };
  const teamIntelligence = (teamId: string, teamName: string) => ({
    teamId,
    teamName,
    absences: [],
    rotationRisk: 0.1,
    restDays: 7,
    motivation: 0,
    lineupConfidence: 0.8,
    tacticalNotes: [],
    teamProfile,
    availabilityPenalty: 0
  });

  return {
    jobId: "job-1",
    matchId: "match-1",
    summary: "Analysis complete.",
    confidenceScore: 0.7,
    winnerPrediction: { home: 0.5, draw: 0.25, away: 0.25 },
    markets: { over_2_5: 0.58 },
    match: {
      matchId: "match-1",
      kickoffAt: "2026-05-17T09:00:00.000Z",
      kickoffTimezone: "UTC",
      league: "Premier League",
      leagueId: "PL",
      country: "England",
      season: 2025,
      status: "FINISHED",
      venue: "Example Stadium",
      venueCity: "London",
      venueCountry: "England",
      referee: null,
      homeTeam: { id: "home", name: "Home" },
      awayTeam: { id: "away", name: "Away" },
      source: {
        provider: "football-data",
        externalMatchId: "100",
        lastSyncedAt: "2026-05-17T08:00:00.000Z",
        dataState: "fresh"
      },
      coverage: { baseData: "fresh", form: "fresh" },
      form: []
    },
    intelligence: {
      injuries: [],
      suspensions: [],
      lineups: [],
      formNotes: [],
      home: teamIntelligence("home", "Home"),
      away: teamIntelligence("away", "Away"),
      provider: "local",
      dataState: "fresh",
      collectedAt: "2026-05-17T08:00:00.000Z",
      warnings: []
    },
    odds: {
      snapshots: [],
      provider: "the-odds-api",
      dataState: "fresh",
      collectedAt: "2026-05-17T08:30:00.000Z",
      warnings: []
    },
    historical: { items: [] },
    prediction: {
      confidenceScore: 0.7,
      dataQualityScore: 0.8,
      winnerPrediction: { home: 0.5, draw: 0.25, away: 0.25 },
      markets: { over_2_5: 0.58 },
      modelVersion: "JJ-forecast v1.0 preview",
      calibrationVersion: "default-v1",
      confidenceComponents: {
        calibratedReliability: 0.72,
        sharpness: 0.65,
        dataQuality: 0.8,
        historicalCoverage: 0.5
      },
      featureSummary: {
        historicalMatchCount: 10,
        missingBlocks: [],
        derivedBlocks: [],
        agreementSignals: [],
        sourceState: "fresh",
        oddsBasis: "live",
        similarityBasis: "live_odds",
        homeFormScore: 0,
        awayFormScore: 0,
        homeAvailabilityPenalty: 0,
        awayAvailabilityPenalty: 0,
        homeRotationRisk: 0.1,
        awayRotationRisk: 0.1,
        restEdge: 0,
        motivationEdge: 0,
        historicalEdge: 0,
        oddsEdge: 0,
        avgHomeImpliedProbability: 0.5,
        avgDrawImpliedProbability: 0.25,
        avgAwayImpliedProbability: 0.25
      },
      expectedGoals: { home: 1.4, away: 1.1, total: 2.5 },
      marketConfidence: { winner: 0.7, goals: 0.7, btts: 0.6, corners: 0.5, cards: 0.5 },
      probabilityModel: {
        kind: "dixon_coles",
        homeLambda: 1.4,
        awayLambda: 1.1,
        rho: -0.06,
        matrixMass: 0.99,
        effectiveSampleSize: 50
      },
      historicalSummary: {
        sampleSize: 10,
        homeWinRate: 0.5,
        drawRate: 0.25,
        awayWinRate: 0.25,
        avgTotalGoals: 2.6,
        avgTotalCorners: 9,
        avgTotalCards: 4
      },
      breakdown: {
        homePower: 0.2,
        awayPower: 0.1,
        drawScore: 0.25,
        powerDiff: 0.1,
        contributions: []
      },
      scorelinePrediction: { homeGoals: 2, awayGoals: 1, probability: 0.12 },
      marketReport: { over25: 0.58, btts: 0.52, totalGoals: 2.5, totalCorners: 9, totalCards: 4 },
      rankedHistoricalMatches: []
    },
    explanation: {
      summary: "Analysis complete.",
      reasons: [],
      detailedAnalysis: null,
      betRecommendation,
      betRecommendations: [betRecommendation]
    },
    sourceCoverage: { baseData: "fresh", form: "fresh", intelligence: "fresh", odds: "fresh" },
    dataFreshness: {
      provider: "football-data",
      lastSyncedAt: "2026-05-17T08:00:00.000Z",
      formSyncedAt: "2026-05-17T08:00:00.000Z",
      intelligenceCollectedAt: "2026-05-17T08:00:00.000Z",
      oddsCollectedAt: "2026-05-17T08:30:00.000Z"
    },
    warnings: [],
    generatedAt: "2026-05-17T08:45:00.000Z"
  };
}

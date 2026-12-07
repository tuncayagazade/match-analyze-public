import { describe, expect, it } from "vitest";

import {
  buildEngineSampleManifest,
  buildCalibrationArtifactPatch,
  buildHistoricalSimilarityGates,
  buildPhaseResidualBacktestReport,
  buildResidualPromotionGate,
  confidenceDistribution,
  evaluateArtifactWriteGate,
  filterRowsBeforeCutoff,
  historicalHybridDistance,
  parseDotEnv,
  runBinaryHistoryBacktest,
  runOddsHistoryBacktest,
  selectEngineReplayRows,
  summarizeBinarySamples,
  summarizeHistoricalEligibility,
  trainChronologicalResidualModels,
  type HistoricalBacktestRow,
  type MarketMetricSummary,
  type ResidualFeatureRow
} from "./backtest-refresh.js";

describe("operational backtest refresh helpers", () => {
  it("parses dotenv files without relying on ambient shell state", () => {
    const values = parseDotEnv(`
      # comment
      DATABASE_URL="postgres://user:pass@localhost:5432/app"
      ML_SERVICE_URL='http://localhost:8001'
      MULTILINE=first\\nsecond
    `);

    expect(values).toEqual({
      DATABASE_URL: "postgres://user:pass@localhost:5432/app",
      ML_SERVICE_URL: "http://localhost:8001",
      MULTILINE: "first\nsecond"
    });
  });

  it("tracks skipped historical rows and only counts prior eligible rows before the target", () => {
    const rows = [
      row(1, { homeGoals: null, awayGoals: null }),
      row(2, { fairHomeProbability: null }),
      row(3),
      row(4),
      row(5)
    ];

    const summary = summarizeHistoricalEligibility(rows, { minPriorMatches: 2 });

    expect(summary.totalRows).toBe(5);
    expect(summary.eligibleRows).toBe(1);
    expect(summary.skippedReasons).toMatchObject({
      missing_result: 1,
      missing_1x2_fair_probabilities: 1,
      insufficient_prior_history: 2
    });
    expect(summary.rows[0]?.id).toBe("match-5");
    expect(summary.rows[0]?.priorEligibleCount).toBe(2);
  });

  it("runs chronological winner and binary reports with market, empirical, kernel, and blend layers", () => {
    const rows = Array.from({ length: 24 }, (_, index) => row(index + 1));

    const winner = runOddsHistoryBacktest(rows, { minPriorMatches: 8, calibrationBins: 5 });
    const over25 = runBinaryHistoryBacktest(rows, "over25", { minPriorMatches: 8, calibrationBins: 5 });
    const btts = runBinaryHistoryBacktest(rows, "btts", { minPriorMatches: 8, calibrationBins: 5 });

    expect(Object.keys(winner)).toEqual(["market", "empirical", "kernel", "blend", "odds_only_current", "hybrid_similarity_v1"]);
    expect(winner.market.sampleSize).toBe(16);
    expect(winner.blend.logLoss).toBeGreaterThanOrEqual(0);
    expect(winner.odds_only_current.sampleSize).toBe(16);
    expect(winner.hybrid_similarity_v1.sampleSize).toBe(16);
    expect(over25.market.sampleSize).toBe(16);
    expect(over25.blend.brierSkillVsMarket).not.toBeNull();
    expect(btts.market.sampleSize).toBe(0);
    expect(btts.blend.sampleSize).toBe(16);
  });

  it("can cap expensive history baseline evaluations with a deterministic sample", () => {
    const rows = Array.from({ length: 36 }, (_, index) => row(index + 1, {
      league: index % 2 === 0 ? "Premier League" : "La Liga"
    }));

    const winner = runOddsHistoryBacktest(rows, {
      minPriorMatches: 8,
      evaluationLimit: 6,
      evaluationSampleMode: "stratified-recent",
      evaluationSeed: 20260518
    });
    const over25 = runBinaryHistoryBacktest(rows, "over25", {
      minPriorMatches: 8,
      evaluationLimit: 6,
      evaluationSampleMode: "stratified-recent",
      evaluationSeed: 20260518
    });

    expect(winner.market.sampleSize).toBe(6);
    expect(winner.blend.sampleSize).toBe(6);
    expect(over25.blend.sampleSize).toBe(6);
  });

  it("summarizes market confidence without inflating low-confidence rows", () => {
    const distribution = confidenceDistribution([0.42, 0.49, 0.5, 0.7, 0.95]);

    expect(distribution).toEqual({
      sampleSize: 5,
      p25: 0.49,
      median: 0.5,
      p75: 0.7,
      shareAtOrAbove50: 0.6
    });
  });

  it("selects deterministic stratified-recent engine samples across leagues and date bands", () => {
    const rows = Array.from({ length: 24 }, (_, index) => row(index + 1, {
      league: index % 3 === 0 ? "Premier League" : index % 3 === 1 ? "Bundesliga" : "La Liga"
    }));

    const first = selectEngineReplayRows(rows, { limit: 9, mode: "stratified-recent", seed: 20260518 });
    const second = selectEngineReplayRows(rows, { limit: 9, mode: "stratified-recent", seed: 20260518 });
    const chronological = selectEngineReplayRows(rows, { limit: 3, mode: "chronological", seed: 1 });
    const recent = selectEngineReplayRows(rows, { limit: 3, mode: "recent", seed: 1 });
    const manifest = buildEngineSampleManifest(first, {
      mode: "stratified-recent",
      seed: 20260518,
      requestedRows: 9,
      totalEligibleRows: rows.length
    });

    expect(first.map((item) => item.id)).toEqual(second.map((item) => item.id));
    expect(new Set(first.map((item) => item.league)).size).toBeGreaterThan(1);
    expect(chronological.map((item) => item.id)).toEqual(["match-22", "match-23", "match-24"]);
    expect(recent.map((item) => item.id)).toEqual(["match-22", "match-23", "match-24"]);
    expect(manifest.selectedRows).toBe(9);
    expect(Object.keys(manifest.leagueCoverage).length).toBeGreaterThan(1);
    expect(Object.keys(manifest.seasonBands).length).toBeGreaterThan(0);
  });

  it("selects the most recent contiguous rows for chronological replay", () => {
    const rows = [row(3), row(1), row(6), row(2), row(5), row(4)];

    const selected = selectEngineReplayRows(rows, { limit: 3, mode: "chronological" });

    expect(selected.map((item) => item.id)).toEqual(["match-4", "match-5", "match-6"]);
  });

  it("filters future-dated rows after DB reads for strict replay cutoffs", () => {
    const filtered = filterRowsBeforeCutoff(
      [
        { id: "past", date: "2024-01-02T12:00:00.000Z" },
        { id: "same-time", date: "2024-01-03T12:00:00.000Z" },
        { id: "future", date: "2024-01-04T12:00:00.000Z" }
      ],
      "2024-01-03T12:00:00.000Z"
    );

    expect(filtered.kept.map((item) => item.id)).toEqual(["past"]);
    expect(filtered.removedCount).toBe(2);
    expect(filtered.removedIds).toEqual(["same-time", "future"]);
  });

  it("keeps hybrid historical similarity market anchored while treating missing context neutrally", () => {
    const target = row(20, {
      league: "Premier League",
      fairHomeProbability: 0.46,
      fairDrawProbability: 0.28,
      fairAwayProbability: 0.26,
      fairOver25Probability: 0.56,
      homeFormXgDiff: 0.4,
      awayFormXgDiff: 0.1,
      homeStrengthRating: 0.65,
      awayStrengthRating: 0.52
    });
    const oddsCloseContextMissing = row(2, {
      league: "Bundesliga",
      fairHomeProbability: 0.461,
      fairDrawProbability: 0.279,
      fairAwayProbability: 0.26,
      fairOver25Probability: null,
      homeFormXgDiff: null,
      awayFormXgDiff: null,
      homeStrengthRating: null,
      awayStrengthRating: null
    });
    const oddsFarContextClose = row(3, {
      league: "Premier League",
      fairHomeProbability: 0.64,
      fairDrawProbability: 0.2,
      fairAwayProbability: 0.16,
      fairOver25Probability: 0.56,
      homeFormXgDiff: 0.4,
      awayFormXgDiff: 0.1,
      homeStrengthRating: 0.65,
      awayStrengthRating: 0.52
    });

    const closeDistance = historicalHybridDistance(oddsCloseContextMissing, target)!;
    const farDistance = historicalHybridDistance(oddsFarContextClose, target)!;

    expect(closeDistance.distance).toBeLessThan(farDistance.distance);
    expect(closeDistance.distance).toBeGreaterThanOrEqual(closeDistance.oddsDistance);
  });

  it("builds historical-similarity gates from hybrid metrics without promoting market regressions", () => {
    const base = runOddsHistoryBacktest(Array.from({ length: 48 }, (_, index) => row(index + 1)), {
      minPriorMatches: 8,
      calibrationBins: 5
    });
    const gates = buildHistoricalSimilarityGates({
      winner: {
        ...base,
        hybrid_similarity_v1: summary({
          sampleSize: 40,
          brierSkillVsMarket: -0.01,
          logLossSkillVsMarket: 0.01
        })
      },
      over25: runBinaryHistoryBacktest(Array.from({ length: 48 }, (_, index) => row(index + 1)), "over25", {
        minPriorMatches: 8,
        calibrationBins: 5
      }),
      btts: runBinaryHistoryBacktest(Array.from({ length: 48 }, (_, index) => row(index + 1)), "btts", {
        minPriorMatches: 8,
        calibrationBins: 5
      }),
      minSamples: 30
    });

    expect(gates.winner.passed).toBe(false);
    expect(gates.winner.reason).toContain("Brier");
  });

  it("builds monotonic reliability curves and refuses artifact writes on metric regression", () => {
    const currentArtifact = {
      winnerExpectedCalibrationError: 0.05,
      over25ExpectedCalibrationError: 0.05,
      bttsExpectedCalibrationError: 0.05
    };
    const markets = {
      winner: summary({ brierScore: 0.42, logLoss: 0.75, expectedCalibrationError: 0.07 }),
      over25: summary({ brierScore: 0.2, logLoss: 0.52, expectedCalibrationError: 0.04 }),
      btts: summary({ brierScore: 0.21, logLoss: 0.53, expectedCalibrationError: 0.04 })
    };

    const patch = buildCalibrationArtifactPatch({ currentArtifact, markets });
    const winnerCurve = patch.winnerReliability;
    for (let index = 1; index < winnerCurve.length; index += 1) {
      expect(winnerCurve[index]?.[1]).toBeGreaterThanOrEqual(winnerCurve[index - 1]?.[1] ?? 0);
    }
    expect(patch.marketGates.winner).toMatchObject({
      status: "passed",
      passed: true,
      copyMarketWhenFailed: true
    });
    expect(patch.reliabilityCurveMetadata).toMatchObject({
      schemaVersion: 2,
      over25: { basis: "event_probability", bins: "event_probability_outcome" },
      btts: { basis: "event_probability", bins: "event_probability_outcome" }
    });
    expect(patch.over25Reliability[0]).toEqual([0, 0]);
    expect(patch.over25ReliabilityMix).toBe(0.16);

    const gate = evaluateArtifactWriteGate({
      currentArtifact,
      markets,
      currentMetrics: {
        winner: { brierScore: 0.41, logLoss: 0.74, expectedCalibrationError: 0.04 }
      },
      eceTolerance: 0.01
    });

    expect(gate.passed).toBe(false);
    expect(gate.failures).toEqual(
      expect.arrayContaining([
        expect.stringContaining("winner: ECE"),
        expect.stringContaining("winner: Brier score"),
        expect.stringContaining("winner: log loss")
      ])
    );
  });

  it("uses weighted isotonic pooling for noisy binary event reliability bins", () => {
    const over25 = summary({
      eventProbabilityBins: [
        { lower: 0, upper: 0.2, count: 10, averageConfidence: 0.1, accuracy: 0.8 },
        { lower: 0.2, upper: 0.4, count: 30, averageConfidence: 0.3, accuracy: 0.2 }
      ]
    });

    const patch = buildCalibrationArtifactPatch({
      currentArtifact: {},
      markets: { winner: summary(), over25, btts: summary() }
    });

    expect(patch.over25Reliability).toEqual([[0, 0], [0.25, 0.35], [1, 1]]);
  });

  it("blocks artifact writes when primary markets trail same-row market baselines", () => {
    const currentArtifact = {
      winnerExpectedCalibrationError: 0.05,
      over25ExpectedCalibrationError: 0.05,
      bttsExpectedCalibrationError: 0.05
    };
    const markets = {
      winner: summary({ brierSkillVsMarket: -0.01 }),
      over25: summary({ brierSkillVsMarket: -0.02 }),
      btts: summary({ brierSkillVsMarket: null })
    };

    const gate = evaluateArtifactWriteGate({
      currentArtifact,
      markets,
      requireMarketNonRegression: ["winner", "over25"]
    });

    expect(gate.passed).toBe(false);
    expect(gate.failures).toEqual(
      expect.arrayContaining([
        "winner: model Brier skill trails market (-0.01)",
        "over25: model Brier skill trails market (-0.02)"
      ])
    );
  });

  it("compares binary market skill on the same rows that have market probabilities", () => {
    const summary = summarizeBinarySamples([
      { probability: 0.6, actual: 1, marketProbability: 0.6 },
      { probability: 0.4, actual: 0, marketProbability: 0.4 },
      { probability: 0.95, actual: 0, marketProbability: null }
    ]);

    expect(summary.sampleSize).toBe(3);
    expect(summary.brierSkillVsMarket).toBe(0);
  });

  it("keeps binary confidence ECE bins separate from event-probability reliability bins", () => {
    const samples = Array.from({ length: 40 }, (_, index) => ({
      probability: 0.1,
      actual: (index < 4 ? 1 : 0) as 0 | 1,
      marketProbability: null
    }));

    const result = summarizeBinarySamples(samples, 10);

    expect(result.bins).toEqual([
      expect.objectContaining({ count: 40, averageConfidence: 0.9, accuracy: 0.9 })
    ]);
    expect(result.eventProbabilityBins).toEqual([
      expect.objectContaining({ count: 40, averageConfidence: 0.1, accuracy: 0.1 })
    ]);
  });

  it("marks missing market gate metadata conservatively and blocks required market comparisons", () => {
    const currentArtifact = {
      winnerExpectedCalibrationError: 0.05,
      over25ExpectedCalibrationError: 0.05,
      bttsExpectedCalibrationError: 0.05
    };
    const markets = {
      winner: summary({ brierSkillVsMarket: null }),
      over25: summary(),
      btts: summary({ brierSkillVsMarket: null })
    };

    const patch = buildCalibrationArtifactPatch({ currentArtifact, markets });
    expect(patch.marketGates.winner).toMatchObject({
      status: "failed",
      passed: false
    });
    expect(patch.marketGates.winner.reason).toContain("same-row market baseline is missing");
    expect(patch.marketGates.btts.copyMarketWhenFailed).toBe(false);

    const gate = evaluateArtifactWriteGate({
      currentArtifact,
      markets,
      requireMarketNonRegression: ["winner", "over25"]
    });

    expect(gate.passed).toBe(false);
    expect(gate.failures).toContain("winner: same-row market baseline is missing");
  });

  it("writes residual gate metadata into candidate calibration patches", () => {
    const currentArtifact = {
      winnerExpectedCalibrationError: 0.05,
      over25ExpectedCalibrationError: 0.05,
      bttsExpectedCalibrationError: 0.05
    };
    const markets = {
      winner: summary(),
      over25: summary(),
      btts: summary()
    };

    const patch = buildCalibrationArtifactPatch({
      currentArtifact,
      markets,
      residualGates: {
        winner: {
          xg_form: {
            status: "passed",
            passed: true,
            sampleSize: 600,
            brierDelta: 0.01,
            logLossDelta: 0.02,
            eceDelta: 0,
            maxAllowedTilt: 0.12,
            confidenceCap: 0.36,
            reason: "test"
          }
        }
      }
    });

    expect(patch.residualGates.winner?.xg_form).toMatchObject({
      passed: true,
      maxAllowedTilt: 0.12,
      confidenceCap: 0.36
    });
  });

  it("trains chronological residual models and writes matching residual model artifacts", () => {
    const rows = Array.from({ length: 44 }, (_value, index) => {
      const day = index + 1;
      const edge = day % 2 === 0 ? 1 : -1;
      return residualRow(day, {
        market: "over25",
        actual: edge > 0 ? 1 : 0,
        marketProbability: 0.52,
        features: { edge }
      });
    });

    const report = trainChronologicalResidualModels(
      rows,
      [{ group: "xg_form", features: ["edge"], maxAllowedTilt: { over25: 0.3 } }],
      { minTrainRows: 12, minSamples: 30, calibrationBins: 5, ridgeLambda: 2, coefficientFloor: 0.0001, eceTolerance: 1 }
    );
    const candidate = report.candidates.over25.xg_form!;

    expect(report.chronological).toBe(true);
    expect(candidate.gate.passed).toBe(true);
    expect(candidate.gate.maxAllowedTilt).toBeGreaterThan(0);
    expect(report.residualModels.over25?.xg_form).toMatchObject({
      modelType: "binary_logit_market_plus_residual",
      status: "passed",
      features: ["edge"]
    });
    expect(candidate.residualMetrics.brierScore).toBeLessThan(candidate.marketMetrics.brierScore);
  });

  it("promotes only supported residual model candidates after an explicit chronological request", () => {
    const rows = Array.from({ length: 44 }, (_value, index) => {
      const day = index + 1;
      const edge = day % 2 === 0 ? 1 : -1;
      return residualRow(day, {
        market: "over25",
        actual: edge > 0 ? 1 : 0,
        marketProbability: 0.52,
        features: { edge }
      });
    });
    const training = trainChronologicalResidualModels(
      rows,
      [{ group: "xg_form", features: ["edge"], maxAllowedTilt: { over25: 0.3 } }],
      { minTrainRows: 12, minSamples: 30, calibrationBins: 5, ridgeLambda: 2, coefficientFloor: 0.0001, eceTolerance: 1 }
    );
    training.candidates.over25.xg_form!.gate.eceDelta = 0;
    training.candidates.over25.xg_form!.model.schemaVersion = 2;

    const promotion = buildResidualPromotionGate({
      requested: true,
      engineReplayCompleted: true,
      engineSampleMode: "chronological",
      evaluatedRows: 44,
      minSamples: 30,
      leakageViolations: training.leakageViolations,
      candidates: training.candidates
    });

    expect(promotion.passed).toBe(true);
    expect(promotion.promotedCount).toBe(1);
    expect(promotion.promotedGates.over25?.xg_form).toMatchObject({ passed: true });
    expect(promotion.promotedModels.over25?.xg_form).toMatchObject({ status: "passed" });
    expect(promotion.promotedModels.winner).toEqual({});
  });

  it("refuses to promote legacy schema 1 residual candidates", () => {
    const rows = Array.from({ length: 44 }, (_value, index) => {
      const day = index + 1;
      const edge = day % 2 === 0 ? 1 : -1;
      return residualRow(day, {
        market: "over25",
        actual: edge > 0 ? 1 : 0,
        marketProbability: 0.52,
        features: { edge }
      });
    });
    const training = trainChronologicalResidualModels(
      rows,
      [{ group: "xg_form", features: ["edge"], maxAllowedTilt: { over25: 0.3 } }],
      { minTrainRows: 12, minSamples: 30, calibrationBins: 5, ridgeLambda: 2, coefficientFloor: 0.0001, eceTolerance: 1 }
    );
    training.candidates.over25.xg_form!.gate.eceDelta = 0;

    const promotion = buildResidualPromotionGate({
      requested: true,
      engineReplayCompleted: true,
      engineSampleMode: "chronological",
      evaluatedRows: 44,
      minSamples: 30,
      leakageViolations: training.leakageViolations,
      candidates: training.candidates
    });

    expect(promotion.passed).toBe(false);
    expect(promotion.promotedCount).toBe(0);
    expect(promotion.failures).toContain("over25/xg_form: unsupported residual model schema 1; expected 2");
  });

  it("keeps residual training report-only without explicit promotion or chronological evidence", () => {
    const rows = Array.from({ length: 36 }, (_value, index) =>
      residualRow(index + 1, {
        group: "similar_odds_history",
        market: "over25",
        actual: index % 2 === 0 ? 1 : 0,
        marketProbability: index % 2 === 0 ? 0.82 : 0.18,
        features: { weak: 0 }
      })
    );
    const training = trainChronologicalResidualModels(
      rows,
      [{ group: "similar_odds_history", features: ["weak"] }],
      { minTrainRows: 12, minSamples: 30, coefficientFloor: 0.01 }
    );

    const promotion = buildResidualPromotionGate({
      requested: false,
      engineReplayCompleted: true,
      engineSampleMode: "stratified-recent",
      evaluatedRows: 36,
      minSamples: 30,
      leakageViolations: training.leakageViolations,
      candidates: training.candidates
    });

    expect(promotion.passed).toBe(false);
    expect(promotion.promotedCount).toBe(0);
    expect(promotion.warnings).toContain("Residual model promotion was not requested; trained candidates remain report-only.");
    expect(promotion.failures).toEqual([]);
  });

  it("reports non-chronological residual feature rows without using random splits", () => {
    const rows = [
      residualRow(3, { features: { edge: 1 }, actual: 1 }),
      residualRow(1, { features: { edge: -1 }, actual: 0 }),
      residualRow(2, { features: { edge: 1 }, actual: 1 })
    ];

    const report = trainChronologicalResidualModels(
      rows,
      [{ group: "xg_form", features: ["edge"] }],
      { minTrainRows: 1, minSamples: 2 }
    );

    expect(report.chronological).toBe(false);
    expect(report.leakageViolations[0]?.id).toBe("residual-1");
  });

  it("shrinks weak residual features to zero and fails the market gate", () => {
    const rows = Array.from({ length: 36 }, (_value, index) =>
      residualRow(index + 1, {
        group: "similar_odds_history",
        market: "over25",
        actual: index % 2 === 0 ? 1 : 0,
        marketProbability: index % 2 === 0 ? 0.82 : 0.18,
        features: { weak: 0 }
      })
    );

    const report = trainChronologicalResidualModels(
      rows,
      [{ group: "similar_odds_history", features: ["weak"] }],
      { minTrainRows: 12, minSamples: 30, coefficientFloor: 0.01 }
    );
    const candidate = report.candidates.over25.similar_odds_history!;

    expect(candidate.gate.passed).toBe(false);
    expect(candidate.model.coefficients.yes!.weights.weak).toBe(0);
    expect(candidate.gate.reason).toContain("does not beat market");
  });

  it("keeps BTTS derived-only baselines capped even when residuals look useful", () => {
    const rows = Array.from({ length: 44 }, (_value, index) => {
      const edge = index % 2 === 0 ? 1 : -1;
      return residualRow(index + 1, {
        market: "btts",
        actual: edge > 0 ? 1 : 0,
        marketProbability: 0.5,
        derivedMarketBaseline: true,
        features: { edge }
      });
    });

    const report = trainChronologicalResidualModels(
      rows,
      [{ group: "xg_form", features: ["edge"] }],
      { minTrainRows: 12, minSamples: 30, ridgeLambda: 2, coefficientFloor: 0.0001 }
    );
    const candidate = report.candidates.btts.xg_form!;

    expect(candidate.gate.passed).toBe(false);
    expect(candidate.gate.confidenceCap).toBeLessThanOrEqual(0.2);
    expect(candidate.gate.reason).toContain("BTTS baseline is derived-only");
  });

  it("builds report-only Phase 1-3 residual summaries without promoting runtime gates", () => {
    const rows = Array.from({ length: 44 }, (_value, index) => {
      const edge = index % 2 === 0 ? 1 : -1;
      return residualRow(index + 1, {
        group: "phase1_competition_venue_referee_reversion",
        market: "over25",
        actual: edge > 0 ? 1 : 0,
        marketProbability: 0.52,
        features: { edge },
        coverage: { status: "dense", skippedSignals: [] }
      });
    });

    const report = buildPhaseResidualBacktestReport(
      rows,
      [{ group: "phase1_competition_venue_referee_reversion", features: ["edge"], maxAllowedTilt: { over25: 0.3 } }],
      { minTrainRows: 12, minSamples: 30, calibrationBins: 5, ridgeLambda: 2, coefficientFloor: 0.0001, eceTolerance: 1 }
    );
    const market = report.groups.phase1_competition_venue_referee_reversion!.markets.over25;

    expect(report.scope).toBe("phase1-3-residuals");
    expect(market.status).toBe("eligible_for_manual_review");
    expect(market.gate.passed).toBe(true);
    expect(market.gate.reason).toContain("Report-only pass");
    expect(market.recommendation).toContain("manual review");
  });

  it("keeps Phase 1-3 report groups capped when coverage is missing", () => {
    const rows = Array.from({ length: 36 }, (_value, index) =>
      residualRow(index + 1, {
        group: "low_impact_crowd_logistics",
        market: "over25",
        actual: index % 2 === 0 ? 1 : 0,
        marketProbability: 0.52,
        features: { crowd: 0 },
        coverage: { status: "missing", skippedSignals: ["crowd_attendance_missing"] }
      })
    );

    const report = buildPhaseResidualBacktestReport(
      rows,
      [{ group: "low_impact_crowd_logistics", features: ["crowd"] }],
      { minTrainRows: 12, minSamples: 30 }
    );
    const market = report.groups.low_impact_crowd_logistics!.markets.over25;

    expect(market.status).toBe("insufficient_coverage");
    expect(market.coverage.missingRows).toBe(36);
    expect(market.coverage.skippedSignals.crowd_attendance_missing).toBe(36);
  });
});

function row(day: number, overrides: Partial<HistoricalBacktestRow> = {}): HistoricalBacktestRow {
  const homeGoals = day % 5 === 0 ? 0 : day % 3 === 0 ? 2 : 1;
  const awayGoals = day % 4 === 0 ? 0 : day % 2 === 0 ? 2 : 1;
  const fairHomeProbability = 0.42 + (day % 4) * 0.02;
  const fairDrawProbability = 0.28;
  const fairAwayProbability = 1 - fairHomeProbability - fairDrawProbability;
  return {
    id: `match-${day}`,
    date: `2024-01-${String(day).padStart(2, "0")}T12:00:00.000Z`,
    league: day % 2 === 0 ? "Premier League" : "Bundesliga",
    homeTeam: `Home ${day}`,
    awayTeam: `Away ${day}`,
    homeGoals,
    awayGoals,
    homeOdds: 2.2,
    drawOdds: 3.4,
    awayOdds: 3.1,
    fairHomeProbability,
    fairDrawProbability,
    fairAwayProbability,
    fairOver25Probability: day % 2 === 0 ? 0.58 : 0.44,
    ...overrides
  };
}

function summary(overrides: Partial<MarketMetricSummary> = {}): MarketMetricSummary {
  return {
    sampleSize: 40,
    brierScore: 0.2,
    logLoss: 0.5,
    expectedCalibrationError: 0.04,
    brierSkillVsClimatology: 0.1,
    brierSkillVsMarket: 0.02,
    logLossSkillVsMarket: 0.02,
    bins: [
      { lower: 0, upper: 0.4, count: 10, averageConfidence: 0.35, accuracy: 0.2 },
      { lower: 0.4, upper: 0.7, count: 20, averageConfidence: 0.55, accuracy: 0.52 },
      { lower: 0.7, upper: 1, count: 10, averageConfidence: 0.8, accuracy: 0.76 }
    ],
    eventProbabilityBins: [
      { lower: 0, upper: 0.4, count: 10, averageConfidence: 0.15, accuracy: 0.1 },
      { lower: 0.4, upper: 0.7, count: 20, averageConfidence: 0.55, accuracy: 0.52 },
      { lower: 0.7, upper: 1, count: 10, averageConfidence: 0.85, accuracy: 0.8 }
    ],
    ...overrides
  };
}

function residualRow(day: number, overrides: Partial<ResidualFeatureRow> = {}): ResidualFeatureRow {
  const date = new Date(Date.UTC(2024, 0, day, 12, 0, 0)).toISOString();
  return {
    id: `residual-${day}`,
    date,
    league: day % 2 === 0 ? "Premier League" : "Bundesliga",
    seasonBand: "2024",
    market: "over25",
    group: "xg_form",
    actual: day % 2 === 0 ? 1 : 0,
    marketProbability: 0.5,
    features: { edge: day % 2 === 0 ? 1 : -1 },
    ...overrides
  };
}

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  InternalPredictResponseSchema,
  type H2HContext,
  type InternalPredictResponse,
  type RefereeProfile,
  type TeamEventHistory,
  type TeamEventMatch
} from "@match-analyze/contracts";

import {
  actualWinner,
  buildResidualPromotionGate,
  buildPhaseResidualBacktestReport,
  buildEngineSampleManifest,
  buildCalibrationArtifactPatch,
  buildHistoricalSimilarityGates,
  confidenceDistribution,
  evaluateArtifactWriteGate,
  filterRowsBeforeCutoff,
  gateReviewRecommendation,
  parseDotEnv,
  runBinaryHistoryBacktest,
  runOddsHistoryBacktest,
  selectEngineReplayRows,
  summarizeBinarySamples,
  summarizeHistoricalEligibility,
  summarizeMulticlassSamples,
  trainChronologicalResidualModels,
  type BinarySample,
  type EngineReplaySampleManifest,
  type EngineSampleMode,
  type HistoricalBacktestRow,
  type MarketMetricSummary,
  type MulticlassSample,
  type PrimaryMarket,
  type ResidualFeatureRow,
  type ResidualFeatureSchema,
  type ResidualGateStatus,
  type ResidualModelArtifact
} from "../../packages/db/src/backtest-refresh.js";

type Args = {
  source: "imported";
  writeArtifacts: boolean;
  promoteResidualModels: boolean;
  reportScope: "standard" | "phase1-3-residuals";
  minPriorMatches: number;
  maxTrainMatches: number;
  calibrationBins: number;
  historyEvaluationLimit: number;
  engineLimit: number;
  engineSample: EngineSampleMode;
  engineConcurrency: number;
  engineSeed: number;
  historicalCandidateLimit: number;
  minArtifactSamples: number;
  minEngineArtifactSamples: number;
  minSecondarySamples: number;
  holdoutFraction: number;
  mlServiceUrl: string;
  databaseUrl: string | null;
  envPath: string;
  outPath: string | null;
};

type HistoricalDbRow = HistoricalBacktestRow & {
  date: Date | string;
  fairUnder25Probability: number | null;
  directFairBttsProbability: number | null;
  derivedFairBttsProbability: number | null;
  totalCorners: number | null;
  totalCards: number | null;
};

type DbModule = typeof import("@match-analyze/db");
type PersistedMatch = NonNullable<Awaited<ReturnType<InstanceType<DbModule["MatchRepository"]>["findById"]>>>;

type LeakageAudit = {
  strictCutoff: boolean;
  futureHistoricalCandidatesRemoved: number;
  futureTeamHistoryRowsRemoved: number;
  futureOddsSnapshotsRemoved: number;
  futureH2HRowsRemoved: number;
  futureRefereeRowsRemoved: number;
  importedPhaseOddsAccepted: number;
  notes: string[];
};

type ResidualCoverageObservation = {
  marketOnly: boolean;
  xgForm: "dense" | "sparse" | "missing";
  similarOddsHistory: "dense" | "sparse" | "missing";
  teamMarketResiduals: "dense" | "sparse" | "missing";
  scheduleVenueReferee: "dense" | "sparse" | "missing";
  injuryLineup: "dense" | "sparse" | "missing";
  oddsMovementSharpness: "dense" | "sparse" | "missing";
  liveBackedGroups: string[];
  derivedGroups: string[];
  missingGroups: string[];
};

const rootDir = resolve(process.cwd());
const calibrationArtifactPath = resolve(rootDir, "apps/ml-service/ml_app/artifacts/calibration/default.json");
const acceptedCalibrationMetricsPath = resolve(rootDir, "apps/ml-service/ml_app/artifacts/calibration/accepted-metrics.json");
const secondaryBaselinesPath = resolve(rootDir, "apps/ml-service/ml_app/artifacts/secondary-baselines/default.json");
const latestBacktestPath = resolve(rootDir, "apps/ml-service/ml_app/artifacts/backtests/latest.json");

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.reportScope === "phase1-3-residuals" && args.writeArtifacts) {
    throw new OperationalError("--report-scope phase1-3-residuals is report-only and cannot be combined with --write-artifacts.");
  }
  if (args.reportScope === "phase1-3-residuals" && args.promoteResidualModels) {
    throw new OperationalError("--report-scope phase1-3-residuals is report-only and cannot be combined with --promote-residual-models.");
  }
  if (args.promoteResidualModels && !args.writeArtifacts) {
    throw new OperationalError("--promote-residual-models requires --write-artifacts.");
  }
  if (args.reportScope === "phase1-3-residuals" && args.engineSample !== "chronological") {
    throw new OperationalError("--report-scope phase1-3-residuals requires --engine-sample chronological.");
  }
  const env = await loadEnvFile(resolve(rootDir, args.envPath));
  if (!args.mlServiceUrl) {
    args.mlServiceUrl = process.env.ML_SERVICE_URL ?? "http://127.0.0.1:8001";
  }
  const dbTarget = describeDatabaseTarget(process.env.DATABASE_URL);

  if (!process.env.DATABASE_URL) {
    throw new OperationalError(
      `DATABASE_URL is not set. Loaded ${env.loaded ? env.path : "no .env file"}; run from the repo root or pass --env <path>.`
    );
  }

  const db = await import("@match-analyze/db") as DbModule;
  const generatedAt = new Date().toISOString();

  let rows: HistoricalDbRow[];
  try {
    rows = await loadHistoricalRows(db.prisma);
  } catch (error) {
    const hint = dbTarget.includes("//postgres:")
      ? " This DATABASE_URL uses the Docker Compose service hostname; from the host shell, run inside Compose or override DATABASE_URL with the exposed host/port."
      : "";
    throw new OperationalError(
      `Could not load imported historical rows from ${dbTarget}.${hint} ${formatError(error)}`
    );
  }

  const eligibility = summarizeHistoricalEligibility(rows, { minPriorMatches: args.minPriorMatches });
  const eligibleRows = eligibility.rows as Array<HistoricalDbRow & { priorEligibleCount: number }>;
  const winnerHistory = runOddsHistoryBacktest(rows, {
    minPriorMatches: args.minPriorMatches,
    maxTrainMatches: args.maxTrainMatches,
    calibrationBins: args.calibrationBins,
    evaluationLimit: args.historyEvaluationLimit,
    evaluationSampleMode: args.engineSample,
    evaluationSeed: args.engineSeed
  });
  const over25History = runBinaryHistoryBacktest(rows, "over25", {
    minPriorMatches: args.minPriorMatches,
    maxTrainMatches: args.maxTrainMatches,
    calibrationBins: args.calibrationBins,
    evaluationLimit: args.historyEvaluationLimit,
    evaluationSampleMode: args.engineSample,
    evaluationSeed: args.engineSeed
  });
  const bttsHistory = runBinaryHistoryBacktest(rows, "btts", {
    minPriorMatches: args.minPriorMatches,
    maxTrainMatches: args.maxTrainMatches,
    calibrationBins: args.calibrationBins,
    evaluationLimit: args.historyEvaluationLimit,
    evaluationSampleMode: args.engineSample,
    evaluationSeed: args.engineSeed
  });
  const historicalSimilarityV1 = buildHistoricalSimilarityGates({
    winner: winnerHistory,
    over25: over25History,
    btts: bttsHistory,
    minSamples: args.minArtifactSamples
  });

  const engineReplay = await runCurrentEngineReplay(db, eligibleRows, args);
  const currentArtifact = await readJsonRecord(calibrationArtifactPath, "calibration artifact");
  const priorMetrics = await readAcceptedCalibrationMetrics();
  const candidateMarkets = resolveCandidateMarkets(engineReplay, {
    winner: winnerHistory.blend,
    over25: over25History.blend,
    btts: bttsHistory.blend
  });
  const residualModelTraining = buildResidualModelTrainingReport(engineReplay, args);
  const residualFeatureAudit = buildResidualFeatureAudit({
    rows,
    engineReplay,
    minSamples: engineReplay.status === "completed" ? args.minEngineArtifactSamples : args.minArtifactSamples,
    residualModelTraining
  });
  const residualPromotionGate = buildResidualPromotionGate({
    requested: args.promoteResidualModels,
    engineReplayCompleted: engineReplay.status === "completed",
    engineSampleMode: args.engineSample,
    // Residual training draws only on fit-era replays, so its sample gate must count
    // those rows, not the holdout rows reserved for scoring.
    evaluatedRows: engineReplay.fitEvaluatedRows ?? engineReplay.evaluatedRows ?? 0,
    minSamples: args.minEngineArtifactSamples,
    leakageViolations: residualModelTraining.leakageViolations,
    candidates: residualModelTraining.candidates
  });
  const phaseResidualBacktestReport = args.reportScope === "phase1-3-residuals"
    ? buildPhaseResidualReport(engineReplay, args)
    : null;
  const candidateArtifactPatch = buildCalibrationArtifactPatch({
    currentArtifact,
    generatedAt,
    markets: candidateMarkets,
    historicalSimilarityV1,
    residualGates: residualPromotionGate.passed
      ? residualPromotionGate.promotedGates
      : residualGatesFromArtifact(currentArtifact.residualGates),
    residualModels: residualPromotionGate.passed
      ? residualPromotionGate.promotedModels
      : residualModelsFromArtifact(currentArtifact.residualModels)
  });
  const gate = evaluateArtifactWriteGate({
    currentArtifact,
    markets: candidateMarkets,
    ...(priorMetrics ? { currentMetrics: priorMetrics } : {}),
    minSamples: engineReplay.status === "completed" ? args.minEngineArtifactSamples : args.minArtifactSamples,
    requireMarketNonRegression: ["winner", "over25"]
  });
  const gateReview = gateReviewRecommendation({
    gate,
    winnerConfidence: engineReplay.marketConfidence.winner,
    clvSampleSize: 0
  });
  // Secondary baselines are model inputs; fitting them on holdout-era rows would make
  // the holdout evaluation in-sample for corners/cards.
  const secondaryBaselineRows = engineReplay.holdout?.active && engineReplay.holdout.cutoff
    ? rows.filter((row) => new Date(row.date).getTime() < new Date(engineReplay.holdout.cutoff!).getTime())
    : rows;
  const secondaryCandidate = buildSecondaryBaselineCandidate(secondaryBaselineRows, args.minSecondarySamples);

  const report = {
    schemaVersion: 1,
    generatedAt,
    source: args.source,
    env: {
      loaded: env.loaded,
      path: env.loaded ? env.path : null,
      databaseTarget: dbTarget,
      mlServiceUrl: args.mlServiceUrl
    },
    options: {
      databaseUrlOverride: args.databaseUrl !== null,
      minPriorMatches: args.minPriorMatches,
      reportScope: args.reportScope,
      maxTrainMatches: args.maxTrainMatches,
      calibrationBins: args.calibrationBins,
      historyEvaluationLimit: args.historyEvaluationLimit,
      engineLimit: args.engineLimit,
      engineSample: args.engineSample,
      engineConcurrency: args.engineConcurrency,
      engineSeed: args.engineSeed,
      historicalCandidateLimit: args.historicalCandidateLimit,
      minArtifactSamples: args.minArtifactSamples,
      minEngineArtifactSamples: args.minEngineArtifactSamples,
      minSecondarySamples: args.minSecondarySamples,
      holdoutFraction: args.holdoutFraction,
      promoteResidualModels: args.promoteResidualModels
    },
    holdout: engineReplay.holdout,
    dataset: buildDatasetSummary(rows, eligibleRows, eligibility.skippedReasons),
    oddsHistory: {
      winner: winnerHistory,
      over25: over25History,
      btts: bttsHistory,
      historicalSimilarityV1,
      cornersCards: secondaryCandidate.reportOnly
    },
    currentEngineReplay: engineReplay,
    legacy_vs_current: buildLegacyVsCurrentReport(engineReplay, residualModelTraining),
    ablationReport: engineReplay.ablationReport,
    residualTrainingDataset: buildResidualTrainingDatasetSummary(engineReplay, residualModelTraining),
    residualModelTraining,
    residualFeatureAudit,
    residualPromotionGate,
    phaseResidualBacktestReport,
    leakageAudit: engineReplay.leakageAudit,
    marketBenchmarkDeltas: buildMarketBenchmarkDeltas(candidateMarkets),
    confidenceEligibility: buildConfidenceEligibility(engineReplay, gate, args),
    marketConfidence: engineReplay.marketConfidence,
    candidateArtifactComparison: {
      currentArtifact: {
        version: stringValue(currentArtifact.version, "unknown"),
        expectedCalibrationError: {
          winner: numberValue(currentArtifact.winnerExpectedCalibrationError),
          over25: numberValue(currentArtifact.over25ExpectedCalibrationError),
          btts: numberValue(currentArtifact.bttsExpectedCalibrationError)
        }
      },
      priorTrackedMetrics: priorMetrics ?? null,
      candidateMetricsSource: engineReplay.status === "completed" ? "current-engine-replay" : "odds-history-blend",
      candidateMetrics: candidateMarkets,
      gate,
      recommendation: gateReview
    },
    calibrationArtifactCandidate: candidateArtifactPatch,
    secondaryBaselineCandidate: secondaryCandidate,
    artifactWrites: {
      requested: args.writeArtifacts,
      backtestReport: "not_requested",
      calibration: "not_requested",
      residualModels: args.promoteResidualModels ? "pending_gate" : "not_requested",
      secondaryBaselines: "not_requested"
    }
  };

  if (args.writeArtifacts) {
    await writeRefreshArtifacts(report, currentArtifact, candidateArtifactPatch, secondaryCandidate, engineReplay.status === "completed");
  } else {
    const artifactWrites = report.artifactWrites as Record<string, string | boolean>;
    if (args.reportScope === "phase1-3-residuals" && args.outPath) {
      artifactWrites.backtestReport = "written_with_out_path";
    } else {
      artifactWrites.backtestReport = args.outPath ? "written_with_out_path" : "written";
      await mkdir(dirname(latestBacktestPath), { recursive: true });
      await writeFile(latestBacktestPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }
  }

  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (args.outPath) {
    const outputPath = resolve(rootDir, args.outPath);
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, json, "utf8");
  } else {
    process.stdout.write(json);
  }

  await db.prisma.$disconnect();
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    source: "imported",
    writeArtifacts: false,
    promoteResidualModels: false,
    reportScope: "standard",
    minPriorMatches: 500,
    maxTrainMatches: 4000,
    calibrationBins: 10,
    historyEvaluationLimit: 5000,
    engineLimit: 300,
    engineSample: "stratified-recent",
    engineConcurrency: 1,
    engineSeed: 20260518,
    historicalCandidateLimit: 5000,
    minArtifactSamples: 30,
    minEngineArtifactSamples: 500,
    minSecondarySamples: 120,
    holdoutFraction: 0.15,
    mlServiceUrl: "",
    databaseUrl: null,
    envPath: ".env",
    outPath: null
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token) {
      continue;
    }
    if (token === "--write-artifacts") {
      args.writeArtifacts = true;
      continue;
    }
    if (token === "--promote-residual-models") {
      args.promoteResidualModels = true;
      continue;
    }
    if (token === "--report-scope") {
      const scope = requiredValue(argv, ++index, "--report-scope");
      if (scope !== "standard" && scope !== "phase1-3-residuals") {
        throw new OperationalError("--report-scope must be standard or phase1-3-residuals.");
      }
      args.reportScope = scope;
      continue;
    }
    if (token === "--source") {
      const source = argv[++index];
      if (source !== "imported") {
        throw new OperationalError(`Unsupported --source ${source ?? "<missing>"}. Use --source imported for this refresh flow.`);
      }
      args.source = source;
      continue;
    }
    if (token === "--out") {
      args.outPath = requiredValue(argv, ++index, "--out");
      continue;
    }
    if (token === "--env") {
      args.envPath = requiredValue(argv, ++index, "--env");
      continue;
    }
    if (token === "--ml-service-url") {
      args.mlServiceUrl = requiredValue(argv, ++index, "--ml-service-url");
      continue;
    }
    if (token === "--database-url") {
      args.databaseUrl = requiredValue(argv, ++index, "--database-url");
      process.env.DATABASE_URL = args.databaseUrl;
      continue;
    }
    if (token === "--min-prior") {
      args.minPriorMatches = positiveInteger(requiredValue(argv, ++index, "--min-prior"), "--min-prior");
      continue;
    }
    if (token === "--max-train") {
      args.maxTrainMatches = positiveInteger(requiredValue(argv, ++index, "--max-train"), "--max-train");
      continue;
    }
    if (token === "--calibration-bins") {
      args.calibrationBins = positiveInteger(requiredValue(argv, ++index, "--calibration-bins"), "--calibration-bins");
      continue;
    }
    if (token === "--history-evaluation-limit") {
      args.historyEvaluationLimit = positiveInteger(
        requiredValue(argv, ++index, "--history-evaluation-limit"),
        "--history-evaluation-limit"
      );
      continue;
    }
    if (token === "--engine-limit") {
      args.engineLimit = nonNegativeInteger(requiredValue(argv, ++index, "--engine-limit"), "--engine-limit");
      continue;
    }
    if (token === "--engine-sample") {
      args.engineSample = engineSampleMode(requiredValue(argv, ++index, "--engine-sample"));
      continue;
    }
    if (token === "--engine-concurrency") {
      args.engineConcurrency = positiveInteger(requiredValue(argv, ++index, "--engine-concurrency"), "--engine-concurrency");
      continue;
    }
    if (token === "--engine-seed") {
      args.engineSeed = nonNegativeInteger(requiredValue(argv, ++index, "--engine-seed"), "--engine-seed");
      continue;
    }
    if (token === "--historical-candidate-limit") {
      args.historicalCandidateLimit = positiveInteger(
        requiredValue(argv, ++index, "--historical-candidate-limit"),
        "--historical-candidate-limit"
      );
      continue;
    }
    if (token === "--min-artifact-samples") {
      args.minArtifactSamples = positiveInteger(requiredValue(argv, ++index, "--min-artifact-samples"), "--min-artifact-samples");
      continue;
    }
    if (token === "--min-engine-artifact-samples") {
      args.minEngineArtifactSamples = positiveInteger(
        requiredValue(argv, ++index, "--min-engine-artifact-samples"),
        "--min-engine-artifact-samples"
      );
      continue;
    }
    if (token === "--min-secondary-samples") {
      args.minSecondarySamples = positiveInteger(requiredValue(argv, ++index, "--min-secondary-samples"), "--min-secondary-samples");
      continue;
    }
    if (token === "--holdout-fraction") {
      const raw = Number(requiredValue(argv, ++index, "--holdout-fraction"));
      if (!Number.isFinite(raw) || raw < 0 || raw > 0.5) {
        throw new OperationalError("--holdout-fraction must be a number between 0 (disabled) and 0.5.");
      }
      args.holdoutFraction = raw;
      continue;
    }
    throw new OperationalError(`Unknown argument: ${token}`);
  }

  return args;
}

async function loadEnvFile(path: string) {
  try {
    const content = await readFile(path, "utf8");
    const values = parseDotEnv(content);
    for (const [key, value] of Object.entries(values)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
    return { loaded: true, path, keys: Object.keys(values).sort() };
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { loaded: false, path, keys: [] as string[] };
    }
    throw error;
  }
}

async function loadHistoricalRows(prisma: DbModule["prisma"]): Promise<HistoricalDbRow[]> {
  const rows = await prisma.$queryRaw<Array<Record<string, unknown>>>`
    WITH ranked_1x2 AS (
      SELECT
        "matchId",
        selection,
        "oddsValue",
        LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability", 1.0 / NULLIF("oddsValue", 0)))) AS fair_probability,
        ROW_NUMBER() OVER (
          PARTITION BY "matchId", selection
          ORDER BY
            CASE COALESCE(phase, 'closing')
              WHEN 'closing' THEN 0
              WHEN 'preclose' THEN 1
              ELSE 2
            END,
            "capturedAt" DESC
        ) AS rank
      FROM "OddsSnapshot"
      WHERE market = '1x2'
        AND COALESCE(phase, 'closing') IN ('closing', 'preclose')
        AND "oddsValue" > 1
    ),
    selected_1x2 AS (
      SELECT
        "matchId",
        AVG(CASE WHEN selection = 'home' THEN "oddsValue" END) AS home_odds,
        AVG(CASE WHEN selection = 'draw' THEN "oddsValue" END) AS draw_odds,
        AVG(CASE WHEN selection = 'away' THEN "oddsValue" END) AS away_odds,
        AVG(CASE WHEN selection = 'home' THEN fair_probability END) AS home_fair,
        AVG(CASE WHEN selection = 'draw' THEN fair_probability END) AS draw_fair,
        AVG(CASE WHEN selection = 'away' THEN fair_probability END) AS away_fair
      FROM ranked_1x2
      WHERE rank = 1
      GROUP BY "matchId"
    ),
    candidate_forms AS (
      SELECT
        "matchId",
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "strengthRating" END) AS home_strength,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "strengthRating" END) AS away_strength,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "avgGoalsScored" END) AS home_goals_scored,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "avgGoalsScored" END) AS away_goals_scored,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "avgGoalsConceded" END) AS home_goals_conceded,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "avgGoalsConceded" END) AS away_goals_conceded,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgFor" END) AS home_xg_for,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgAgainst" END) AS home_xg_against,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgDiff" END) AS home_xg_diff,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgFor" END) AS away_xg_for,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgAgainst" END) AS away_xg_against,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgDiff" END) AS away_xg_diff,
        GREATEST(
          COALESCE(MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgSampleSize" END), 0),
          COALESCE(MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgSampleSize" END), 0)
        ) AS form_sample_size
      FROM "TeamForm"
      GROUP BY "matchId"
    ),
    ranked_totals AS (
      SELECT
        "matchId",
        selection,
        "oddsValue",
        LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability", 1.0 / NULLIF("oddsValue", 0)))) AS fair_probability,
        ROW_NUMBER() OVER (
          PARTITION BY "matchId", selection
          ORDER BY
            CASE COALESCE(phase, 'closing')
              WHEN 'closing' THEN 0
              WHEN 'preclose' THEN 1
              ELSE 2
            END,
            "capturedAt" DESC
        ) AS rank
      FROM "OddsSnapshot"
      WHERE market IN ('ou_2_5', 'totals')
        AND COALESCE("lineValue", 2.5) = 2.5
        AND COALESCE(phase, 'closing') IN ('closing', 'preclose')
        AND "oddsValue" > 1
    ),
    selected_totals AS (
      SELECT
        "matchId",
        AVG(CASE WHEN selection = 'over' THEN fair_probability END) AS over_25_fair,
        AVG(CASE WHEN selection = 'under' THEN fair_probability END) AS under_25_fair
      FROM ranked_totals
      WHERE rank = 1
      GROUP BY "matchId"
    ),
    ranked_btts AS (
      SELECT
        "matchId",
        selection,
        LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability", 1.0 / NULLIF("oddsValue", 0)))) AS fair_probability,
        ROW_NUMBER() OVER (
          PARTITION BY "matchId", selection
          ORDER BY
            CASE COALESCE(phase, 'closing')
              WHEN 'closing' THEN 0
              WHEN 'preclose' THEN 1
              ELSE 2
            END,
            "capturedAt" DESC
        ) AS rank
      FROM "OddsSnapshot"
      WHERE market = 'btts'
        AND COALESCE(phase, 'closing') IN ('closing', 'preclose')
        AND "oddsValue" > 1
    ),
    selected_btts AS (
      SELECT
        "matchId",
        AVG(CASE WHEN selection IN ('yes', 'btts_yes') THEN fair_probability END) AS btts_fair
      FROM ranked_btts
      WHERE rank = 1
      GROUP BY "matchId"
    )
    SELECT
      m.id,
      m.date,
      m.league,
      m."homeTeam",
      m."awayTeam",
      ms."homeGoals",
      ms."awayGoals",
      CASE
        WHEN ms."homeCorners" IS NULL OR ms."awayCorners" IS NULL THEN NULL
        ELSE ms."homeCorners" + ms."awayCorners"
      END AS "totalCorners",
      CASE
        WHEN ms."homeCards" IS NULL OR ms."awayCards" IS NULL THEN NULL
        ELSE ms."homeCards" + ms."awayCards"
      END AS "totalCards",
      selected_1x2.home_odds AS "homeOdds",
      selected_1x2.draw_odds AS "drawOdds",
      selected_1x2.away_odds AS "awayOdds",
      selected_1x2.home_fair AS "fairHomeProbability",
      selected_1x2.draw_fair AS "fairDrawProbability",
      selected_1x2.away_fair AS "fairAwayProbability",
      selected_totals.over_25_fair AS "fairOver25Probability",
      selected_totals.under_25_fair AS "fairUnder25Probability",
      selected_btts.btts_fair AS "fairBttsProbability",
      CAST(ROUND(COALESCE(candidate_forms.home_xg_diff, candidate_forms.home_goals_scored - candidate_forms.home_goals_conceded)::numeric, 4) AS DOUBLE PRECISION) AS "homeFormXgDiff",
      CAST(ROUND(COALESCE(candidate_forms.away_xg_diff, candidate_forms.away_goals_scored - candidate_forms.away_goals_conceded)::numeric, 4) AS DOUBLE PRECISION) AS "awayFormXgDiff",
      candidate_forms.home_xg_for AS "homeXgFor",
      candidate_forms.home_xg_against AS "homeXgAgainst",
      candidate_forms.away_xg_for AS "awayXgFor",
      candidate_forms.away_xg_against AS "awayXgAgainst",
      candidate_forms.form_sample_size AS "formSampleSize",
      candidate_forms.home_strength AS "homeStrengthRating",
      candidate_forms.away_strength AS "awayStrengthRating",
      candidate_forms.home_goals_scored AS "homeAvgGoalsScored",
      candidate_forms.away_goals_scored AS "awayAvgGoalsScored",
      candidate_forms.home_goals_conceded AS "homeAvgGoalsConceded",
      candidate_forms.away_goals_conceded AS "awayAvgGoalsConceded"
    FROM "Match" m
    LEFT JOIN "MatchStat" ms ON ms."matchId" = m.id
    LEFT JOIN candidate_forms ON candidate_forms."matchId" = m.id
    LEFT JOIN selected_1x2 ON selected_1x2."matchId" = m.id
    LEFT JOIN selected_totals ON selected_totals."matchId" = m.id
    LEFT JOIN selected_btts ON selected_btts."matchId" = m.id
    WHERE m."isHistorical" = true
    ORDER BY m.date ASC
  `;

  return rows.map((row) => {
    const fairHomeProbability = nullableNumber(row.fairHomeProbability);
    const fairDrawProbability = nullableNumber(row.fairDrawProbability);
    const fairAwayProbability = nullableNumber(row.fairAwayProbability);
    const fairOver25Probability = nullableNumber(row.fairOver25Probability);
    const directBttsProbability = nullableNumber(row.fairBttsProbability);
    const mapped = {
      id: stringValue(row.id, ""),
      date: row.date instanceof Date ? row.date : new Date(String(row.date)),
      league: stringValue(row.league, "Unknown"),
      homeTeam: stringValue(row.homeTeam, "Home"),
      awayTeam: stringValue(row.awayTeam, "Away"),
      homeGoals: nullableNumber(row.homeGoals),
      awayGoals: nullableNumber(row.awayGoals),
      homeOdds: nullableNumber(row.homeOdds),
      drawOdds: nullableNumber(row.drawOdds),
      awayOdds: nullableNumber(row.awayOdds),
      fairHomeProbability,
      fairDrawProbability,
      fairAwayProbability,
      fairOver25Probability,
      fairUnder25Probability: nullableNumber(row.fairUnder25Probability),
      fairBttsProbability: directBttsProbability,
      directFairBttsProbability: directBttsProbability,
      derivedFairBttsProbability: null,
      totalCorners: nullableNumber(row.totalCorners),
      totalCards: nullableNumber(row.totalCards),
      homeFormXgDiff: nullableNumber(row.homeFormXgDiff),
      awayFormXgDiff: nullableNumber(row.awayFormXgDiff),
      homeXgFor: nullableNumber(row.homeXgFor),
      homeXgAgainst: nullableNumber(row.homeXgAgainst),
      awayXgFor: nullableNumber(row.awayXgFor),
      awayXgAgainst: nullableNumber(row.awayXgAgainst),
      formSampleSize: nullableNumber(row.formSampleSize),
      homeStrengthRating: nullableNumber(row.homeStrengthRating),
      awayStrengthRating: nullableNumber(row.awayStrengthRating),
      homeAvgGoalsScored: nullableNumber(row.homeAvgGoalsScored),
      awayAvgGoalsScored: nullableNumber(row.awayAvgGoalsScored),
      homeAvgGoalsConceded: nullableNumber(row.homeAvgGoalsConceded),
      awayAvgGoalsConceded: nullableNumber(row.awayAvgGoalsConceded)
    };
    const derivedFairBttsProbability = marketImpliedBttsProbability(mapped);
    return {
      ...mapped,
      derivedFairBttsProbability,
      fairBttsProbability: directBttsProbability ?? derivedFairBttsProbability
    };
  });
}

type EngineReplayCollector = {
  samples: MulticlassSample[];
  marketSamples: MulticlassSample[];
  over25: BinarySample[];
  btts: BinarySample[];
  confidence: { winner: number[]; goals: number[]; btts: number[] };
  ablationSamples: AblationBuckets;
  residualCoverage: ResidualCoverageObservation[];
  residualTrainingRows: ResidualFeatureRow[];
  phaseResidualTrainingRows: ResidualFeatureRow[];
};

type EngineReplayHoldout = {
  active: boolean;
  fraction: number;
  cutoff: string | null;
  fitRowCount: number;
  holdoutRowCount: number;
  fitEvaluatedRows: number;
  holdoutEvaluatedRows: number;
  note: string;
};

function createEngineReplayCollector(): EngineReplayCollector {
  return {
    samples: [],
    marketSamples: [],
    over25: [],
    btts: [],
    confidence: { winner: [], goals: [], btts: [] },
    ablationSamples: createAblationBuckets(),
    residualCoverage: [],
    residualTrainingRows: [],
    phaseResidualTrainingRows: []
  };
}

export function partitionHoldoutRows<T extends { date: Date | string }>(
  rows: T[],
  fraction: number,
  minHoldoutRows = 25
): { active: boolean; fitRows: T[]; holdoutRows: T[]; cutoff: string | null } {
  const ordered = [...rows].sort(
    (left, right) => new Date(left.date).getTime() - new Date(right.date).getTime()
  );
  if (fraction <= 0 || ordered.length === 0) {
    return { active: false, fitRows: ordered, holdoutRows: [], cutoff: null };
  }
  const holdoutCount = Math.floor(ordered.length * fraction);
  if (holdoutCount < minHoldoutRows) {
    return { active: false, fitRows: ordered, holdoutRows: [], cutoff: null };
  }
  let splitIndex = ordered.length - holdoutCount;
  // Never split a same-day block across eras: simultaneous fixtures belong together.
  const splitTime = new Date(ordered[splitIndex]!.date).getTime();
  while (splitIndex > 0 && new Date(ordered[splitIndex - 1]!.date).getTime() === splitTime) {
    splitIndex -= 1;
  }
  if (splitIndex === 0) {
    return { active: false, fitRows: ordered, holdoutRows: [], cutoff: null };
  }
  const fitRows = ordered.slice(0, splitIndex);
  const holdoutRows = ordered.slice(splitIndex);
  return {
    active: true,
    fitRows,
    holdoutRows,
    cutoff: new Date(holdoutRows[0]!.date).toISOString()
  };
}

async function runCurrentEngineReplay(
  db: DbModule,
  rows: Array<HistoricalDbRow & { priorEligibleCount: number }>,
  args: Args
) {
  if (args.engineLimit === 0) {
    return emptyEngineReplay("skipped", "Engine replay disabled with --engine-limit 0.");
  }

  const repository = new db.MatchRepository();
  const partition = partitionHoldoutRows(rows, args.holdoutFraction);
  const fitSelected = selectEngineReplayRows(partition.fitRows, {
    limit: args.engineLimit,
    mode: args.engineSample,
    seed: args.engineSeed
  });
  const holdoutSelected = partition.active
    ? selectEngineReplayRows(partition.holdoutRows, {
        limit: args.engineLimit,
        mode: "chronological",
        seed: args.engineSeed
      })
    : [];
  const sampleManifest = buildEngineSampleManifest(fitSelected, {
    mode: args.engineSample,
    seed: args.engineSeed,
    requestedRows: Math.min(args.engineLimit, partition.fitRows.length),
    totalEligibleRows: partition.fitRows.length
  });
  const holdoutSampleManifest = partition.active
    ? buildEngineSampleManifest(holdoutSelected, {
        mode: "chronological",
        seed: args.engineSeed,
        requestedRows: Math.min(args.engineLimit, partition.holdoutRows.length),
        totalEligibleRows: partition.holdoutRows.length
      })
    : null;
  const failures: Array<{ matchId: string; reason: string }> = [];
  const leakageAudit: LeakageAudit = {
    strictCutoff: true,
    futureHistoricalCandidatesRemoved: 0,
    futureTeamHistoryRowsRemoved: 0,
    futureOddsSnapshotsRemoved: 0,
    futureH2HRowsRemoved: 0,
    futureRefereeRowsRemoved: 0,
    importedPhaseOddsAccepted: 0,
    notes: [
      "Replay payloads are rebuilt with a strict target kickoff cutoff after DB reads.",
      "Historical imported closing/preclose odds are accepted as pre-kickoff market facts even when import capture timestamps are not useful.",
      partition.active
        ? `Gate metrics come from a chronological holdout tail (cutoff ${partition.cutoff}); residual training rows come only from the fit era before the cutoff.`
        : "Holdout gating inactive (fraction 0 or dataset too small); gate metrics and residual training share one replay set."
    ]
  };

  const replayInto = async (
    rowsToReplay: Array<HistoricalDbRow & { priorEligibleCount: number }>,
    collector: EngineReplayCollector,
    options: { collectTrainingRows: boolean }
  ) => {
    await runWithConcurrency(rowsToReplay, args.engineConcurrency, async (row) => {
      try {
        const match = await repository.findById(row.id);
        if (!match) {
          failures.push({ matchId: row.id, reason: "match_not_found" });
          return;
        }
        const actual = actualWinner(row);
        if (!actual || row.homeGoals === null || row.awayGoals === null) {
          failures.push({ matchId: row.id, reason: "missing_result" });
          return;
        }
        const matchContext = db.toMatchContext(match);
        const cutoff = new Date(row.date);
        const candidateFilter = filterRowsBeforeCutoff(
          (await repository.findSimilarMatches(row.id, args.historicalCandidateLimit)).map(normalizeHistoricalCandidate),
          cutoff
        );
        leakageAudit.futureHistoricalCandidatesRemoved += candidateFilter.removedCount;
        const replayContext = await buildReplayContext(repository, match, matchContext, cutoff, leakageAudit);
        const odds = buildOddsPayloadFromBacktestRow(row, cutoff, leakageAudit);
        const payload = {
          jobId: `backtest-${row.id}`,
          matchId: row.id,
          match: matchContext,
          historicalCandidates: candidateFilter.kept,
          teamHistories: replayContext.teamHistories,
          refereeProfile: replayContext.refereeProfile,
          h2hContext: replayContext.h2hContext,
          intelligence: buildNeutralIntelligence(matchContext),
          odds
        };
        const prediction = await callMlPredict(args.mlServiceUrl, payload);
        collector.samples.push({ probabilities: predictionWinnerTriplet(prediction), actual });
        const rowMarket = marketTripletFromRow(row);
        if (rowMarket) {
          collector.marketSamples.push({ probabilities: rowMarket, actual });
        }
        collector.over25.push({
          probability: prediction.marketReport.over25,
          actual: row.homeGoals + row.awayGoals >= 3 ? 1 : 0,
          marketProbability: row.fairOver25Probability ?? null
        });
        collector.btts.push({
          probability: prediction.marketReport.btts,
          actual: row.homeGoals > 0 && row.awayGoals > 0 ? 1 : 0,
          marketProbability: row.fairBttsProbability ?? null
        });
        collector.confidence.winner.push(prediction.marketConfidence.winner);
        collector.confidence.goals.push(prediction.marketConfidence.goals);
        collector.confidence.btts.push(prediction.marketConfidence.btts);
        addPredictionAblations(collector.ablationSamples, prediction, row, actual);
        collector.residualCoverage.push(buildResidualCoverageObservation(row, prediction));
        if (options.collectTrainingRows) {
          collector.residualTrainingRows.push(...buildResidualTrainingRows(row, prediction, actual));
          collector.phaseResidualTrainingRows.push(...buildPhaseResidualTrainingRows(row, prediction, actual));
        }
      } catch (error) {
        failures.push({ matchId: row.id, reason: formatError(error) });
      }
    });
  };

  const fitCollector = createEngineReplayCollector();
  await replayInto(fitSelected, fitCollector, { collectTrainingRows: true });
  let metricsCollector = fitCollector;
  if (partition.active) {
    // Holdout predictions must never train anything; they only score the engine.
    metricsCollector = createEngineReplayCollector();
    await replayInto(holdoutSelected, metricsCollector, { collectTrainingRows: false });
  }

  const status = metricsCollector.samples.length > 0 ? "completed" as const : "failed" as const;
  const marketConfidence = {
    winner: confidenceDistribution(metricsCollector.confidence.winner),
    goals: confidenceDistribution(metricsCollector.confidence.goals),
    btts: confidenceDistribution(metricsCollector.confidence.btts)
  };
  const markets = {
    winner: summarizeMulticlassSamples(metricsCollector.samples, args.calibrationBins, metricsCollector.marketSamples),
    over25: summarizeBinarySamples(metricsCollector.over25, args.calibrationBins),
    btts: summarizeBinarySamples(metricsCollector.btts, args.calibrationBins)
  };
  const fitMarkets = partition.active
    ? {
        winner: summarizeMulticlassSamples(fitCollector.samples, args.calibrationBins, fitCollector.marketSamples),
        over25: summarizeBinarySamples(fitCollector.over25, args.calibrationBins),
        btts: summarizeBinarySamples(fitCollector.btts, args.calibrationBins)
      }
    : null;
  const holdout: EngineReplayHoldout = {
    active: partition.active,
    fraction: args.holdoutFraction,
    cutoff: partition.cutoff,
    fitRowCount: partition.fitRows.length,
    holdoutRowCount: partition.holdoutRows.length,
    fitEvaluatedRows: fitCollector.samples.length,
    holdoutEvaluatedRows: partition.active ? metricsCollector.samples.length : 0,
    note: partition.active
      ? "markets/marketConfidence/ablationReport are computed on the chronological holdout tail only; fitMarkets is the in-sample era and is diagnostic only."
      : "Holdout inactive: metrics and residual training share one replay set (legacy behavior)."
  };
  return {
    status,
    sampleMode: args.engineSample,
    sampleManifest,
    holdoutSampleManifest,
    holdout,
    requestedRows: Math.min(args.engineLimit, partition.fitRows.length),
    evaluatedRows: metricsCollector.samples.length,
    fitEvaluatedRows: fitCollector.samples.length,
    failedRows: failures.length,
    failures: failures.slice(0, 20),
    markets,
    fitMarkets,
    marketConfidence,
    ablationReport: summarizeAblationBuckets(metricsCollector.ablationSamples, args.calibrationBins),
    residualCoverage: fitCollector.residualCoverage,
    residualTrainingRows: fitCollector.residualTrainingRows,
    phaseResidualTrainingRows: fitCollector.phaseResidualTrainingRows,
    leakageAudit
  };
}

async function callMlPredict(mlServiceUrl: string, payload: unknown): Promise<InternalPredictResponse> {
  let response: Response;
  try {
    response = await fetch(`${mlServiceUrl.replace(/\/$/, "")}/internal/predict`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (error) {
    throw new Error(`ML service unreachable at ${mlServiceUrl}: ${formatError(error)}`);
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`ML service returned ${response.status}: ${body.slice(0, 500)}`);
  }

  return InternalPredictResponseSchema.parse(await response.json());
}

async function buildReplayContext(
  repository: InstanceType<DbModule["MatchRepository"]>,
  match: PersistedMatch,
  matchContext: ReturnType<DbModule["toMatchContext"]>,
  cutoff: Date,
  leakageAudit: LeakageAudit
): Promise<{ teamHistories: TeamEventHistory; refereeProfile: RefereeProfile | null; h2hContext: H2HContext | null }> {
  const [homeMatches, awayMatches, refereeRows, h2hContext] = await Promise.all([
    repository.findRecentMatchesForTeam({
      teamId: matchContext.homeTeam.id,
      teamName: matchContext.homeTeam.name,
      before: cutoff,
      limit: 24
    }),
    repository.findRecentMatchesForTeam({
      teamId: matchContext.awayTeam.id,
      teamName: matchContext.awayTeam.name,
      before: cutoff,
      limit: 24
    }),
    matchContext.referee
      ? repository.findRefereeProfile({ referee: matchContext.referee, before: cutoff, limit: 80 })
      : Promise.resolve([]),
    buildLocalH2HContext(repository, match, matchContext, cutoff, leakageAudit)
  ]);

  const homeFilter = filterRowsBeforeCutoff(homeMatches, cutoff);
  const awayFilter = filterRowsBeforeCutoff(awayMatches, cutoff);
  const refereeFilter = filterRowsBeforeCutoff(refereeRows, cutoff);
  leakageAudit.futureTeamHistoryRowsRemoved += homeFilter.removedCount + awayFilter.removedCount;
  leakageAudit.futureRefereeRowsRemoved += refereeFilter.removedCount;

  return {
    teamHistories: {
      home: toTeamEventHistory(homeFilter.kept, matchContext.homeTeam.id, matchContext.homeTeam.name),
      away: toTeamEventHistory(awayFilter.kept, matchContext.awayTeam.id, matchContext.awayTeam.name)
    },
    refereeProfile: matchContext.referee ? toRefereeProfile(matchContext.referee, refereeFilter.kept) : null,
    h2hContext
  };
}

function buildNeutralIntelligence(match: ReturnType<DbModule["toMatchContext"]>) {
  const homeForm = match.form.find((item) => item.homeAwayFlag === "home");
  const awayForm = match.form.find((item) => item.homeAwayFlag === "away");
  return {
    injuries: [],
    suspensions: [],
    lineups: [],
    formNotes: [],
    home: buildTeamIntelligence(match.homeTeam.id, match.homeTeam.name, homeForm),
    away: buildTeamIntelligence(match.awayTeam.id, match.awayTeam.name, awayForm),
    provider: "historical-db",
    dataState: match.coverage.form,
    collectedAt: match.kickoffAt,
    warnings: ["Offline backtest replay uses historical DB state only; live injury and lineup context is neutralized."],
    venueContext: match.weather,
    sourceEvidence: []
  };
}

function buildTeamIntelligence(
  teamId: string,
  teamName: string,
  form: ReturnType<DbModule["toMatchContext"]>["form"][number] | undefined
) {
  const avgScored = form?.avgGoalsScored ?? 1.25;
  const avgConceded = form?.avgGoalsConceded ?? 1.25;
  const strength = form?.strengthRating ?? 0.5;
  return {
    teamId,
    teamName,
    absences: [],
    rotationRisk: 0.1,
    restDays: null,
    motivation: 0.5,
    lineupConfidence: 0.35,
    tacticalNotes: [],
    teamProfile: {
      attackRating: clamp(0.5 + (avgScored - 1.25) / 4),
      defenseRating: clamp(0.5 + (1.25 - avgConceded) / 4),
      tempoRating: clamp(0.48 + strength * 0.08),
      aggressionRating: 0.5,
      setPieceRating: 0.5,
      crossingReliance: 0.5,
      aerialReliance: 0.5,
      shortPassingReliance: 0.5
    },
    availabilityPenalty: 0,
    attackAvailabilityPenalty: 0,
    defenseAvailabilityPenalty: 0,
    squadStability: 1,
    xgFor: form?.xgFor ?? null,
    xgAgainst: form?.xgAgainst ?? null,
    xgDiff: form?.xgDiff ?? null,
    xgSource: form?.xgSource ?? null
  };
}

function buildOddsPayloadFromBacktestRow(row: HistoricalDbRow, cutoff: Date, leakageAudit: LeakageAudit) {
  const capturedAt = new Date(cutoff.getTime() - 60_000).toISOString();
  const snapshots = [
    oddsSnapshot("1x2", "home", row.homeOdds, row.fairHomeProbability, capturedAt),
    oddsSnapshot("1x2", "draw", row.drawOdds, row.fairDrawProbability, capturedAt),
    oddsSnapshot("1x2", "away", row.awayOdds, row.fairAwayProbability, capturedAt),
    oddsSnapshot("totals", "over", oddsFromFair(row.fairOver25Probability), row.fairOver25Probability ?? null, capturedAt, 2.5),
    oddsSnapshot("totals", "under", oddsFromFair(row.fairUnder25Probability), row.fairUnder25Probability ?? null, capturedAt, 2.5),
    oddsSnapshot("btts", "yes", oddsFromFair(row.fairBttsProbability), row.fairBttsProbability ?? null, capturedAt),
    oddsSnapshot(
      "btts",
      "no",
      oddsFromFair(isProbability(row.fairBttsProbability) ? 1 - row.fairBttsProbability : null),
      isProbability(row.fairBttsProbability) ? 1 - row.fairBttsProbability : null,
      capturedAt
    )
  ].flatMap((snapshot) => snapshot ? [snapshot] : []);
  leakageAudit.importedPhaseOddsAccepted += snapshots.length;
  return {
    snapshots,
    provider: snapshots[0]?.source ?? "historical-import",
    dataState: snapshots.length >= 3 ? "fresh" : "partial",
    collectedAt: snapshots[0]?.capturedAt ?? null,
    warnings: snapshots.length > 0 ? [] : ["No stored odds snapshots were available for offline replay."]
  };
}

function oddsSnapshot(
  market: string,
  selection: string,
  oddsValue: number | null | undefined,
  fairProbability: number | null | undefined,
  capturedAt: string,
  lineValue?: number
) {
  if (!oddsValue || oddsValue <= 1 || !isProbability(fairProbability)) {
    return null;
  }
  return {
    source: "historical-import:closing",
    bookmaker: "consensus",
    market,
    selection,
    phase: "closing",
    ...(lineValue !== undefined ? { lineValue } : {}),
    oddsValue,
    impliedProbability: clamp(1 / oddsValue),
    fairProbability,
    capturedAt,
    metadata: { offlineReplay: true }
  };
}

function normalizeHistoricalCandidate(candidate: Record<string, unknown>): Record<string, unknown> & {
  date: string | null;
  similarity?: number;
  oddsDistance?: number;
} {
  const date = candidate.date instanceof Date
    ? candidate.date.toISOString()
    : typeof candidate.date === "string"
      ? candidate.date
      : null;
  const normalized: Record<string, unknown> & {
    date: string | null;
    similarity?: number;
    oddsDistance?: number;
  } = {
    ...candidate,
    date
  };
  const similarity = nullableNumber(candidate.similarity);
  if (similarity !== null) {
    normalized.similarity = similarity;
  }
  const oddsDistance = nullableNumber(candidate.oddsDistance);
  if (oddsDistance !== null) {
    normalized.oddsDistance = oddsDistance;
  }
  return normalized;
}

async function buildLocalH2HContext(
  repository: InstanceType<DbModule["MatchRepository"]>,
  match: PersistedMatch,
  matchContext: ReturnType<DbModule["toMatchContext"]>,
  cutoff: Date,
  leakageAudit: LeakageAudit
): Promise<H2HContext | null> {
  const rows = await repository.findH2HMatches({
    homeTeamId: match.homeTeamId ?? null,
    homeTeamName: match.homeTeam,
    awayTeamId: match.awayTeamId ?? null,
    awayTeamName: match.awayTeam,
    league: matchContext.league,
    before: cutoff,
    limit: 20
  });
  const filtered = filterRowsBeforeCutoff(rows, cutoff);
  leakageAudit.futureH2HRowsRemoved += filtered.removedCount;
  if (filtered.kept.length < 3) {
    return null;
  }

  let sameCompCount = 0;
  let homeWins = 0;
  let awayWins = 0;
  let draws = 0;
  let totalHomeGoals = 0;
  let totalAwayGoals = 0;
  let totalCorners = 0;
  let totalCards = 0;
  let goalSampleCount = 0;
  let cornerSampleCount = 0;
  let cardSampleCount = 0;
  let recencyWeight = 0;
  let maxRecencyDays = 0;

  for (const row of filtered.kept) {
    const daysAgo = Math.max(0, (cutoff.getTime() - row.date.getTime()) / 86_400_000);
    maxRecencyDays = Math.max(maxRecencyDays, daysAgo);
    const recency = Math.exp(-daysAgo / 365);
    recencyWeight += recency;
    if (row.league && row.league.toLowerCase() === matchContext.league.toLowerCase()) {
      sameCompCount += 1;
    }
    const stats = row.stats;
    if (!stats || stats.homeGoals === null || stats.awayGoals === null) {
      continue;
    }
    const rowHome = row.homeTeam.toLowerCase().trim() === match.homeTeam.toLowerCase().trim();
    const homeGoals = rowHome ? stats.homeGoals : stats.awayGoals;
    const awayGoals = rowHome ? stats.awayGoals : stats.homeGoals;
    goalSampleCount += 1;
    totalHomeGoals += homeGoals;
    totalAwayGoals += awayGoals;
    if (homeGoals > awayGoals) {
      homeWins += 1;
    } else if (awayGoals > homeGoals) {
      awayWins += 1;
    } else {
      draws += 1;
    }
    if (stats.homeCorners !== null && stats.awayCorners !== null) {
      cornerSampleCount += 1;
      totalCorners += stats.homeCorners + stats.awayCorners;
    }
    const cardsTotal = combineTotalCards(
      stats.homeCards,
      stats.awayCards,
      stats.homeYellowCards,
      stats.awayYellowCards,
      stats.homeRedCards,
      stats.awayRedCards
    );
    if (cardsTotal !== null) {
      cardSampleCount += 1;
      totalCards += cardsTotal;
    }
  }

  const sampleSize = filtered.kept.length;
  const sameCompetitionSupport = sampleSize > 0 ? sameCompCount / sampleSize : 0;
  const teamIdentityConfidence = match.homeTeamId && match.awayTeamId ? 0.85 : 0.55;
  const recencyNormalized = sampleSize > 0 ? recencyWeight / sampleSize : 0;
  const recencyDays = goalSampleCount > 0 ? maxRecencyDays : null;
  const overallConfidence = round4(
    clamp(
      0.30 * (sampleSize >= 8 ? 1.0 : sampleSize / 8) +
      0.25 * sameCompetitionSupport +
      0.20 * recencyNormalized +
      0.15 * teamIdentityConfidence +
      0.10 * (goalSampleCount >= 5 ? 1.0 : goalSampleCount / 5)
    )
  );

  if (overallConfidence < 0.45 || (recencyDays !== null && recencyDays > 730)) {
    return null;
  }

  return {
    sampleSize,
    recencyDays: recencyDays !== null ? round1(recencyDays) : null,
    sameCompetitionSupport: round4(sameCompetitionSupport),
    teamIdentityConfidence: round4(teamIdentityConfidence),
    squadRegimeContinuityConfidence: 0.5,
    homeWins,
    awayWins,
    draws,
    avgHomeGoals: goalSampleCount > 0 ? round4(totalHomeGoals / goalSampleCount) : null,
    avgAwayGoals: goalSampleCount > 0 ? round4(totalAwayGoals / goalSampleCount) : null,
    avgTotalCorners: cornerSampleCount > 0 ? round4(totalCorners / cornerSampleCount) : null,
    avgTotalCards: cardSampleCount > 0 ? round4(totalCards / cardSampleCount) : null,
    homeH2hGoalShare: homeWins + awayWins > 0 ? round4(homeWins / (homeWins + awayWins)) : null,
    recencyWeight: round4(recencyNormalized),
    overallConfidence
  };
}

function toTeamEventHistory(
  recentMatches: Awaited<ReturnType<InstanceType<DbModule["MatchRepository"]>["findRecentMatchesForTeam"]>>,
  teamId: string,
  teamName: string
): TeamEventMatch[] {
  return recentMatches.flatMap((item) => {
    const stats = item.stats;
    if (!stats) {
      return [];
    }
    const isHome =
      (item.homeTeamId && item.homeTeamId === teamId) ||
      item.homeTeam.toLowerCase() === teamName.toLowerCase();
    const goalsFor = isHome ? stats.homeGoals : stats.awayGoals;
    const goalsAgainst = isHome ? stats.awayGoals : stats.homeGoals;
    const cornersFor = isHome ? stats.homeCorners : stats.awayCorners;
    const cornersAgainst = isHome ? stats.awayCorners : stats.homeCorners;
    const cardsFor = isHome ? stats.homeCards : stats.awayCards;
    const cardsAgainst = isHome ? stats.awayCards : stats.homeCards;
    const foulsFor = isHome ? stats.homeFouls : stats.awayFouls;
    const foulsAgainst = isHome ? stats.awayFouls : stats.homeFouls;
    const yellowCardsFor = isHome ? stats.homeYellowCards : stats.awayYellowCards;
    const yellowCardsAgainst = isHome ? stats.awayYellowCards : stats.homeYellowCards;
    const redCardsFor = isHome ? stats.homeRedCards : stats.awayRedCards;
    const redCardsAgainst = isHome ? stats.awayRedCards : stats.homeRedCards;
    const shotsFor = isHome ? stats.homeShots : stats.awayShots;
    const shotsAgainst = isHome ? stats.awayShots : stats.homeShots;
    const shotsOnTargetFor = isHome ? stats.homeShotsOnTarget : stats.awayShotsOnTarget;
    const shotsOnTargetAgainst = isHome ? stats.awayShotsOnTarget : stats.homeShotsOnTarget;
    const venueSide: TeamEventMatch["venueSide"] = isHome ? "home" : "away";
    return [{
      matchId: item.id,
      date: item.date.toISOString(),
      venueSide,
      goalsFor,
      goalsAgainst,
      totalGoals: goalsFor !== null && goalsAgainst !== null ? goalsFor + goalsAgainst : null,
      cornersFor,
      cornersAgainst,
      totalCorners: cornersFor !== null && cornersAgainst !== null ? cornersFor + cornersAgainst : null,
      cardsFor,
      cardsAgainst,
      totalCards: cardsFor !== null && cardsAgainst !== null ? cardsFor + cardsAgainst : null,
      foulsFor,
      foulsAgainst,
      yellowCardsFor,
      yellowCardsAgainst,
      redCardsFor,
      redCardsAgainst,
      shotsFor,
      shotsAgainst,
      shotsOnTargetFor,
      shotsOnTargetAgainst,
      referee: item.referee ?? null
    }];
  });
}

function toRefereeProfile(
  referee: string,
  rows: Awaited<ReturnType<InstanceType<DbModule["MatchRepository"]>["findRefereeProfile"]>>
): RefereeProfile | null {
  const samples = rows.flatMap((row) => {
    const stats = row.stats;
    if (!stats) {
      return [];
    }
    const homeFouls = stats.homeFouls;
    const awayFouls = stats.awayFouls;
    const homeCards = combineCards(stats.homeCards, stats.homeYellowCards, stats.homeRedCards);
    const awayCards = combineCards(stats.awayCards, stats.awayYellowCards, stats.awayRedCards);
    const penalties = extractApiFootballEventSummary(stats.extraStats);
    const hasAnySignal =
      homeFouls !== null ||
      awayFouls !== null ||
      homeCards !== null ||
      awayCards !== null ||
      penalties.homePenalties + penalties.awayPenalties > 0;
    return hasAnySignal
      ? [{
          homeFouls,
          awayFouls,
          homeCards,
          awayCards,
          homeYellowCards: stats.homeYellowCards,
          awayYellowCards: stats.awayYellowCards,
          homeRedCards: stats.homeRedCards,
          awayRedCards: stats.awayRedCards,
          homePenalties: penalties.homePenalties,
          awayPenalties: penalties.awayPenalties,
          homeVarMoments: penalties.homeVarMoments,
          awayVarMoments: penalties.awayVarMoments
        }]
      : [];
  });
  if (samples.length === 0) {
    return null;
  }
  const foulTotals = samples.map((sample) => nullableSum(sample.homeFouls, sample.awayFouls)).filter((value): value is number => value !== null);
  const cardTotals = samples.map((sample) => nullableSum(sample.homeCards, sample.awayCards)).filter((value): value is number => value !== null);
  const yellowCardTotals = samples.map((sample) => nullableSum(sample.homeYellowCards, sample.awayYellowCards)).filter((value): value is number => value !== null);
  const redCardTotals = samples.map((sample) => nullableSum(sample.homeRedCards, sample.awayRedCards)).filter((value): value is number => value !== null);
  const penaltyTotal = samples.reduce((sum, value) => sum + value.homePenalties + value.awayPenalties, 0);
  const homePenaltyTotal = samples.reduce((sum, value) => sum + value.homePenalties, 0);
  const varMomentTotal = samples.reduce((sum, value) => sum + value.homeVarMoments + value.awayVarMoments, 0);
  const foulDifferentials = samples.map((sample) => nullableDifference(sample.homeFouls, sample.awayFouls)).filter((value): value is number => value !== null);
  const cardDifferentials = samples.map((sample) => nullableDifference(sample.homeCards, sample.awayCards)).filter((value): value is number => value !== null);
  const shrinkageWeight = samples.length < 5 ? 0 : samples.length / (samples.length + 20);

  return {
    referee,
    sampleSize: samples.length,
    foulsPerMatch: averageNullable(foulTotals),
    cardsPerMatch: averageNullable(cardTotals),
    yellowCardsPerMatch: averageNullable(yellowCardTotals),
    redCardsPerMatch: averageNullable(redCardTotals),
    penaltiesPerMatch: round4(penaltyTotal / samples.length),
    varMomentsPerMatch: round4(varMomentTotal / samples.length),
    homePenaltyShare: penaltyTotal > 0 ? round4(homePenaltyTotal / penaltyTotal) : null,
    homeFoulDifferential: averageNullable(foulDifferentials),
    homeCardDifferential: averageNullable(cardDifferentials),
    shrinkageWeight: round4(shrinkageWeight),
    source: "local-match-stats",
    computedAt: new Date().toISOString(),
    sourceUrls: [],
    warnings: []
  };
}

function emptyEngineReplay(status: "skipped" | "failed", reason: string) {
  const marketConfidence = {
    winner: confidenceDistribution([]),
    goals: confidenceDistribution([]),
    btts: confidenceDistribution([])
  };
  return {
    status,
    reason,
    sampleMode: "stratified-recent" as EngineSampleMode,
    sampleManifest: buildEngineSampleManifest([], {
      mode: "stratified-recent",
      seed: 20260518,
      requestedRows: 0,
      totalEligibleRows: 0
    }),
    holdoutSampleManifest: null as EngineReplaySampleManifest | null,
    holdout: {
      active: false,
      fraction: 0,
      cutoff: null,
      fitRowCount: 0,
      holdoutRowCount: 0,
      fitEvaluatedRows: 0,
      holdoutEvaluatedRows: 0,
      note: reason
    } satisfies EngineReplayHoldout,
    requestedRows: 0,
    evaluatedRows: 0,
    fitEvaluatedRows: 0,
    failedRows: 0,
    failures: [] as Array<{ matchId: string; reason: string }>,
    markets: {
      winner: emptySummary(),
      over25: emptySummary(),
      btts: emptySummary()
    },
    fitMarkets: null as Record<PrimaryMarket, MarketMetricSummary> | null,
    marketConfidence,
    ablationReport: summarizeAblationBuckets(createAblationBuckets(), 10),
    residualCoverage: [] as ResidualCoverageObservation[],
    residualTrainingRows: [] as ResidualFeatureRow[],
    phaseResidualTrainingRows: [] as ResidualFeatureRow[],
    leakageAudit: {
      strictCutoff: true,
      futureHistoricalCandidatesRemoved: 0,
      futureTeamHistoryRowsRemoved: 0,
      futureOddsSnapshotsRemoved: 0,
      futureH2HRowsRemoved: 0,
      futureRefereeRowsRemoved: 0,
      importedPhaseOddsAccepted: 0,
      notes: [reason]
    } satisfies LeakageAudit
  };
}

function resolveCandidateMarkets(
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>,
  oddsHistoryBlend: Record<PrimaryMarket, MarketMetricSummary>
) {
  if (engineReplay.status === "completed") {
    return engineReplay.markets;
  }
  return oddsHistoryBlend;
}

type AblationLayer =
  | "market_only"
  | "market_only_shin"
  | "market_only_power"
  | "poisson_from_market_totals"
  | "market_dc"
  | "gated_blend"
  | "calibrated_gated_blend"
  | "xg_only"
  | "xg_market_blend"
  | "historical_odds"
  | "context_residuals"
  | "external_prediction"
  | "full_engine"
  | "market_plus_xg_form"
  | "market_plus_similar_odds_history"
  | "market_plus_team_market_residuals"
  | "market_plus_injury_lineup"
  | "market_plus_schedule_venue_referee"
  | "market_plus_odds_movement_sharpness"
  | "full_residual_blend";

type AblationBuckets = Record<AblationLayer, {
  winner: MulticlassSample[];
  over25: BinarySample[];
  btts: BinarySample[];
  notes: string[];
}>;

function createAblationBuckets(): AblationBuckets {
  return {
    market_only: { winner: [], over25: [], btts: [], notes: ["Stored closing/preclose fair odds baseline."] },
    market_only_shin: { winner: [], over25: [], btts: [], notes: ["Stored fair probabilities, usually Shin-devigged at capture time."] },
    market_only_power: { winner: [], over25: [], btts: [], notes: ["Power-method devig from raw 1X2 odds when raw odds are available."] },
    poisson_from_market_totals: { winner: [], over25: [], btts: [], notes: ["Totals layer uses fair O/U 2.5 as the Poisson total-goals anchor."] },
    market_dc: { winner: [], over25: [], btts: [], notes: ["Dixon-Coles score matrix from market-implied lambdas before gated contextual tilt."] },
    gated_blend: { winner: [], over25: [], btts: [], notes: ["Current engine before calibration where diagnostics expose raw gated probabilities."] },
    calibrated_gated_blend: { winner: [], over25: [], btts: [], notes: ["Current engine after calibration and market gates."] },
    xg_only: { winner: [], over25: [], btts: [], notes: ["Not available without an ML feature-flag replay; kept explicit instead of faking a layer."] },
    xg_market_blend: { winner: [], over25: [], btts: [], notes: ["Winner uses current-engine contextual probabilities before historical odds evidence."] },
    historical_odds: { winner: [], over25: [], btts: [], notes: ["Winner uses current-engine historical odds blend before external advisory adjustment."] },
    context_residuals: { winner: [], over25: [], btts: [], notes: ["Offline replay includes DB team histories, referee profile, and H2H context with neutral live intelligence."] },
    external_prediction: { winner: [], over25: [], btts: [], notes: ["Offline imported-history replay does not inject provider external predictions; this aliases full_engine when absent."] },
    full_engine: { winner: [], over25: [], btts: [], notes: ["Actual response from /internal/predict."] },
    market_plus_xg_form: { winner: [], over25: [], btts: [], notes: ["Market-centered replay plus xG/form shape when historically present."] },
    market_plus_similar_odds_history: { winner: [], over25: [], btts: [], notes: ["Market-centered replay plus similar-odds historical residuals."] },
    market_plus_team_market_residuals: { winner: [], over25: [], btts: [], notes: ["Market-centered replay plus team and league market residual tendencies."] },
    market_plus_injury_lineup: { winner: [], over25: [], btts: [], notes: ["Audit-only until injury and lineup history is dense enough."] },
    market_plus_schedule_venue_referee: { winner: [], over25: [], btts: [], notes: ["Market-centered replay plus schedule, venue, and referee residuals where coverage exists."] },
    market_plus_odds_movement_sharpness: { winner: [], over25: [], btts: [], notes: ["Audit-only unless chronological movement and sharp-vs-retail history is dense."] },
    full_residual_blend: { winner: [], over25: [], btts: [], notes: ["All passed residual groups combined; failed groups remain diagnostics-only."] }
  };
}

function addPredictionAblations(
  buckets: AblationBuckets,
  prediction: InternalPredictResponse,
  row: HistoricalDbRow,
  actual: "home" | "draw" | "away"
) {
  const overActual = row.homeGoals !== null && row.awayGoals !== null && row.homeGoals + row.awayGoals >= 3 ? 1 : 0;
  const bttsActual = row.homeGoals !== null && row.awayGoals !== null && row.homeGoals > 0 && row.awayGoals > 0 ? 1 : 0;
  const rowMarket = marketTripletFromRow(row);
  if (rowMarket) {
    for (const layer of ["market_only", "market_only_shin", "poisson_from_market_totals"] as const) {
      buckets[layer].winner.push({ probabilities: rowMarket, actual });
    }
  }
  const powerMarket = powerDevigTripletFromOdds(row);
  if (powerMarket) {
    buckets.market_only_power.winner.push({ probabilities: powerMarket, actual });
  }
  if (isProbability(row.fairOver25Probability)) {
    for (const layer of ["market_only", "market_only_shin", "market_only_power", "poisson_from_market_totals"] as const) {
      buckets[layer].over25.push({ probability: row.fairOver25Probability, actual: overActual, marketProbability: row.fairOver25Probability });
    }
  }
  if (isProbability(row.fairBttsProbability)) {
    for (const layer of ["market_only", "market_only_shin", "market_only_power"] as const) {
      buckets[layer].btts.push({ probability: row.fairBttsProbability, actual: bttsActual, marketProbability: row.fairBttsProbability });
    }
  }

  const marketMatrix = marketMatrixFromPrediction(prediction);
  if (marketMatrix) {
    buckets.market_dc.winner.push({ probabilities: marketMatrix.winner, actual });
    buckets.market_dc.over25.push({ probability: marketMatrix.over25, actual: overActual, marketProbability: row.fairOver25Probability ?? null });
    buckets.market_dc.btts.push({ probability: marketMatrix.btts, actual: bttsActual, marketProbability: row.fairBttsProbability ?? null });
  }

  const contextual = prediction.historicalEvidence?.blend.contextual;
  if (contextual) {
    buckets.xg_market_blend.winner.push({
      probabilities: { home: contextual.home, draw: contextual.draw, away: contextual.away },
      actual
    });
    buckets.market_plus_xg_form.winner.push({
      probabilities: { home: contextual.home, draw: contextual.draw, away: contextual.away },
      actual
    });
  }
  const historical = prediction.historicalEvidence?.blend.final;
  if (historical) {
    buckets.historical_odds.winner.push({
      probabilities: { home: historical.home, draw: historical.draw, away: historical.away },
      actual
    });
    buckets.market_plus_similar_odds_history.winner.push({
      probabilities: { home: historical.home, draw: historical.draw, away: historical.away },
      actual
    });
  }
  if (prediction.calibrationDiagnostics?.over25?.rawProbability !== undefined) {
    buckets.gated_blend.over25.push({
      probability: prediction.calibrationDiagnostics.over25.rawProbability,
      actual: overActual,
      marketProbability: row.fairOver25Probability ?? null
    });
  }
  if (prediction.calibrationDiagnostics?.btts?.rawProbability !== undefined) {
    buckets.gated_blend.btts.push({
      probability: prediction.calibrationDiagnostics.btts.rawProbability,
      actual: bttsActual,
      marketProbability: row.fairBttsProbability ?? null
    });
  }
  const gatedWinner = prediction.historicalEvidence?.blend.final;
  if (gatedWinner) {
    buckets.gated_blend.winner.push({
      probabilities: { home: gatedWinner.home, draw: gatedWinner.draw, away: gatedWinner.away },
      actual
    });
  }

  for (const layer of [
    "calibrated_gated_blend",
    "context_residuals",
    "external_prediction",
    "full_engine",
    "market_plus_team_market_residuals",
    "market_plus_injury_lineup",
    "market_plus_schedule_venue_referee",
    "market_plus_odds_movement_sharpness",
    "full_residual_blend"
  ] as const) {
    buckets[layer].winner.push({ probabilities: predictionWinnerTriplet(prediction), actual });
    buckets[layer].over25.push({ probability: prediction.marketReport.over25, actual: overActual, marketProbability: row.fairOver25Probability ?? null });
    buckets[layer].btts.push({ probability: prediction.marketReport.btts, actual: bttsActual, marketProbability: row.fairBttsProbability ?? null });
  }
  for (const layer of ["market_plus_xg_form", "market_plus_similar_odds_history"] as const) {
    buckets[layer].over25.push({ probability: prediction.marketReport.over25, actual: overActual, marketProbability: row.fairOver25Probability ?? null });
    buckets[layer].btts.push({ probability: prediction.marketReport.btts, actual: bttsActual, marketProbability: row.fairBttsProbability ?? null });
  }
}

function summarizeAblationBuckets(buckets: AblationBuckets, calibrationBins: number) {
  return Object.fromEntries(
    Object.entries(buckets).map(([layer, samples]) => {
      const winner = summarizeMulticlassSamples(samples.winner, calibrationBins);
      const over25 = summarizeBinarySamples(samples.over25, calibrationBins);
      const btts = summarizeBinarySamples(samples.btts, calibrationBins);
      const sampleSize = Math.max(winner.sampleSize, over25.sampleSize, btts.sampleSize);
      return [
        layer,
        {
          status: sampleSize > 0 ? "reported" : "unavailable",
          notes: samples.notes,
          markets: { winner, over25, btts }
        }
      ];
    })
  );
}

const RESIDUAL_GROUPS = [
  "xg_form",
  "similar_odds_history",
  "team_market_residuals",
  "schedule_venue_referee",
  "injury_lineup",
  "odds_movement_sharpness",
  "full_residual_blend"
] as const;

type ResidualFeatureGroup = typeof RESIDUAL_GROUPS[number];

const RESIDUAL_GROUP_TO_LAYER: Record<ResidualFeatureGroup, AblationLayer> = {
  xg_form: "market_plus_xg_form",
  similar_odds_history: "market_plus_similar_odds_history",
  team_market_residuals: "market_plus_team_market_residuals",
  schedule_venue_referee: "market_plus_schedule_venue_referee",
  injury_lineup: "market_plus_injury_lineup",
  odds_movement_sharpness: "market_plus_odds_movement_sharpness",
  full_residual_blend: "full_residual_blend"
};

const RESIDUAL_GROUP_AUDIT_FLAGS: Record<ResidualFeatureGroup, { liveBacked?: boolean; expectedSparse?: boolean }> = {
  xg_form: {},
  similar_odds_history: {},
  team_market_residuals: {},
  schedule_venue_referee: {},
  injury_lineup: { liveBacked: true, expectedSparse: true },
  odds_movement_sharpness: { liveBacked: true, expectedSparse: true },
  full_residual_blend: {}
};

const RESIDUAL_FEATURE_SCHEMAS: ResidualFeatureSchema[] = [
  {
    group: "xg_form",
    features: ["xg_form_edge", "xg_reversion_edge", "xg_reversion_confidence", "xg_source_quality"],
    maxAllowedTilt: { winner: 0.18, over25: 0.24, btts: 0.20 }
  },
  {
    group: "similar_odds_history",
    features: ["similar_odds_ess", "historical_evidence_strength", "historical_fallback_weight", "historical_edge", "market_top_probability"],
    maxAllowedTilt: { winner: 0.16, over25: 0.20, btts: 0.18 }
  },
  {
    group: "team_market_residuals",
    features: ["team_market_home_lambda_delta", "team_market_away_lambda_delta", "market_entropy", "league_home_edge"],
    maxAllowedTilt: { winner: 0.14, over25: 0.16, btts: 0.14 }
  },
  {
    group: "schedule_venue_referee",
    features: ["rest_edge", "motivation_edge", "venue_home_edge", "referee_home_bias", "travel_stress_edge", "kickoff_home_adjustment"],
    maxAllowedTilt: { winner: 0.14, over25: 0.18, btts: 0.14 }
  },
  {
    group: "injury_lineup",
    features: ["home_xi_delta", "away_xi_delta", "home_availability_penalty", "away_availability_penalty"],
    auditOnly: true,
    expectedSparse: true,
    maxAllowedTilt: { winner: 0.10, over25: 0.10, btts: 0.08 },
    confidenceCap: { winner: 0.24, over25: 0.24, btts: 0.20 }
  },
  {
    group: "odds_movement_sharpness",
    features: ["market_movement_strength", "bookmaker_disagreement", "sharp_retail_disagreement", "liquidity_proxy", "exchange_support"],
    auditOnly: true,
    expectedSparse: true,
    maxAllowedTilt: { winner: 0.10, over25: 0.10, btts: 0.08 },
    confidenceCap: { winner: 0.24, over25: 0.24, btts: 0.20 }
  },
  {
    group: "full_residual_blend",
    features: [
      "xg_form_edge",
      "xg_reversion_edge",
      "similar_odds_ess",
      "historical_evidence_strength",
      "historical_fallback_weight",
      "team_market_home_lambda_delta",
      "team_market_away_lambda_delta",
      "rest_edge",
      "motivation_edge",
      "venue_home_edge",
      "referee_home_bias"
    ],
    maxAllowedTilt: { winner: 0.22, over25: 0.30, btts: 0.22 }
  }
];

const PHASE_RESIDUAL_FEATURE_SCHEMAS: ResidualFeatureSchema[] = [
  {
    group: "phase1_competition_venue_referee_reversion",
    features: [
      "competition_state_edge",
      "competition_goals_adjustment",
      "venue_home_edge",
      "venue_cards_adjustment",
      "referee_home_bias_adjustment",
      "penalty_goal_adjustment",
      "var_penalty_adjustment",
      "referee_penalty_confidence",
      "xg_results_reversion_edge",
      "xg_results_goals_adjustment",
      "xg_results_confidence"
    ],
    maxAllowedTilt: { winner: 0.12, over25: 0.16, btts: 0.12 },
    confidenceCap: { winner: 0.3, over25: 0.3, btts: 0.24 }
  },
  {
    group: "phase2_travel_tactical_regime",
    features: [
      "travel_stress_edge",
      "travel_goals_adjustment",
      "travel_cards_adjustment",
      "congestion_load_adjustment",
      "tactical_matchup_edge",
      "tactical_goals_adjustment",
      "tactical_corner_adjustment",
      "tactical_cards_adjustment",
      "regime_instability_index",
      "regime_goals_adjustment",
      "regime_rotation_adjustment"
    ],
    maxAllowedTilt: { winner: 0.12, over25: 0.16, btts: 0.12 },
    confidenceCap: { winner: 0.3, over25: 0.3, btts: 0.24 }
  },
  {
    group: "phase3a_h2h_open_play_set_piece",
    features: [
      "h2h_continuity_confidence",
      "h2h_goal_adjustment",
      "h2h_corner_adjustment",
      "h2h_card_adjustment",
      "h2h_winner_edge",
      "open_play_goal_adjustment",
      "set_piece_proxy_goal_adjustment",
      "set_piece_proxy_corner_adjustment",
      "set_piece_proxy_confidence",
      "open_play_set_piece_split_confidence",
      "set_piece_goal_adjustment",
      "set_piece_corner_adjustment"
    ],
    maxAllowedTilt: { winner: 0.12, over25: 0.16, btts: 0.12 },
    confidenceCap: { winner: 0.3, over25: 0.3, btts: 0.24 }
  },
  {
    group: "low_impact_crowd_logistics",
    features: [
      "occupancy_pct",
      "crowd_home_edge_multiplier",
      "crowd_neutralized",
      "kickoff_local_hour",
      "kickoff_goals_adjustment",
      "kickoff_home_adjustment",
      "time_zones_crossed",
      "eastward_hours",
      "eastward_card_adjustment",
      "referee_crowd_bias_adjustment"
    ],
    expectedSparse: true,
    maxAllowedTilt: { winner: 0.08, over25: 0.10, btts: 0.08 },
    confidenceCap: { winner: 0.24, over25: 0.24, btts: 0.2 }
  }
];

function buildResidualModelTrainingReport(
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>,
  args: Args
) {
  const trainingRows = (engineReplay as { residualTrainingRows?: ResidualFeatureRow[] }).residualTrainingRows ?? [];
  if (engineReplay.status !== "completed" || trainingRows.length === 0) {
    return trainChronologicalResidualModels([], RESIDUAL_FEATURE_SCHEMAS, {
      minTrainRows: Math.max(30, Math.min(120, args.minEngineArtifactSamples)),
      minSamples: args.minEngineArtifactSamples,
      calibrationBins: args.calibrationBins
    });
  }
  return trainChronologicalResidualModels(trainingRows, RESIDUAL_FEATURE_SCHEMAS, {
    minTrainRows: Math.max(30, Math.min(120, Math.floor(args.minEngineArtifactSamples * 0.4))),
    minSamples: args.minEngineArtifactSamples,
    calibrationBins: args.calibrationBins,
    ridgeLambda: 24,
    coefficientFloor: 0.001,
    targetClip: 1.1
  });
}

function buildResidualTrainingDatasetSummary(
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>,
  trainingReport: ReturnType<typeof buildResidualModelTrainingReport>
) {
  const rows = (engineReplay as { residualTrainingRows?: ResidualFeatureRow[] }).residualTrainingRows ?? [];
  return {
    schemaVersion: 1,
    rowCount: rows.length,
    chronological: trainingReport.chronological,
    leakageViolations: trainingReport.leakageViolations.slice(0, 20),
    markets: countBy(rows, (row) => row.market),
    groups: countBy(rows, (row) => row.group),
    leagues: countBy(rows, (row) => row.league),
    seasonBands: countBy(rows, (row) => row.seasonBand),
    columns: {
      identity: ["id", "date", "league", "seasonBand", "market", "group"],
      baseline: ["marketProbability", "marketProbabilities"],
      target: ["actual"],
      audit: ["coverage", "derivedMarketBaseline", "auditOnly"],
      features: Array.from(new Set(RESIDUAL_FEATURE_SCHEMAS.flatMap((schema) => schema.features))).sort()
    },
    sampleRows: rows.slice(0, 10)
  };
}

function buildPhaseResidualReport(
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>,
  args: Args
) {
  const rows = (engineReplay as { phaseResidualTrainingRows?: ResidualFeatureRow[] }).phaseResidualTrainingRows ?? [];
  return buildPhaseResidualBacktestReport(rows, PHASE_RESIDUAL_FEATURE_SCHEMAS, {
    minTrainRows: Math.max(30, Math.min(120, Math.floor(args.minEngineArtifactSamples * 0.4))),
    minSamples: args.minEngineArtifactSamples,
    calibrationBins: args.calibrationBins,
    ridgeLambda: 24,
    coefficientFloor: 0.001,
    targetClip: 0.9
  });
}

function buildLegacyVsCurrentReport(
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>,
  residualTrainingReport: ReturnType<typeof buildResidualModelTrainingReport>
) {
  const ablations = isRecord(engineReplay.ablationReport) ? engineReplay.ablationReport : {};
  const layerMetrics = (layer: string) => {
    const value = ablations[layer];
    return isRecord(value) && isRecord(value.markets) ? value.markets : null;
  };
  return {
    schemaVersion: 1,
    purpose: "Compare old freer movement proxies, current market-safe output, and residual-trained candidates against the same-row market baseline.",
    preMarketStyle: {
      status: layerMetrics("xg_market_blend") ? "reported" : "unavailable",
      proxyLayers: {
        xg_market_blend: layerMetrics("xg_market_blend"),
        historical_odds: layerMetrics("historical_odds"),
        gated_blend: layerMetrics("gated_blend")
      },
      note: "These are replay proxies for the earlier freer model movement; they are not promoted unless gates pass."
    },
    currentMarketSafe: {
      status: engineReplay.status,
      markets: engineReplay.markets
    },
    residualTrainedCandidates: residualTrainingReport.candidates,
    conclusion: summarizeLegacyVsCurrentConclusion(engineReplay, residualTrainingReport)
  };
}

function summarizeLegacyVsCurrentConclusion(
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>,
  residualTrainingReport: ReturnType<typeof buildResidualModelTrainingReport>
) {
  if (engineReplay.status !== "completed") {
    return "Current-engine replay did not complete, so legacy/current/residual comparison is diagnostic only.";
  }
  const passedResiduals = Object.values(residualTrainingReport.candidates).flatMap((groups) =>
    Object.values(groups).filter((candidate) => candidate.gate.passed)
  );
  if (passedResiduals.length === 0) {
    return "No residual candidate passed the chronological same-row market gate; live movement remains held to market-safe behavior.";
  }
  return `${passedResiduals.length} residual candidate(s) passed; only those groups may move live probabilities.`;
}

function buildResidualTrainingRows(
  row: HistoricalDbRow,
  prediction: InternalPredictResponse,
  actual: "home" | "draw" | "away"
): ResidualFeatureRow[] {
  const season = residualSeasonBand(row.date);
  const features = residualFeatureValues(row, prediction);
  const observation = buildResidualCoverageObservation(row, prediction);
  const base = {
    id: row.id,
    date: row.date,
    league: row.league,
    seasonBand: season,
    features
  };
  const rows: ResidualFeatureRow[] = [];
  const marketTriplet = marketTripletFromRow(row);
  const overActual = row.homeGoals !== null && row.awayGoals !== null && row.homeGoals + row.awayGoals >= 3 ? 1 : 0;
  const bttsActual = row.homeGoals !== null && row.awayGoals !== null && row.homeGoals > 0 && row.awayGoals > 0 ? 1 : 0;
  for (const schema of RESIDUAL_FEATURE_SCHEMAS) {
    const group = schema.group;
    const coverage = residualGroupCoverage(group as ResidualFeatureGroup, observation);
    if (marketTriplet) {
      rows.push({
        ...base,
        group,
        market: "winner",
        actual,
        marketProbabilities: marketTriplet,
        coverage,
        auditOnly: schema.auditOnly
      });
    }
    if (isProbability(row.fairOver25Probability)) {
      rows.push({
        ...base,
        group,
        market: "over25",
        actual: overActual,
        marketProbability: row.fairOver25Probability,
        coverage,
        auditOnly: schema.auditOnly
      });
    }
    if (isProbability(row.fairBttsProbability)) {
      rows.push({
        ...base,
        group,
        market: "btts",
        actual: bttsActual,
        marketProbability: row.fairBttsProbability,
        coverage,
        derivedMarketBaseline: !isProbability(row.directFairBttsProbability),
        auditOnly: schema.auditOnly
      });
    }
  }
  return rows;
}

function buildPhaseResidualTrainingRows(
  row: HistoricalDbRow,
  prediction: InternalPredictResponse,
  actual: "home" | "draw" | "away"
): ResidualFeatureRow[] {
  const season = residualSeasonBand(row.date);
  const features = phaseResidualFeatureValues(prediction);
  const base = {
    id: row.id,
    date: row.date,
    league: row.league,
    seasonBand: season,
    features
  };
  const rows: ResidualFeatureRow[] = [];
  const marketTriplet = marketTripletFromRow(row);
  const overActual = row.homeGoals !== null && row.awayGoals !== null && row.homeGoals + row.awayGoals >= 3 ? 1 : 0;
  const bttsActual = row.homeGoals !== null && row.awayGoals !== null && row.homeGoals > 0 && row.awayGoals > 0 ? 1 : 0;

  for (const schema of PHASE_RESIDUAL_FEATURE_SCHEMAS) {
    const coverage = phaseResidualGroupCoverage(schema.group, prediction);
    if (marketTriplet) {
      rows.push({
        ...base,
        group: schema.group,
        market: "winner",
        actual,
        marketProbabilities: marketTriplet,
        coverage
      });
    }
    if (isProbability(row.fairOver25Probability)) {
      rows.push({
        ...base,
        group: schema.group,
        market: "over25",
        actual: overActual,
        marketProbability: row.fairOver25Probability,
        coverage
      });
    }
    if (isProbability(row.fairBttsProbability)) {
      rows.push({
        ...base,
        group: schema.group,
        market: "btts",
        actual: bttsActual,
        marketProbability: row.fairBttsProbability,
        derivedMarketBaseline: !isProbability(row.directFairBttsProbability),
        coverage
      });
    }
  }
  return rows;
}

function residualFeatureValues(row: HistoricalDbRow, prediction: InternalPredictResponse): Record<string, number> {
  const summary = prediction.featureSummary;
  const nv = (value: unknown) => numberValue(value) ?? 0;
  const marketTop = Math.max(row.fairHomeProbability ?? 0, row.fairDrawProbability ?? 0, row.fairAwayProbability ?? 0);
  const marketEntropy = entropy([row.fairHomeProbability, row.fairDrawProbability, row.fairAwayProbability].flatMap((value) => isProbability(value) ? [value] : []));
  const probabilityModel = prediction.probabilityModel;
  const marketHomeLambda = probabilityModel.marketHomeLambda ?? probabilityModel.homeLambda;
  const marketAwayLambda = probabilityModel.marketAwayLambda ?? probabilityModel.awayLambda;
  return {
    xg_form_edge: nv(summary.homeFormScore) - nv(summary.awayFormScore),
    xg_reversion_edge: nv(summary.xgResultsReversionEdge),
    xg_reversion_confidence: nv(summary.xgResultsConfidence),
    xg_source_quality: xgSourceQuality(summary),
    similar_odds_ess: nv(prediction.historicalEvidence?.uncertainty.effectiveSampleSize),
    historical_evidence_strength: nv(summary.historicalEvidenceStrength),
    historical_fallback_weight: nv(summary.historicalFallbackWeight),
    historical_edge: nv(summary.historicalEdge),
    market_top_probability: marketTop,
    team_market_home_lambda_delta: Math.log(Math.max(probabilityModel.homeLambda, 0.05) / Math.max(marketHomeLambda, 0.05)),
    team_market_away_lambda_delta: Math.log(Math.max(probabilityModel.awayLambda, 0.05) / Math.max(marketAwayLambda, 0.05)),
    market_entropy: marketEntropy,
    league_home_edge: nv(summary.avgHomeImpliedProbability) - nv(summary.avgAwayImpliedProbability),
    rest_edge: nv(summary.restEdge),
    motivation_edge: nv(summary.motivationEdge),
    venue_home_edge: nv(summary.venueHomeEdge),
    referee_home_bias: nv(summary.refereeHomeBiasAdjustment),
    travel_stress_edge: nv(summary.travelStressEdge),
    kickoff_home_adjustment: nv(summary.kickoffHomeAdjustment),
    home_xi_delta: nv(summary.homeXiStrengthDelta),
    away_xi_delta: nv(summary.awayXiStrengthDelta),
    home_availability_penalty: nv(summary.homeAvailabilityPenalty),
    away_availability_penalty: nv(summary.awayAvailabilityPenalty),
    market_movement_strength: nv(summary.marketMovementStrength),
    bookmaker_disagreement: nv(summary.bookmakerDisagreement),
    sharp_retail_disagreement: nv(summary.sharpRetailDisagreement),
    liquidity_proxy: nv(summary.liquidityProxy),
    exchange_support: nv(summary.exchangeSupport)
  };
}

function phaseResidualFeatureValues(prediction: InternalPredictResponse): Record<string, number> {
  const summary = prediction.featureSummary;
  const nv = (value: unknown) => numberValue(value) ?? 0;
  const bool = (value: unknown) => value === true ? 1 : 0;
  return {
    competition_state_edge: nv(summary.competitionStateEdge),
    competition_goals_adjustment: nv(summary.competitionGoalsAdjustment),
    venue_home_edge: nv(summary.venueHomeEdge),
    venue_cards_adjustment: nv(summary.venueCardsAdjustment),
    referee_home_bias_adjustment: nv(summary.refereeHomeBiasAdjustment),
    penalty_goal_adjustment: nv(summary.penaltyGoalAdjustment),
    var_penalty_adjustment: nv(summary.varPenaltyAdjustment),
    referee_penalty_confidence: nv(summary.refereePenaltyConfidence),
    xg_results_reversion_edge: nv(summary.xgResultsReversionEdge),
    xg_results_goals_adjustment: nv(summary.xgResultsGoalsAdjustment),
    xg_results_confidence: nv(summary.xgResultsConfidence),
    travel_stress_edge: nv(summary.travelStressEdge),
    travel_goals_adjustment: nv(summary.travelGoalsAdjustment),
    travel_cards_adjustment: nv(summary.travelCardsAdjustment),
    congestion_load_adjustment: nv(summary.congestionLoadAdjustment),
    tactical_matchup_edge: nv(summary.tacticalMatchupEdge),
    tactical_goals_adjustment: nv(summary.tacticalGoalsAdjustment),
    tactical_corner_adjustment: nv(summary.tacticalCornerAdjustment),
    tactical_cards_adjustment: nv(summary.tacticalCardsAdjustment),
    regime_instability_index: nv(summary.regimeInstabilityIndex),
    regime_goals_adjustment: nv(summary.regimeGoalsAdjustment),
    regime_rotation_adjustment: nv(summary.regimeRotationAdjustment),
    h2h_continuity_confidence: nv(summary.h2hContinuityConfidence),
    h2h_goal_adjustment: nv(summary.h2hGoalAdjustment),
    h2h_corner_adjustment: nv(summary.h2hCornerAdjustment),
    h2h_card_adjustment: nv(summary.h2hCardAdjustment),
    h2h_winner_edge: nv(summary.h2hWinnerEdge),
    open_play_goal_adjustment: nv(summary.openPlayGoalAdjustment),
    set_piece_proxy_goal_adjustment: nv(summary.setPieceProxyGoalAdjustment),
    set_piece_proxy_corner_adjustment: nv(summary.setPieceProxyCornerAdjustment),
    set_piece_proxy_confidence: nv(summary.setPieceProxyConfidence),
    open_play_set_piece_split_confidence: nv(summary.openPlaySetPieceSplitConfidence),
    set_piece_goal_adjustment: nv(summary.setPieceGoalAdjustment),
    set_piece_corner_adjustment: nv(summary.setPieceCornerAdjustment),
    occupancy_pct: nv(summary.occupancyPct),
    crowd_home_edge_multiplier: nv(summary.crowdHomeEdgeMultiplier),
    crowd_neutralized: bool(summary.crowdNeutralized),
    kickoff_local_hour: nv(summary.kickoffLocalHour),
    kickoff_goals_adjustment: nv(summary.kickoffGoalsAdjustment),
    kickoff_home_adjustment: nv(summary.kickoffHomeAdjustment),
    time_zones_crossed: nv(summary.timeZonesCrossed),
    eastward_hours: nv(summary.eastwardHours),
    eastward_card_adjustment: nv(summary.eastwardCardAdjustment),
    referee_crowd_bias_adjustment: nv(summary.refereeCrowdBiasAdjustment)
  };
}

function entropy(probabilities: number[]) {
  if (probabilities.length === 0) {
    return 0;
  }
  return -probabilities.reduce((sum, probability) => sum + probability * Math.log(Math.max(probability, 1e-9)), 0);
}

function xgSourceQuality(summary: InternalPredictResponse["featureSummary"]) {
  if ((summary.xgResultsConfidence ?? 0) > 0) {
    return summary.xgResultsConfidence ?? 0;
  }
  if ((summary.homeGoalkeeperConfidence ?? 0) > 0 || (summary.awayGoalkeeperConfidence ?? 0) > 0) {
    return ((summary.homeGoalkeeperConfidence ?? 0) + (summary.awayGoalkeeperConfidence ?? 0)) / 2;
  }
  return summary.missingBlocks.includes("form") ? 0 : 0.35;
}

function residualSeasonBand(date: Date | string) {
  const year = new Date(date).getUTCFullYear();
  if (!Number.isFinite(year)) {
    return "unknown";
  }
  return `${year}`;
}

function residualGroupCoverage(group: ResidualFeatureGroup, observation: ResidualCoverageObservation) {
  return {
    status: ({
      xg_form: observation.xgForm,
      similar_odds_history: observation.similarOddsHistory,
      team_market_residuals: observation.teamMarketResiduals,
      schedule_venue_referee: observation.scheduleVenueReferee,
      injury_lineup: observation.injuryLineup,
      odds_movement_sharpness: observation.oddsMovementSharpness,
      full_residual_blend: observation.marketOnly ? "dense" : "sparse"
    } as Record<ResidualFeatureGroup, string>)[group],
    liveBacked: observation.liveBackedGroups.includes(group),
    derived: observation.derivedGroups.includes(group),
    missing: observation.missingGroups.includes(group)
  };
}

function phaseResidualGroupCoverage(group: string, prediction: InternalPredictResponse) {
  const summary = prediction.featureSummary;
  const nv = (value: unknown) => numberValue(value) ?? 0;
  const active = (...values: unknown[]) => values.some((value) => Math.abs(nv(value)) > 0.0001);
  const skippedSignals = phaseResidualSkippedSignals(group, summary.phase3SkippedSignals ?? []);
  let status: "dense" | "sparse" | "missing";

  if (group === "phase1_competition_venue_referee_reversion") {
    const hasConfidence = nv(summary.refereePenaltyConfidence) > 0 || nv(summary.xgResultsConfidence) > 0;
    status = hasConfidence
      ? "dense"
      : active(summary.competitionStateEdge, summary.venueHomeEdge, summary.refereeHomeBiasAdjustment, summary.varPenaltyAdjustment, summary.xgResultsReversionEdge)
        ? "sparse"
        : "missing";
  } else if (group === "phase2_travel_tactical_regime") {
    const hasCoreSignal = active(summary.travelStressEdge, summary.tacticalMatchupEdge) || nv(summary.regimeInstabilityIndex) > 0;
    status = hasCoreSignal
      ? "dense"
      : active(summary.travelGoalsAdjustment, summary.tacticalGoalsAdjustment, summary.regimeGoalsAdjustment, summary.regimeRotationAdjustment)
        ? "sparse"
        : "missing";
  } else if (group === "phase3a_h2h_open_play_set_piece") {
    const hasConfidence = nv(summary.h2hContinuityConfidence) > 0 || nv(summary.openPlaySetPieceSplitConfidence) > 0;
    status = hasConfidence
      ? "dense"
      : active(summary.h2hWinnerEdge, summary.h2hGoalAdjustment, summary.openPlayGoalAdjustment, summary.setPieceProxyGoalAdjustment, summary.setPieceGoalAdjustment)
        ? "sparse"
        : "missing";
  } else {
    const hasContext = summary.occupancyPct !== null && summary.occupancyPct !== undefined
      || summary.kickoffLocalHour !== null && summary.kickoffLocalHour !== undefined
      || summary.timeZonesCrossed !== null && summary.timeZonesCrossed !== undefined;
    status = hasContext
      ? "dense"
      : active(summary.kickoffHomeAdjustment, summary.eastwardCardAdjustment, summary.refereeCrowdBiasAdjustment) || summary.crowdNeutralized === true
        ? "sparse"
        : "missing";
  }

  return {
    status,
    skippedSignals
  };
}

function phaseResidualSkippedSignals(group: string, skippedSignals: string[]) {
  if (group === "phase3a_h2h_open_play_set_piece") {
    return skippedSignals.filter((signal) => signal.startsWith("h2h_") || signal.includes("set_piece") || signal.includes("open_play"));
  }
  if (group === "low_impact_crowd_logistics") {
    return skippedSignals.filter((signal) => signal.startsWith("crowd_") || signal.includes("kickoff") || signal.includes("travel"));
  }
  return [];
}

function buildResidualFeatureAudit(input: {
  rows: HistoricalDbRow[];
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>;
  minSamples: number;
  residualModelTraining: ReturnType<typeof buildResidualModelTrainingReport>;
}) {
  const fitEvaluatedRows = (input.engineReplay as { fitEvaluatedRows?: number }).fitEvaluatedRows;
  const chronologicalSampleSize = fitEvaluatedRows ?? input.engineReplay.evaluatedRows ?? 0;
  const replayCoverage = (input.engineReplay as { residualCoverage?: ResidualCoverageObservation[] }).residualCoverage ?? [];
  const coverage = buildFeatureGroupCoverage(input.rows, replayCoverage, chronologicalSampleSize);
  const layerReport = isRecord(input.engineReplay.ablationReport) ? input.engineReplay.ablationReport : {};
  const marketOnly: Record<string, unknown> = isRecord(layerReport.market_only) && isRecord(layerReport.market_only.markets)
    ? layerReport.market_only.markets
    : {};
  const gates: Record<PrimaryMarket, Record<string, ResidualGateStatus>> = {
    winner: {},
    over25: {},
    btts: {}
  };
  const groups: Record<string, Record<PrimaryMarket, ResidualGateStatus & { layer: string; coverage: unknown; training: unknown }>> = {};

  for (const group of RESIDUAL_GROUPS) {
    const layer = RESIDUAL_GROUP_TO_LAYER[group];
    const metrics: Record<string, unknown> = isRecord(layerReport[layer]) && isRecord(layerReport[layer].markets)
      ? layerReport[layer].markets
      : {};
    groups[group] = {} as Record<PrimaryMarket, ResidualGateStatus & { layer: string; coverage: unknown; training: unknown }>;
    for (const market of ["winner", "over25", "btts"] as const) {
      const baseline = metricFromUnknown(marketOnly[market]);
      const candidate = metricFromUnknown(metrics[market]);
      const trainedCandidate = input.residualModelTraining.candidates[market]?.[group];
      const gate = trainedCandidate?.gate ?? residualGateFromMetrics({
        market,
        group,
        baseline,
        candidate,
        coverage: coverage.groups[group],
        chronologicalSampleSize,
        minSamples: input.minSamples
      });
      gates[market][group] = gate;
      groups[group][market] = {
        ...gate,
        layer,
        coverage: coverage.groups[group],
        training: trainedCandidate
          ? {
              marketMetrics: trainedCandidate.marketMetrics,
              residualMetrics: trainedCandidate.residualMetrics,
              featureCoverage: trainedCandidate.featureCoverage
            }
          : null
      };
    }
  }

  return {
    schemaVersion: 1,
    chronologicalSampleSize,
    minSamples: input.minSamples,
    coverage,
    groups,
    residualGates: gates,
    residualModels: input.residualModelTraining.residualModels,
    notes: [
      "Residual groups are promoted only when their chronological replay beats the same-row market layer on Brier and log loss without material ECE regression.",
      "Sparse or live-backed groups stay audit-only and do not raise confidence until artifact residualGates mark them passed."
    ]
  };
}

function residualGatesFromArtifact(value: unknown): Partial<Record<PrimaryMarket, Record<string, ResidualGateStatus>>> {
  if (!isRecord(value)) {
    return {};
  }
  const gates: Partial<Record<PrimaryMarket, Record<string, ResidualGateStatus>>> = {};
  for (const market of ["winner", "over25", "btts"] as const) {
    const marketValue = value[market];
    if (isRecord(marketValue)) {
      gates[market] = marketValue as Record<string, ResidualGateStatus>;
    }
  }
  return gates;
}

function residualModelsFromArtifact(value: unknown): Partial<Record<PrimaryMarket, Record<string, ResidualModelArtifact>>> {
  if (!isRecord(value)) {
    return {};
  }
  const models: Partial<Record<PrimaryMarket, Record<string, ResidualModelArtifact>>> = {};
  for (const market of ["winner", "over25", "btts"] as const) {
    const marketValue = value[market];
    if (isRecord(marketValue)) {
      models[market] = marketValue as Record<string, ResidualModelArtifact>;
    }
  }
  return models;
}

function buildFeatureGroupCoverage(
  rows: HistoricalDbRow[],
  observations: ResidualCoverageObservation[],
  chronologicalSampleSize: number
) {
  const denominator = Math.max(chronologicalSampleSize || rows.length, 1);
  const directBttsRows = rows.filter((row) => isProbability(row.directFairBttsProbability)).length;
  const derivedBttsRows = rows.filter((row) => !isProbability(row.directFairBttsProbability) && isProbability(row.derivedFairBttsProbability)).length;
  const rowsWithOver25 = rows.filter((row) => isProbability(row.fairOver25Probability)).length;
  const rowsWithWinner = rows.filter((row) => marketTripletFromRow(row) !== null).length;

  const observationCoverage = (group: keyof ResidualCoverageObservation, denseValues = new Set(["dense"])) => {
    const known = observations.filter((item) => denseValues.has(String(item[group]))).length;
    const sparse = observations.filter((item) => String(item[group]) === "sparse").length;
    const missing = Math.max(observations.length - known - sparse, 0);
    return {
      denseRows: known,
      sparseRows: sparse,
      missingRows: missing,
      denseShare: round4(known / Math.max(observations.length, 1)),
      sparseShare: round4(sparse / Math.max(observations.length, 1)),
      missingShare: round4(missing / Math.max(observations.length, 1))
    };
  };

  return {
    markets: {
      winner: { rows: rowsWithWinner, share: round4(rowsWithWinner / Math.max(rows.length, 1)) },
      over25: { rows: rowsWithOver25, share: round4(rowsWithOver25 / Math.max(rows.length, 1)) },
      btts: {
        directRows: directBttsRows,
        derivedRows: derivedBttsRows,
        directShare: round4(directBttsRows / Math.max(rows.length, 1)),
        derivedShare: round4(derivedBttsRows / Math.max(rows.length, 1)),
        baselineRows: directBttsRows + derivedBttsRows
      }
    },
    groups: {
      xg_form: observationCoverage("xgForm"),
      similar_odds_history: observationCoverage("similarOddsHistory"),
      team_market_residuals: observationCoverage("teamMarketResiduals", new Set(["dense", "sparse"])),
      schedule_venue_referee: observationCoverage("scheduleVenueReferee", new Set(["dense", "sparse"])),
      injury_lineup: { ...observationCoverage("injuryLineup"), expectedRole: "audit_only_until_historical_lineup_support" },
      odds_movement_sharpness: { ...observationCoverage("oddsMovementSharpness"), expectedRole: "audit_only_until_historical_movement_support" },
      full_residual_blend: {
        denseRows: observations.length,
        sparseRows: 0,
        missingRows: Math.max(denominator - observations.length, 0),
        denseShare: round4(observations.length / denominator),
        sparseShare: 0,
        missingShare: round4(Math.max(denominator - observations.length, 0) / denominator)
      }
    }
  };
}

function residualGateFromMetrics(input: {
  market: PrimaryMarket;
  group: ResidualFeatureGroup;
  baseline: MarketMetricSummary | null;
  candidate: MarketMetricSummary | null;
  coverage: unknown;
  chronologicalSampleSize: number;
  minSamples: number;
}): ResidualGateStatus {
  const reasons: string[] = [];
  const flags = RESIDUAL_GROUP_AUDIT_FLAGS[input.group];
  if (!input.baseline || input.baseline.sampleSize === 0) {
    reasons.push("same-row market baseline is missing");
  }
  if (!input.candidate || input.candidate.sampleSize === 0) {
    reasons.push("residual layer has no chronological samples");
  }
  const sampleSize = input.candidate?.sampleSize ?? 0;
  if (sampleSize < input.minSamples) {
    reasons.push(`sample size ${sampleSize} below ${input.minSamples}`);
  }
  const brierDelta = input.baseline && input.candidate ? round4(input.baseline.brierScore - input.candidate.brierScore) : null;
  const logLossDelta = input.baseline && input.candidate ? round4(input.baseline.logLoss - input.candidate.logLoss) : null;
  const eceDelta = input.baseline && input.candidate ? round4(input.baseline.expectedCalibrationError - input.candidate.expectedCalibrationError) : null;
  if (brierDelta !== null && brierDelta <= 0) {
    reasons.push(`Brier delta ${brierDelta} does not beat market`);
  }
  if (logLossDelta !== null && logLossDelta <= 0) {
    reasons.push(`log-loss delta ${logLossDelta} does not beat market`);
  }
  if (eceDelta !== null && eceDelta < -0.01) {
    reasons.push(`ECE delta ${eceDelta} worsens beyond tolerance`);
  }
  if (flags.liveBacked) {
    reasons.push("feature group is live/current-backed and lacks deep chronological history");
  }
  if (input.market === "btts") {
    const bttsCoverage = isRecord(input.coverage) ? null : null;
    void bttsCoverage;
  }
  const passed = reasons.length === 0;
  const confidenceCap = residualConfidenceCap(input.market, sampleSize, brierDelta, eceDelta, flags.expectedSparse);
  return {
    status: passed ? "passed" : "failed",
    passed,
    sampleSize,
    brierDelta,
    logLossDelta,
    eceDelta,
    maxAllowedTilt: passed ? residualMaxTilt(input.market, brierDelta) : 0,
    confidenceCap: passed ? confidenceCap : input.market === "btts" ? Math.min(confidenceCap, 0.2) : 0.2,
    reason: passed
      ? "Chronological residual group beat the same-row market baseline out-of-fold."
      : reasons.join("; ")
  };
}

function residualMaxTilt(market: PrimaryMarket, brierDelta: number | null) {
  const base = market === "winner" ? 0.35 : 0.5;
  const skill = Math.max(brierDelta ?? 0, 0);
  return round4(Math.min(base, base * (0.35 + Math.min(skill * 18, 0.65))));
}

function residualConfidenceCap(market: PrimaryMarket, sampleSize: number, brierDelta: number | null, eceDelta: number | null, sparse = false) {
  const sampleSupport = clamp(sampleSize / 2000, 0, 1);
  const skillSupport = clamp((brierDelta ?? 0) * 20, 0, 1);
  const calibrationSupport = clamp(0.7 + Math.max(eceDelta ?? 0, 0) * 5, 0, 1);
  const cap = 0.2 + 0.18 * sampleSupport + 0.14 * skillSupport + 0.08 * calibrationSupport;
  const marketCap = market === "btts" ? 0.42 : 0.6;
  return round4(Math.min(cap, sparse ? 0.25 : marketCap));
}

function metricFromUnknown(value: unknown): MarketMetricSummary | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    sampleSize: Math.max(0, Math.floor(numberValue(value.sampleSize) ?? 0)),
    brierScore: numberValue(value.brierScore) ?? 0,
    logLoss: numberValue(value.logLoss) ?? 0,
    expectedCalibrationError: numberValue(value.expectedCalibrationError) ?? 0,
    brierSkillVsClimatology: numberValue(value.brierSkillVsClimatology) ?? 0,
    brierSkillVsMarket: value.brierSkillVsMarket === null ? null : numberValue(value.brierSkillVsMarket) ?? null,
    logLossSkillVsMarket: value.logLossSkillVsMarket === null ? null : numberValue(value.logLossSkillVsMarket) ?? null,
    bins: Array.isArray(value.bins) ? value.bins as MarketMetricSummary["bins"] : [],
    eventProbabilityBins: Array.isArray(value.eventProbabilityBins)
      ? value.eventProbabilityBins as MarketMetricSummary["eventProbabilityBins"]
      : []
  };
}

function buildResidualCoverageObservation(row: HistoricalDbRow, prediction: InternalPredictResponse): ResidualCoverageObservation {
  const summary = prediction.featureSummary;
  const missingGroups: string[] = [];
  const derivedGroups: string[] = [];
  const liveBackedGroups: string[] = [];
  const xgForm = summary.missingBlocks.includes("form")
    ? "missing"
    : (summary.xgResultsConfidence ?? 0) > 0 || (summary.homeGoalkeeperConfidence ?? 0) > 0 || (summary.awayGoalkeeperConfidence ?? 0) > 0
      ? "dense"
      : "sparse";
  const similarOddsHistory = (prediction.historicalEvidence?.uncertainty.effectiveSampleSize ?? 0) >= 12
    ? "dense"
    : (prediction.historicalEvidence?.uncertainty.neighborCount ?? 0) > 0
      ? "sparse"
      : "missing";
  const teamMarketResiduals = (summary.effectiveSampleSize ?? 0) >= 12 || Math.abs(summary.historicalEdge ?? 0) > 0.01
    ? "sparse"
    : "missing";
  const scheduleVenueReferee = Math.abs(summary.restEdge) > 0 ||
    Math.abs(summary.motivationEdge) > 0 ||
    Math.abs(summary.venueHomeEdge ?? 0) > 0 ||
    Math.abs(summary.refereeHomeBiasAdjustment ?? 0) > 0
    ? "sparse"
    : "missing";
  const injuryLineup = (summary.homeXiStrengthDelta ?? 0) !== 0 || (summary.awayXiStrengthDelta ?? 0) !== 0
    ? "sparse"
    : "missing";
  const oddsMovementSharpness = (summary.marketMovementStrength ?? 0) > 0 || (summary.sharpRetailDisagreement ?? 0) > 0
    ? "sparse"
    : "missing";

  for (const [group, status] of Object.entries({
    xg_form: xgForm,
    similar_odds_history: similarOddsHistory,
    team_market_residuals: teamMarketResiduals,
    schedule_venue_referee: scheduleVenueReferee,
    injury_lineup: injuryLineup,
    odds_movement_sharpness: oddsMovementSharpness
  })) {
    if (status === "missing") {
      missingGroups.push(group);
    }
    if (status === "sparse") {
      derivedGroups.push(group);
    }
  }
  if (!isProbability(row.directFairBttsProbability) && isProbability(row.fairBttsProbability)) {
    derivedGroups.push("btts_market_baseline");
  }
  if (injuryLineup !== "missing") {
    liveBackedGroups.push("injury_lineup");
  }
  if (oddsMovementSharpness !== "missing") {
    liveBackedGroups.push("odds_movement_sharpness");
  }

  return {
    marketOnly: marketTripletFromRow(row) !== null,
    xgForm,
    similarOddsHistory,
    teamMarketResiduals,
    scheduleVenueReferee,
    injuryLineup,
    oddsMovementSharpness,
    liveBackedGroups,
    derivedGroups,
    missingGroups
  };
}

function buildMarketBenchmarkDeltas(markets: Record<PrimaryMarket, MarketMetricSummary>) {
  return Object.fromEntries(
    (["winner", "over25", "btts"] as const).map((market) => {
      const skill = markets[market].brierSkillVsMarket;
      return [
        market,
        {
          brierSkillVsMarket: skill,
          nonWorseVsMarket: skill === null ? null : skill >= -0.001,
          note: skill === null
            ? "No same-row market baseline exists for this market."
            : skill >= -0.001
              ? "Candidate is non-worse than the same-row market baseline by Brier skill."
              : "Candidate trails the same-row market baseline and cannot refresh artifacts."
        }
      ];
    })
  );
}

function buildConfidenceEligibility(
  engineReplay: ReturnType<typeof emptyEngineReplay> | Awaited<ReturnType<typeof runCurrentEngineReplay>>,
  gate: ReturnType<typeof evaluateArtifactWriteGate>,
  args: Args
) {
  const diagnosticMinimumRows = 300;
  const evaluatedRows = engineReplay.evaluatedRows ?? 0;
  const winnerMedian = engineReplay.marketConfidence.winner.median ?? 0;
  // With holdout gating active the scored rows are a chronological unseen tail by
  // design, which is stronger evidence than a stratified in-sample spread.
  const holdoutGated = (engineReplay as { holdout?: { active?: boolean } }).holdout?.active === true;
  return {
    diagnosticMinimumRows,
    artifactMinimumRows: args.minEngineArtifactSamples,
    representativeReplay: engineReplay.status === "completed" && evaluatedRows >= diagnosticMinimumRows && (holdoutGated || engineReplay.sampleMode !== "chronological"),
    artifactRefreshEligible: gate.passed && evaluatedRows >= args.minEngineArtifactSamples,
    bettingGateReviewEligible: gate.passed && winnerMedian >= 0.5 && evaluatedRows >= args.minEngineArtifactSamples,
    reasons: [
      ...(evaluatedRows < diagnosticMinimumRows ? [`engine replay rows ${evaluatedRows} below diagnostic minimum ${diagnosticMinimumRows}`] : []),
      ...(evaluatedRows < args.minEngineArtifactSamples ? [`engine replay rows ${evaluatedRows} below artifact minimum ${args.minEngineArtifactSamples}`] : []),
      ...(winnerMedian < 0.5 ? [`winner median marketConfidence ${round4(winnerMedian)} below 0.50`] : []),
      ...gate.failures
    ]
  };
}

function buildDatasetSummary(
  rows: HistoricalDbRow[],
  eligibleRows: Array<HistoricalBacktestRow & { priorEligibleCount: number }>,
  skippedReasons: Record<string, number>
) {
  const ordered = [...rows].sort((left, right) => new Date(left.date).getTime() - new Date(right.date).getTime());
  return {
    totalRows: rows.length,
    eligibleRows: eligibleRows.length,
    dateRange: {
      start: ordered[0] ? new Date(ordered[0].date).toISOString() : null,
      end: ordered.at(-1) ? new Date(ordered.at(-1)!.date).toISOString() : null
    },
    leagueCoverage: countBy(eligibleRows, (row) => row.league),
    skippedRowReasons: skippedReasons
  };
}

function buildSecondaryBaselineCandidate(rows: HistoricalDbRow[], minSamples: number) {
  const byLeague = new Map<string, HistoricalDbRow[]>();
  for (const row of rows) {
    const leagueRows = byLeague.get(row.league) ?? [];
    leagueRows.push(row);
    byLeague.set(row.league, leagueRows);
  }

  const candidates: Record<string, Record<string, unknown>> = {};
  const reportOnly: Record<string, { sampleSize: number; cornersSampleSize: number; cardsSampleSize: number }> = {};

  for (const [league, leagueRows] of byLeague.entries()) {
    const cornersRows = leagueRows.filter((row) => row.totalCorners !== null);
    const cardsRows = leagueRows.filter((row) => row.totalCards !== null);
    reportOnly[league] = {
      sampleSize: leagueRows.length,
      cornersSampleSize: cornersRows.length,
      cardsSampleSize: cardsRows.length
    };
    if (cornersRows.length < minSamples || cardsRows.length < minSamples) {
      continue;
    }
    candidates[league] = {
      cornersMean: round4(average(cornersRows.map((row) => row.totalCorners ?? 0))),
      cardsMean: round4(average(cardsRows.map((row) => row.totalCards ?? 0))),
      cornersDispersion: round4(variance(cornersRows.map((row) => row.totalCorners ?? 0))),
      cardsDispersion: round4(variance(cardsRows.map((row) => row.totalCards ?? 0))),
      cardsStd: round4(Math.sqrt(variance(cardsRows.map((row) => row.totalCards ?? 0)))),
      refereeCardBoost: {}
    };
  }

  return {
    status: Object.keys(candidates).length > 0 ? "candidate" : "unchanged",
    minSamples,
    eligibleLeagues: Object.keys(candidates),
    reportOnly,
    candidates,
    note: Object.keys(candidates).length > 0
      ? "Only listed leagues have enough corner/card samples for secondary-baseline refresh."
      : "No league has enough corner/card samples; existing fallback secondary baselines stay unchanged."
  };
}

async function writeRefreshArtifacts(
  report: Record<string, unknown>,
  currentArtifact: Record<string, unknown>,
  candidateArtifactPatch: Record<string, unknown>,
  secondaryCandidate: ReturnType<typeof buildSecondaryBaselineCandidate>,
  engineCompleted: boolean
) {
  const comparison = report.candidateArtifactComparison as { gate: { passed: boolean } };
  const artifactWrites = report.artifactWrites as Record<string, string | boolean>;
  await mkdir(dirname(latestBacktestPath), { recursive: true });

  if (!engineCompleted) {
    comparison.gate.passed = false;
    const gate = comparison.gate as { failures?: string[] };
    gate.failures = [
      ...(gate.failures ?? []),
      "current-engine-replay: artifact writes require a completed ML replay layer"
    ];
  }

  if (!comparison.gate.passed) {
    const residualStatus = residualModelsWriteStatus(report, "written");
    if (residualStatus === "written") {
      const nextCalibration = {
        ...currentArtifact,
        residualGates: candidateArtifactPatch.residualGates,
        residualModels: candidateArtifactPatch.residualModels
      };
      await writeFile(calibrationArtifactPath, `${JSON.stringify(nextCalibration, null, 2)}\n`, "utf8");
      artifactWrites.calibration = "unchanged_gate_failed";
      artifactWrites.residualModels = "written";
    } else {
      artifactWrites.calibration = "skipped_gate_failed";
      artifactWrites.residualModels = residualStatus;
    }
    artifactWrites.secondaryBaselines = "skipped_gate_failed";
    artifactWrites.backtestReport = "written";
    await writeFile(latestBacktestPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    return;
  }

  const nextCalibration = {
    ...currentArtifact,
    ...candidateArtifactPatch
  };
  await writeFile(calibrationArtifactPath, `${JSON.stringify(nextCalibration, null, 2)}\n`, "utf8");
  const candidateMetrics = isRecord(report.candidateArtifactComparison)
    ? report.candidateArtifactComparison.candidateMetrics
    : null;
  if (isRecord(candidateMetrics)) {
    await writeFile(
      acceptedCalibrationMetricsPath,
      `${JSON.stringify({
        generatedAt: report.generatedAt,
        source: "accepted_calibration_artifact",
        metrics: candidateMetrics
      }, null, 2)}\n`,
      "utf8"
    );
  }
  artifactWrites.calibration = "written";
  artifactWrites.residualModels = residualModelsWriteStatus(report, "written");

  if (secondaryCandidate.status !== "candidate") {
    artifactWrites.secondaryBaselines = "unchanged_insufficient_samples";
    artifactWrites.backtestReport = "written";
    await writeFile(latestBacktestPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    return;
  }

  const secondary = await readJsonRecord(secondaryBaselinesPath, "secondary baselines");
  const existingLeagues = isRecord(secondary.leagues) ? secondary.leagues : {};
  const nextSecondary = {
    ...secondary,
    version: stringValue(candidateArtifactPatch.version, "historical-refresh"),
    leagues: {
      ...existingLeagues,
      ...secondaryCandidate.candidates
    }
  };
  await writeFile(secondaryBaselinesPath, `${JSON.stringify(nextSecondary, null, 2)}\n`, "utf8");
  artifactWrites.secondaryBaselines = "written";
  artifactWrites.backtestReport = "written";
  await writeFile(latestBacktestPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

function residualModelsWriteStatus(report: Record<string, unknown>, passedStatus: string) {
  const promotion = isRecord(report.residualPromotionGate) ? report.residualPromotionGate : {};
  if (promotion.requested !== true) {
    return "not_requested";
  }
  if (promotion.passed === true) {
    return passedStatus;
  }
  return "skipped_residual_gate_failed";
}

async function readJsonRecord(path: string, label: string): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse(await readFile(path, "utf8"));
    if (isRecord(value)) {
      return value;
    }
    throw new Error(`${label} was not a JSON object`);
  } catch (error) {
    throw new OperationalError(`Could not read ${label} at ${path}: ${formatError(error)}`);
  }
}

async function readAcceptedCalibrationMetrics() {
  try {
    const accepted = await readJsonRecord(acceptedCalibrationMetricsPath, "accepted calibration metrics");
    const metrics = accepted.metrics;
    if (!isRecord(metrics)) {
      return null;
    }
    const parsed: Partial<Record<PrimaryMarket, Partial<Pick<MarketMetricSummary, "brierScore" | "logLoss" | "expectedCalibrationError">>>> = {};
    for (const market of ["winner", "over25", "btts"] as const) {
      const metric = metrics[market];
      if (!isRecord(metric)) {
        continue;
      }
      const parsedMetric: Partial<Pick<MarketMetricSummary, "brierScore" | "logLoss" | "expectedCalibrationError">> = {};
      const brierScore = nullableNumber(metric.brierScore);
      const logLoss = nullableNumber(metric.logLoss);
      const expectedCalibrationError = nullableNumber(metric.expectedCalibrationError);
      if (brierScore !== null) {
        parsedMetric.brierScore = brierScore;
      }
      if (logLoss !== null) {
        parsedMetric.logLoss = logLoss;
      }
      if (expectedCalibrationError !== null) {
        parsedMetric.expectedCalibrationError = expectedCalibrationError;
      }
      if (Object.keys(parsedMetric).length > 0) {
        parsed[market] = parsedMetric;
      }
    }
    return Object.keys(parsed).length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function emptySummary(): MarketMetricSummary {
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

function requiredValue(argv: string[], index: number, flag: string) {
  const value = argv[index];
  if (!value || value.startsWith("--")) {
    throw new OperationalError(`${flag} requires a value.`);
  }
  return value;
}

function positiveInteger(value: string, label: string) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new OperationalError(`${label} must be a positive integer.`);
  }
  return parsed;
}

function nonNegativeInteger(value: string, label: string) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new OperationalError(`${label} must be a non-negative integer.`);
  }
  return parsed;
}

function engineSampleMode(value: string): EngineSampleMode {
  if (value === "chronological" || value === "recent" || value === "stratified-recent") {
    return value;
  }
  throw new OperationalError("--engine-sample must be one of chronological, recent, or stratified-recent.");
}

async function runWithConcurrency<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), Math.max(items.length, 1));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        const item = items[index];
        if (item !== undefined) {
          await worker(item);
        }
      }
    })
  );
}

function countBy<T>(rows: T[], key: (row: T) => string) {
  return rows.reduce<Record<string, number>>((counts, row) => {
    const value = key(row);
    counts[value] = (counts[value] ?? 0) + 1;
    return counts;
  }, {});
}

function describeDatabaseTarget(databaseUrl: string | undefined) {
  if (!databaseUrl) {
    return "DATABASE_URL=<unset>";
  }
  try {
    const url = new URL(databaseUrl);
    return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ""}${url.pathname}`;
  } catch {
    return "DATABASE_URL=<unparseable>";
  }
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function marketTripletFromRow(row: HistoricalBacktestRow) {
  if (
    !isProbability(row.fairHomeProbability) ||
    !isProbability(row.fairDrawProbability) ||
    !isProbability(row.fairAwayProbability)
  ) {
    return null;
  }
  const total = row.fairHomeProbability + row.fairDrawProbability + row.fairAwayProbability;
  if (total <= 0) {
    return null;
  }
  return {
    home: row.fairHomeProbability / total,
    draw: row.fairDrawProbability / total,
    away: row.fairAwayProbability / total
  };
}

function marketImpliedBttsProbability(row: Pick<HistoricalBacktestRow, "fairHomeProbability" | "fairDrawProbability" | "fairAwayProbability" | "fairOver25Probability">) {
  const market = marketTripletFromRow({
    ...row,
    id: "market-implied-btts",
    date: new Date(0),
    league: "market",
    homeTeam: "home",
    awayTeam: "away",
    homeGoals: 0,
    awayGoals: 0,
    homeOdds: null,
    drawOdds: null,
    awayOdds: null
  });
  if (!market || !isProbability(row.fairOver25Probability)) {
    return null;
  }
  const totalLambda = totalLambdaFromOver25Probability(row.fairOver25Probability);
  let bestError = Number.POSITIVE_INFINITY;
  let bestMatrix: number[][] | null = null;
  for (let index = 0; index <= 160; index += 1) {
    const logRatio = -2.4 + index * 0.03;
    const ratio = Math.exp(logRatio);
    const homeLambda = totalLambda * ratio / (1 + ratio);
    const awayLambda = totalLambda / (1 + ratio);
    const matrix = dixonColesMatrix(homeLambda, awayLambda, -0.06);
    const winner = winnerFromMatrix(matrix);
    const error =
      3 * (winner.home - market.home) ** 2
      + 2.8 * (winner.draw - market.draw) ** 2
      + 3 * (winner.away - market.away) ** 2;
    if (error < bestError) {
      bestError = error;
      bestMatrix = matrix;
    }
  }
  if (!bestMatrix) {
    return null;
  }
  return round4(clamp(bttsFromMatrix(bestMatrix), 0.001, 0.999));
}

function totalLambdaFromOver25Probability(probability: number) {
  const target = clamp(probability, 0.001, 0.999);
  let low = 0.01;
  let high = 8;
  for (let index = 0; index < 80; index += 1) {
    const middle = (low + high) / 2;
    if (over25ProbabilityFromTotalLambda(middle) < target) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

function over25ProbabilityFromTotalLambda(totalLambda: number) {
  const bounded = clamp(totalLambda, 0.01, 8);
  return clamp(1 - Math.exp(-bounded) * (1 + bounded + bounded ** 2 / 2), 0.001, 0.999);
}

function powerDevigTripletFromOdds(row: HistoricalBacktestRow) {
  if (!positiveNumber(row.homeOdds) || !positiveNumber(row.drawOdds) || !positiveNumber(row.awayOdds)) {
    return null;
  }
  const implied = [1 / row.homeOdds, 1 / row.drawOdds, 1 / row.awayOdds];
  const fair = powerDevig(implied);
  return {
    home: fair[0] ?? 0,
    draw: fair[1] ?? 0,
    away: fair[2] ?? 0
  };
}

function powerDevig(implied: number[]) {
  if (implied.some((value) => !Number.isFinite(value) || value <= 0)) {
    return normalizeNumbers(implied);
  }
  let low = 0.01;
  let high = 10;
  for (let index = 0; index < 80; index += 1) {
    const middle = (low + high) / 2;
    const total = implied.reduce((sum, value) => sum + value ** middle, 0);
    if (total > 1) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return normalizeNumbers(implied.map((value) => value ** ((low + high) / 2)));
}

function marketMatrixFromPrediction(prediction: InternalPredictResponse) {
  const homeLambda = prediction.probabilityModel.marketHomeLambda;
  const awayLambda = prediction.probabilityModel.marketAwayLambda;
  if (!positiveNumber(homeLambda) || !positiveNumber(awayLambda)) {
    return null;
  }
  const matrix = dixonColesMatrix(homeLambda, awayLambda, prediction.probabilityModel.rho ?? 0);
  let home = 0;
  let draw = 0;
  let away = 0;
  let over25 = 0;
  let btts = 0;
  for (let homeGoals = 0; homeGoals < matrix.length; homeGoals += 1) {
    for (let awayGoals = 0; awayGoals < (matrix[homeGoals]?.length ?? 0); awayGoals += 1) {
      const probability = matrix[homeGoals]?.[awayGoals] ?? 0;
      if (homeGoals > awayGoals) {
        home += probability;
      } else if (homeGoals === awayGoals) {
        draw += probability;
      } else {
        away += probability;
      }
      if (homeGoals + awayGoals >= 3) {
        over25 += probability;
      }
      if (homeGoals > 0 && awayGoals > 0) {
        btts += probability;
      }
    }
  }
  return {
    winner: normalizeTriplet({ home, draw, away }),
    over25: round4(clamp(over25, 0.001, 0.999)),
    btts: round4(clamp(btts, 0.001, 0.999))
  };
}

function winnerFromMatrix(matrix: number[][]) {
  let home = 0;
  let draw = 0;
  let away = 0;
  for (let homeGoals = 0; homeGoals < matrix.length; homeGoals += 1) {
    for (let awayGoals = 0; awayGoals < (matrix[homeGoals]?.length ?? 0); awayGoals += 1) {
      const probability = matrix[homeGoals]?.[awayGoals] ?? 0;
      if (homeGoals > awayGoals) {
        home += probability;
      } else if (homeGoals === awayGoals) {
        draw += probability;
      } else {
        away += probability;
      }
    }
  }
  return normalizeTriplet({ home, draw, away });
}

function bttsFromMatrix(matrix: number[][]) {
  let btts = 0;
  for (let homeGoals = 1; homeGoals < matrix.length; homeGoals += 1) {
    for (let awayGoals = 1; awayGoals < (matrix[homeGoals]?.length ?? 0); awayGoals += 1) {
      btts += matrix[homeGoals]?.[awayGoals] ?? 0;
    }
  }
  return btts;
}

function dixonColesMatrix(homeLambda: number, awayLambda: number, rho: number) {
  const rows: number[][] = [];
  let total = 0;
  for (let homeGoals = 0; homeGoals <= 8; homeGoals += 1) {
    const row: number[] = [];
    for (let awayGoals = 0; awayGoals <= 8; awayGoals += 1) {
      const correction = dixonColesCorrection(homeGoals, awayGoals, homeLambda, awayLambda, rho);
      const probability = poissonPmf(homeGoals, homeLambda) * poissonPmf(awayGoals, awayLambda) * correction;
      row.push(Math.max(probability, 0));
      total += Math.max(probability, 0);
    }
    rows.push(row);
  }
  if (total <= 0) {
    return rows;
  }
  return rows.map((row) => row.map((value) => value / total));
}

function dixonColesCorrection(homeGoals: number, awayGoals: number, homeLambda: number, awayLambda: number, rho: number) {
  if (homeGoals === 0 && awayGoals === 0) {
    return 1 - homeLambda * awayLambda * rho;
  }
  if (homeGoals === 0 && awayGoals === 1) {
    return 1 + homeLambda * rho;
  }
  if (homeGoals === 1 && awayGoals === 0) {
    return 1 + awayLambda * rho;
  }
  if (homeGoals === 1 && awayGoals === 1) {
    return 1 - rho;
  }
  return 1;
}

function poissonPmf(k: number, lambda: number) {
  let factorial = 1;
  for (let value = 2; value <= k; value += 1) {
    factorial *= value;
  }
  return Math.exp(-lambda) * lambda ** k / factorial;
}

function normalizeNumbers(values: number[]) {
  const positive = values.map((value) => Math.max(value, 0.0001));
  const total = positive.reduce((sum, value) => sum + value, 0);
  return positive.map((value) => value / total);
}

function normalizeTriplet(values: { home: number; draw: number; away: number }) {
  const total = Math.max(values.home, 0) + Math.max(values.draw, 0) + Math.max(values.away, 0);
  if (total <= 0) {
    return { home: 1 / 3, draw: 1 / 3, away: 1 / 3 };
  }
  return {
    home: round4(Math.max(values.home, 0) / total),
    draw: round4(Math.max(values.draw, 0) / total),
    away: round4(Math.max(values.away, 0) / total)
  };
}

function predictionWinnerTriplet(prediction: InternalPredictResponse) {
  return normalizeTriplet({
    home: numberValue(prediction.winnerPrediction.home) ?? 1 / 3,
    draw: numberValue(prediction.winnerPrediction.draw) ?? 1 / 3,
    away: numberValue(prediction.winnerPrediction.away) ?? 1 / 3
  });
}

function positiveNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function oddsFromFair(probability: number | null | undefined) {
  return isProbability(probability) && probability > 0 ? 1 / probability : null;
}

function numberValue(value: unknown) {
  return nullableNumber(value);
}

function stringValue(value: unknown, fallback: string) {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function clamp(value: number, minimum = 0, maximum = 1) {
  return Math.min(Math.max(value, minimum), maximum);
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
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
  return values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
}

function round4(value: number) {
  return Number(value.toFixed(4));
}

function round1(value: number) {
  return Number(value.toFixed(1));
}

function combineCards(cards: number | null, yellowCards: number | null, redCards: number | null) {
  if (cards !== null) {
    return cards;
  }
  if (yellowCards === null && redCards === null) {
    return null;
  }
  return (yellowCards ?? 0) + (redCards ?? 0);
}

function combineTotalCards(
  homeCards: number | null,
  awayCards: number | null,
  homeYellow: number | null,
  awayYellow: number | null,
  homeRed: number | null,
  awayRed: number | null
) {
  const homeTotal = combineCards(homeCards, homeYellow, homeRed);
  const awayTotal = combineCards(awayCards, awayYellow, awayRed);
  if (homeTotal === null && awayTotal === null) {
    return null;
  }
  return (homeTotal ?? 0) + (awayTotal ?? 0);
}

function extractApiFootballEventSummary(extraStats: unknown) {
  const summary = {
    homePenalties: 0,
    awayPenalties: 0,
    homeVarMoments: 0,
    awayVarMoments: 0
  };
  if (!isRecord(extraStats)) {
    return summary;
  }
  const events = extraStats.apiFootballEvents;
  if (!isRecord(events)) {
    return summary;
  }
  return {
    homePenalties: nullableNumber(events.homePenalties) ?? 0,
    awayPenalties: nullableNumber(events.awayPenalties) ?? 0,
    homeVarMoments: nullableNumber(events.homeVarEvents) ?? 0,
    awayVarMoments: nullableNumber(events.awayVarEvents) ?? 0
  };
}

function nullableSum(left: number | null, right: number | null) {
  if (left === null && right === null) {
    return null;
  }
  return (left ?? 0) + (right ?? 0);
}

function nullableDifference(left: number | null, right: number | null) {
  if (left === null || right === null) {
    return null;
  }
  return left - right;
}

function averageNullable(values: number[]) {
  if (values.length === 0) {
    return null;
  }
  return round4(average(values));
}

class OperationalError extends Error {}

main().catch((error) => {
  process.stderr.write(`${formatError(error)}\n`);
  process.exitCode = 1;
});

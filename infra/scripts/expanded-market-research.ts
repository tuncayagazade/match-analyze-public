import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { parseDotEnv } from "../../packages/db/src/backtest-refresh.js";

type DbModule = typeof import("@match-analyze/db");

type DbRow = Record<string, unknown> & {
  id: string;
  date: Date | string;
  league: string;
  homeGoals: number;
  awayGoals: number;
  over05: number | null;
  over15: number | null;
  over25: number | null;
  over35: number | null;
  over45: number | null;
  bttsYes: number | null;
  fairHome: number | null;
  fairDraw: number | null;
  fairAway: number | null;
};

type ResearchRow = {
  id: string;
  date: string;
  league: string;
  homeGoals: number;
  awayGoals: number;
  totalGoals: number;
  over05: number;
  over15: number;
  over25: number;
  over35: number;
  over45: number;
  bttsYes: number;
  actualOver25: number;
  actualBtts: number;
  fairHome: number | null;
  fairDraw: number | null;
  fairAway: number | null;
};

type BinaryMetrics = {
  sampleSize: number;
  brierScore: number;
  logLoss: number;
  expectedCalibrationError: number;
};

type DistributionMetrics = {
  sampleSize: number;
  logLoss: number;
  rankedProbabilityScore: number;
  meanAbsoluteGoalError: number;
};

type FittedLogistic = {
  featureNames: string[];
  means: number[];
  scales: number[];
  coefficients: number[];
  regularization: number;
};

type FittedRidge = {
  featureNames: string[];
  means: number[];
  scales: number[];
  coefficients: number[];
  regularization: number;
};

type CandidateResult = {
  model: FittedLogistic;
  validation: BinaryMetrics;
  test: BinaryMetrics;
  testByLeague: Record<string, BinaryMetrics>;
  brierImprovementVsMarket: number;
  brierImprovementVsCurrentEngine: number;
  logLossImprovementVsMarket: number;
  brierImprovement95CiVsMarket: [number, number];
};

type OrdinalDistributionResult = {
  models: FittedLogistic[];
  validationThresholdMetrics: BinaryMetrics[];
  test: DistributionMetrics;
  testByLeague: Record<string, DistributionMetrics>;
  logLossImprovementVsCurrent: number;
  rankedProbabilityScoreImprovementVsCurrent: number;
  logLossImprovement95CiVsCurrent: [number, number];
};

type ScoreMatrixMetrics = {
  sampleSize: number;
  exactScoreLogLoss: number;
  exactScoreBrierScore: number;
  topScoreAccuracy: number;
};

const rootDir = resolve(process.cwd());
const defaultOutputPath = resolve(rootDir, "data/reports/expanded-market-research.json");
const probabilityFloor = 0.001;
const totalsLines = [0.5, 1.5, 2.5, 3.5, 4.5] as const;
const regularizationGrid = [0, 0.00001, 0.0001, 0.001, 0.01, 0.1, 1] as const;

async function main() {
  const outputPath = outputArgument(process.argv.slice(2)) ?? defaultOutputPath;
  await loadEnv(resolve(rootDir, ".env"));
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required. Run from the repository root with .env configured.");
  }

  const db = await import("@match-analyze/db") as DbModule;
  try {
    const rows = await loadRows(db.prisma);
    const split = chronologicalSplit(rows);
    const report = buildReport(rows, split);
    await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await db.prisma.$disconnect();
  }
}

async function loadRows(prisma: DbModule["prisma"]): Promise<ResearchRow[]> {
  const raw = await prisma.$queryRawUnsafe<DbRow[]>(`
    WITH ranked_ls AS (
      SELECT
        "matchId",
        market,
        selection,
        "lineValue",
        "fairProbability",
        ROW_NUMBER() OVER (
          PARTITION BY "matchId", market, selection, "lineValue"
          ORDER BY "capturedAt" DESC, id DESC
        ) AS rank
      FROM "OddsSnapshot"
      WHERE source LIKE 'ls-csv:%'
        AND phase = 'historical_unknown'
    ), pivoted AS (
      SELECT
        "matchId",
        MAX("fairProbability") FILTER (WHERE market='totals' AND selection='over' AND "lineValue"=0.5) AS "over05",
        MAX("fairProbability") FILTER (WHERE market='totals' AND selection='over' AND "lineValue"=1.5) AS "over15",
        MAX("fairProbability") FILTER (WHERE market='totals' AND selection='over' AND "lineValue"=2.5) AS "over25",
        MAX("fairProbability") FILTER (WHERE market='totals' AND selection='over' AND "lineValue"=3.5) AS "over35",
        MAX("fairProbability") FILTER (WHERE market='totals' AND selection='over' AND "lineValue"=4.5) AS "over45",
        MAX("fairProbability") FILTER (WHERE market='btts' AND selection='yes') AS "bttsYes"
      FROM ranked_ls
      WHERE rank=1
      GROUP BY "matchId"
    ), ranked_1x2 AS (
      SELECT
        "matchId",
        selection,
        LEAST(0.999, GREATEST(0.001, COALESCE("fairProbability", "impliedProbability"))) AS fair_probability,
        ROW_NUMBER() OVER (
          PARTITION BY "matchId", selection
          ORDER BY
            CASE COALESCE(phase, 'closing') WHEN 'closing' THEN 0 WHEN 'preclose' THEN 1 ELSE 2 END,
            "capturedAt" DESC,
            id DESC
        ) AS rank
      FROM "OddsSnapshot"
      WHERE market='1x2'
        AND COALESCE(phase, 'closing') IN ('closing', 'preclose')
    ), selected_1x2 AS (
      SELECT
        "matchId",
        MAX(fair_probability) FILTER (WHERE selection='home') AS "fairHome",
        MAX(fair_probability) FILTER (WHERE selection='draw') AS "fairDraw",
        MAX(fair_probability) FILTER (WHERE selection='away') AS "fairAway"
      FROM ranked_1x2
      WHERE rank=1
      GROUP BY "matchId"
    )
    SELECT
      m.id,
      m.date,
      m.league,
      ms."homeGoals",
      ms."awayGoals",
      p."over05",
      p."over15",
      p."over25",
      p."over35",
      p."over45",
      p."bttsYes",
      x."fairHome",
      x."fairDraw",
      x."fairAway"
    FROM pivoted p
    JOIN "Match" m ON m.id=p."matchId"
    JOIN "MatchStat" ms ON ms."matchId"=m.id
    LEFT JOIN selected_1x2 x ON x."matchId"=m.id
    WHERE ms."homeGoals" IS NOT NULL
      AND ms."awayGoals" IS NOT NULL
    ORDER BY m.date ASC, m.id ASC
  `);

  return raw.flatMap((row) => {
    const probabilities = [row.over05, row.over15, row.over25, row.over35, row.over45, row.bttsYes];
    if (probabilities.some((value) => value === null || !Number.isFinite(Number(value)))) {
      return [];
    }
    const homeGoals = Number(row.homeGoals);
    const awayGoals = Number(row.awayGoals);
    const totalGoals = homeGoals + awayGoals;
    return [{
      id: row.id,
      date: new Date(row.date).toISOString(),
      league: row.league,
      homeGoals,
      awayGoals,
      totalGoals,
      over05: clampProbability(Number(row.over05)),
      over15: clampProbability(Number(row.over15)),
      over25: clampProbability(Number(row.over25)),
      over35: clampProbability(Number(row.over35)),
      over45: clampProbability(Number(row.over45)),
      bttsYes: clampProbability(Number(row.bttsYes)),
      actualOver25: totalGoals >= 3 ? 1 : 0,
      actualBtts: homeGoals > 0 && awayGoals > 0 ? 1 : 0,
      fairHome: nullableProbability(row.fairHome),
      fairDraw: nullableProbability(row.fairDraw),
      fairAway: nullableProbability(row.fairAway)
    }];
  });
}

function chronologicalSplit(rows: ResearchRow[]) {
  const trainEnd = Math.floor(rows.length * 0.6);
  const validationEnd = Math.floor(rows.length * 0.8);
  return {
    train: rows.slice(0, trainEnd),
    validation: rows.slice(trainEnd, validationEnd),
    test: rows.slice(validationEnd),
    cutoffs: {
      validationStart: rows[trainEnd]?.date ?? null,
      testStart: rows[validationEnd]?.date ?? null
    }
  };
}

function buildReport(rows: ResearchRow[], split: ReturnType<typeof chronologicalSplit>) {
  const currentOver25 = (row: ResearchRow) => temperatureCalibrate(row.over25, 0.96);
  const currentBtts = (row: ResearchRow) => temperatureCalibrate(row.bttsYes, 0.98);
  const marketOver25 = (row: ResearchRow) => row.over25;
  const marketBtts = (row: ResearchRow) => row.bttsYes;

  const over25Scalar = fitBestCandidate(
    split,
    "actualOver25",
    ["log_p", "log_one_minus_p"],
    (row) => [Math.log(row.over25), Math.log(1 - row.over25)],
    marketOver25,
    currentOver25
  );
  const over25Expanded = fitBestCandidate(
    split,
    "actualOver25",
    ["logit_over05", "logit_over15", "logit_over25", "logit_over35", "logit_over45", "logit_btts"],
    (row) => [row.over05, row.over15, row.over25, row.over35, row.over45, row.bttsYes].map(logit),
    marketOver25,
    currentOver25
  );
  const bttsScalar = fitBestCandidate(
    split,
    "actualBtts",
    ["log_p", "log_one_minus_p"],
    (row) => [Math.log(row.bttsYes), Math.log(1 - row.bttsYes)],
    marketBtts,
    currentBtts
  );
  const bttsExpanded = fitBestCandidate(
    split,
    "actualBtts",
    ["logit_btts", "logit_over05", "logit_over15", "logit_over25", "logit_over35", "logit_over45"],
    (row) => [row.bttsYes, row.over05, row.over15, row.over25, row.over35, row.over45].map(logit),
    marketBtts,
    currentBtts
  );

  const testOverActual = split.test.map((row) => row.actualOver25);
  const testBttsActual = split.test.map((row) => row.actualBtts);
  const distribution = distributionComparison(split.test);
  const ordinalLadder = fitOrdinalDistribution(split, false, distribution.currentOver25Poisson);
  const ordinalLadderBtts = fitOrdinalDistribution(split, true, distribution.currentOver25Poisson);
  const monotonicViolations = rows.filter((row) => !isNonIncreasing([
    row.over05, row.over15, row.over25, row.over35, row.over45
  ])).length;
  const scoreMatrix = scoreMatrixComparison(split.test);
  const bttsFallback = bttsFallbackComparison(split);

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    dataPolicy: {
      sourcePhase: "historical_unknown",
      productionTrainingEligible: false,
      note: "LS rows are evaluated in an isolated chronological study because their exact pre-match capture time is unknown."
    },
    dataset: {
      completeRows: rows.length,
      dateRange: { start: rows[0]?.date ?? null, end: rows.at(-1)?.date ?? null },
      splitSizes: {
        train: split.train.length,
        validation: split.validation.length,
        test: split.test.length
      },
      cutoffs: split.cutoffs,
      leagueCoverage: countBy(rows, (row) => row.league),
      monotonicTotalsLadderViolations: monotonicViolations
    },
    decisionRule: {
      noticeableBinaryImprovement: "At least 0.001 absolute and 0.5% relative Brier improvement versus direct market, lower log loss, and positive paired-bootstrap 95% Brier-difference lower bound on the untouched test tail.",
      distributionImprovement: "Lower categorical log loss and ranked probability score than the current O2.5-only Poisson total model."
    },
    baselines: {
      over25: {
        market: binaryMetrics(split.test.map(marketOver25), testOverActual),
        currentEngineCalibration: binaryMetrics(split.test.map(currentOver25), testOverActual)
      },
      btts: {
        market: binaryMetrics(split.test.map(marketBtts), testBttsActual),
        currentEngineCalibration: binaryMetrics(split.test.map(currentBtts), testBttsActual)
      }
    },
    candidates: {
      over25: { scalarBeta: over25Scalar, expandedLadder: over25Expanded },
      btts: { scalarBeta: bttsScalar, expandedLadder: bttsExpanded }
    },
    totalGoalsDistribution: {
      ...distribution,
      ordinalLadder,
      ordinalLadderBtts
    },
    scoreMatrix,
    bttsFallback,
    promotionAssessment: {
      over25Scalar: passesBinaryRule(over25Scalar),
      over25Expanded: passesBinaryRule(over25Expanded),
      bttsScalar: passesBinaryRule(bttsScalar),
      bttsExpanded: passesBinaryRule(bttsExpanded),
      fullLadderDistribution: passesDistributionRule(ordinalLadder),
      fullLadderBttsDistribution: passesDistributionRule(ordinalLadderBtts),
      expandedMarketScoreMatrix: scoreMatrix.passesNoticeableImprovement,
      distilledBttsFallback: bttsFallback.passesNoticeableImprovement
    }
  };
}

function bttsFallbackComparison(split: ReturnType<typeof chronologicalSplit>) {
  const eligibleTrain = split.train.filter(hasWinnerMarket);
  const eligibleValidation = split.validation.filter(hasWinnerMarket);
  const eligibleTest = split.test.filter(hasWinnerMarket);
  const featureNames = ["poisson_btts_logit", "total_lambda", "absolute_log_lambda_ratio", "draw_probability"];
  const fallbackCache = new Map<string, ReturnType<typeof poissonBttsFallback>>();
  const fallback = (row: ResearchRow) => {
    const cached = fallbackCache.get(row.id);
    if (cached) return cached;
    const value = poissonBttsFallback(row);
    fallbackCache.set(row.id, value);
    return value;
  };
  const featureFn = (row: ResearchRow) => {
    const { btts, totalLambda, homeLambda, awayLambda } = fallback(row);
    return [logit(btts), totalLambda, Math.abs(Math.log(homeLambda / awayLambda)), normalizedWinner(row)[1]!];
  };
  let best: { regularization: number; validation: BinaryMetrics; blend: number } | null = null;
  for (const regularization of regularizationGrid) {
    const model = fitRidge(
      eligibleTrain,
      featureNames,
      featureFn,
      (row) => logit(row.bttsYes),
      regularization
    );
    const distilled = eligibleValidation.map((row) => sigmoid(predictRidge(model, featureFn(row))));
    const baselineRaw = eligibleValidation.map((row) => fallback(row).btts);
    const actual = eligibleValidation.map((row) => row.actualBtts);
    for (const blend of [0.25, 0.5, 0.75, 1]) {
      const predictions = distilled.map((value, index) => temperatureCalibrate(
        blendProbabilitiesLogit(baselineRaw[index]!, value, blend),
        0.98
      ));
      const metrics = binaryMetrics(predictions, actual);
      if (!best || metrics.brierScore < best.validation.brierScore - 1e-12
        || (Math.abs(metrics.brierScore - best.validation.brierScore) < 1e-12 && metrics.logLoss < best.validation.logLoss)) {
        best = { regularization, validation: metrics, blend };
      }
    }
  }
  if (!best) throw new Error("No BTTS fallback candidate could be fitted.");
  const model = fitRidge(
    [...eligibleTrain, ...eligibleValidation],
    featureNames,
    featureFn,
    (row) => logit(row.bttsYes),
    best.regularization
  );
  const baselineRawPredictions = eligibleTest.map((row) => fallback(row).btts);
  const baselinePredictions = baselineRawPredictions.map((probability) => temperatureCalibrate(probability, 0.98));
  const predictions = eligibleTest.map((row, index) => blendProbabilitiesLogit(
    baselineRawPredictions[index]!,
    sigmoid(predictRidge(model, featureFn(row))),
    best!.blend
  )).map((probability) => temperatureCalibrate(probability, 0.98));
  const directMarketPredictions = eligibleTest.map((row) => temperatureCalibrate(row.bttsYes, 0.98));
  const actual = eligibleTest.map((row) => row.actualBtts);
  const baseline = binaryMetrics(baselinePredictions, actual);
  const candidate = binaryMetrics(predictions, actual);
  const directMarket = binaryMetrics(directMarketPredictions, actual);
  const brierImprovement = round6(baseline.brierScore - candidate.brierScore);
  const logLossImprovement = round6(baseline.logLoss - candidate.logLoss);
  const ci = pairedBootstrapBrierDifference(baselinePredictions, predictions, actual);
  return {
    sampleSizes: { train: eligibleTrain.length, validation: eligibleValidation.length, test: eligibleTest.length },
    model: roundRidge(model),
    blendWeightTowardDistilledMarket: best.blend,
    validation: best.validation,
    baselineCurrentPoisson: baseline,
    distilledFallback: candidate,
    directBttsMarketReference: directMarket,
    brierImprovementVsCurrentFallback: brierImprovement,
    logLossImprovementVsCurrentFallback: logLossImprovement,
    brierImprovement95CiVsCurrentFallback: ci,
    expectedCalibrationErrorImprovement: round6(baseline.expectedCalibrationError - candidate.expectedCalibrationError),
    expectedCalibrationErrorRelativeImprovement: round6(
      (baseline.expectedCalibrationError - candidate.expectedCalibrationError) / Math.max(baseline.expectedCalibrationError, 1e-9)
    ),
    passesNoticeableImprovement: brierImprovement > 0
      && logLossImprovement > 0
      && ci[0] > 0
      && candidate.expectedCalibrationError <= baseline.expectedCalibrationError * 0.9
  };
}

function poissonBttsFallback(row: ResearchRow) {
  const totalLambda = lambdaFromOver25(row.over25);
  const [homeLambda, awayLambda] = lambdasFromWinner(totalLambda, normalizedWinner(row));
  const matrix = dixonColesMatrix(homeLambda, awayLambda, -0.06, 12);
  let btts = 0;
  for (let home = 1; home < matrix.length; home += 1) {
    for (let away = 1; away < matrix[home]!.length; away += 1) btts += matrix[home]![away]!;
  }
  return { btts: clampProbability(btts), totalLambda, homeLambda, awayLambda };
}

function hasWinnerMarket(row: ResearchRow) {
  return row.fairHome !== null && row.fairDraw !== null && row.fairAway !== null;
}

function normalizedWinner(row: ResearchRow) {
  return normalize([row.fairHome!, row.fairDraw!, row.fairAway!]);
}

function blendProbabilitiesLogit(baseline: number, candidate: number, weight: number) {
  return sigmoid((1 - weight) * logit(baseline) + weight * logit(candidate));
}

function scoreMatrixComparison(rows: ResearchRow[]) {
  const eligible = rows.filter((row) => row.fairHome !== null && row.fairDraw !== null && row.fairAway !== null);
  const baselineMatrices: number[][][] = [];
  const expandedMatrices: number[][][] = [];
  const actualScores: Array<[number, number]> = [];
  for (const row of eligible) {
    const winner = normalize([row.fairHome!, row.fairDraw!, row.fairAway!]);
    const totalLambda = lambdaFromOver25(row.over25);
    const [homeLambda, awayLambda] = lambdasFromWinner(totalLambda, winner);
    const base = dixonColesMatrix(homeLambda, awayLambda, -0.06, 12);
    baselineMatrices.push(rakeScoreMatrix(base, {
      winner,
      totalBuckets: [1 - row.over25, row.over25]
    }));
    expandedMatrices.push(rakeScoreMatrix(base, {
      winner,
      totalBuckets: marketBuckets(row),
      bttsYes: row.bttsYes
    }));
    actualScores.push([Math.min(row.homeGoals, 12), Math.min(row.awayGoals, 12)]);
  }
  const baseline = scoreMatrixMetrics(baselineMatrices, actualScores);
  const expanded = scoreMatrixMetrics(expandedMatrices, actualScores);
  const improvement = round6(baseline.exactScoreLogLoss - expanded.exactScoreLogLoss);
  const confidenceInterval = pairedBootstrapScoreDifference(baselineMatrices, expandedMatrices, actualScores);
  return {
    eligibleRows: eligible.length,
    baselineConstraints: "1X2 and O2.5",
    expandedConstraints: "1X2, O0.5/O1.5/O2.5/O3.5/O4.5, and BTTS",
    baseline,
    expanded,
    exactScoreLogLossImprovement: improvement,
    exactScoreLogLossImprovement95Ci: confidenceInterval,
    passesNoticeableImprovement: improvement >= 0.02
      && improvement / Math.max(baseline.exactScoreLogLoss, 1e-9) >= 0.005
      && confidenceInterval[0] > 0
  };
}

function fitOrdinalDistribution(
  split: ReturnType<typeof chronologicalSplit>,
  includeBtts: boolean,
  currentMetrics: DistributionMetrics
): OrdinalDistributionResult {
  const featureNames = ["logit_over05", "logit_over15", "logit_over25", "logit_over35", "logit_over45"];
  if (includeBtts) featureNames.push("logit_btts");
  const featureFn = (row: ResearchRow) => {
    const values = [row.over05, row.over15, row.over25, row.over35, row.over45];
    if (includeBtts) values.push(row.bttsYes);
    return values.map(logit);
  };
  const models: FittedLogistic[] = [];
  const validationThresholdMetrics: BinaryMetrics[] = [];
  for (let threshold = 0; threshold < 5; threshold += 1) {
    const outcome = (row: ResearchRow) => row.totalGoals > threshold ? 1 : 0;
    let best: { regularization: number; metrics: BinaryMetrics } | null = null;
    for (const regularization of regularizationGrid) {
      const model = fitLogistic(split.train, outcome, featureNames, featureFn, regularization);
      const metrics = binaryMetrics(
        split.validation.map((row) => predictLogistic(model, featureFn(row))),
        split.validation.map(outcome)
      );
      if (!best || metrics.brierScore < best.metrics.brierScore - 1e-12
        || (Math.abs(metrics.brierScore - best.metrics.brierScore) < 1e-12 && metrics.logLoss < best.metrics.logLoss)) {
        best = { regularization, metrics };
      }
    }
    if (!best) throw new Error(`No ordinal candidate for threshold ${threshold + 0.5}.`);
    validationThresholdMetrics.push(best.metrics);
    models.push(fitLogistic(
      [...split.train, ...split.validation],
      outcome,
      featureNames,
      featureFn,
      best.regularization
    ));
  }

  const predictions = split.test.map((row) => ordinalBuckets(models, featureFn(row)));
  const currentPredictions = split.test.map((row) => poissonBuckets(lambdaFromOver25(row.over25)));
  const actual = split.test.map((row) => Math.min(row.totalGoals, 5));
  const test = distributionMetrics(predictions, actual);
  const leagues = [...new Set(split.test.map((row) => row.league))].sort();
  return {
    models: models.map(roundModel),
    validationThresholdMetrics,
    test,
    testByLeague: Object.fromEntries(leagues.map((league) => {
      const indexes = split.test.map((row, index) => row.league === league ? index : -1).filter((index) => index >= 0);
      return [league, distributionMetrics(indexes.map((index) => predictions[index]!), indexes.map((index) => actual[index]!))];
    })),
    logLossImprovementVsCurrent: round6(currentMetrics.logLoss - test.logLoss),
    rankedProbabilityScoreImprovementVsCurrent: round6(currentMetrics.rankedProbabilityScore - test.rankedProbabilityScore),
    logLossImprovement95CiVsCurrent: pairedBootstrapDistributionDifference(currentPredictions, predictions, actual)
  };
}

function ordinalBuckets(models: FittedLogistic[], features: number[]) {
  const over = models.map((model) => predictLogistic(model, features));
  const under = projectNonDecreasing(over.map((probability) => 1 - probability));
  return bucketsFromUnderCdf(under);
}

function fitBestCandidate(
  split: ReturnType<typeof chronologicalSplit>,
  target: "actualOver25" | "actualBtts",
  featureNames: string[],
  featureFn: (row: ResearchRow) => number[],
  marketFn: (row: ResearchRow) => number,
  currentFn: (row: ResearchRow) => number
): CandidateResult {
  let best: { model: FittedLogistic; metrics: BinaryMetrics } | null = null;
  for (const regularization of regularizationGrid) {
    const model = fitLogistic(split.train, target, featureNames, featureFn, regularization);
    const predictions = split.validation.map((row) => predictLogistic(model, featureFn(row)));
    const metrics = binaryMetrics(predictions, split.validation.map((row) => row[target]));
    if (!best || metrics.brierScore < best.metrics.brierScore - 1e-12
      || (Math.abs(metrics.brierScore - best.metrics.brierScore) < 1e-12 && metrics.logLoss < best.metrics.logLoss)) {
      best = { model, metrics };
    }
  }
  if (!best) {
    throw new Error("No logistic candidate could be fitted.");
  }

  const finalModel = fitLogistic(
    [...split.train, ...split.validation],
    target,
    featureNames,
    featureFn,
    best.model.regularization
  );
  const candidatePredictions = split.test.map((row) => predictLogistic(finalModel, featureFn(row)));
  const marketPredictions = split.test.map(marketFn);
  const currentPredictions = split.test.map(currentFn);
  const actual = split.test.map((row) => row[target]);
  const test = binaryMetrics(candidatePredictions, actual);
  const market = binaryMetrics(marketPredictions, actual);
  const current = binaryMetrics(currentPredictions, actual);
  const leagues = [...new Set(split.test.map((row) => row.league))].sort();

  return {
    model: roundModel(finalModel),
    validation: best.metrics,
    test,
    testByLeague: Object.fromEntries(leagues.map((league) => {
      const indexes = split.test.map((row, index) => row.league === league ? index : -1).filter((index) => index >= 0);
      return [league, binaryMetrics(indexes.map((index) => candidatePredictions[index]!), indexes.map((index) => actual[index]!))];
    })),
    brierImprovementVsMarket: round6(market.brierScore - test.brierScore),
    brierImprovementVsCurrentEngine: round6(current.brierScore - test.brierScore),
    logLossImprovementVsMarket: round6(market.logLoss - test.logLoss),
    brierImprovement95CiVsMarket: pairedBootstrapBrierDifference(marketPredictions, candidatePredictions, actual)
  };
}

function fitLogistic(
  rows: ResearchRow[],
  target: ((row: ResearchRow) => number) | "actualOver25" | "actualBtts",
  featureNames: string[],
  featureFn: (row: ResearchRow) => number[],
  regularization: number
): FittedLogistic {
  const raw = rows.map(featureFn);
  const width = featureNames.length;
  const means = Array.from({ length: width }, (_, column) => average(raw.map((values) => values[column]!)));
  const scales = Array.from({ length: width }, (_, column) => {
    const variance = average(raw.map((values) => (values[column]! - means[column]!) ** 2));
    return Math.max(Math.sqrt(variance), 1e-8);
  });
  const matrix = raw.map((values) => [1, ...values.map((value, column) => (value - means[column]!) / scales[column]!)]);
  const outcomes = rows.map((row) => typeof target === "function" ? target(row) : row[target]);
  let coefficients = Array(width + 1).fill(0) as number[];
  coefficients[0] = logit(clampProbability(average(outcomes)));

  for (let iteration = 0; iteration < 80; iteration += 1) {
    const gradient = Array(width + 1).fill(0) as number[];
    const hessian = Array.from({ length: width + 1 }, () => Array(width + 1).fill(0) as number[]);
    for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
      const values = matrix[rowIndex]!;
      const probability = sigmoid(dot(coefficients, values));
      const error = probability - outcomes[rowIndex]!;
      const weight = Math.max(probability * (1 - probability), 1e-6);
      for (let left = 0; left < values.length; left += 1) {
        gradient[left]! += error * values[left]! / matrix.length;
        for (let right = 0; right < values.length; right += 1) {
          hessian[left]![right]! += weight * values[left]! * values[right]! / matrix.length;
        }
      }
    }
    for (let index = 1; index < coefficients.length; index += 1) {
      gradient[index]! += regularization * coefficients[index]!;
      hessian[index]![index]! += regularization;
    }
    hessian[0]![0]! += 1e-8;
    const step = solveLinearSystem(hessian, gradient);
    coefficients = coefficients.map((value, index) => value - step[index]!);
    if (Math.max(...step.map(Math.abs)) < 1e-8) {
      break;
    }
  }
  return { featureNames, means, scales, coefficients, regularization };
}

function predictLogistic(model: FittedLogistic, raw: number[]) {
  const standardized = raw.map((value, index) => (value - model.means[index]!) / model.scales[index]!);
  return clampProbability(sigmoid(model.coefficients[0]! + dot(model.coefficients.slice(1), standardized)));
}

function fitRidge(
  rows: ResearchRow[],
  featureNames: string[],
  featureFn: (row: ResearchRow) => number[],
  targetFn: (row: ResearchRow) => number,
  regularization: number
): FittedRidge {
  const raw = rows.map(featureFn);
  const width = featureNames.length;
  const means = Array.from({ length: width }, (_, column) => average(raw.map((values) => values[column]!)));
  const scales = Array.from({ length: width }, (_, column) => {
    const variance = average(raw.map((values) => (values[column]! - means[column]!) ** 2));
    return Math.max(Math.sqrt(variance), 1e-8);
  });
  const matrix = raw.map((values) => [1, ...values.map((value, column) => (value - means[column]!) / scales[column]!)]);
  const gram = Array.from({ length: width + 1 }, () => Array(width + 1).fill(0) as number[]);
  const rhs = Array(width + 1).fill(0) as number[];
  for (let rowIndex = 0; rowIndex < matrix.length; rowIndex += 1) {
    const values = matrix[rowIndex]!;
    const target = targetFn(rows[rowIndex]!);
    for (let left = 0; left < values.length; left += 1) {
      rhs[left]! += values[left]! * target / matrix.length;
      for (let right = 0; right < values.length; right += 1) {
        gram[left]![right]! += values[left]! * values[right]! / matrix.length;
      }
    }
  }
  gram[0]![0]! += 1e-8;
  for (let index = 1; index < gram.length; index += 1) gram[index]![index]! += regularization;
  return { featureNames, means, scales, coefficients: solveLinearSystem(gram, rhs), regularization };
}

function predictRidge(model: FittedRidge, raw: number[]) {
  const standardized = raw.map((value, index) => (value - model.means[index]!) / model.scales[index]!);
  return model.coefficients[0]! + dot(model.coefficients.slice(1), standardized);
}

function distributionComparison(rows: ResearchRow[]) {
  const actualBuckets = rows.map((row) => Math.min(row.totalGoals, 5));
  const current = rows.map((row) => poissonBuckets(lambdaFromOver25(row.over25)));
  const fullPoisson = rows.map((row) => poissonBuckets(lambdaFromLadder(row)));
  const fullNegativeBinomial = rows.map((row) => negativeBinomialBucketsFromLadder(row));
  const fullMarket = rows.map(marketBuckets);
  const currentMetrics = distributionMetrics(current, actualBuckets);
  const fullPoissonMetrics = distributionMetrics(fullPoisson, actualBuckets);
  const fullNegativeBinomialMetrics = distributionMetrics(fullNegativeBinomial, actualBuckets);
  const fullMarketMetrics = distributionMetrics(fullMarket, actualBuckets);
  return {
    currentOver25Poisson: currentMetrics,
    fullLadderPoisson: fullPoissonMetrics,
    fullLadderNegativeBinomial: fullNegativeBinomialMetrics,
    fullLadderMarket: fullMarketMetrics,
    improvementsVsCurrent: {
      fullLadderPoissonLogLoss: round6(currentMetrics.logLoss - fullPoissonMetrics.logLoss),
      fullLadderPoissonRps: round6(currentMetrics.rankedProbabilityScore - fullPoissonMetrics.rankedProbabilityScore),
      fullLadderNegativeBinomialLogLoss: round6(currentMetrics.logLoss - fullNegativeBinomialMetrics.logLoss),
      fullLadderNegativeBinomialRps: round6(currentMetrics.rankedProbabilityScore - fullNegativeBinomialMetrics.rankedProbabilityScore),
      fullLadderMarketLogLoss: round6(currentMetrics.logLoss - fullMarketMetrics.logLoss),
      fullLadderMarketRps: round6(currentMetrics.rankedProbabilityScore - fullMarketMetrics.rankedProbabilityScore)
    }
  };
}

function negativeBinomialBucketsFromLadder(row: ResearchRow) {
  const targets = [1 - row.over05, 1 - row.over15, 1 - row.over25, 1 - row.over35, 1 - row.over45];
  const dispersionGrid = [0.35, 0.5, 0.75, 1, 1.5, 2, 3, 5, 8, 12, 20, 40, 80, 200, 1000];
  let best = { loss: Number.POSITIVE_INFINITY, mean: lambdaFromOver25(row.over25), dispersion: 1000 };
  for (const dispersion of dispersionGrid) {
    let low = 0.2;
    let high = 8;
    for (let iteration = 0; iteration < 45; iteration += 1) {
      const left = low + (high - low) / 3;
      const right = high - (high - low) / 3;
      if (negativeBinomialLadderLoss(left, dispersion, targets) < negativeBinomialLadderLoss(right, dispersion, targets)) high = right;
      else low = left;
    }
    const mean = (low + high) / 2;
    const loss = negativeBinomialLadderLoss(mean, dispersion, targets);
    if (loss < best.loss) best = { loss, mean, dispersion };
  }
  return negativeBinomialBuckets(best.mean, best.dispersion);
}

function negativeBinomialLadderLoss(mean: number, dispersion: number, targets: number[]) {
  const buckets = negativeBinomialPmfThrough(mean, dispersion, 4);
  let cdf = 0;
  return average(buckets.map((probability, index) => {
    cdf += probability;
    return (logit(cdf) - logit(targets[index]!)) ** 2;
  }));
}

function negativeBinomialBuckets(mean: number, dispersion: number) {
  const first = negativeBinomialPmfThrough(mean, dispersion, 4);
  return normalize([...first, Math.max(1 - first.reduce((sum, value) => sum + value, 0), 1e-8)]);
}

function negativeBinomialPmfThrough(mean: number, dispersion: number, maxGoals: number) {
  const success = dispersion / (dispersion + mean);
  const failure = mean / (dispersion + mean);
  const probabilities = [Math.pow(success, dispersion)];
  for (let goals = 1; goals <= maxGoals; goals += 1) {
    probabilities.push(probabilities[goals - 1]! * (goals - 1 + dispersion) / goals * failure);
  }
  return probabilities;
}

function lambdasFromWinner(totalLambda: number, target: number[]): [number, number] {
  const objective = (logRatio: number) => {
    const ratio = Math.exp(logRatio);
    const home = totalLambda * ratio / (1 + ratio);
    const away = totalLambda / (1 + ratio);
    const winner = winnerProbabilities(dixonColesMatrix(home, away, -0.06, 12));
    return winner.reduce((sum, probability, index) => sum + (probability - target[index]!) ** 2, 0);
  };
  let low = -2.4;
  let high = 2.4;
  for (let iteration = 0; iteration < 80; iteration += 1) {
    const left = low + (high - low) / 3;
    const right = high - (high - low) / 3;
    if (objective(left) < objective(right)) high = right;
    else low = left;
  }
  const ratio = Math.exp((low + high) / 2);
  return [totalLambda * ratio / (1 + ratio), totalLambda / (1 + ratio)];
}

function dixonColesMatrix(homeLambda: number, awayLambda: number, rho: number, cap: number) {
  const matrix = Array.from({ length: cap + 1 }, () => Array(cap + 1).fill(0) as number[]);
  for (let home = 0; home <= cap; home += 1) {
    for (let away = 0; away <= cap; away += 1) {
      let tau = 1;
      if (home === 0 && away === 0) tau = Math.max(0.01, 1 - homeLambda * awayLambda * rho);
      else if (home === 0 && away === 1) tau = Math.max(0.01, 1 + homeLambda * rho);
      else if (home === 1 && away === 0) tau = Math.max(0.01, 1 + awayLambda * rho);
      else if (home === 1 && away === 1) tau = Math.max(0.01, 1 - rho);
      matrix[home]![away] = tau * poissonPmf(home, homeLambda) * poissonPmf(away, awayLambda);
    }
  }
  normalizeMatrix(matrix);
  return matrix;
}

function poissonPmf(goals: number, lambda: number) {
  let probability = Math.exp(-lambda);
  for (let value = 1; value <= goals; value += 1) probability *= lambda / value;
  return probability;
}

function winnerProbabilities(matrix: number[][]) {
  const values = [0, 0, 0];
  for (let home = 0; home < matrix.length; home += 1) {
    for (let away = 0; away < matrix[home]!.length; away += 1) {
      values[home > away ? 0 : home === away ? 1 : 2]! += matrix[home]![away]!;
    }
  }
  return normalize(values);
}

function rakeScoreMatrix(
  initial: number[][],
  constraints: { winner: number[]; totalBuckets: number[]; bttsYes?: number }
) {
  const matrix = initial.map((row) => [...row]);
  const totalBucket = (home: number, away: number) => constraints.totalBuckets.length === 2
    ? (home + away >= 3 ? 1 : 0)
    : Math.min(home + away, 5);
  for (let iteration = 0; iteration < 250; iteration += 1) {
    scaleMatrixGroups(matrix, constraints.totalBuckets, totalBucket, 0.55);
    scaleMatrixGroups(matrix, constraints.winner, (home, away) => home > away ? 0 : home === away ? 1 : 2, 0.55);
    if (constraints.bttsYes !== undefined) {
      scaleMatrixGroups(matrix, [1 - constraints.bttsYes, constraints.bttsYes], (home, away) => home > 0 && away > 0 ? 1 : 0, 0.55);
    }
    normalizeMatrix(matrix);
  }
  return matrix;
}

function scaleMatrixGroups(
  matrix: number[][],
  targets: number[],
  groupFn: (home: number, away: number) => number,
  damping: number
) {
  const totals = Array(targets.length).fill(0) as number[];
  for (let home = 0; home < matrix.length; home += 1) {
    for (let away = 0; away < matrix[home]!.length; away += 1) {
      totals[groupFn(home, away)]! += matrix[home]![away]!;
    }
  }
  const factors = targets.map((target, index) => Math.pow(target / Math.max(totals[index]!, 1e-12), damping));
  for (let home = 0; home < matrix.length; home += 1) {
    for (let away = 0; away < matrix[home]!.length; away += 1) {
      matrix[home]![away]! *= factors[groupFn(home, away)]!;
    }
  }
}

function normalizeMatrix(matrix: number[][]) {
  const total = matrix.reduce((sum, row) => sum + row.reduce((rowSum, value) => rowSum + value, 0), 0);
  for (const row of matrix) {
    for (let index = 0; index < row.length; index += 1) row[index]! /= total;
  }
}

function scoreMatrixMetrics(matrices: number[][][], actual: Array<[number, number]>): ScoreMatrixMetrics {
  let logLoss = 0;
  let brier = 0;
  let topHits = 0;
  for (let index = 0; index < matrices.length; index += 1) {
    const matrix = matrices[index]!;
    const [actualHome, actualAway] = actual[index]!;
    const actualProbability = Math.max(matrix[actualHome]![actualAway]!, 1e-12);
    logLoss -= Math.log(actualProbability);
    let squaredMass = 0;
    let topProbability = -1;
    let topHome = 0;
    let topAway = 0;
    for (let home = 0; home < matrix.length; home += 1) {
      for (let away = 0; away < matrix[home]!.length; away += 1) {
        const probability = matrix[home]![away]!;
        squaredMass += probability * probability;
        if (probability > topProbability) {
          topProbability = probability;
          topHome = home;
          topAway = away;
        }
      }
    }
    brier += 1 + squaredMass - 2 * actualProbability;
    if (topHome === actualHome && topAway === actualAway) topHits += 1;
  }
  return {
    sampleSize: matrices.length,
    exactScoreLogLoss: round6(logLoss / Math.max(matrices.length, 1)),
    exactScoreBrierScore: round6(brier / Math.max(matrices.length, 1)),
    topScoreAccuracy: round6(topHits / Math.max(matrices.length, 1))
  };
}

function pairedBootstrapScoreDifference(
  baseline: number[][][],
  candidate: number[][][],
  actual: Array<[number, number]>
): [number, number] {
  const random = seededRandom();
  const differences: number[] = [];
  for (let sample = 0; sample < 2000; sample += 1) {
    let difference = 0;
    for (let index = 0; index < actual.length; index += 1) {
      const selected = Math.floor(random() * actual.length);
      const [home, away] = actual[selected]!;
      difference += Math.log(Math.max(candidate[selected]![home]![away]!, 1e-12))
        - Math.log(Math.max(baseline[selected]![home]![away]!, 1e-12));
    }
    differences.push(difference / actual.length);
  }
  differences.sort((left, right) => left - right);
  return [round6(differences[Math.floor(differences.length * 0.025)]!), round6(differences[Math.floor(differences.length * 0.975)]!)];
}

function marketBuckets(row: ResearchRow): number[] {
  const under = projectNonDecreasing([1 - row.over05, 1 - row.over15, 1 - row.over25, 1 - row.over35, 1 - row.over45]);
  return bucketsFromUnderCdf(under);
}

function bucketsFromUnderCdf(under: number[]) {
  const buckets = [
    under[0]!,
    under[1]! - under[0]!,
    under[2]! - under[1]!,
    under[3]! - under[2]!,
    under[4]! - under[3]!,
    1 - under[4]!
  ];
  return normalize(buckets.map((value) => Math.max(value, 1e-8)));
}

function projectNonDecreasing(values: number[]): number[] {
  const blocks = values.map((value, index) => ({ value, weight: 1, start: index, end: index }));
  for (let index = 0; index < blocks.length - 1;) {
    if (blocks[index]!.value <= blocks[index + 1]!.value) {
      index += 1;
      continue;
    }
    const left = blocks[index]!;
    const right = blocks[index + 1]!;
    const weight = left.weight + right.weight;
    blocks.splice(index, 2, {
      value: (left.value * left.weight + right.value * right.weight) / weight,
      weight,
      start: left.start,
      end: right.end
    });
    index = Math.max(0, index - 1);
  }
  const projected = Array(values.length).fill(0) as number[];
  for (const block of blocks) {
    for (let index = block.start; index <= block.end; index += 1) projected[index] = block.value;
  }
  return projected.map(clampProbability);
}

function lambdaFromLadder(row: ResearchRow) {
  const underTargets = [1 - row.over05, 1 - row.over15, 1 - row.over25, 1 - row.over35, 1 - row.over45];
  let low = 0.05;
  let high = 8;
  for (let iteration = 0; iteration < 90; iteration += 1) {
    const left = low + (high - low) / 3;
    const right = high - (high - low) / 3;
    if (ladderLoss(left, underTargets) < ladderLoss(right, underTargets)) high = right;
    else low = left;
  }
  return (low + high) / 2;
}

function ladderLoss(lambda: number, underTargets: number[]) {
  return average(totalsLines.map((line, index) => {
    const predicted = poissonCdf(Math.floor(line), lambda);
    return (logit(predicted) - logit(underTargets[index]!)) ** 2;
  }));
}

function lambdaFromOver25(probability: number) {
  let low = 0.01;
  let high = 8;
  for (let iteration = 0; iteration < 80; iteration += 1) {
    const middle = (low + high) / 2;
    if (1 - poissonCdf(2, middle) < probability) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

function poissonBuckets(lambda: number) {
  const buckets: number[] = [];
  let probability = Math.exp(-lambda);
  buckets.push(probability);
  for (let goals = 1; goals <= 4; goals += 1) {
    probability *= lambda / goals;
    buckets.push(probability);
  }
  buckets.push(Math.max(1 - buckets.reduce((sum, value) => sum + value, 0), 1e-8));
  return normalize(buckets);
}

function poissonCdf(maxGoals: number, lambda: number) {
  let term = Math.exp(-lambda);
  let total = term;
  for (let goals = 1; goals <= maxGoals; goals += 1) {
    term *= lambda / goals;
    total += term;
  }
  return clampProbability(total);
}

function binaryMetrics(predictions: number[], actual: number[]): BinaryMetrics {
  if (predictions.length === 0) return { sampleSize: 0, brierScore: 0, logLoss: 0, expectedCalibrationError: 0 };
  const brier = average(predictions.map((probability, index) => (probability - actual[index]!) ** 2));
  const loss = average(predictions.map((probability, index) => {
    const bounded = clampProbability(probability);
    return -(actual[index]! * Math.log(bounded) + (1 - actual[index]!) * Math.log(1 - bounded));
  }));
  let ece = 0;
  for (let bin = 0; bin < 10; bin += 1) {
    const indexes = predictions.map((probability, index) => probability >= bin / 10 && (bin === 9 ? probability <= 1 : probability < (bin + 1) / 10) ? index : -1).filter((index) => index >= 0);
    if (indexes.length === 0) continue;
    const confidence = average(indexes.map((index) => predictions[index]!));
    const accuracy = average(indexes.map((index) => actual[index]!));
    ece += indexes.length / predictions.length * Math.abs(confidence - accuracy);
  }
  return { sampleSize: predictions.length, brierScore: round6(brier), logLoss: round6(loss), expectedCalibrationError: round6(ece) };
}

function distributionMetrics(predictions: number[][], actualBuckets: number[]): DistributionMetrics {
  const losses = predictions.map((probabilities, index) => -Math.log(Math.max(probabilities[actualBuckets[index]!]!, 1e-12)));
  const rpsValues = predictions.map((probabilities, index) => {
    let predictedCdf = 0;
    let score = 0;
    for (let bucket = 0; bucket < probabilities.length - 1; bucket += 1) {
      predictedCdf += probabilities[bucket]!;
      const actualCdf = actualBuckets[index]! <= bucket ? 1 : 0;
      score += (predictedCdf - actualCdf) ** 2;
    }
    return score / (probabilities.length - 1);
  });
  const absoluteErrors = predictions.map((probabilities, index) => {
    const expected = probabilities.reduce((sum, probability, bucket) => sum + probability * (bucket === 5 ? 5.75 : bucket), 0);
    return Math.abs(expected - actualBuckets[index]!);
  });
  return {
    sampleSize: predictions.length,
    logLoss: round6(average(losses)),
    rankedProbabilityScore: round6(average(rpsValues)),
    meanAbsoluteGoalError: round6(average(absoluteErrors))
  };
}

function pairedBootstrapBrierDifference(baseline: number[], candidate: number[], actual: number[]): [number, number] {
  const random = seededRandom();
  const differences: number[] = [];
  for (let sample = 0; sample < 2000; sample += 1) {
    let difference = 0;
    for (let index = 0; index < actual.length; index += 1) {
      const selected = Math.floor(random() * actual.length);
      difference += (baseline[selected]! - actual[selected]!) ** 2 - (candidate[selected]! - actual[selected]!) ** 2;
    }
    differences.push(difference / actual.length);
  }
  differences.sort((left, right) => left - right);
  return [round6(differences[Math.floor(differences.length * 0.025)]!), round6(differences[Math.floor(differences.length * 0.975)]!)];
}

function pairedBootstrapDistributionDifference(baseline: number[][], candidate: number[][], actual: number[]): [number, number] {
  const random = seededRandom();
  const differences: number[] = [];
  for (let sample = 0; sample < 2000; sample += 1) {
    let difference = 0;
    for (let index = 0; index < actual.length; index += 1) {
      const selected = Math.floor(random() * actual.length);
      const outcome = actual[selected]!;
      difference += Math.log(Math.max(candidate[selected]![outcome]!, 1e-12))
        - Math.log(Math.max(baseline[selected]![outcome]!, 1e-12));
    }
    differences.push(difference / actual.length);
  }
  differences.sort((left, right) => left - right);
  return [round6(differences[Math.floor(differences.length * 0.025)]!), round6(differences[Math.floor(differences.length * 0.975)]!)];
}

function seededRandom() {
  let state = 0x6d2b79f5;
  return () => {
    state |= 0;
    state = state + 0x6d2b79f5 | 0;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value = value + Math.imul(value ^ value >>> 7, 61 | value) ^ value;
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function passesBinaryRule(candidate: CandidateResult) {
  const relative = candidate.brierImprovementVsMarket / Math.max(candidate.test.brierScore + candidate.brierImprovementVsMarket, 1e-9);
  return candidate.brierImprovementVsMarket >= 0.001
    && relative >= 0.005
    && candidate.logLossImprovementVsMarket > 0
    && candidate.brierImprovement95CiVsMarket[0] > 0;
}

function passesDistributionRule(candidate: OrdinalDistributionResult) {
  const relativeLogLoss = candidate.logLossImprovementVsCurrent / Math.max(candidate.test.logLoss + candidate.logLossImprovementVsCurrent, 1e-9);
  return candidate.logLossImprovementVsCurrent >= 0.008
    && relativeLogLoss >= 0.005
    && candidate.rankedProbabilityScoreImprovementVsCurrent > 0
    && candidate.logLossImprovement95CiVsCurrent[0] > 0;
}

function solveLinearSystem(matrix: number[][], vector: number[]) {
  const augmented = matrix.map((row, index) => [...row, vector[index]!]);
  for (let column = 0; column < matrix.length; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < matrix.length; row += 1) {
      if (Math.abs(augmented[row]![column]!) > Math.abs(augmented[pivot]![column]!)) pivot = row;
    }
    [augmented[column], augmented[pivot]] = [augmented[pivot]!, augmented[column]!];
    const divisor = Math.abs(augmented[column]![column]!) < 1e-12 ? 1e-12 : augmented[column]![column]!;
    for (let index = column; index <= matrix.length; index += 1) augmented[column]![index]! /= divisor;
    for (let row = 0; row < matrix.length; row += 1) {
      if (row === column) continue;
      const factor = augmented[row]![column]!;
      for (let index = column; index <= matrix.length; index += 1) augmented[row]![index]! -= factor * augmented[column]![index]!;
    }
  }
  return augmented.map((row) => row[matrix.length]!);
}

function temperatureCalibrate(probability: number, temperature: number) {
  return sigmoid(logit(probability) / temperature);
}

function isNonIncreasing(values: number[]) {
  return values.every((value, index) => index === 0 || value <= values[index - 1]! + 1e-10);
}

function countBy<T>(values: T[], keyFn: (value: T) => string) {
  return Object.fromEntries([...values.reduce((counts, value) => counts.set(keyFn(value), (counts.get(keyFn(value)) ?? 0) + 1), new Map<string, number>())].sort());
}

function roundModel(model: FittedLogistic): FittedLogistic {
  return {
    ...model,
    means: model.means.map(round6),
    scales: model.scales.map(round6),
    coefficients: model.coefficients.map(round6)
  };
}

function roundRidge(model: FittedRidge): FittedRidge {
  return {
    ...model,
    means: model.means.map(round6),
    scales: model.scales.map(round6),
    coefficients: model.coefficients.map(round6)
  };
}

function normalize(values: number[]) {
  const total = values.reduce((sum, value) => sum + value, 0);
  return values.map((value) => value / total);
}

function logit(probability: number) {
  const bounded = clampProbability(probability);
  return Math.log(bounded / (1 - bounded));
}

function sigmoid(value: number) {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const expValue = Math.exp(value);
  return expValue / (1 + expValue);
}

function clampProbability(value: number) {
  return Math.max(probabilityFloor, Math.min(1 - probabilityFloor, value));
}

function nullableProbability(value: unknown) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  return clampProbability(Number(value));
}

function dot(left: number[], right: number[]) {
  return left.reduce((sum, value, index) => sum + value * right[index]!, 0);
}

function average(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(values.length, 1);
}

function round6(value: number) {
  return Number(value.toFixed(6));
}

async function loadEnv(path: string) {
  try {
    const values = parseDotEnv(await readFile(path, "utf8"));
    for (const [key, value] of Object.entries(values)) {
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function outputArgument(argv: string[]) {
  const index = argv.indexOf("--out");
  if (index < 0) return null;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error("--out requires a path.");
  return resolve(rootDir, value);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});

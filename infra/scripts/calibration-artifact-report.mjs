import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

const requireFromDbPackage = createRequire(new URL("../../packages/db/package.json", import.meta.url));
const { PrismaClient } = requireFromDbPackage("@prisma/client");
const prisma = new PrismaClient();

const outputIndex = process.argv.indexOf("--out");
const outputPath = outputIndex >= 0 ? process.argv[outputIndex + 1] : null;

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

function parseResult(value) {
  if (!value) {
    return null;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

function actualWinner(homeGoals, awayGoals) {
  if (homeGoals > awayGoals) {
    return "home";
  }
  if (awayGoals > homeGoals) {
    return "away";
  }
  return "draw";
}

function winnerBrier(probabilities, actual) {
  return ["home", "draw", "away"].reduce(
    (sum, outcome) => sum + (clamp(Number(probabilities?.[outcome] ?? 0)) - (outcome === actual ? 1 : 0)) ** 2,
    0
  );
}

function binaryBrier(probability, actual) {
  return (clamp(Number(probability ?? 0.5)) - actual) ** 2;
}

function binaryLogLoss(probability, actual) {
  const bounded = clamp(Number(probability ?? 0.5), 1e-9, 1 - 1e-9);
  return -(actual * Math.log(bounded) + (1 - actual) * Math.log(1 - bounded));
}

function confidenceBins(samples, probabilityForSample, actualForSample, bucketCount = 10) {
  const buckets = Array.from({ length: bucketCount }, () => []);
  for (const sample of samples) {
    const probability = probabilityForSample(sample);
    const confidence = clamp(Math.max(probability, 1 - probability));
    const index = Math.min(Math.floor(confidence * bucketCount), bucketCount - 1);
    buckets[index].push([confidence, actualForSample(sample)]);
  }

  return buckets.flatMap((bucket, index) => {
    if (bucket.length === 0) {
      return [];
    }
    const averageConfidence = bucket.reduce((sum, [confidence]) => sum + confidence, 0) / bucket.length;
    const accuracy = bucket.reduce((sum, [, actual]) => sum + actual, 0) / bucket.length;
    return [{
      lower: index / bucketCount,
      upper: (index + 1) / bucketCount,
      count: bucket.length,
      averageConfidence: Number(averageConfidence.toFixed(4)),
      accuracy: Number(accuracy.toFixed(4))
    }];
  });
}

function ece(bins, total) {
  if (total <= 0) {
    return 0;
  }
  return bins.reduce((sum, bucket) => sum + Math.abs(bucket.averageConfidence - bucket.accuracy) * bucket.count, 0) / total;
}

function skillScore(modelBrier, baselineBrier) {
  if (baselineBrier <= 1e-12) {
    return 0;
  }
  return clamp(1 - modelBrier / baselineBrier, -1, 1);
}

function summarizeWinner(samples) {
  if (samples.length === 0) {
    return emptySummary();
  }
  const counts = { home: 1, draw: 1, away: 1 };
  for (const sample of samples) {
    counts[sample.actualWinner] += 1;
  }
  const totalCounts = counts.home + counts.draw + counts.away;
  const climatology = {
    home: counts.home / totalCounts,
    draw: counts.draw / totalCounts,
    away: counts.away / totalCounts
  };
  const modelBrier = average(samples.map((sample) => winnerBrier(sample.winnerPrediction, sample.actualWinner)));
  const baselineBrier = average(samples.map((sample) => winnerBrier(climatology, sample.actualWinner)));
  const bins = confidenceBins(
    samples,
    (sample) => Math.max(...Object.values(sample.winnerPrediction).map(Number)),
    (sample) => {
      const predicted = Object.entries(sample.winnerPrediction).sort((a, b) => Number(b[1]) - Number(a[1]))[0]?.[0];
      return predicted === sample.actualWinner ? 1 : 0;
    }
  );

  return {
    sampleSize: samples.length,
    brierScore: Number(modelBrier.toFixed(4)),
    brierSkillVsClimatology: Number(skillScore(modelBrier, baselineBrier).toFixed(4)),
    expectedCalibrationError: Number(ece(bins, samples.length).toFixed(4)),
    bins
  };
}

function summarizeBinary(samples, key) {
  const marketSamples = samples.filter((sample) => typeof sample[key] === "number");
  if (marketSamples.length === 0) {
    return emptySummary();
  }
  const eventRate = average(marketSamples.map((sample) => sample[`${key}Actual`]));
  const modelBrier = average(marketSamples.map((sample) => binaryBrier(sample[key], sample[`${key}Actual`])));
  const baselineBrier = average(marketSamples.map((sample) => binaryBrier(eventRate, sample[`${key}Actual`])));
  const marketBrierSamples = marketSamples.filter((sample) => typeof sample[`${key}Market`] === "number");
  const marketBrier = marketBrierSamples.length
    ? average(marketBrierSamples.map((sample) => binaryBrier(sample[`${key}Market`], sample[`${key}Actual`])))
    : null;
  const bins = confidenceBins(
    marketSamples,
    (sample) => sample[key],
    (sample) => {
      const predicted = sample[key] >= 0.5 ? 1 : 0;
      return predicted === sample[`${key}Actual`] ? 1 : 0;
    }
  );

  return {
    sampleSize: marketSamples.length,
    logLoss: Number(average(marketSamples.map((sample) => binaryLogLoss(sample[key], sample[`${key}Actual`]))).toFixed(4)),
    brierScore: Number(modelBrier.toFixed(4)),
    brierSkillVsClimatology: Number(skillScore(modelBrier, baselineBrier).toFixed(4)),
    brierSkillVsMarket: marketBrier === null ? null : Number(skillScore(modelBrier, marketBrier).toFixed(4)),
    expectedCalibrationError: Number(ece(bins, marketSamples.length).toFixed(4)),
    bins
  };
}

function emptySummary() {
  return {
    sampleSize: 0,
    brierScore: 0,
    brierSkillVsClimatology: 0,
    expectedCalibrationError: 0,
    bins: []
  };
}

function reliabilityCurveFromBins(bins, fallback) {
  const sampleSize = bins.reduce((sum, bucket) => sum + bucket.count, 0);
  if (!bins.length || sampleSize < 30) {
    return fallback;
  }
  const curve = bins.map((bucket) => [bucket.averageConfidence, bucket.accuracy]);
  if (curve.length === 1) {
    const [confidence, accuracy] = curve[0];
    return [[0, fallback[0]?.[1] ?? 0.08], [confidence, accuracy], [1, fallback[fallback.length - 1]?.[1] ?? 0.95]];
  }
  curve[0][0] = 0;
  curve[curve.length - 1][0] = 1;
  return curve;
}

function marketSkillFromSummary(summary, fallbackSkill, fallbackEdge = 0.03) {
  return {
    forecastBrierSkill: Number(clamp(Math.max(summary.brierSkillVsClimatology ?? 0, fallbackSkill), 0, 0.7).toFixed(4)),
    marketEdgeSkill: Number(clamp(Math.max(summary.brierSkillVsMarket ?? 0, fallbackEdge), 0, 0.4).toFixed(4)),
    sampleSize: summary.sampleSize,
    effectiveSampleSize: Number(Math.sqrt(Math.max(summary.sampleSize, 0)).toFixed(4))
  };
}

function buildCalibrationArtifactPatch(markets) {
  return {
    version: `postgres-${new Date().toISOString().slice(0, 10)}`,
    winnerExpectedCalibrationError: stableCalibrationError(markets.winner, 0.065),
    over25ExpectedCalibrationError: stableCalibrationError(markets.over25, 0.07),
    bttsExpectedCalibrationError: stableCalibrationError(markets.btts, 0.075),
    winnerReliability: reliabilityCurveFromBins(markets.winner.bins, [[0, 0.08], [1, 0.96]]),
    over25Reliability: reliabilityCurveFromBins(markets.over25.bins, [[0, 0.07], [1, 0.95]]),
    bttsReliability: reliabilityCurveFromBins(markets.btts.bins, [[0, 0.07], [1, 0.95]]),
    marketSkill: {
      winner: {
        priorEffectiveSampleSize: 24,
        global: marketSkillFromSummary(markets.winner, 0.22, 0.025)
      },
      over25: {
        priorEffectiveSampleSize: 20,
        global: marketSkillFromSummary(markets.over25, 0.22, 0.025)
      },
      btts: {
        priorEffectiveSampleSize: 20,
        global: marketSkillFromSummary(markets.btts, 0.2, 0.02)
      }
    }
  };
}

function stableCalibrationError(summary, fallback) {
  return summary.sampleSize >= 30 ? summary.expectedCalibrationError : fallback;
}

function average(values) {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function marketProbabilityFromResult(result, market, selection) {
  const snapshots = result?.odds?.snapshots ?? result?.sourcePayload?.odds?.snapshots ?? [];
  const match = snapshots.find(
    (snapshot) =>
      snapshot?.market === market &&
      snapshot?.selection === selection &&
      typeof snapshot?.fairProbability === "number"
  );
  return match ? clamp(Number(match.fairProbability)) : null;
}

const rows = await prisma.$queryRaw`
  SELECT
    j.id,
    j."matchId",
    j."completedAt",
    j.result,
    m.league,
    m.date,
    s."homeGoals",
    s."awayGoals"
  FROM "AnalysisJob" j
  JOIN "Match" m ON m.id = j."matchId"
  JOIN "MatchStat" s ON s."matchId" = m.id
  WHERE j.status = 'completed'
    AND j.result IS NOT NULL
    AND s."homeGoals" IS NOT NULL
    AND s."awayGoals" IS NOT NULL
  ORDER BY COALESCE(j."completedAt", j."updatedAt") ASC
`;

const samples = rows.flatMap((row) => {
  const result = parseResult(row.result);
  const prediction = result?.prediction ?? result;
  const winnerPrediction = prediction?.winnerPrediction;
  if (!winnerPrediction) {
    return [];
  }
  const homeGoals = Number(row.homeGoals);
  const awayGoals = Number(row.awayGoals);
  const over25 = prediction?.marketReport?.over25 ?? prediction?.markets?.over_2_5;
  const btts = prediction?.marketReport?.btts ?? prediction?.markets?.btts;
  return [{
    id: row.id,
    matchId: row.matchId,
    league: row.league,
    timestamp: row.completedAt ?? row.date,
    winnerPrediction,
    actualWinner: actualWinner(homeGoals, awayGoals),
    over25: typeof over25 === "number" ? clamp(over25) : null,
    over25Actual: homeGoals + awayGoals >= 3 ? 1 : 0,
    over25Market: marketProbabilityFromResult(result, "totals", "over"),
    btts: typeof btts === "number" ? clamp(btts) : null,
    bttsActual: homeGoals > 0 && awayGoals > 0 ? 1 : 0,
    bttsMarket: marketProbabilityFromResult(result, "btts", "yes")
  }];
});

const markets = {
  winner: summarizeWinner(samples),
  over25: summarizeBinary(samples, "over25"),
  btts: summarizeBinary(samples, "btts")
};

const report = {
  generatedAt: new Date().toISOString(),
  source: "postgres:AnalysisJob.result",
  sampleSize: samples.length,
  markets,
  calibrationArtifactPatch: buildCalibrationArtifactPatch(markets)
};

const json = `${JSON.stringify(report, null, 2)}\n`;
if (outputPath) {
  await writeFile(outputPath, json, "utf8");
} else {
  process.stdout.write(json);
}

await prisma.$disconnect();

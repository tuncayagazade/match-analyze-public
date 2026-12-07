import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("analysis routes", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.NODE_ENV = "test";
    process.env.APP_ORIGIN = "http://localhost:5173";
    process.env.API_PORT = "4000";
    process.env.WORKER_CONCURRENCY = "1";
    process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/match_analyze";
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.JWT_SECRET = "test-secret";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
    process.env.SCRAPER_SERVICE_URL = "http://localhost:8001";
    process.env.ML_SERVICE_URL = "http://localhost:8002";
    process.env.API_FOOTBALL_BASE_URL = "https://v3.football.api-sports.io";
    process.env.OPENWEATHERMAP_BASE_URL = "https://api.openweathermap.org";
    process.env.MATCH_SOURCE_STALE_MINUTES = "360";
    process.env.WEATHER_SOURCE_STALE_MINUTES = "180";
    process.env.FORM_SOURCE_STALE_MINUTES = "60";
    process.env.SCRAPE_TARGETS = "bet365";
  });

  it("requires authentication for analysis status and result reads", async () => {
    const { app } = await createAnalysisTestApp();

    const statusResponse = await request(app).get("/api/analysis/job-1/status");
    expect(statusResponse.status).toBe(401);
    expect(statusResponse.body.code).toBe("AUTH_MISSING_ACCESS_TOKEN");

    const resultResponse = await request(app).get("/api/analysis/job-1/result");
    expect(resultResponse.status).toBe(401);
    expect(resultResponse.body.code).toBe("AUTH_MISSING_ACCESS_TOKEN");
  });

  it("accepts access-token cookies for analysis status polling", async () => {
    const { app, mocks } = await createAnalysisTestApp();
    const response = await request(app)
      .get("/api/analysis/job-1/status")
      .set("Cookie", [`match_analyze_access=${signAccessToken("user", "user-1")}`]);

    expect(response.status).toBe(200);
    expect(response.body.jobId).toBe("job-1");
    expect(mocks.getStatus).toHaveBeenCalledWith("job-1", {
      userId: "user-1",
      role: "user"
    });
  });
});

async function createAnalysisTestApp() {
  const startAnalysis = vi.fn().mockResolvedValue({
    jobId: "job-1",
    reused: false
  });
  const getStatus = vi.fn().mockResolvedValue({
    jobId: "job-1",
    stage: "base_data",
    state: "running",
    progress: 25,
    message: "Working.",
    updatedAt: "2026-03-31T12:00:00.000Z",
    warnings: []
  });
  const getResult = vi.fn().mockResolvedValue({
    jobId: "job-1",
    matchId: "match-1",
    summary: "Done.",
    confidenceScore: 0.7,
    winnerPrediction: {
      home: 0.5,
      draw: 0.2,
      away: 0.3
    },
    markets: {},
    match: {
      matchId: "match-1",
      kickoffAt: "2026-04-10T17:00:00.000Z",
      kickoffTimezone: "UTC",
      league: "Premier League",
      leagueId: "PL",
      country: "England",
      season: 2025,
      status: "TIMED",
      venue: "Example Stadium",
      venueCity: "London",
      venueCountry: "England",
      referee: "Referee",
      homeTeam: {
        id: "home",
        name: "Home"
      },
      awayTeam: {
        id: "away",
        name: "Away"
      },
      source: {
        provider: "demo-local",
        externalMatchId: "demo-match",
        lastSyncedAt: "2026-03-31T12:00:00.000Z",
        dataState: "fresh"
      },
      coverage: {
        baseData: "fresh",
        form: "fresh"
      },
      form: []
    },
    intelligence: {
      injuries: [],
      suspensions: [],
      lineups: [],
      formNotes: [],
      home: {
        teamId: "home",
        teamName: "Home",
        absences: [],
        rotationRisk: 0,
        restDays: 7,
        motivation: 0,
        lineupConfidence: 1,
        tacticalNotes: [],
        teamProfile: {
          attackRating: 0.5,
          defenseRating: 0.5,
          tempoRating: 0.5,
          aggressionRating: 0.5,
          setPieceRating: 0.5,
          crossingReliance: 0.5,
          aerialReliance: 0.5,
          shortPassingReliance: 0.5
        },
        availabilityPenalty: 0
      },
      away: {
        teamId: "away",
        teamName: "Away",
        absences: [
          {
            playerName: "Key Full Back",
            position: "FB",
            status: "out",
            impactScore: 0.63,
            sourceImpactScore: 0.2,
            playerImportanceScore: 0.63,
            keyPlayerTier: "important",
            seasonAppearances: 18,
            seasonMinutesPlayed: 1520,
            marketValueEur: 28000000,
            note: "Transfermarkt: current squad regular"
          }
        ],
        rotationRisk: 0,
        restDays: 7,
        motivation: 0,
        lineupConfidence: 1,
        tacticalNotes: [],
        teamProfile: {
          attackRating: 0.5,
          defenseRating: 0.5,
          tempoRating: 0.5,
          aggressionRating: 0.5,
          setPieceRating: 0.5,
          crossingReliance: 0.5,
          aerialReliance: 0.5,
          shortPassingReliance: 0.5
        },
        availabilityPenalty: 0
      },
      provider: "local",
      dataState: "fresh",
      collectedAt: "2026-03-31T12:00:00.000Z",
      warnings: []
    },
    odds: {
      snapshots: [],
      provider: "local",
      dataState: "fresh",
      collectedAt: "2026-03-31T12:00:00.000Z",
      warnings: []
    },
    historical: {
      items: []
    },
      prediction: {
        confidenceScore: 0.7,
        dataQualityScore: 0.8,
        winnerPrediction: {
        home: 0.5,
        draw: 0.2,
        away: 0.3
        },
        markets: {},
        modelVersion: "JJ-forecast v1.0 preview",
        calibrationVersion: "default-v1",
        confidenceComponents: {
          calibratedReliability: 0.8,
          sharpness: 0.74,
          localBrierSkill: 0.66,
          dataQuality: 0.8,
          historicalCoverage: 0.4
        },
        featureSummary: {
          historicalMatchCount: 0,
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
          homeRotationRisk: 0,
          awayRotationRisk: 0,
          restEdge: 0,
          motivationEdge: 0,
          historicalEdge: 0,
          oddsEdge: 0,
        avgHomeImpliedProbability: 0,
        avgDrawImpliedProbability: 0,
        avgAwayImpliedProbability: 0
      },
      expectedGoals: {
        home: 1,
        away: 1,
        total: 2
      },
      marketConfidence: {
        winner: 0.7,
        goals: 0.6,
        btts: 0.6,
          corners: 0.5,
          cards: 0.5
        },
        probabilityModel: {
          kind: "dixon_coles",
          homeLambda: 1,
          awayLambda: 1,
          rho: -0.06,
          matrixMass: 0.999,
          effectiveSampleSize: 0
        },
        historicalSummary: {
          sampleSize: 0,
          homeWinRate: 0,
        drawRate: 0,
        awayWinRate: 0,
        avgTotalGoals: 0,
        avgTotalCorners: 0,
        avgTotalCards: 0
      },
      breakdown: {
        homePower: 0,
        awayPower: 0,
        drawScore: 0,
        powerDiff: 0,
        contributions: []
      },
      scorelinePrediction: {
        homeGoals: 1,
        awayGoals: 1,
        probability: 0.2
      },
        marketReport: {
          over25: 0.5,
          btts: 0.5,
          totalGoals: 2,
          totalCorners: 9,
          totalCards: 4
        },
        rankedHistoricalMatches: []
      },
    explanation: {
      summary: "Done.",
      reasons: []
    },
    sourceCoverage: {
      baseData: "fresh",
      form: "fresh",
      intelligence: "fresh",
      odds: "fresh"
    },
    dataFreshness: {
      provider: "demo-local",
      lastSyncedAt: "2026-03-31T12:00:00.000Z",
      formSyncedAt: "2026-03-31T12:00:00.000Z",
      intelligenceCollectedAt: "2026-03-31T12:00:00.000Z",
      oddsCollectedAt: "2026-03-31T12:00:00.000Z"
    },
    warnings: [],
    generatedAt: "2026-03-31T12:00:00.000Z"
  });
  const stream = vi.fn();

  vi.doMock("../src/services/analysis-service.js", () => ({
    AnalysisService: vi.fn().mockImplementation(() => ({
      startAnalysis,
      getStatus,
      getResult
    }))
  }));

  vi.doMock("../src/services/analysis-status-broker.js", () => ({
    AnalysisStatusBroker: vi.fn().mockImplementation(() => ({
      stream
    }))
  }));

  const { analysisRouter } = await import("../src/routes/analysis.js");
  const { errorHandler } = await import("../src/middleware/error-handler.js");

  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/analysis", analysisRouter);
  app.use(errorHandler);

  return {
    app,
    mocks: {
      startAnalysis,
      getStatus,
      getResult,
      stream
    }
  };
}

function signAccessToken(role: "user" | "admin", userId: string) {
  return jwt.sign(
    {
      sub: userId,
      role
    },
    process.env.JWT_SECRET!,
    {
      expiresIn: "15m"
    }
  );
}

import { beforeEach, describe, expect, it, vi } from "vitest";

describe("AnalysisService", () => {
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

  it("preserves warning state when the latest event is degraded", async () => {
    vi.doMock("bullmq", () => ({
      Queue: vi.fn().mockImplementation(() => ({
        add: vi.fn()
      }))
    }));

    vi.doMock("../src/lib/redis.js", () => ({
      redis: {
        get: vi.fn(),
        setex: vi.fn()
      },
      analysisResultCacheKey: (jobId: string) => `analysis:result:${jobId}`
    }));

    const { AnalysisService } = await import("../src/services/analysis-service.js");
    const service = new AnalysisService(
      {
        findActiveByMatchId: vi.fn(),
        createQueuedJob: vi.fn(),
        findById: vi.fn().mockResolvedValue({
          id: "job-1",
          status: "running",
          currentStage: "odds",
          progress: 60,
          updatedAt: new Date("2026-03-31T12:00:00.000Z"),
          warnings: ["Odds feed unavailable."],
          startedById: "user-1",
          events: [
            {
              state: "warning",
              message: "Odds feed unavailable."
            }
          ]
        }),
        storeResult: vi.fn()
      } as never,
      {
        ensureAnalysisContext: vi.fn()
      } as never
    );

    const result = await service.getStatus("job-1", {
      userId: "user-1",
      role: "user"
    });

    expect(result.state).toBe("warning");
    expect(result.message).toBe("Odds feed unavailable.");
  });

  it("checks ownership before serving cached results", async () => {
    const redisGet = vi.fn();

    vi.doMock("bullmq", () => ({
      Queue: vi.fn().mockImplementation(() => ({
        add: vi.fn()
      }))
    }));

    vi.doMock("../src/lib/redis.js", () => ({
      redis: {
        get: redisGet,
        setex: vi.fn()
      },
      analysisResultCacheKey: (jobId: string) => `analysis:result:${jobId}`
    }));

    const { AnalysisService } = await import("../src/services/analysis-service.js");
    const service = new AnalysisService(
      {
        findActiveByMatchId: vi.fn(),
        createQueuedJob: vi.fn(),
        findById: vi.fn().mockResolvedValue({
          id: "job-1",
          status: "completed",
          currentStage: "compile",
          progress: 100,
          updatedAt: new Date("2026-03-31T12:00:00.000Z"),
          warnings: [],
          startedById: "owner-1",
          result: {},
          events: []
        }),
        storeResult: vi.fn()
      } as never,
      {
        ensureAnalysisContext: vi.fn()
      } as never
    );

    await expect(
      service.getResult("job-1", {
        userId: "user-2",
        role: "user"
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: "ANALYSIS_FORBIDDEN"
    });

    expect(redisGet).not.toHaveBeenCalled();
  });

  it("lists recent completed analyses for the requesting user", async () => {
    vi.doMock("bullmq", () => ({
      Queue: vi.fn().mockImplementation(() => ({
        add: vi.fn()
      }))
    }));

    vi.doMock("../src/lib/redis.js", () => ({
      redis: {
        get: vi.fn(),
        setex: vi.fn()
      },
      analysisResultCacheKey: (jobId: string) => `analysis:result:${jobId}`
    }));

    const completedResult = {
      jobId: "job-42",
      matchId: "api-football:1394672",
      summary: "Galatasaray project the stronger chance creation profile.",
      confidenceScore: 0.74,
      winnerPrediction: {
        home: 0.22,
        draw: 0.25,
        away: 0.53
      },
      markets: {},
      match: {
        matchId: "api-football:1394672",
        kickoffAt: "2026-04-08T17:00:00.000Z",
        kickoffTimezone: "UTC",
        league: "Turkish League",
        leagueId: "203",
        country: "Turkey",
        season: 2025,
        status: "NS",
        venue: "Gursel Aksel Stadium",
        venueCity: "Izmir",
        venueCountry: "Turkey",
        referee: "A. Akarsu",
        homeTeam: {
          id: "994",
          name: "Goztepe"
        },
        awayTeam: {
          id: "645",
          name: "Galatasaray"
        },
        source: {
          provider: "api-football",
          externalMatchId: "1394672",
          lastSyncedAt: "2026-04-08T15:31:48.891Z",
          dataState: "fresh"
        },
        coverage: {
          baseData: "fresh",
          form: "partial"
        },
        form: []
      },
      intelligence: {
        injuries: [],
        suspensions: [],
        lineups: [],
        formNotes: [],
        home: {
          teamId: "994",
          teamName: "Goztepe",
          absences: [],
          rotationRisk: 0.1,
          restDays: 6,
          motivation: 1,
          lineupConfidence: 0.75,
          tacticalNotes: [],
          teamProfile: {
            attackRating: 0.42,
            defenseRating: 0.48,
            tempoRating: 0.5,
            aggressionRating: 0.55,
            setPieceRating: 0.44
          },
          availabilityPenalty: -0.05
        },
        away: {
          teamId: "645",
          teamName: "Galatasaray",
          absences: [],
          rotationRisk: 0.08,
          restDays: 6,
          motivation: 1,
          lineupConfidence: 0.82,
          tacticalNotes: [],
          teamProfile: {
            attackRating: 0.71,
            defenseRating: 0.66,
            tempoRating: 0.61,
            aggressionRating: 0.49,
            setPieceRating: 0.58
          },
          availabilityPenalty: -0.03
        },
        provider: "scraper-service",
        dataState: "fresh",
        collectedAt: "2026-04-08T15:31:50.000Z",
        warnings: []
      },
      odds: {
        snapshots: [],
        provider: "odds-api",
        dataState: "partial",
        collectedAt: "2026-04-08T15:31:51.000Z",
        warnings: []
      },
      historical: {
        items: []
      },
      prediction: {
        confidenceScore: 0.74,
        dataQualityScore: 0.68,
        winnerPrediction: {
          home: 0.22,
          draw: 0.25,
          away: 0.53
        },
        markets: {},
        modelVersion: "test-model",
        calibrationVersion: "test-calibration",
        confidenceComponents: {
          calibratedReliability: 0.7,
          sharpness: 0.66,
          dataQuality: 0.68,
          historicalCoverage: 0.62
        },
        featureSummary: {
          historicalMatchCount: 0,
          missingBlocks: [],
          derivedBlocks: [],
          agreementSignals: [],
          sourceState: "fresh",
          oddsBasis: "derived",
          similarityBasis: "derived_odds",
          homeFormScore: 0.44,
          awayFormScore: 0.62,
          homeAvailabilityPenalty: -0.05,
          awayAvailabilityPenalty: -0.03,
          homeRotationRisk: 0.1,
          awayRotationRisk: 0.08,
          restEdge: 0,
          motivationEdge: 0,
          historicalEdge: 0.04,
          oddsEdge: 0.11,
          avgHomeImpliedProbability: 0.28,
          avgDrawImpliedProbability: 0.25,
          avgAwayImpliedProbability: 0.47
        },
        expectedGoals: {
          home: 1.05,
          away: 1.61,
          total: 2.66
        },
        marketConfidence: {
          winner: 0.74,
          goals: 0.59,
          btts: 0.52,
          corners: 0.41,
          cards: 0.37
        },
        probabilityModel: {
          kind: "dixon_coles",
          homeLambda: 1.05,
          awayLambda: 1.61,
          rho: -0.08,
          matrixMass: 0.99,
          effectiveSampleSize: 112
        },
        historicalSummary: {
          sampleSize: 0,
          homeWinRate: 0.33,
          drawRate: 0.24,
          awayWinRate: 0.43,
          avgTotalGoals: 2.61,
          avgTotalCorners: 9.4,
          avgTotalCards: 4.8
        },
        breakdown: {
          homePower: 0.44,
          awayPower: 0.67,
          drawScore: 0.25,
          powerDiff: -0.23,
          contributions: []
        },
        scorelinePrediction: {
          homeGoals: 1,
          awayGoals: 2,
          probability: 0.16
        },
        marketReport: {
          over25: 0.56,
          btts: 0.53,
          totalGoals: 2.66,
          totalCorners: 9.4,
          totalCards: 4.8
        },
        rankedHistoricalMatches: []
      },
      explanation: {
        summary: "Away side project better.",
        reasons: []
      },
      sourceCoverage: {
        baseData: "fresh",
        form: "partial",
        intelligence: "fresh",
        odds: "partial"
      },
      dataFreshness: {
        provider: "api-football",
        lastSyncedAt: "2026-04-08T15:31:48.891Z",
        formSyncedAt: null,
        intelligenceCollectedAt: "2026-04-08T15:31:50.000Z",
        oddsCollectedAt: "2026-04-08T15:31:51.000Z"
      },
      warnings: ["Manual odds are recommended for tighter market grounding."],
      generatedAt: "2026-04-08T15:32:10.000Z"
    };

    const listCompletedByUser = vi.fn().mockResolvedValue([
      {
        id: "job-42",
        completedAt: new Date("2026-04-08T15:32:12.000Z"),
        result: completedResult
      }
    ]);

    const { AnalysisService } = await import("../src/services/analysis-service.js");
    const service = new AnalysisService(
      {
        findActiveByMatchId: vi.fn(),
        createQueuedJob: vi.fn(),
        findById: vi.fn(),
        listCompletedByUser,
        storeResult: vi.fn()
      } as never,
      {
        ensureAnalysisContext: vi.fn()
      } as never
    );

    const items = await service.listCompleted(
      {
        userId: "user-1",
        role: "user"
      },
      6
    );

    expect(listCompletedByUser).toHaveBeenCalledWith("user-1", 6);
    expect(items).toEqual([
      {
        jobId: "job-42",
        completedAt: "2026-04-08T15:32:12.000Z",
        generatedAt: "2026-04-08T15:32:10.000Z",
        summary: "Galatasaray project the stronger chance creation profile.",
        confidenceScore: 0.74,
        winnerPrediction: {
          home: 0.22,
          draw: 0.25,
          away: 0.53
        },
        scorelinePrediction: {
          homeGoals: 1,
          awayGoals: 2,
          probability: 0.16
        },
        marketReport: {
          over25: 0.56,
          btts: 0.53,
          totalGoals: 2.66,
          totalCorners: 9.4,
          totalCards: 4.8
        },
        betRecommendation: null,
        betRecommendations: [],
        warnings: ["Manual odds are recommended for tighter market grounding."],
        match: completedResult.match
      }
    ]);
  });

  it("queues manual revisions from a completed source job without refreshing match context", async () => {
    const queueAdd = vi.fn();

    vi.doMock("bullmq", () => ({
      Queue: vi.fn().mockImplementation(() => ({
        add: queueAdd
      }))
    }));

    vi.doMock("../src/lib/redis.js", () => ({
      redis: {
        get: vi.fn(),
        setex: vi.fn()
      },
      analysisResultCacheKey: (jobId: string) => `analysis:result:${jobId}`
    }));

    vi.doMock("@match-analyze/contracts", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@match-analyze/contracts")>();
      return {
        ...actual,
        AnalysisResultSchema: {
          ...actual.AnalysisResultSchema,
          parse: vi.fn(() => ({ matchId: "match-1" }))
        }
      };
    });

    const ensureAnalysisContext = vi.fn();
    const createQueuedJob = vi.fn().mockResolvedValue({ id: "revision-job-1" });
    const findById = vi.fn().mockResolvedValue({
      id: "source-job-1",
      status: "completed",
      startedById: "user-1",
      result: { matchId: "match-1" },
      events: []
    });

    const { AnalysisService } = await import("../src/services/analysis-service.js");
    const service = new AnalysisService(
      {
        findActiveByMatchId: vi.fn(),
        createQueuedJob,
        findById,
        storeResult: vi.fn()
      } as never,
      {
        ensureAnalysisContext
      } as never
    );

    const result = await service.startAnalysis(
      {
        matchId: "match-1",
        sourceJobId: "source-job-1",
        manualOdds: {
          oneXTwo: { home: 1.9, draw: 3.4, away: 4.2 },
          totals25: { over: 1.88, under: 1.96 },
          btts: { yes: 1.72, no: 2.05 }
        }
      },
      "user-1"
    );

    expect(result).toEqual({ jobId: "revision-job-1", reused: false });
    expect(ensureAnalysisContext).not.toHaveBeenCalled();
    expect(createQueuedJob).toHaveBeenCalledWith("match-1", "user-1");
    expect(queueAdd).toHaveBeenCalledWith(
      "analysis-jobs",
      expect.objectContaining({
        jobId: "revision-job-1",
        matchId: "match-1",
        sourceJobId: "source-job-1",
        manualOdds: expect.any(Object),
        startedById: "user-1"
      }),
      expect.objectContaining({ jobId: "revision-job-1" })
    );
  });
});

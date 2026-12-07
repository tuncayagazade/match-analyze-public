import { beforeEach, describe, expect, it, vi } from "vitest";

describe("SystemStatusService", () => {
  beforeEach(() => {
    vi.resetModules();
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

  it("maps probe results into a normalized system status payload", async () => {
    const { SystemStatusService } = await import("../src/services/system-status-service.js");
    const service = new SystemStatusService(
      {
        database: async () => ({
          status: "healthy",
          responseTimeMs: 4,
          detail: null
        }),
        redis: async () => ({
          status: "healthy",
          responseTimeMs: 2,
          detail: null
        }),
        scraperService: async () => ({
          status: "down",
          responseTimeMs: 25,
          detail: "Connection refused."
        }),
        mlService: async () => ({
          status: "healthy",
          responseTimeMs: 6,
          detail: null
        }),
        analysisQueue: async () => ({
          status: "degraded",
          responseTimeMs: 3,
          detail: "1 failed job detected in the queue.",
          stats: {
            waiting: 0,
            active: 0,
            completed: 9,
            failed: 1,
            delayed: 0
          }
        })
      },
      {
        getJobCounts: async () => ({
          waiting: 0,
          active: 0,
          completed: 9,
          failed: 1,
          delayed: 0
        })
      } as never
    );

    const result = await service.getStatus();

    expect(result.dependencies).toHaveLength(5);
    expect(result.dependencies.find((item) => item.key === "scraper-service")?.status).toBe("down");
    expect(result.dependencies.find((item) => item.key === "analysis-queue")?.stats?.failed).toBe(1);
  });
});

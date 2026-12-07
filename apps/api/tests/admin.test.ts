import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("admin routes", () => {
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

  it("requires authentication for admin endpoints", async () => {
    const { app } = await createAdminTestApp();
    const response = await request(app).get("/api/admin/scrape-targets");

    expect(response.status).toBe(401);
    expect(response.body.code).toBe("AUTH_MISSING_ACCESS_TOKEN");
  });

  it("requires admin role for admin endpoints", async () => {
    const { app } = await createAdminTestApp();
    const response = await request(app)
      .get("/api/admin/scrape-targets")
      .set("authorization", `Bearer ${signAccessToken("user")}`);

    expect(response.status).toBe(403);
    expect(response.body.code).toBe("AUTH_ADMIN_REQUIRED");
  });

  it("returns scrape targets, metrics, and system status for admins", async () => {
    const { app, mocks } = await createAdminTestApp();
    const adminAuthorization = `Bearer ${signAccessToken("admin")}`;

    const targetsResponse = await request(app)
      .get("/api/admin/scrape-targets")
      .set("authorization", adminAuthorization);
    expect(targetsResponse.status).toBe(200);
    expect(targetsResponse.body.items[0]?.key).toBe("bet365");

    const metricsResponse = await request(app)
      .get("/api/admin/model-metrics")
      .set("authorization", adminAuthorization);
    expect(metricsResponse.status).toBe(200);
    expect(metricsResponse.body.metrics.predictionCount).toBe(12);

    const clvResponse = await request(app)
      .get("/api/admin/clv-report")
      .set("authorization", adminAuthorization);
    expect(clvResponse.status).toBe(200);
    expect(clvResponse.body.report.global.sampleSize).toBe(42);

    const sourceHealthResponse = await request(app)
      .get("/api/admin/source-health")
      .set("authorization", adminAuthorization);
    expect(sourceHealthResponse.status).toBe(200);
    expect(sourceHealthResponse.body.items).toEqual([]);

    const systemStatusResponse = await request(app)
      .get("/api/admin/system-status")
      .set("authorization", adminAuthorization);
    expect(systemStatusResponse.status).toBe(200);
    expect(systemStatusResponse.body.systemStatus.dependencies).toHaveLength(5);

    expect(mocks.listScrapeTargets).toHaveBeenCalledTimes(1);
    expect(mocks.latestSourceHealth).toHaveBeenCalledTimes(1);
    expect(mocks.clvReport).toHaveBeenCalledTimes(1);
    expect(mocks.getStatus).toHaveBeenCalledTimes(1);
  });

  it("updates scrape target state for admins", async () => {
    const { app, mocks } = await createAdminTestApp();
    const response = await request(app)
      .put("/api/admin/scrape-targets")
      .set("authorization", `Bearer ${signAccessToken("admin")}`)
      .send({
        key: "bet365",
        name: "Bet365",
        baseUrl: "https://bet365.com",
        enabled: false
      });

    expect(response.status).toBe(200);
    expect(response.body.item.enabled).toBe(false);
    expect(mocks.upsertScrapeTarget).toHaveBeenCalledWith({
      key: "bet365",
      name: "Bet365",
      baseUrl: "https://bet365.com",
      enabled: false
    });
  });
});

async function createAdminTestApp() {
  const listScrapeTargets = vi.fn().mockResolvedValue([
    {
      id: "target-1",
      key: "bet365",
      name: "Bet365",
      baseUrl: "https://bet365.com",
      enabled: true,
      createdAt: "2026-03-28T00:00:00.000Z",
      updatedAt: "2026-03-28T00:00:00.000Z"
    }
  ]);
  const upsertScrapeTarget = vi.fn().mockImplementation(async (target) => ({
    id: "target-1",
    ...target,
    createdAt: "2026-03-28T00:00:00.000Z",
    updatedAt: "2026-03-28T00:00:00.000Z"
  }));
  const latestSourceHealth = vi.fn().mockResolvedValue([]);
  const clvReport = vi.fn().mockResolvedValue({
    generatedAt: "2026-05-17T12:00:00.000Z",
    sampleSize: 42,
    global: {
      sampleSize: 42,
      clvMean: 0.018,
      clvHitRate: 0.62,
      averageEntryOdds: 2.05,
      averageClosingOdds: 2.01,
      averageEntryEdge: 0.052,
      averageClosingEdge: 0.036,
      edgeRetentionRate: 0.71,
      roi: 0.04,
      winRate: 0.55
    },
    markets: [
      {
        market: "1x2",
        sampleSize: 42,
        clvMean: 0.018,
        clvHitRate: 0.62,
        averageEntryOdds: 2.05,
        averageClosingOdds: 2.01,
        averageEntryEdge: 0.052,
        averageClosingEdge: 0.036,
        edgeRetentionRate: 0.71,
        roi: 0.04,
        winRate: 0.55
      }
    ]
  });
  const getStatus = vi.fn().mockResolvedValue({
    checkedAt: "2026-03-28T00:00:00.000Z",
    dependencies: [
      { key: "database", label: "PostgreSQL", status: "healthy", responseTimeMs: 4, detail: null },
      { key: "redis", label: "Redis", status: "healthy", responseTimeMs: 3, detail: null },
      { key: "scraper-service", label: "Scraper Service", status: "healthy", responseTimeMs: 8, detail: null },
      { key: "ml-service", label: "ML Service", status: "healthy", responseTimeMs: 9, detail: null },
      {
        key: "analysis-queue",
        label: "Analysis Queue",
        status: "healthy",
        responseTimeMs: 5,
        detail: null,
        stats: { waiting: 0, active: 0, completed: 2, failed: 0, delayed: 0 }
      }
    ]
  });

  vi.doMock("@match-analyze/db", () => ({
    AdminRepository: vi.fn().mockImplementation(() => ({
      listScrapeTargets,
      upsertScrapeTarget,
      latestSourceHealth
    })),
    ClosingLineValueRepository: vi.fn().mockImplementation(() => ({
      report: clvReport
    })),
    prisma: {
      prediction: {
        count: vi.fn().mockResolvedValue(12)
      },
      analysisJob: {
        count: vi.fn().mockResolvedValue(4)
      }
    }
  }));

  vi.doMock("../src/services/system-status-service.js", () => ({
    SystemStatusService: vi.fn().mockImplementation(() => ({
      getStatus
    }))
  }));

  const { adminRouter } = await import("../src/routes/admin.js");
  const { errorHandler } = await import("../src/middleware/error-handler.js");

  const app = express();
  app.use(express.json());
  app.use("/api/admin", adminRouter);
  app.use(errorHandler);

  return {
    app,
    mocks: {
      listScrapeTargets,
      upsertScrapeTarget,
      latestSourceHealth,
      clvReport,
      getStatus
    }
  };
}

function signAccessToken(role: "user" | "admin") {
  return jwt.sign(
    {
      sub: "user-1",
      role
    },
    process.env.JWT_SECRET!,
    {
      expiresIn: "15m"
    }
  );
}

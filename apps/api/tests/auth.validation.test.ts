import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("auth registration validation", () => {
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

  it("rejects role escalation fields on public registration", async () => {
    const { authRouter } = await import("../src/routes/auth.js");
    const { errorHandler } = await import("../src/middleware/error-handler.js");

    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRouter);
    app.use(errorHandler);

    const response = await request(app).post("/api/auth/register").send({
      email: "admin@example.com",
      password: "Password123!",
      role: "admin"
    });

    expect(response.status).toBe(400);
    expect(response.body.message).toBe("Validation failed.");
    expect(response.body.code).toBe("VALIDATION_FAILED");
  });
});

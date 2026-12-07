import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("demo bet routes", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.JWT_SECRET = "test-secret";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
  });

  it("requires authentication for demo bankroll reads", async () => {
    const { app } = await createDemoBetTestApp();

    const response = await request(app).get("/api/demo-bets/account");

    expect(response.status).toBe(401);
    expect(response.body.code).toBe("AUTH_MISSING_ACCESS_TOKEN");
  });

  it("returns the demo account ledger for the signed-in user", async () => {
    const { app, service } = await createDemoBetTestApp();

    const response = await request(app)
      .get("/api/demo-bets/account")
      .set("Cookie", [`match_analyze_access=${signAccessToken("user", "user-1")}`]);

    expect(response.status).toBe(200);
    expect(response.body.account.balance).toBe(100);
    expect(response.body.account.defaultStake).toBe(2);
    expect(service.getAccount).toHaveBeenCalledWith("user-1");
  });

  it("places a selected recommendation stake", async () => {
    const { app, service } = await createDemoBetTestApp();

    const response = await request(app)
      .post("/api/demo-bets")
      .set("Cookie", [`match_analyze_access=${signAccessToken("user", "user-1")}`])
      .send({
        jobId: "job-1",
        recommendationId: "1x2_home",
        stake: 20,
        allowNoPlay: true
      });

    expect(response.status).toBe(201);
    expect(response.body.bet.status).toBe("pending");
    expect(service.placeBet).toHaveBeenCalledWith("user-1", {
      jobId: "job-1",
      recommendationId: "1x2_home",
      stake: 20,
      allowNoPlay: true
    });
  });
});

async function createDemoBetTestApp() {
  const service = {
    getAccount: vi.fn().mockResolvedValue(demoAccountResponse()),
    placeBet: vi.fn().mockResolvedValue({
      account: {
        ...demoAccountResponse().account,
        balance: 80,
        totalStaked: 20
      },
      bet: demoBet()
    }),
    settlePendingBets: vi.fn().mockResolvedValue({
      account: demoAccountResponse().account,
      settledBets: []
    })
  };

  vi.doMock("../src/services/demo-bet-service.js", () => ({
    DemoBetService: vi.fn(() => service)
  }));

  const { demoBetsRouter } = await import("../src/routes/demo-bets.js");
  const { errorHandler } = await import("../src/middleware/error-handler.js");
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/demo-bets", demoBetsRouter);
  app.use(errorHandler);
  return { app, service };
}

function demoAccountResponse() {
  return {
    account: {
      id: "account-1",
      userId: "user-1",
      startingBalance: 100,
      balance: 100,
      totalStaked: 0,
      totalReturned: 0,
      defaultStake: 2,
      createdAt: "2026-05-13T12:00:00.000Z",
      updatedAt: "2026-05-13T12:00:00.000Z"
    },
    pendingBets: [],
    recentBets: []
  };
}

function demoBet() {
  return {
    id: "bet-1",
    userId: "user-1",
    jobId: "job-1",
    matchId: "match-1",
    recommendationId: "1x2_home",
    recommendationKey: "1x2:home:no-line",
    market: "1x2",
    selection: "home",
    label: "Home",
    lineValue: null,
    oddsValue: 2,
    stake: 20,
    status: "pending",
    placedAt: "2026-05-13T12:00:00.000Z",
    settledAt: null,
    payout: null,
    profitLoss: null,
    settlementReason: null,
    recommendation: {
      id: "1x2_home",
      status: "play",
      market: "1x2",
      selection: "home",
      label: "Home",
      lineValue: null,
      averageOdds: 2,
      modelProbability: 0.56,
      marketFairProbability: 0.5,
      edge: 0.06,
      expectedValue: 0.12,
      confidence: 0.64,
      rationale: ["Value edge."],
      riskNotes: ["Demo only."]
    },
    resultSnapshot: null
  };
}

function signAccessToken(role: "user" | "admin", subject: string) {
  return jwt.sign({ role }, "test-secret", {
    subject,
    expiresIn: "15m"
  });
}

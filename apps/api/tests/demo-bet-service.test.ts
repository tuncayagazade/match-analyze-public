import { beforeEach, describe, expect, it, vi } from "vitest";

describe("DemoBetService", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.JWT_SECRET = "test-secret";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
  });

  it("settles Football-Data sourced pending bets from the Football-Data final score", async () => {
    const pendingBet = demoPendingBet();
    const settledBet = {
      ...pendingBet,
      status: "won",
      settledAt: new Date("2026-05-14T22:30:00.000Z"),
      payout: 3.78,
      profitLoss: 1.78,
      settlementReason: "Selection won from the final result.",
      resultSnapshot: {
        provider: "football-data",
        status: "FT",
        finished: true,
        homeGoals: 2,
        awayGoals: 1
      }
    };
    const transaction = {
      demoBet: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue(settledBet)
      },
      demoBetAccount: {
        update: vi.fn().mockResolvedValue({ id: "account-1" })
      }
    };
    const prisma = {
      demoBet: {
        findMany: vi.fn().mockResolvedValue([pendingBet])
      },
      demoBetAccount: {
        upsert: vi.fn()
      },
      $transaction: vi.fn((callback) => callback(transaction))
    };

    vi.doMock("@match-analyze/db", () => ({
      persistedMatchInclude: {},
      prisma
    }));

    const { DemoBetService } = await import("../src/services/demo-bet-service.js");
    const apiFootball = {
      getFixtureById: vi.fn()
    };
    const footballData = {
      getFixtureById: vi.fn().mockResolvedValue({
        matchId: "football-data:544565",
        provider: "football-data",
        externalMatchId: "544565",
        date: new Date("2026-05-14T18:00:00.000Z"),
        kickoffTimezone: "UTC",
        league: "La Liga",
        leagueId: "PD",
        country: "Spain",
        season: 2025,
        status: "FT",
        homeTeam: "Girona FC",
        homeTeamId: "298",
        awayTeam: "Real Sociedad de Futbol",
        awayTeamId: "92",
        venue: null,
        venueCity: null,
        venueCountry: "Spain",
        referee: null,
        stats: {
          homeGoals: 2,
          awayGoals: 1
        },
        sourcePayload: {}
      })
    };

    const result = await new DemoBetService(apiFootball as never, footballData as never).settlePendingBets();

    expect(apiFootball.getFixtureById).not.toHaveBeenCalled();
    expect(footballData.getFixtureById).toHaveBeenCalledWith("544565");
    expect(transaction.demoBet.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: pendingBet.id,
          status: "pending"
        },
        data: expect.objectContaining({
          status: "won",
          payout: 3.78,
          profitLoss: 1.78,
          settlementReason: "Selection won from the final result.",
          resultSnapshot: expect.objectContaining({
            provider: "football-data",
            status: "FT",
            homeGoals: 2,
            awayGoals: 1
          })
        })
      })
    );
    expect(transaction.demoBetAccount.update).toHaveBeenCalledWith({
      where: { id: "account-1" },
      data: {
        balance: { increment: 3.78 },
        totalReturned: { increment: 3.78 }
      }
    });
    expect(result.settledBets).toHaveLength(1);
    expect(result.settledBets[0]?.status).toBe("won");
  });
});

function demoPendingBet() {
  return {
    id: "bet-1",
    userId: "user-1",
    accountId: "account-1",
    jobId: "job-1",
    matchId: "football-data:544565",
    recommendationId: "1x2_home",
    recommendationKey: "1x2:home:no-line",
    market: "1x2",
    selection: "home",
    label: "Girona FC",
    lineValue: null,
    oddsValue: 1.8895,
    stake: 2,
    status: "pending",
    placedAt: new Date("2026-05-14T10:00:00.000Z"),
    settledAt: null,
    payout: null,
    profitLoss: null,
    settlementReason: null,
    recommendation: {
      id: "1x2_home",
      status: "play",
      market: "1x2",
      selection: "home",
      label: "Girona FC",
      lineValue: null,
      averageOdds: 1.8895,
      modelProbability: 0.7141,
      marketFairProbability: 0.52,
      edge: 0.1941,
      expectedValue: 0.3493,
      confidence: 0.43,
      rationale: ["Value edge."],
      riskNotes: ["Demo only."]
    },
    resultSnapshot: null,
    createdAt: new Date("2026-05-14T10:00:00.000Z"),
    updatedAt: new Date("2026-05-14T10:00:00.000Z"),
    match: {
      id: "football-data:544565",
      date: new Date("2026-05-14T18:00:00.000Z"),
      status: "TIMED",
      stats: null,
      sources: [
        {
          provider: "football-data",
          externalMatchId: "544565"
        }
      ]
    }
  };
}

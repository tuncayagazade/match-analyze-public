import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  oddsFindMany: vi.fn(),
  queryRaw: vi.fn()
}));

vi.mock("./client.js", () => ({
  prisma: {
    match: {
      findMany: mocks.findMany
    },
    oddsSnapshot: { findMany: mocks.oddsFindMany },
    $queryRaw: mocks.queryRaw
  }
}));

import { teamNameAliases, teamNamesEquivalent } from "./team-identity.js";
import { MatchRepository, OddsRepository, oddsCaptureCadenceForLeadMs } from "./repositories.js";

it("counts a multi-book capture once despite different bookmaker update times", async () => {
  mocks.oddsFindMany.mockResolvedValue([
    { matchId: "m", phase: "closing", capturedAt: new Date("2026-09-07T10:00:00Z"), metadata: { providerCaptureId: "capture-1", providerRequestCost: 16 } },
    { matchId: "m", phase: "closing", capturedAt: new Date("2026-09-07T10:01:00Z"), metadata: { providerCaptureId: "capture-1", providerRequestCost: 16 } },
    { matchId: "m", phase: "closing", capturedAt: new Date("2026-09-07T10:15:00Z"), metadata: { providerCaptureId: "capture-2", providerRequestCost: 16 } }
  ]);
  expect(await new OddsRepository().estimateOddsApiCreditsSince(new Date("2026-09-07"))).toBe(32);
});

it("retrieves distinct quotes without the previous fifty-row truncation", async () => {
  mocks.oddsFindMany.mockResolvedValue([]);
  await new OddsRepository().latestByMatch("m");
  const options = mocks.oddsFindMany.mock.calls.at(-1)?.[0];
  expect(options.take).toBeUndefined();
  expect(options.distinct).toContain("source");
  expect(options.distinct).toContain("selection");
});

it("reserves credits for every ten-book group plus discovery", () => {
  const original = process.env.THE_ODDS_API_BOOKMAKERS;
  try {
    process.env.THE_ODDS_API_BOOKMAKERS = Array.from({ length: 25 }, (_, i) => `book${i}`).join(",");
    expect(oddsCaptureCadenceForLeadMs(20 * 60 * 1000)?.estimatedCost).toBe(16);
    expect(oddsCaptureCadenceForLeadMs(60 * 60 * 1000)?.estimatedCost).toBe(10);
    expect(oddsCaptureCadenceForLeadMs(48 * 60 * 60 * 1000)?.estimatedCost).toBe(3);
  } finally {
    if (original === undefined) delete process.env.THE_ODDS_API_BOOKMAKERS;
    else process.env.THE_ODDS_API_BOOKMAKERS = original;
  }
});

describe("MatchRepository", () => {
  beforeEach(() => {
    mocks.findMany.mockReset();
    mocks.queryRaw.mockReset();
  });

  it("filters recent team history to completed scores before applying the limit", async () => {
    const before = new Date("2026-05-24T15:00:00.000Z");
    const completed = {
      id: "completed",
      date: new Date("2026-05-18T19:00:00.000Z"),
      homeTeam: "Arsenal FC",
      awayTeam: "Burnley FC",
      homeTeamId: "57",
      awayTeamId: "328",
      referee: null,
      stats: {
        homeGoals: 2,
        awayGoals: 0,
        homeShots: null,
        awayShots: null,
        homeShotsOnTarget: null,
        awayShotsOnTarget: null,
        homeCorners: null,
        awayCorners: null,
        homeCards: null,
        awayCards: null,
        homeFouls: null,
        awayFouls: null,
        homeYellowCards: null,
        awayYellowCards: null,
        homeRedCards: null,
        awayRedCards: null,
        extraStats: null
      }
    };
    mocks.findMany.mockResolvedValue([completed, { ...completed, id: "missing", stats: null }]);

    const rows = await new MatchRepository().findRecentMatchesForTeam({
      teamId: "57",
      teamName: "Arsenal FC",
      before,
      limit: 5
    });

    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          date: { lt: before },
          stats: {
            is: {
              homeGoals: { not: null },
              awayGoals: { not: null }
            }
          }
        }),
        orderBy: { date: "desc" },
        take: 5
      })
    );
    expect(rows).toEqual([completed]);
  });

  it("does not trust a raw provider-local team id without team-name agreement", async () => {
    mocks.findMany.mockResolvedValue([]);

    await new MatchRepository().findRecentMatchesForTeam({
      teamId: "65",
      teamName: "Nottingham Forest",
      before: new Date("2026-05-07T19:00:00.000Z"),
      limit: 10
    });

    const query = mocks.findMany.mock.calls[0]?.[0] as {
      where?: { OR?: unknown[] };
    };
    expect(query.where?.OR).toEqual(
      expect.arrayContaining([
        {
          AND: [
            { homeTeamId: "65" },
            { homeTeam: { in: ["Nottingham Forest"], mode: "insensitive" } }
          ]
        },
        {
          AND: [
            { awayTeamId: "65" },
            { awayTeam: { in: ["Nottingham Forest"], mode: "insensitive" } }
          ]
        }
      ])
    );
    expect(query.where?.OR).not.toContainEqual({ homeTeamId: "65" });
    expect(query.where?.OR).not.toContainEqual({ awayTeamId: "65" });
  });

  it("matches conservative legal-name aliases without collapsing reserve teams", () => {
    expect(teamNameAliases("Real Sociedad de Fútbol")).toEqual([
      "Real Sociedad de Fútbol",
      "real sociedad"
    ]);
    expect(teamNameAliases("RC Celta de Vigo")).toEqual([
      "RC Celta de Vigo",
      "celta vigo"
    ]);
    expect(teamNamesEquivalent("Real Sociedad de Fútbol", "Real Sociedad")).toBe(true);
    expect(teamNamesEquivalent("RC Celta de Vigo", "Celta Vigo")).toBe(true);
    expect(teamNamesEquivalent("Real Sociedad de Fútbol", "Sociedad B")).toBe(false);
  });

  it("continues to trust provider-qualified historical team ids", async () => {
    mocks.findMany.mockResolvedValue([]);

    await new MatchRepository().findRecentMatchesForTeam({
      teamId: "football-data-co-uk:team:arsenal",
      teamName: "Arsenal",
      before: new Date("2026-05-07T19:00:00.000Z"),
      limit: 10
    });

    const query = mocks.findMany.mock.calls[0]?.[0] as {
      where?: { OR?: unknown[] };
    };
    expect(query.where?.OR).toEqual(
      expect.arrayContaining([
        { homeTeamId: "football-data-co-uk:team:arsenal" },
        { awayTeamId: "football-data-co-uk:team:arsenal" }
      ])
    );
  });

  it("uses the weaker side's form sample size for similarity reliability", async () => {
    mocks.queryRaw.mockResolvedValue([]);

    await new MatchRepository().findSimilarMatches("target-match", 100);

    const query = mocks.queryRaw.mock.calls[0]?.[0] as { sql?: string } | undefined;
    expect(query?.sql).toMatch(
      /LEAST\(COALESCE\(cf\.home_xg_sample_size, 0\), COALESCE\(cf\.away_xg_sample_size, 0\)\)/
    );
    expect(query?.sql).not.toMatch(
      /GREATEST\(COALESCE\(cf\.home_xg_sample_size, 0\), COALESCE\(cf\.away_xg_sample_size, 0\)\)/
    );
  });
});

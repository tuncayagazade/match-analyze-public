import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("FootballDataClient", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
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
    process.env.FOOTBALL_DATA_BASE_URL = "https://api.football-data.org/v4";
    process.env.OPENWEATHERMAP_BASE_URL = "https://api.openweathermap.org";
    process.env.MATCH_SOURCE_STALE_MINUTES = "360";
    process.env.WEATHER_SOURCE_STALE_MINUTES = "180";
    process.env.FORM_SOURCE_STALE_MINUTES = "60";
    process.env.SCRAPE_TARGETS = "bet365";
    process.env.FREE_FIXTURE_COMPETITIONS = "PL,PD,SA,BL1,FL1,TSL,CL,EL,WC";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete process.env.FOOTBALL_DATA_API_KEY;
  });

  it("maps free-text leagues to football-data competition codes and normalizes matches", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/competitions/TSL/matches");
      expect(requestUrl.searchParams.get("status")).toBe("SCHEDULED,TIMED");

      return new Response(
        JSON.stringify({
          matches: [
            {
              id: 50123,
              utcDate: "2026-03-30T17:00:00Z",
              status: "TIMED",
              venue: "RAMS Park",
              area: {
                name: "Turkey"
              },
              competition: {
                id: 2070,
                code: "TSL",
                name: "Super Lig"
              },
              season: {
                startDate: "2025-08-01"
              },
              homeTeam: {
                id: 10,
                name: "Galatasaray SK"
              },
              awayTeam: {
                id: 11,
                name: "Besiktas JK"
              },
              referees: [
                {
                  role: "REFEREE",
                  name: "Halil Umut Meler"
                }
              ]
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixtures = await client.searchFixtures({
      league: "Turkish league"
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]).toMatchObject({
      matchId: "football-data:50123",
      provider: "football-data",
      league: "Turkish League",
      leagueId: "TSL",
      country: "Turkey",
      homeTeam: "Galatasaray SK",
      awayTeam: "Besiktas JK",
      referee: "Halil Umut Meler"
    });
  });

  it("normalizes Primera Division into the app's La Liga label", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          matches: [
            {
              id: 544509,
              utcDate: "2026-04-03T19:00:00Z",
              status: "TIMED",
              area: {
                name: "Spain"
              },
              competition: {
                id: 2014,
                code: "PD",
                name: "Primera Division"
              },
              season: {
                startDate: "2025-08-17"
              },
              homeTeam: {
                id: 87,
                name: "Rayo Vallecano de Madrid"
              },
              awayTeam: {
                id: 285,
                name: "Elche CF"
              }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      )
    );

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixtures = await client.searchFixtures({
      league: "La Liga"
    });

    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]?.league).toBe("La Liga");
    expect(fixtures[0]?.leagueId).toBe("PD");
  });

  it("maps UCL aliases to CL and normalizes the competition label to UEFA Champions League", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/competitions/CL/matches");

      return new Response(
        JSON.stringify({
          matches: [
            {
              id: 60001,
              utcDate: "2026-04-09T19:00:00Z",
              status: "TIMED",
              area: {
                name: "Europe"
              },
              competition: {
                id: 2001,
                code: "CL",
                name: "Champions League"
              },
              season: {
                startDate: "2025-09-01"
              },
              homeTeam: {
                id: 64,
                name: "Liverpool FC"
              },
              awayTeam: {
                id: 65,
                name: "FC Barcelona"
              }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixtures = await client.searchFixtures({
      league: "UCL"
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]).toMatchObject({
      league: "UEFA Champions League",
      leagueId: "CL",
      country: "Europe"
    });
  });

  it("maps UEL aliases to EL and normalizes the competition label to UEFA Europa League", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/competitions/EL/matches");

      return new Response(
        JSON.stringify({
          matches: [
            {
              id: 61001,
              utcDate: "2026-04-09T19:00:00Z",
              status: "TIMED",
              area: {
                name: "Europe"
              },
              competition: {
                id: 2146,
                code: "EL",
                name: "Europa League"
              },
              season: {
                startDate: "2025-09-01"
              },
              homeTeam: {
                id: 66,
                name: "AS Roma"
              },
              awayTeam: {
                id: 67,
                name: "Athletic Club"
              }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixtures = await client.searchFixtures({
      league: "UEL"
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]).toMatchObject({
      league: "UEFA Europa League",
      leagueId: "EL",
      country: "Europe"
    });
  });

  it("maps World Cup aliases to WC and normalizes the competition label to FIFA World Cup", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/competitions/WC/matches");

      return new Response(
        JSON.stringify({
          matches: [
            {
              id: 99001,
              utcDate: "2026-06-12T19:00:00Z",
              status: "TIMED",
              area: {
                name: "World"
              },
              competition: {
                id: 2000,
                code: "WC",
                name: "FIFA World Cup"
              },
              season: {
                startDate: "2026-06-11"
              },
              homeTeam: {
                id: 770,
                name: "United States"
              },
              awayTeam: {
                id: 771,
                name: "Canada"
              }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixtures = await client.searchFixtures({
      league: "FIFA World Cup"
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fixtures).toHaveLength(1);
    expect(fixtures[0]).toMatchObject({
      league: "FIFA World Cup",
      leagueId: "WC",
      country: "World",
      homeTeam: "United States",
      awayTeam: "Canada"
    });
  });

  it("maps football-data match statistics into normalized fixture stats", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/matches/60001");

      return new Response(
        JSON.stringify({
          id: 60001,
          utcDate: "2026-04-09T19:00:00Z",
          status: "FINISHED",
          attendance: 52341,
          area: {
            name: "Europe"
          },
          competition: {
            id: 2001,
            code: "CL",
            name: "Champions League"
          },
          season: {
            startDate: "2025-09-01"
          },
          homeTeam: {
            id: 64,
            name: "Liverpool FC"
          },
          awayTeam: {
            id: 65,
            name: "FC Barcelona"
          },
          score: {
            fullTime: {
              home: 2,
              away: 1
            }
          },
          statistics: {
            home: {
              corner_kicks: 7,
              yellow_cards: 2,
              red_cards: 1,
              shots: 15,
              shots_on_goal: 6
            },
            away: {
              corner_kicks: 5,
              yellow_cards: 3,
              red_cards: 0,
              shots: 11,
              shots_on_goal: 4
            }
          }
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixture = await client.getFixtureById("60001");

    expect(fixture?.stats).toMatchObject({
      homeGoals: 2,
      awayGoals: 1,
      homeCorners: 7,
      awayCorners: 5,
      homeCards: 3,
      awayCards: 3,
      homeShots: 15,
      awayShots: 11,
      homeShotsOnTarget: 6,
      awayShotsOnTarget: 4,
      attendance: 52341
    });
  });

  it("keeps football-data attendance when no team statistics are present", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: 60002,
            utcDate: "2026-04-10T19:00:00Z",
            status: "FINISHED",
            attendance: "48,125",
            area: { name: "England" },
            competition: { id: 2021, code: "PL", name: "Premier League" },
            season: { startDate: "2025-08-01" },
            homeTeam: { id: 64, name: "Liverpool FC" },
            awayTeam: { id: 65, name: "Arsenal FC" },
            score: { fullTime: { home: 1, away: 1 } }
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" }
          }
        )
      )
    );

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixture = await client.getFixtureById("60002");

    expect(fixture?.stats).toMatchObject({
      homeGoals: 1,
      awayGoals: 1,
      attendance: 48125
    });
  });

  it("uses a two-week upcoming window by default when no exact date is provided", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/competitions/PL/matches");
      expect(requestUrl.searchParams.get("dateFrom")).toBeTruthy();
      expect(requestUrl.searchParams.get("dateTo")).toBeTruthy();

      const from = requestUrl.searchParams.get("dateFrom");
      const to = requestUrl.searchParams.get("dateTo");
      const fromDate = from ? new Date(`${from}T00:00:00Z`) : null;
      const toDate = to ? new Date(`${to}T00:00:00Z`) : null;

      expect(fromDate).toBeTruthy();
      expect(toDate).toBeTruthy();
      const diffDays = Math.round(((toDate?.getTime() ?? 0) - (fromDate?.getTime() ?? 0)) / (24 * 60 * 60 * 1000));
      expect(diffDays).toBe(14);

      return new Response(JSON.stringify({ matches: [] }), {
        status: 200,
        headers: {
          "content-type": "application/json"
        }
      });
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();

    await client.searchFixtures({
      league: "Premier League"
    });

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("walks up to three explicit football-data competition codes and records search metadata", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";
    const requestedCompetitions: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const code = requestUrl.pathname.split("/")[3] ?? "";
        requestedCompetitions.push(code);

        return new Response(
          JSON.stringify({
            matches: [
              {
                id: code === "PL" ? 70001 : code === "PD" ? 70002 : 70003,
                utcDate: "2026-04-10T19:00:00Z",
                status: "TIMED",
                lastUpdated: "2026-04-01T12:00:00Z",
                area: { name: code === "PL" ? "England" : code === "PD" ? "Spain" : "Italy" },
                competition: { code, name: code },
                season: { startDate: "2025-08-01" },
                homeTeam: { id: 1, name: `${code} Home FC` },
                awayTeam: { id: 2, name: `${code} Away FC` }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      })
    );

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const result = await client.searchFixturesWithDiagnostics({ league: "PL,PD,SA,BL1" });

    expect(requestedCompetitions).toEqual(["PL", "PD", "SA"]);
    expect(result.fixtures).toHaveLength(3);
    expect(result.diagnostics).toHaveLength(3);
    expect(result.fixtures[0]?.sourcePayload).toMatchObject({
      footballData: {
        endpoint: expect.stringContaining("competitions/PL/matches"),
        competitionCode: "PL",
        providerStatus: "healthy",
        lastUpdated: "2026-04-01T12:00:00Z"
      }
    });
  });

  it("returns no fixtures and makes no request when the free token is absent", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const fixtures = await client.searchFixtures({});

    expect(fixtures).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the local free-tier budget snapshot", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ matches: [] }), {
        status: 200,
        headers: {
          "content-type": "application/json"
        }
      })
    );

    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-29T02:40:00.000Z"));

    const { FootballDataClient, getFootballDataRateLimitSnapshot } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();

    await client.searchFixtures({ league: "Bundesliga" });
    await client.searchFixtures({ league: "Ligue 1" });

    expect(getFootballDataRateLimitSnapshot()).toMatchObject({
      provider: "football-data",
      configured: true,
      windowSeconds: 60,
      maxRequests: 8,
      usedRequests: 2,
      remainingRequests: 6,
      withinLimit: true
    });
  });

  it("builds a team form snapshot from football-data team matches", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/teams/10/matches");
      expect(requestUrl.searchParams.get("status")).toBe("FINISHED");
      expect(requestUrl.searchParams.get("venue")).toBeNull();
      expect(requestUrl.searchParams.get("season")).toBe("2025");
      expect(requestUrl.searchParams.get("limit")).toBe("20");

      return new Response(
        JSON.stringify({
          matches: [
            {
              id: 9001,
              homeTeam: { id: 10, name: "Galatasaray SK" },
              awayTeam: { id: 20, name: "Team A" },
              score: { fullTime: { home: 2, away: 0 } }
            },
            {
              id: 9002,
              homeTeam: { id: 10, name: "Galatasaray SK" },
              awayTeam: { id: 21, name: "Team B" },
              score: { fullTime: { home: 1, away: 1 } }
            },
            {
              id: 9003,
              homeTeam: { id: 10, name: "Galatasaray SK" },
              awayTeam: { id: 22, name: "Team C" },
              score: { fullTime: { home: 3, away: 1 } }
            },
            {
              id: 9004,
              homeTeam: { id: 10, name: "Galatasaray SK" },
              awayTeam: { id: 23, name: "Team D" },
              score: { fullTime: { home: 0, away: 1 } }
            },
            {
              id: 9005,
              homeTeam: { id: 10, name: "Galatasaray SK" },
              awayTeam: { id: 24, name: "Team E" },
              score: { fullTime: { home: 2, away: 1 } }
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const form = await client.getTeamForm("10", "Galatasaray SK", "home", 2025);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(form).toEqual({
      teamId: "10",
      teamName: "Galatasaray SK",
      last5Results: ["W", "D", "W", "L", "W"],
      avgGoalsScored: 1.6,
      avgGoalsConceded: 0.8,
      homeAwayFlag: "home",
      strengthRating: 0.67,
      lastMatchAt: null
    });
  });

  it("builds replay form only from matches strictly before the football-data fixture kickoff", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";
    const kickoffAt = new Date("2026-04-10T19:00:00Z");

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      expect(requestUrl.pathname).toBe("/v4/teams/10/matches");
      expect(requestUrl.searchParams.get("status")).toBe("FINISHED");
      expect(requestUrl.searchParams.get("venue")).toBeNull();
      expect(requestUrl.searchParams.get("season")).toBeNull();
      expect(requestUrl.searchParams.get("dateFrom")).toBe("2025-03-06");
      expect(requestUrl.searchParams.get("dateTo")).toBe("2026-04-10");
      expect(requestUrl.searchParams.get("limit")).toBe("20");

      return new Response(
        JSON.stringify({
          matches: [
            buildFootballDataTeamMatch(9100, "2026-04-11T19:00:00Z", 8, 0),
            buildFootballDataTeamMatch(9003, "2026-04-07T19:00:00Z", 3, 1),
            buildFootballDataTeamMatch(9099, "2026-04-10T19:00:00Z", 7, 0),
            buildFootballDataTeamMatch(9001, "2026-04-09T19:00:00Z", 2, 0),
            buildFootballDataTeamMatch(9005, "2026-04-05T19:00:00Z", 2, 1),
            buildFootballDataTeamMatch(9002, "2026-04-08T19:00:00Z", 1, 1),
            buildFootballDataTeamMatch(9004, "2026-04-06T19:00:00Z", 0, 1)
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const form = await client.getTeamForm("10", "Galatasaray SK", "home", 2025, kickoffAt);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(form).toEqual({
      teamId: "10",
      teamName: "Galatasaray SK",
      last5Results: ["W", "D", "W", "L", "W"],
      avgGoalsScored: 1.6,
      avgGoalsConceded: 0.8,
      homeAwayFlag: "home",
      strengthRating: 0.67,
      lastMatchAt: new Date("2026-04-09T19:00:00Z")
    });
    expect(form?.lastMatchAt?.getTime()).toBeLessThan(kickoffAt.getTime());
  });

  it("does not hit the provider for empty or unrecognized league filters", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();

    await expect(client.searchFixtures({})).resolves.toEqual([]);
    await expect(client.searchFixtures({ league: "T" })).resolves.toEqual([]);
    await expect(client.searchFixtures({ league: "random league name" })).resolves.toEqual([]);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns degraded diagnostics for not-found, throttled, rate-limited, and malformed search payloads", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";
    const malformedFetch = vi.fn(async () => new Response("{", { status: 200 }));
    vi.stubGlobal("fetch", malformedFetch);

    const { FootballDataClient, FootballDataRateLimitError } = await import("../src/services/providers/football-data-client.js");
    const malformedClient = new FootballDataClient();
    await expect(malformedClient.searchFixturesWithDiagnostics({ league: "Premier League" })).resolves.toMatchObject({
      fixtures: [],
      diagnostics: [
        {
          status: "degraded",
          warnings: ["football-data search returned malformed JSON."]
        }
      ]
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    await expect(new FootballDataClient().searchFixturesWithDiagnostics({ league: "Premier League" })).resolves.toMatchObject({
      fixtures: [],
      diagnostics: [{ status: "degraded", statusCode: 404 }]
    });

    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 429 })));
    await expect(new FootballDataClient().searchFixturesWithDiagnostics({ league: "Premier League" })).resolves.toMatchObject({
      fixtures: [],
      diagnostics: [{ status: "degraded", statusCode: 429 }]
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new FootballDataRateLimitError("local football-data rate limit");
      })
    );
    await expect(new FootballDataClient().searchFixturesWithDiagnostics({ league: "Premier League" })).resolves.toMatchObject({
      fixtures: [],
      diagnostics: [{ status: "degraded", warnings: ["local football-data rate limit"] }]
    });
  });

  it("preserves provider access errors for restricted competitions", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          message: "Forbidden"
        }),
        {
          status: 403,
          headers: {
            "content-type": "application/json"
          }
        }
      )
    );

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();

    await expect(client.searchFixtures({ league: "Turkish League" })).rejects.toMatchObject({
      name: "FootballDataRequestError",
      statusCode: 403
    });
  });

  it("builds recent lineup-history rows from unfolded football-data match payloads", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "free-token";

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const requestUrl = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      expect(requestUrl.pathname).toBe("/v4/teams/10/matches");
      expect(init?.headers).toMatchObject({
        "X-Unfold-Lineups": "true",
        "X-Unfold-Subs": "true"
      });

      return new Response(
        JSON.stringify({
          matches: [
            {
              id: 9101,
              utcDate: "2026-03-28T16:00:00Z",
              homeTeam: {
                id: 10,
                name: "Galatasaray SK"
              },
              awayTeam: {
                id: 20,
                name: "Opponent"
              },
              lineups: {
                home: [
                  { id: 1, name: "Player A", position: "Left-Back" },
                  { id: 2, name: "Player B", position: "Midfield" }
                ]
              },
              substitutions: [
                {
                  team: { id: 10, name: "Galatasaray SK" },
                  minute: 70,
                  playerOut: { id: 1, name: "Player A" },
                  playerIn: { id: 3, name: "Player C", position: "Left-Back" }
                }
              ]
            }
          ]
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json"
          }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { FootballDataClient } = await import("../src/services/providers/football-data-client.js");
    const client = new FootballDataClient();
    const appearances = await client.getRecentLineupHistory("10", "Galatasaray SK", 2025, 5);

    expect(appearances).toEqual([
      {
        teamId: "10",
        teamName: "Galatasaray SK",
        matchId: "9101",
        matchDate: new Date("2026-03-28T16:00:00Z"),
        playerName: "Player A",
        position: "Left-Back",
        started: true,
        minutesPlayed: 70,
        source: "football-data",
        metadata: {
          subbedInMinute: null,
          subbedOutMinute: 70
        }
      },
      {
        teamId: "10",
        teamName: "Galatasaray SK",
        matchId: "9101",
        matchDate: new Date("2026-03-28T16:00:00Z"),
        playerName: "Player B",
        position: "Midfield",
        started: true,
        minutesPlayed: 90,
        source: "football-data"
      }
    ]);
  });
});

function buildFootballDataTeamMatch(
  id: number,
  utcDate: string,
  homeGoals: number,
  awayGoals: number
) {
  return {
    id,
    utcDate,
    status: "FINISHED",
    homeTeam: { id: 10, name: "Galatasaray SK" },
    awayTeam: { id: id + 10_000, name: `Opponent ${id}` },
    score: { fullTime: { home: homeGoals, away: awayGoals } }
  };
}

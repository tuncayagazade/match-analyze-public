import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("ApiFootballClient", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-08T08:00:00Z"));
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
    process.env.FREE_FIXTURE_COMPETITIONS = "PL,PD,SA,TSL,CL,EL";
    process.env.API_FOOTBALL_KEY = "api-football-token";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete process.env.API_FOOTBALL_KEY;
  });

  it("builds replay form only from matches strictly before the API-Football fixture kickoff", async () => {
    const kickoffAt = new Date("2026-04-10T19:00:00Z");
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      expect(requestUrl.pathname).toBe("/fixtures");
      expect(requestUrl.searchParams.get("team")).toBe("33");
      expect(requestUrl.searchParams.get("season")).toBe("2025");
      expect(requestUrl.searchParams.get("to")).toBe("2026-04-10");
      expect(requestUrl.searchParams.get("status")).toBe("FT-AET-PEN");
      expect(requestUrl.searchParams.has("last")).toBe(false);

      return new Response(
        JSON.stringify({
          response: [
            buildH2HFixture(7100, "2026-04-11T19:00:00Z", 33, 34, 8, 0),
            buildH2HFixture(7003, "2026-04-07T19:00:00Z", 33, 34, 3, 1),
            buildH2HFixture(7099, "2026-04-10T19:00:00Z", 33, 34, 7, 0),
            buildH2HFixture(7001, "2026-04-09T19:00:00Z", 33, 34, 2, 0),
            buildH2HFixture(7005, "2026-04-05T19:00:00Z", 33, 34, 2, 1),
            buildH2HFixture(7002, "2026-04-08T19:00:00Z", 33, 34, 1, 1),
            buildH2HFixture(7004, "2026-04-06T19:00:00Z", 33, 34, 0, 1)
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const form = await client.getTeamForm("33", "FC Porto", "home", 2025, kickoffAt);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(form).toEqual({
      teamId: "33",
      teamName: "FC Porto",
      last5Results: ["W", "D", "W", "L", "W"],
      avgGoalsScored: 1.6,
      avgGoalsConceded: 0.8,
      homeAwayFlag: "home",
      strengthRating: 0.67,
      lastMatchAt: new Date("2026-04-09T19:00:00Z")
    });
    expect(form?.lastMatchAt?.getTime()).toBeLessThan(kickoffAt.getTime());
  });

  it("filters Primeira Liga fixtures from the free-plan date feed", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      expect(requestUrl.pathname).toBe("/fixtures");
      expect(requestUrl.searchParams.get("date")).toBe("2026-04-10");

      return new Response(
        JSON.stringify({
          response: [
            {
              fixture: {
                id: 70001,
                date: "2026-04-10T19:15:00Z",
                timezone: "UTC",
                venue: {
                  name: "Estadio do Dragao",
                  city: "Porto",
                  capacity: 50033,
                  surface: "grass"
                },
                status: {
                  short: "NS"
                }
              },
              league: {
                id: 94,
                name: "Primeira Liga",
                country: "Portugal",
                season: 2025
              },
              teams: {
                home: {
                  id: 33,
                  name: "FC Porto"
                },
                away: {
                  id: 34,
                  name: "Sporting CP"
                }
              }
            },
            {
              fixture: {
                id: 81234,
                date: "2026-04-10T16:00:00Z",
                timezone: "UTC",
                status: {
                  short: "NS"
                }
              },
              league: {
                id: 203,
                name: "Süper Lig",
                country: "Turkey",
                season: 2025
              },
              teams: {
                home: {
                  id: 91,
                  name: "Besiktas"
                },
                away: {
                  id: 92,
                  name: "Trabzonspor"
                }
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const result = await client.searchFixtures({
      league: "Primeira Liga",
      date: "2026-04-10"
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.fixtures).toHaveLength(1);
    expect(result.fixtures[0]).toMatchObject({
      matchId: "api-football:70001",
      provider: "api-football",
      league: "Primeira Liga",
      leagueId: "94",
      country: "Portugal",
      homeTeam: "FC Porto",
      awayTeam: "Sporting CP"
    });
    expect(result.fixtures[0]?.providerMetadata).toMatchObject({
      venueCapacity: 50033,
      venueSurface: "grass"
    });
    expect(result.diagnostics).toBeNull();
  });

  it("walks multiple date pages for upcoming mapped league searches", async () => {
    const firstDate = "2026-04-08";
    const secondDate = "2026-04-09";
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      const date = requestUrl.searchParams.get("date");

      return new Response(
        JSON.stringify({
          response:
            date === firstDate
              ? []
              : [
                  {
                    fixture: {
                      id: 88001,
                      date: "2026-04-09T19:00:00Z",
                      timezone: "UTC",
                      status: {
                        short: "NS"
                      }
                    },
                    league: {
                      id: 88,
                      name: "Eredivisie",
                      country: "Netherlands",
                      season: 2025
                    },
                    teams: {
                      home: {
                        id: 55,
                        name: "PSV Eindhoven"
                      },
                      away: {
                        id: 56,
                        name: "AZ Alkmaar"
                      }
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();

    const result = await client.searchFixtures({
      league: "Netherlands League"
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.fixtures).toHaveLength(1);
    expect(result.fixtures[0]).toMatchObject({
      matchId: "api-football:88001",
      league: "Eredivisie",
      leagueId: "88"
    });
    expect(result.diagnostics).toBeNull();
  });

  it("normalizes Turkish API-Football fixtures to the app's canonical league label", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          response: [
            {
              fixture: {
                id: 203001,
                date: "2026-04-08T17:00:00Z",
                timezone: "UTC",
                status: {
                  short: "NS"
                }
              },
              league: {
                id: 203,
                name: "Süper Lig",
                country: "Turkey",
                season: 2025
              },
              teams: {
                home: {
                  id: 71,
                  name: "Goztepe"
                },
                away: {
                  id: 72,
                  name: "Galatasaray"
                }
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const result = await client.searchFixtures({
      league: "Turkish League",
      date: "2026-04-08"
    });

    expect(result.fixtures).toHaveLength(1);
    expect(result.fixtures[0]).toMatchObject({
      league: "Turkish League",
      leagueId: "203"
    });
    expect(result.diagnostics).toBeNull();
  });

  it("filters World Cup fixtures from the free-plan date feed", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      expect(requestUrl.pathname).toBe("/fixtures");
      expect(requestUrl.searchParams.get("date")).toBe("2026-06-13");

      return new Response(
        JSON.stringify({
          response: [
            {
              fixture: {
                id: 100101,
                date: "2026-06-13T19:00:00Z",
                timezone: "UTC",
                status: {
                  short: "NS"
                }
              },
              league: {
                id: 1,
                name: "World Cup",
                country: "World",
                season: 2026
              },
              teams: {
                home: {
                  id: 21,
                  name: "Brazil"
                },
                away: {
                  id: 22,
                  name: "Germany"
                }
              }
            },
            {
              fixture: {
                id: 94002,
                date: "2026-06-13T20:00:00Z",
                timezone: "UTC",
                status: {
                  short: "NS"
                }
              },
              league: {
                id: 94,
                name: "Primeira Liga",
                country: "Portugal",
                season: 2026
              },
              teams: {
                home: {
                  id: 33,
                  name: "FC Porto"
                },
                away: {
                  id: 34,
                  name: "Sporting CP"
                }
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const result = await client.searchFixtures({
      league: "FIFA World Cup",
      date: "2026-06-13"
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result.fixtures).toHaveLength(1);
    expect(result.fixtures[0]).toMatchObject({
      matchId: "api-football:100101",
      provider: "api-football",
      league: "FIFA World Cup",
      leagueId: "1",
      country: "World",
      homeTeam: "Brazil",
      awayTeam: "Germany"
    });
    expect(result.diagnostics).toBeNull();
  });

  it("hydrates fixture statistics with corners, cards, and shots", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      if (requestUrl.pathname === "/fixtures" && requestUrl.searchParams.get("id") === "203001") {
        return new Response(
          JSON.stringify({
            response: [
              {
                fixture: {
                  id: 203001,
                  date: "2026-04-08T17:00:00Z",
                  timezone: "UTC",
                  status: { short: "FT" }
                },
                league: {
                  id: 203,
                  name: "SÃ¼per Lig",
                  country: "Turkey",
                  season: 2025
                },
                teams: {
                  home: { id: 71, name: "Goztepe" },
                  away: { id: 72, name: "Galatasaray" }
                },
                goals: {
                  home: 1,
                  away: 2
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/statistics" && requestUrl.searchParams.get("fixture") === "203001") {
        return new Response(
          JSON.stringify({
            response: [
              {
                team: { id: 71, name: "Goztepe" },
                statistics: [
                  { type: "Corner Kicks", value: 6 },
                  { type: "Yellow Cards", value: 2 },
                  { type: "Red Cards", value: 1 },
                  { type: "Fouls", value: 14 },
                  { type: "Total Shots", value: 12 },
                  { type: "Shots on Goal", value: 5 }
                ]
              },
              {
                team: { id: 72, name: "Galatasaray" },
                statistics: [
                  { type: "Corner Kicks", value: 4 },
                  { type: "Yellow Cards", value: 3 },
                  { type: "Red Cards", value: 0 },
                  { type: "Fouls", value: 11 },
                  { type: "Total Shots", value: 10 },
                  { type: "Shots on Goal", value: 4 }
                ]
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/events" && requestUrl.searchParams.get("fixture") === "203001") {
        return new Response(
          JSON.stringify({
            response: [
              {
                team: { id: 71, name: "Goztepe" },
                type: "Goal",
                detail: "Penalty"
              },
              {
                team: { id: 72, name: "Galatasaray" },
                type: "Var",
                detail: "Penalty cancelled"
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      throw new Error(`Unexpected URL ${requestUrl.pathname}?${requestUrl.searchParams.toString()}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const fixture = await client.getFixtureById("203001");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fixture?.stats).toMatchObject({
      homeGoals: 1,
      awayGoals: 2,
      homeCorners: 6,
      awayCorners: 4,
      homeCards: 3,
      awayCards: 3,
      homeShots: 12,
      awayShots: 10,
      homeShotsOnTarget: 5,
      awayShotsOnTarget: 4,
      homeFouls: 14,
      awayFouls: 11,
      homeYellowCards: 2,
      awayYellowCards: 3,
      homeRedCards: 1,
      awayRedCards: 0,
          extraStats: {
        apiFootballEvents: {
          homePenalties: 1,
          awayPenalties: 0,
          homeVarEvents: 0,
          awayVarEvents: 1,
          cardEventHints: 0,
          penaltyEventHints: 2
        }
      }
    });
  });

  it("keeps fixture detail usable and surfaces endpoint-specific source health when statistics fail", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      if (requestUrl.pathname === "/fixtures" && requestUrl.searchParams.get("id") === "203001") {
        return new Response(
          JSON.stringify({
            response: [
              {
                fixture: {
                  id: 203001,
                  date: "2026-04-08T17:00:00Z",
                  timezone: "UTC",
                  status: { short: "FT" }
                },
                league: { id: 203, name: "Super Lig", country: "Turkey", season: 2025 },
                teams: {
                  home: { id: 71, name: "Goztepe" },
                  away: { id: 72, name: "Galatasaray" }
                },
                goals: { home: 1, away: 2 }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/statistics") {
        return new Response(
          JSON.stringify({
            errors: { plan: "Fixture statistics are unavailable for this plan." },
            response: []
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/events") {
        return new Response(
          JSON.stringify({
            response: [
              {
                team: { id: 71, name: "Goztepe" },
                type: "Goal",
                detail: "Penalty"
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      throw new Error(`Unexpected URL ${requestUrl.pathname}?${requestUrl.searchParams.toString()}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const fixture = await client.getFixtureById("203001");

    expect(fixture).toMatchObject({
      matchId: "api-football:203001",
      stats: {
        homeGoals: 1,
        awayGoals: 2,
        extraStats: {
          apiFootballEvents: expect.objectContaining({ homePenalties: 1 })
        }
      }
    });
    expect(fixture?.sourceHealthWarnings).toEqual([
      expect.objectContaining({
        endpoint: "statistics",
        provider: "api-football",
        message: expect.stringContaining("Fixture statistics are unavailable")
      })
    ]);
  });

  it("returns normalized league coverage flags for supported competitions", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      expect(requestUrl.pathname).toBe("/leagues");
      expect(requestUrl.searchParams.get("id")).toBe("203");
      expect(requestUrl.searchParams.get("season")).toBe("2025");

      return new Response(
        JSON.stringify({
          response: [
            {
              league: { id: 203, name: "Super Lig" },
              seasons: [
                {
                  year: 2025,
                  coverage: {
                    fixtures: {
                      events: true,
                      lineups: true,
                      statistics_fixtures: true,
                      statistics_players: false
                    },
                    players: false,
                    predictions: true,
                    odds: false,
                    injuries: true
                  }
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const coverage = await client.getCompetitionCoverage("203", 2025);

    expect(coverage).toEqual({
      events: true,
      lineups: true,
      statistics: true,
      players: false,
      predictions: true,
      odds: false,
      injuries: true
    });
  });

  it("maps API-Football goalkeeper fixture-player stats into lineup metadata", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      if (requestUrl.pathname === "/fixtures" && requestUrl.searchParams.get("team") === "33") {
        return new Response(
          JSON.stringify({
            response: [
              {
                fixture: {
                  id: 70001,
                  date: "2026-04-01T19:00:00Z",
                  timezone: "UTC",
                  status: { short: "FT" }
                },
                league: { id: 94, name: "Primeira Liga", season: 2025 },
                teams: {
                  home: { id: 33, name: "FC Porto" },
                  away: { id: 34, name: "Sporting CP" }
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/lineups") {
        return new Response(
          JSON.stringify({
            response: [
              {
                team: { id: 33, name: "FC Porto" },
                formation: "4-2-3-1",
                startXI: [{ player: { id: 1, name: "Diogo Costa", pos: "G" } }]
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/players") {
        return new Response(
          JSON.stringify({
            response: [
              {
                team: { id: 33, name: "FC Porto" },
                players: [
                  {
                    player: { id: 1, name: "Diogo Costa" },
                    statistics: [
                      {
                        games: { minutes: 90, position: "G", rating: "7.4" },
                        goals: { total: 0, conceded: 0, saves: 5 },
                        penalty: { saved: 1 }
                      }
                    ]
                  }
                ]
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      throw new Error(`Unexpected API-Football request: ${requestUrl.pathname}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const appearances = await client.getRecentLineupHistory("33", "FC Porto", 2025, 1);

    expect(appearances).toHaveLength(1);
    expect(appearances[0]?.position).toBe("G");
    expect(appearances[0]?.metadata).toEqual(
      expect.objectContaining({
        fixturePlayerStats: expect.objectContaining({
          saves: 5,
          goalsConceded: 0,
          penaltiesSaved: 1
        })
      })
    );
  });

  it("returns lineup history while surfacing degraded fixture-player stats", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      if (requestUrl.pathname === "/fixtures" && requestUrl.searchParams.get("team") === "33") {
        return new Response(
          JSON.stringify({
            response: [
              {
                fixture: {
                  id: 70001,
                  date: "2026-04-01T19:00:00Z",
                  timezone: "UTC",
                  status: { short: "FT" }
                },
                league: { id: 94, name: "Primeira Liga", season: 2025 },
                teams: {
                  home: { id: 33, name: "FC Porto" },
                  away: { id: 34, name: "Sporting CP" }
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/lineups") {
        return new Response(
          JSON.stringify({
            response: [
              {
                team: { id: 33, name: "FC Porto" },
                formation: "4-2-3-1",
                startXI: [{ player: { id: 1, name: "Diogo Costa", pos: "G" } }]
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/fixtures/players") {
        return new Response(
          JSON.stringify({
            errors: { plan: "Player statistics are unavailable for this plan." },
            response: []
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      throw new Error(`Unexpected API-Football request: ${requestUrl.pathname}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const result = await client.getRecentLineupHistoryWithHealth("33", "FC Porto", 2025, 1);

    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      playerName: "Diogo Costa",
      position: "G"
    });
    expect(result.warnings).toEqual([
      expect.objectContaining({
        endpoint: "players",
        message: expect.stringContaining("Player statistics are unavailable")
      })
    ]);
  });

  it("keeps player leaderboards partially usable when one API-Football players endpoint fails", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      if (requestUrl.pathname === "/players/topscorers") {
        return new Response(
          JSON.stringify({
            response: [
              {
                player: { name: "Mehdi Taremi" },
                statistics: [
                  {
                    team: { name: "FC Porto" },
                    games: { position: "F", rating: "7.3", minutes: 1900 },
                    goals: { total: 17, assists: 5 },
                    cards: { yellow: 2, red: 0 }
                  }
                ]
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      if (requestUrl.pathname === "/players/topassists") {
        return new Response(
          JSON.stringify({
            errors: { plan: "Player assists leaderboard is unavailable for this plan." },
            response: []
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }

      return new Response(
        JSON.stringify({ response: [] }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const result = await client.getTopPlayerSignalsWithHealth({ leagueId: "94", season: 2025 });

    expect(result.data).toEqual([
      expect.objectContaining({
        playerName: "Mehdi Taremi",
        teamName: "FC Porto",
        kind: "scorer"
      })
    ]);
    expect(result.warnings).toEqual([
      expect.objectContaining({
        endpoint: "players",
        message: expect.stringContaining("Player assists leaderboard is unavailable")
      })
    ]);
  });

  it("retries transient API-Football transport failures before mapping fixtures", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "temporary" }), {
          status: 502,
          headers: { "content-type": "application/json" }
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            response: [
              {
                fixture: {
                  id: 70001,
                  date: "2026-04-10T19:15:00Z",
                  timezone: "UTC",
                  status: { short: "NS" }
                },
                league: {
                  id: 94,
                  name: "Primeira Liga",
                  country: "Portugal",
                  season: 2025
                },
                teams: {
                  home: { id: 33, name: "FC Porto" },
                  away: { id: 34, name: "Sporting CP" }
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const result = await client.searchFixtures({
      league: "Primeira Liga",
      date: "2026-04-10"
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.fixtures[0]).toMatchObject({
      matchId: "api-football:70001",
      homeTeam: "FC Porto"
    });
  });

  it("maps football-data fixtures to an API-Football fixture by league, date, and clubs", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );

      expect(requestUrl.pathname).toBe("/fixtures");
      expect(requestUrl.searchParams.get("date")).toBe("2026-04-10");
      expect(requestUrl.searchParams.get("league")).toBe("203");
      expect(requestUrl.searchParams.get("season")).toBe("2025");

      return new Response(
        JSON.stringify({
          response: [
            {
              fixture: {
                id: 203001,
                date: "2026-04-10T17:00:00Z",
                timezone: "UTC",
                status: { short: "NS" }
              },
              league: {
                id: 203,
                name: "SÃ¼per Lig",
                country: "Turkey",
                season: 2025
              },
              teams: {
                home: { id: 71, name: "Besiktas JK" },
                away: { id: 72, name: "Trabzonspor" }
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const mapped = await client.findMappedFixture({
      matchId: "football-data:538097",
      provider: "football-data",
      externalMatchId: "538097",
      date: new Date("2026-04-10T17:00:00Z"),
      kickoffTimezone: "UTC",
      league: "Turkish League",
      leagueId: "TSL",
      country: "Turkey",
      season: 2025,
      status: "NS",
      homeTeam: "Besiktas",
      homeTeamId: "71",
      awayTeam: "Trabzonspor",
      awayTeamId: "72",
      venue: null,
      venueCity: null,
      venueCountry: null,
      referee: null,
      sourcePayload: {}
    });

    expect(mapped).toMatchObject({
      matchId: "api-football:203001",
      externalMatchId: "203001",
      provider: "api-football",
      leagueId: "203",
      homeTeam: "Besiktas JK",
      awayTeam: "Trabzonspor"
    });
  });

  it("caches free-plan season mapping rejection to avoid repeated denied calls", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          errors: {
            plan: "Free plans do not have access to this season, try from 2022 to 2024."
          },
          response: []
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const reference = {
      matchId: "football-data:564682",
      provider: "football-data",
      externalMatchId: "564682",
      date: new Date("2026-09-03T19:00:00Z"),
      kickoffTimezone: "UTC",
      league: "Primera Division",
      leagueId: "PD",
      country: "Spain",
      season: 2026,
      status: "NS",
      homeTeam: "Real Sociedad de Fútbol",
      homeTeamId: "92",
      awayTeam: "RC Celta de Vigo",
      awayTeamId: "558",
      venue: null,
      venueCity: null,
      venueCountry: null,
      referee: null,
      sourcePayload: {}
    };

    await expect(client.findMappedFixture(reference)).rejects.toThrow(
      /Free plans do not have access to this season/
    );
    await expect(client.findMappedFixture(reference)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("maps football-data Europa League fixtures to an API-Football fixture by league, date, and clubs", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) =>
      new Response(
        JSON.stringify({
          response: [
            {
              fixture: {
                id: 300301,
                date: "2026-04-16T19:00:00Z",
                timezone: "UTC",
                status: { short: "NS" }
              },
              league: {
                id: 3,
                name: "UEFA Europa League",
                country: "World",
                season: 2025
              },
              teams: {
                home: { id: 501, name: "AS Roma" },
                away: { id: 502, name: "Athletic Club" }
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const mapped = await client.findMappedFixture({
      matchId: "football-data:900301",
      provider: "football-data",
      externalMatchId: "900301",
      date: new Date("2026-04-16T19:00:00Z"),
      kickoffTimezone: "UTC",
      league: "UEFA Europa League",
      leagueId: "EL",
      country: "Europe",
      season: 2025,
      status: "NS",
      homeTeam: "AS Roma",
      homeTeamId: "501",
      awayTeam: "Athletic Club",
      awayTeamId: "502",
      venue: null,
      venueCity: null,
      venueCountry: null,
      referee: null,
      sourcePayload: {}
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const requestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestUrl.searchParams.get("season")).toBe("2025");
    expect(mapped).toMatchObject({
      matchId: "api-football:300301",
      externalMatchId: "300301",
      provider: "api-football",
      league: "UEFA Europa League",
      leagueId: "3",
      homeTeam: "AS Roma",
      awayTeam: "Athletic Club"
    });
  });

  it("normalizes recent finished API-Football H2H into the prediction context shape", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      expect(requestUrl.pathname).toBe("/fixtures/headtohead");
      expect(requestUrl.searchParams.get("h2h")).toBe("33-34");
      expect(requestUrl.searchParams.get("league")).toBe("94");

      return new Response(
        JSON.stringify({
          response: [
            buildH2HFixture(1, "2026-03-10T20:00:00Z", 33, 34, 2, 1),
            buildH2HFixture(2, "2025-11-10T20:00:00Z", 34, 33, 1, 1),
            buildH2HFixture(3, "2025-04-10T20:00:00Z", 33, 34, 0, 1),
            buildH2HFixture(4, "2026-05-10T20:00:00Z", 33, 34, 4, 0, "NS")
          ]
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" }
        }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const context = await client.getHeadToHeadContext(
      "33",
      "34",
      "94",
      new Date("2026-04-10T19:15:00Z")
    );

    expect(context).toMatchObject({
      sampleSize: 3,
      homeWins: 1,
      awayWins: 1,
      draws: 1,
      avgHomeGoals: 1,
      avgAwayGoals: 1,
      avgTotalCorners: null,
      avgTotalCards: null
    });
    expect(context?.overallConfidence).toBeGreaterThan(0.35);
  });

  it("returns neutral API-Football H2H when team IDs or finished samples are missing", async () => {
    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    await expect(client.getHeadToHeadContext(null, "34", "94", new Date())).resolves.toBeNull();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            response: [buildH2HFixture(1, "2026-03-10T20:00:00Z", 33, 34, 2, 1)]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
    );

    await expect(
      client.getHeadToHeadContext("33", "34", "94", new Date("2026-04-10T19:15:00Z"))
    ).resolves.toBeNull();
  });

  it("returns exact venue details only for strong venue matches", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          response: [
            {
              id: 9,
              name: "Estadio do Dragao",
              city: "Porto",
              country: "Portugal",
              address: "Via Futebol Clube do Porto",
              capacity: "50033",
              surface: "grass"
            },
            {
              id: 10,
              name: "Estadio do Dragao Training",
              city: "Porto",
              country: "Portugal",
              capacity: 1500,
              surface: "grass"
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();

    await expect(client.getVenueDetails("Estadio do Dragao", "Porto", "Portugal")).resolves.toMatchObject({
      venueCapacity: "50033",
      venueSurface: "grass",
      venueCity: "Porto"
    });
    await expect(client.getVenueDetails("Estadio do Dragao", "Lisbon", "Portugal")).resolves.toBeNull();
  });

  it("captures the exact free-plan date-window diagnostics when a mapped league has no upcoming fixtures", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const requestUrl = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      const date = requestUrl.searchParams.get("date");

      if (date === "2026-04-10") {
        return new Response(
          JSON.stringify({
            errors: {
              plan: "Free plans do not have access to this date, try from 2026-04-07 to 2026-04-09."
            },
            response: []
          }),
          {
            status: 200,
            headers: {
              "content-type": "application/json"
            }
          }
        );
      }

      return new Response(
        JSON.stringify({
          response: []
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

    const { ApiFootballClient } = await import("../src/services/providers/api-football-client.js");
    const client = new ApiFootballClient();
    const result = await client.searchFixtures({
      league: "Primeira Liga"
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.fixtures).toEqual([]);
    expect(result.diagnostics).toMatchObject({
      leagueLabel: "Primeira Liga",
      blockedDate: "2026-04-10",
      blockedDateMessage: "Free plans do not have access to this date, try from 2026-04-07 to 2026-04-09.",
      blockedWindowStart: "2026-04-07",
      blockedWindowEnd: "2026-04-09",
      exactMessages: [
        "Free plans do not have access to the Next parameter.",
        "Free plans do not have access to this season, try from 2022 to 2024.",
        "Free plans do not have access to this date, try from 2026-04-07 to 2026-04-09."
      ]
    });
  });
});

function buildH2HFixture(
  id: number,
  date: string,
  homeId: number,
  awayId: number,
  homeGoals: number,
  awayGoals: number,
  status = "FT"
) {
  return {
    fixture: {
      id,
      date,
      timezone: "UTC",
      status: { short: status }
    },
    league: {
      id: 94,
      name: "Primeira Liga",
      country: "Portugal",
      season: 2025
    },
    teams: {
      home: { id: homeId, name: `Team ${homeId}` },
      away: { id: awayId, name: `Team ${awayId}` }
    },
    goals: {
      home: homeGoals,
      away: awayGoals
    }
  };
}

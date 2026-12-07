import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchContext, MatchSearchQuery } from "@match-analyze/contracts";

describe("match search provider preferences", () => {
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
    process.env.FOOTBALL_DATA_BASE_URL = "https://api.football-data.org/v4";
    process.env.OPENWEATHERMAP_BASE_URL = "https://api.openweathermap.org";
    process.env.MATCH_SOURCE_STALE_MINUTES = "360";
    process.env.WEATHER_SOURCE_STALE_MINUTES = "180";
    process.env.FORM_SOURCE_STALE_MINUTES = "60";
    process.env.SCRAPE_TARGETS = "bet365";
    process.env.FREE_FIXTURE_COMPETITIONS = "PL,PD,SA,TSL,CL";
  });

  afterEach(() => {
    delete process.env.API_FOOTBALL_KEY;
    delete process.env.FOOTBALL_DATA_API_KEY;
  });

  it("prefers provider results when a league query is present and a live provider is configured", async () => {
    const query: MatchSearchQuery = {
      league: "Bundesliga"
    };
    const { shouldPreferProviderSearchResults } = await loadModule();

    expect(
      shouldPreferProviderSearchResults(query, {
        hasFootballDataKey: true,
        hasApiFootballKey: false
      })
    ).toBe(true);
  });

  it("does not prefer provider results when there is no league query", async () => {
    const { shouldPreferProviderSearchResults } = await loadModule();

    expect(
      shouldPreferProviderSearchResults(
        {},
        {
          hasFootballDataKey: true,
          hasApiFootballKey: false
        }
      )
    ).toBe(false);
  });

  it("prioritizes api-football for Turkish league searches when that key is configured", async () => {
    const { shouldPrioritizeApiFootballForLeague } = await loadModule();

    expect(
      shouldPrioritizeApiFootballForLeague(
        { league: "Turkish League" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(true);
  });

  it("prioritizes api-football for Portugal, Netherlands, and Europa League searches", async () => {
    const { shouldPrioritizeApiFootballForLeague } = await loadModule();

    expect(
      shouldPrioritizeApiFootballForLeague(
        { league: "Primeira Liga" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(true);

    expect(
      shouldPrioritizeApiFootballForLeague(
        { league: "Eredivisie" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(true);

    expect(
      shouldPrioritizeApiFootballForLeague(
        { league: "UEFA Europa League" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(true);
  });

  it("keeps football-data as the World Cup priority while allowing API-Football fallback", async () => {
    const {
      canUseApiFootballSearch,
      shouldBypassProviderSearchCache,
      shouldPrioritizeApiFootballForLeague,
      shouldPrioritizeFootballDataForLeague
    } = await loadModule();

    expect(
      shouldPrioritizeApiFootballForLeague(
        { league: "FIFA World Cup" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(false);

    expect(
      shouldPrioritizeFootballDataForLeague(
        { league: "FIFA World Cup" },
        {
          hasFootballDataKey: true,
          hasApiFootballKey: true
        }
      )
    ).toBe(true);

    expect(
      canUseApiFootballSearch(
        { league: "World Cup" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(true);

    expect(
      shouldBypassProviderSearchCache(
        { league: "FIFA World Cup" },
        [
          {
            matchId: "api-football:1489373",
            league: "FIFA World Cup",
            source: {
              provider: "api-football",
              externalMatchId: "1489373"
            }
          } as MatchContext
        ],
        {
          hasFootballDataKey: true,
          hasApiFootballKey: true
        }
      )
    ).toBe(true);
  });

  it("does not use api-football search for upcoming named leagues outside the mapped priority set", async () => {
    const { canUseApiFootballSearch } = await loadModule();

    expect(
      canUseApiFootballSearch(
        { league: "Bundesliga" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(false);
  });

  it("passes normalized attendance into existing MatchStat persistence", async () => {
    const { MatchSyncService } = await loadModule();
    const syncProviderMatch = vi.fn().mockResolvedValue({ id: "football-data:60002" });
    const matches = {
      findByProviderMatchId: vi.fn().mockResolvedValue(null),
      findMatchByDateAndTeams: vi.fn().mockResolvedValue(null),
      findLatestTeamSeasonMetric: vi.fn().mockResolvedValue(null),
      syncProviderMatch
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);

    await (service as unknown as { syncFixture: (fixture: unknown, includeForm: boolean) => Promise<unknown> }).syncFixture(
      {
        matchId: "football-data:60002",
        provider: "football-data",
        externalMatchId: "60002",
        date: new Date("2026-04-10T19:00:00Z"),
        kickoffTimezone: "UTC",
        league: "Premier League",
        leagueId: "PL",
        country: "England",
        season: 2025,
        status: "FINISHED",
        homeTeam: "Liverpool FC",
        homeTeamId: "64",
        awayTeam: "Arsenal FC",
        awayTeamId: "65",
        venue: "Anfield",
        venueCity: "Liverpool",
        venueCountry: "England",
        referee: "Jane Doe",
        stats: {
          homeGoals: 1,
          awayGoals: 1,
          attendance: 48125
        },
        sourcePayload: { id: 60002 },
        providerMetadata: { venueCapacity: 60000 }
      },
      false
    );

    expect(syncProviderMatch).toHaveBeenCalledOnce();
    expect(syncProviderMatch.mock.calls[0]?.[0].stats.attendance).toBe(48125);
  });

  it("adds pagination metadata and avoids provider scans when no league is supplied", async () => {
    process.env.FOOTBALL_DATA_API_KEY = "football-data-token";
    process.env.API_FOOTBALL_KEY = "api-football-token";
    const { MatchSyncService } = await loadModule();
    const { redis } = await import("../src/lib/redis.js");
    vi.spyOn(redis, "get").mockResolvedValue(null as never);
    vi.spyOn(redis, "setex").mockResolvedValue("OK" as never);
    const matches = {
      search: vi.fn().mockResolvedValue([])
    };
    const footballData = {
      searchFixturesWithDiagnostics: vi.fn()
    };
    const apiFootball = {
      searchFixtures: vi.fn()
    };
    const service = new MatchSyncService(matches as never, { recordSourceHealth: vi.fn() } as never, apiFootball as never, footballData as never);

    const result = await service.search({ q: "Arsenal", limit: 10, offset: 5 });

    expect(matches.search).toHaveBeenCalledWith({ q: "Arsenal", limit: 10, offset: 5 });
    expect(footballData.searchFixturesWithDiagnostics).not.toHaveBeenCalled();
    expect(apiFootball.searchFixtures).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      items: [],
      pagination: {
        limit: 10,
        offset: 5,
        hasMore: false
      },
      notice: {
        title: "Choose a league to search live provider fixtures."
      }
    });
  });

  it("computes search hasMore from one extra repository row", async () => {
    const { MatchSyncService } = await loadModule();
    const { redis } = await import("../src/lib/redis.js");
    vi.spyOn(redis, "get").mockResolvedValue(null as never);
    vi.spyOn(redis, "setex").mockResolvedValue("OK" as never);
    const syncedAt = new Date();
    const matches = {
      search: vi.fn().mockResolvedValue([
        createPersistedMatch({
          matchId: "football-data:1",
          provider: "football-data",
          externalMatchId: "1",
          league: "Premier League",
          leagueId: "PL",
          syncedAt
        }),
        createPersistedMatch({
          matchId: "football-data:2",
          provider: "football-data",
          externalMatchId: "2",
          league: "Premier League",
          leagueId: "PL",
          syncedAt
        })
      ])
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);

    const result = await service.search({ league: "Premier League", date: "2026-04-10", limit: 1 });

    expect(result.items.map((item) => item.matchId)).toEqual(["football-data:1"]);
    expect(result.pagination).toEqual({ limit: 1, offset: 0, hasMore: true });
  });

  it("merges deterministic same-day same-side provider identities with accent and suffix normalization", async () => {
    const { MatchSyncService } = await loadModule();
    const syncProviderMatch = vi.fn().mockResolvedValue({ id: "football-data:538097" });
    const matches = {
      findByProviderMatchId: vi.fn().mockResolvedValue(null),
      findLiveMatchCandidatesByDateAndCompetition: vi.fn().mockResolvedValue([
        {
          id: "football-data:538097",
          date: new Date("2026-04-10T19:00:00Z"),
          league: "Turkish League",
          leagueId: "TSL",
          homeTeam: "Galatasaray",
          awayTeam: "Besiktas",
          sources: []
        }
      ]),
      findLatestTeamSeasonMetric: vi.fn().mockResolvedValue(null),
      syncProviderMatch
    };
    const service = new MatchSyncService(
      matches as never,
      { recordSourceHealth: vi.fn().mockResolvedValue(null) } as never,
      { getCompetitionCoverage: vi.fn().mockResolvedValue(null) } as never,
      {} as never
    );

    await (service as unknown as { syncFixture: (fixture: unknown, includeForm: boolean) => Promise<unknown> }).syncFixture(
      {
        matchId: "api-football:203001",
        provider: "api-football",
        externalMatchId: "203001",
        date: new Date("2026-04-10T19:00:00Z"),
        kickoffTimezone: "UTC",
        league: "Turkish League",
        leagueId: "203",
        country: "Turkey",
        season: 2025,
        status: "NS",
        homeTeam: "Galatasaray SK",
        homeTeamId: "10",
        awayTeam: "Beşiktaş JK",
        awayTeamId: "11",
        venue: null,
        venueCity: null,
        venueCountry: null,
        referee: null,
        sourcePayload: { id: 203001 }
      },
      false
    );

    expect(syncProviderMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        matchId: "football-data:538097",
        sourcePayload: expect.objectContaining({
          identityAudit: expect.objectContaining({
            normalizedHomeTeam: "galatasaray",
            normalizedAwayTeam: "besiktas",
            matchedMethod: "same_day_competition_side_normalized",
            matchedMatchId: "football-data:538097"
          })
        })
      })
    );
  });

  it("merges World Cup Turkey and Turkiye provider spellings into one fixture identity", async () => {
    const { MatchSyncService } = await loadModule();
    const syncProviderMatch = vi.fn().mockResolvedValue({ id: "api-football:1539001" });
    const matches = {
      findByProviderMatchId: vi.fn().mockResolvedValue(null),
      findLiveMatchCandidatesByDateAndCompetition: vi.fn().mockResolvedValue([
        {
          id: "api-football:1539001",
          date: new Date("2026-06-14T04:00:00Z"),
          league: "FIFA World Cup",
          leagueId: "1",
          homeTeam: "Australia",
          awayTeam: "Türkiye",
          sources: []
        }
      ]),
      findLatestTeamSeasonMetric: vi.fn().mockResolvedValue(null),
      syncProviderMatch
    };
    const service = new MatchSyncService(
      matches as never,
      { recordSourceHealth: vi.fn().mockResolvedValue(null) } as never,
      { getCompetitionCoverage: vi.fn().mockResolvedValue(null) } as never,
      { findMappedFixture: vi.fn().mockResolvedValue(null) } as never
    );

    await (service as unknown as { syncFixture: (fixture: unknown, includeForm: boolean) => Promise<unknown> }).syncFixture(
      {
        matchId: "football-data:537346",
        provider: "football-data",
        externalMatchId: "537346",
        date: new Date("2026-06-14T04:00:00Z"),
        kickoffTimezone: "UTC",
        league: "FIFA World Cup",
        leagueId: "WC",
        country: "World",
        season: 2026,
        status: "TIMED",
        homeTeam: "Australia",
        homeTeamId: "779",
        awayTeam: "Turkey",
        awayTeamId: "803",
        venue: null,
        venueCity: null,
        venueCountry: "World",
        referee: null,
        sourcePayload: { id: 537346 }
      },
      false
    );

    expect(syncProviderMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        matchId: "api-football:1539001",
        sourcePayload: expect.objectContaining({
          identityAudit: expect.objectContaining({
            normalizedHomeTeam: "australia",
            normalizedAwayTeam: "turkey",
            matchedMethod: "same_day_competition_side_normalized",
            matchedMatchId: "api-football:1539001"
          })
        })
      })
    );
  });

  it("does not merge reversed sides, different dates, or historical imported rows", async () => {
    const { MatchSyncService } = await loadModule();
    const syncProviderMatch = vi.fn().mockResolvedValue({ id: "api-football:203001" });
    const matches = {
      findByProviderMatchId: vi.fn().mockResolvedValue(null),
      findLiveMatchCandidatesByDateAndCompetition: vi.fn().mockResolvedValue([
        {
          id: "historical-row",
          isHistorical: true,
          date: new Date("2026-04-10T19:00:00Z"),
          league: "Turkish League",
          leagueId: "203",
          homeTeam: "Galatasaray",
          awayTeam: "Besiktas"
        },
        {
          id: "reversed",
          date: new Date("2026-04-10T19:00:00Z"),
          league: "Turkish League",
          leagueId: "203",
          homeTeam: "Besiktas",
          awayTeam: "Galatasaray"
        },
        {
          id: "different-date",
          date: new Date("2026-04-11T19:00:00Z"),
          league: "Turkish League",
          leagueId: "203",
          homeTeam: "Galatasaray",
          awayTeam: "Besiktas"
        }
      ]),
      findLatestTeamSeasonMetric: vi.fn().mockResolvedValue(null),
      syncProviderMatch
    };
    const service = new MatchSyncService(
      matches as never,
      { recordSourceHealth: vi.fn().mockResolvedValue(null) } as never,
      { getCompetitionCoverage: vi.fn().mockResolvedValue(null) } as never,
      {} as never
    );

    await (service as unknown as { syncFixture: (fixture: unknown, includeForm: boolean) => Promise<unknown> }).syncFixture(
      {
        matchId: "api-football:203001",
        provider: "api-football",
        externalMatchId: "203001",
        date: new Date("2026-04-10T19:00:00Z"),
        kickoffTimezone: "UTC",
        league: "Turkish League",
        leagueId: "203",
        country: "Turkey",
        season: 2025,
        status: "NS",
        homeTeam: "Galatasaray SK",
        homeTeamId: "10",
        awayTeam: "Besiktas JK",
        awayTeamId: "11",
        venue: null,
        venueCity: null,
        venueCountry: null,
        referee: null,
        sourcePayload: { id: 203001 }
      },
      false
    );

    expect(syncProviderMatch).toHaveBeenCalledWith(
      expect.objectContaining({
        matchId: "api-football:203001",
        sourcePayload: expect.objectContaining({
          identityAudit: expect.objectContaining({
            matchedMethod: "new_provider_identity",
            skippedConflictReason: "no_strong_side_specific_candidate"
          })
        })
      })
    );
  });

  it("still allows api-football search for explicit date and numeric league queries", async () => {
    const { canUseApiFootballSearch } = await loadModule();

    expect(
      canUseApiFootballSearch(
        { league: "UEFA Europa League", date: "2026-04-16" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(true);

    expect(
      canUseApiFootballSearch(
        { league: "3" },
        {
          hasApiFootballKey: true
        }
      )
    ).toBe(true);
  });

  it("bypasses cache when a league search only has demo-local entries", async () => {
    const { shouldBypassProviderSearchCache } = await loadModule();
    const cachedItems = [
      createCachedMatch({
        provider: "demo-local",
        matchId: "demo-local:premier-league-arsenal-liverpool"
      })
    ];

    expect(
      shouldBypassProviderSearchCache(
        { league: "Premier League" },
        cachedItems,
        {
          hasFootballDataKey: true,
          hasApiFootballKey: false
        }
      )
    ).toBe(true);
  });

  it("keeps provider-backed cache entries for league searches", async () => {
    const { shouldBypassProviderSearchCache } = await loadModule();
    const cachedItems = [
      createCachedMatch({
        provider: "football-data",
        matchId: "football-data:50123"
      })
    ];

    expect(
      shouldBypassProviderSearchCache(
        { league: "Bundesliga" },
        cachedItems,
        {
          hasFootballDataKey: true,
          hasApiFootballKey: false
        }
      )
    ).toBe(false);
  });

  it("bypasses Turkish league cache when it only contains football-data entries", async () => {
    const { shouldBypassProviderSearchCache } = await loadModule();
    const cachedItems = [
      createCachedMatch({
        provider: "football-data",
        matchId: "football-data:50123"
      })
    ];

    expect(
      shouldBypassProviderSearchCache(
        { league: "Turkish League" },
        cachedItems,
        {
          hasFootballDataKey: true,
          hasApiFootballKey: true
        }
      )
    ).toBe(true);
  });

  it("keeps Turkish league cache when it already contains api-football entries", async () => {
    const { shouldBypassProviderSearchCache } = await loadModule();
    const cachedItems = [
      createCachedMatch({
        provider: "api-football",
        matchId: "api-football:50123"
      })
    ];

    expect(
      shouldBypassProviderSearchCache(
        { league: "Turkish League" },
        cachedItems,
        {
          hasFootballDataKey: true,
          hasApiFootballKey: true
        }
      )
    ).toBe(false);
  });

  it("bypasses empty cached results for provider-backed league searches", async () => {
    const { shouldBypassProviderSearchCache } = await loadModule();

    expect(
      shouldBypassProviderSearchCache(
        { league: "Ligue 1" },
        [],
        {
          hasFootballDataKey: true,
          hasApiFootballKey: false
        }
      )
    ).toBe(true);
  });

  it("drops legacy cached search entries that do not include coverage", async () => {
    const { parseCachedMatchSearchItems } = await loadModule();
    const legacyPayload = JSON.stringify([
      {
        ...createCachedMatch({
          provider: "demo-local",
          matchId: "demo-local:legacy"
        }),
        coverage: undefined
      }
    ]);

    expect(parseCachedMatchSearchItems(legacyPayload)).toBeNull();
  });

  it("keeps cached search entries that match the current contract", async () => {
    const { parseCachedMatchSearchItems, parseCachedMatchSearchResponse } = await loadModule();
    const cachedItems = [
      createCachedMatch({
        provider: "football-data",
        matchId: "football-data:50123"
      })
    ];

    expect(parseCachedMatchSearchItems(JSON.stringify(cachedItems))).toEqual(cachedItems);
    expect(parseCachedMatchSearchResponse(JSON.stringify({ items: cachedItems, notice: { title: "Window", body: "Body", details: ["Exact provider message"] } }))).toEqual({
      items: cachedItems,
      notice: {
        title: "Window",
        body: "Body",
        details: ["Exact provider message"]
      }
    });
  });

  it("drops provider fixtures that are no longer upcoming when no explicit date filter is set", async () => {
    const { filterExpiredUpcomingSearchItems } = await loadModule();
    const now = Date.parse("2026-04-03T00:30:00.000Z");

    expect(
      filterExpiredUpcomingSearchItems(
        { league: "Premier League" },
        [
          createCachedMatch({
            provider: "football-data",
            matchId: "football-data:finished",
            kickoffAt: "2026-04-02T17:00:00.000Z"
          }),
          createCachedMatch({
            provider: "football-data",
            matchId: "football-data:next",
            kickoffAt: "2026-04-03T17:00:00.000Z"
          }),
          createCachedMatch({
            provider: "demo-local",
            matchId: "demo-local:seeded",
            kickoffAt: "2026-04-01T12:00:00.000Z"
          })
        ],
        now
      ).map((item) => item.matchId)
    ).toEqual(["football-data:next", "demo-local:seeded"]);
  });

  it("keeps explicit date searches untouched", async () => {
    const { filterExpiredUpcomingSearchItems } = await loadModule();
    const items = [
      createCachedMatch({
        provider: "football-data",
        matchId: "football-data:50123",
        kickoffAt: "2026-04-02T17:00:00.000Z"
      })
    ];

    expect(
      filterExpiredUpcomingSearchItems(
        { league: "Premier League", date: "2026-04-02" },
        items,
        Date.parse("2026-04-03T00:30:00.000Z")
      )
    ).toEqual(items);
  });

  it("builds a precise API-Football empty-search notice for the free-plan window", async () => {
    const { buildApiFootballEmptySearchNotice } = await loadModule();
    const currentDate = new Date().toISOString().slice(0, 10);

    expect(
      buildApiFootballEmptySearchNotice(
        { league: "Primeira Liga" },
        {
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
        }
      )
    ).toEqual({
      title: "Primeira Liga is constrained by the API-Football free plan right now.",
      body: `For Primeira Liga, the app cannot use API-Football's blocked Next or season lookups, so it falls back to date-based fixture access. On ${currentDate}, the provider only exposed dates from 2026-04-07 to 2026-04-09, and no Primeira Liga fixtures were returned inside that exact window.`,
      details: [
        "Free plans do not have access to the Next parameter.",
        "Free plans do not have access to this season, try from 2022 to 2024.",
        "Free plans do not have access to this date, try from 2026-04-07 to 2026-04-09."
      ]
    });
  });

  it("derives title, safety, and dead-rubber competition states from standings", async () => {
    const {
      deriveCompetitionStateFromStandings,
      deriveMotivationFromCompetitionState
    } = await loadModule();
    const standings = buildStandings([
      { teamName: "Leader", position: 1, points: 76, matchesPlayed: 34 },
      { teamName: "Chaser", position: 2, points: 74, matchesPlayed: 34 },
      { teamName: "Third", position: 3, points: 68, matchesPlayed: 34 },
      { teamName: "Fourth", position: 4, points: 64, matchesPlayed: 34 },
      { teamName: "Fifth", position: 5, points: 59, matchesPlayed: 34 },
      { teamName: "Sixth", position: 6, points: 56, matchesPlayed: 34 },
      { teamName: "Seventh", position: 7, points: 50, matchesPlayed: 34 },
      { teamName: "Mid One", position: 8, points: 48, matchesPlayed: 34 },
      { teamName: "Mid Two", position: 9, points: 46, matchesPlayed: 34 },
      { teamName: "Comfortable", position: 10, points: 45, matchesPlayed: 34 },
      { teamName: "Mid Four", position: 11, points: 43, matchesPlayed: 34 },
      { teamName: "Mid Five", position: 12, points: 41, matchesPlayed: 34 },
      { teamName: "Mid Six", position: 13, points: 39, matchesPlayed: 34 },
      { teamName: "Mid Seven", position: 14, points: 37, matchesPlayed: 34 },
      { teamName: "Mid Eight", position: 15, points: 35, matchesPlayed: 34 },
      { teamName: "Lower", position: 16, points: 32, matchesPlayed: 34 },
      { teamName: "Safety Line", position: 17, points: 30, matchesPlayed: 34 },
      { teamName: "Trouble", position: 18, points: 29, matchesPlayed: 34 },
      { teamName: "Deep Trouble", position: 19, points: 24, matchesPlayed: 34 },
      { teamName: "Bottom", position: 20, points: 19, matchesPlayed: 34 }
    ]);

    const titleState = deriveCompetitionStateFromStandings(standings[0], standings);
    const safetyState = deriveCompetitionStateFromStandings(standings[17], standings);
    const deadRubberState = deriveCompetitionStateFromStandings(standings[9], standings);

    expect(titleState.pressureType).toBe("title");
    expect(titleState.mustWinIndex).toBeGreaterThan(0.7);
    expect(deriveMotivationFromCompetitionState(titleState)).toBeGreaterThan(0);
    expect(safetyState.pressureType).toBe("safety");
    expect(safetyState.pointsToSafety).toBe(1);
    expect(safetyState.mustWinIndex).toBeGreaterThan(0.5);
    expect(deadRubberState.pressureType).toBe("dead_rubber");
    expect(deadRubberState.deadRubber).toBe(true);
    expect(deadRubberState.rotationIncentive).toBeGreaterThan(0.5);
    expect(deriveMotivationFromCompetitionState(deadRubberState)).toBeLessThan(0);
  });

  it("reuses an existing provider-backed match when preparing analysis context", async () => {
    const { MatchSyncService } = await loadModule();
    const persistedMatch = createPersistedMatch({
      matchId: "api-football:203001",
      provider: "api-football",
      externalMatchId: "203001",
      league: "Turkish League",
      leagueId: "203"
    });
    const matches = {
      findById: vi.fn().mockResolvedValue(persistedMatch)
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);
    const getMatchSpy = vi.spyOn(service, "getMatch");

    const context = await service.ensureAnalysisContext("api-football:203001");

    expect(matches.findById).toHaveBeenCalledWith("api-football:203001");
    expect(getMatchSpy).not.toHaveBeenCalled();
    expect(context).toMatchObject({
      matchId: "api-football:203001",
      league: "Turkish League",
      leagueId: "203",
      source: {
        provider: "api-football",
        externalMatchId: "203001"
      }
    });
  });

  it("falls back to match refresh when the stored match is missing provider-backed metadata", async () => {
    const { MatchSyncService } = await loadModule();
    const matches = {
      findById: vi.fn().mockResolvedValue(
        createPersistedMatch({
          matchId: "api-football:203001",
          provider: "api-football",
          externalMatchId: null,
          league: "Turkish League",
          leagueId: "203"
        })
      )
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);
    const getMatchSpy = vi
      .spyOn(service, "getMatch")
      .mockResolvedValue(createCachedMatch({ provider: "api-football", matchId: "api-football:203001" }));

    const context = await service.ensureAnalysisContext("api-football:203001");

    expect(getMatchSpy).toHaveBeenCalledWith("api-football:203001");
    expect(context.source.externalMatchId).toBe("50123");
  });

  it("refreshes a stored football-data match when api-football backfill is still missing", async () => {
    process.env.API_FOOTBALL_KEY = "api-football-token";
    const { MatchSyncService } = await loadModule();
    const persistedMatch = createPersistedMatch({
      matchId: "football-data:538097",
      provider: "football-data",
      externalMatchId: "538097",
      league: "Premier League",
      leagueId: "PL"
    });
    const matches = {
      findById: vi.fn().mockResolvedValue(persistedMatch)
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);
    const syncByMatchIdSpy = vi
      .spyOn(service as never, "syncByMatchId")
      .mockResolvedValue({
        ...persistedMatch,
        sources: [
          ...persistedMatch.sources,
          {
            provider: "api-football",
            externalMatchId: "70001",
            dataState: "fresh",
            lastSyncedAt: new Date("2026-04-10T18:00:00.000Z"),
            isPrimary: false
          }
        ]
      });

    const context = await service.ensureAnalysisContext("football-data:538097");

    expect(syncByMatchIdSpy).toHaveBeenCalledWith("football-data:538097", true);
    expect(context.source.provider).toBe("football-data");
    expect(context.source.externalMatchId).toBe("538097");
  });

  it("stores mapped api-football analysis extras during football-data backfill", async () => {
    process.env.API_FOOTBALL_KEY = "api-football-token";
    const { MatchSyncService } = await loadModule();
    const syncedAt = new Date("2026-05-07T19:27:28.000Z");
    const mappedFixture = {
      matchId: "api-football:90001",
      provider: "api-football",
      externalMatchId: "90001",
      date: new Date("2026-05-08T18:45:00.000Z"),
      kickoffTimezone: "UTC",
      league: "Serie A",
      leagueId: "135",
      country: "Italy",
      season: 2025,
      status: "NS",
      homeTeam: "Torino",
      homeTeamId: "586",
      awayTeam: "Sassuolo",
      awayTeamId: "471",
      venue: "Stadio Olimpico Grande Torino",
      venueCity: "Turin",
      venueCountry: "Italy",
      referee: "M. Piccinini",
      sourcePayload: { fixture: 90001 },
      sourceHealthWarnings: null,
      providerMetadata: { venueCapacity: 27958 }
    };
    const coverage = {
      lineups: true,
      injuries: true,
      statistics: true,
      players: true,
      predictions: true
    };
    const externalPrediction = {
      provider: "api-football",
      fixtureId: "90001",
      probabilities: { home: 0.45, draw: 0.3, away: 0.25 },
      comparison: { attackHome: 0.61, defenseHome: 0.55 }
    };
    const h2hContext = {
      sampleSize: 3,
      recencyDays: 120,
      sameCompetitionSupport: 1,
      teamIdentityConfidence: 0.9,
      squadRegimeContinuityConfidence: 0.5,
      homeWins: 1,
      awayWins: 1,
      draws: 1,
      avgHomeGoals: 1.2,
      avgAwayGoals: 1,
      avgTotalCorners: null,
      avgTotalCards: null,
      homeH2hGoalShare: 0.5,
      recencyWeight: 0.72,
      overallConfidence: 0.56
    };
    const matches = {
      upsertMatchSource: vi.fn().mockResolvedValue(null),
      mergeMatchReferee: vi.fn().mockResolvedValue(null),
      mergeMatchWeatherDetails: vi.fn().mockResolvedValue(null)
    };
    const admin = {
      recordSourceHealth: vi.fn().mockResolvedValue(null)
    };
    const apiFootball = {
      findMappedFixture: vi.fn().mockResolvedValue(mappedFixture),
      getCompetitionCoverage: vi.fn().mockResolvedValue(coverage),
      getTopPlayerSignalsWithHealth: vi.fn().mockResolvedValue({
        data: [{ playerName: "Player One", teamName: "Torino", kind: "scorer" }],
        warnings: []
      }),
      getPredictionComparison: vi.fn().mockResolvedValue(externalPrediction),
      getHeadToHeadContext: vi.fn().mockResolvedValue(h2hContext),
      getVenueDetails: vi.fn().mockResolvedValue({ venueCapacity: 27958, venueSurface: "grass" })
    };
    const service = new MatchSyncService(matches as never, admin as never, apiFootball as never, {} as never);
    const syncProfilesSpy = vi
      .spyOn(service as never, "syncApiFootballTeamStatisticsProfiles")
      .mockResolvedValue(undefined);
    const syncLineupHistorySpy = vi
      .spyOn(service as never, "syncFixtureTeamLineupHistory")
      .mockResolvedValue(undefined);

    await (
      service as unknown as {
        attachMappedApiFootballSource: (
          matchId: string,
          fixture: unknown,
          syncedAt: Date,
          includeAnalysisData: boolean
        ) => Promise<void>;
      }
    ).attachMappedApiFootballSource(
      "football-data:537168",
      {
        matchId: "football-data:537168",
        provider: "football-data",
        externalMatchId: "537168",
        date: new Date("2026-05-08T18:45:00.000Z"),
        kickoffTimezone: "UTC",
        league: "Serie A",
        leagueId: "SA",
        country: "Italy",
        season: 2025,
        status: "TIMED",
        homeTeam: "Torino FC",
        homeTeamId: "586",
        awayTeam: "US Sassuolo Calcio",
        awayTeamId: "471",
        venue: null,
        venueCity: null,
        venueCountry: null,
        referee: null,
        sourcePayload: {}
      },
      syncedAt,
      true
    );

    expect(apiFootball.getTopPlayerSignalsWithHealth).toHaveBeenCalledWith({
      leagueId: "135",
      season: 2025
    });
    expect(apiFootball.getPredictionComparison).toHaveBeenCalledWith("90001");
    expect(apiFootball.getHeadToHeadContext).toHaveBeenCalledWith(
      "586",
      "471",
      "135",
      mappedFixture.date
    );
    expect(syncProfilesSpy).toHaveBeenCalledWith({
      fixture: mappedFixture,
      coverage,
      topPlayerSignals: [{ playerName: "Player One", teamName: "Torino", kind: "scorer" }],
      syncedAt
    });
    expect(syncLineupHistorySpy).toHaveBeenCalledWith(mappedFixture, syncedAt, coverage);
    expect(matches.mergeMatchReferee).toHaveBeenCalledWith(
      "football-data:537168",
      "M. Piccinini"
    );
    expect(matches.upsertMatchSource).toHaveBeenCalledWith(
      expect.objectContaining({
        matchId: "football-data:537168",
        provider: "api-football",
        externalMatchId: "90001",
        sourcePayload: expect.objectContaining({
          coverage,
          externalPrediction,
          apiFootballH2hContext: h2hContext
        })
      })
    );
    expect(matches.mergeMatchWeatherDetails).toHaveBeenCalledWith(
      "football-data:537168",
      expect.objectContaining({
        venueCapacity: 27958,
        venueSurface: "grass"
      })
    );
  });

  it("refreshes an existing provider match when form coverage is still missing", async () => {
    const { MatchSyncService } = await loadModule();
    const persistedMatch = createPersistedMatch({
      matchId: "api-football:1394691",
      provider: "api-football",
      externalMatchId: "1394691",
      league: "Turkish League",
      leagueId: "203",
      forms: []
    });
    const matches = {
      findById: vi.fn().mockResolvedValue(persistedMatch)
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);
    const syncByMatchIdSpy = vi
      .spyOn(service as never, "syncByMatchId")
      .mockResolvedValue(createPersistedMatch({
        matchId: "api-football:1394691",
        provider: "api-football",
        externalMatchId: "1394691",
        league: "Turkish League",
        leagueId: "203"
      }));

    const context = await service.ensureAnalysisContext("api-football:1394691");

    expect(syncByMatchIdSpy).toHaveBeenCalledWith("api-football:1394691", true);
    expect(context.coverage.form).toBe("fresh");
    expect(context.form).toHaveLength(2);
  });

  it("falls back to the persisted provider match when match refresh fails during detail load", async () => {
    process.env.API_FOOTBALL_KEY = "api-football-token";
    const { MatchSyncService } = await loadModule();
    const { redis } = await import("../src/lib/redis.js");
    vi.spyOn(redis, "get").mockResolvedValue(null as never);
    vi.spyOn(redis, "setex").mockResolvedValue("OK" as never);

    const persistedMatch = createPersistedMatch({
      matchId: "api-football:1394692",
      provider: "api-football",
      externalMatchId: "1394692",
      league: "Turkish League",
      leagueId: "203",
      forms: []
    });
    const matches = {
      findById: vi.fn().mockResolvedValue(persistedMatch)
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);
    vi.spyOn(service as never, "syncByMatchId").mockRejectedValue(new Error("provider detail failed"));

    const context = await service.getMatch("api-football:1394692");

    expect(context).toMatchObject({
      matchId: "api-football:1394692",
      source: {
        provider: "api-football",
        externalMatchId: "1394692"
      },
      coverage: {
        baseData: "fresh",
        form: "partial"
      }
    });
  });

  it("falls back to the persisted provider match when analysis-context refresh fails", async () => {
    const { MatchSyncService } = await loadModule();
    const persistedMatch = createPersistedMatch({
      matchId: "api-football:1394692",
      provider: "api-football",
      externalMatchId: "1394692",
      league: "Turkish League",
      leagueId: "203",
      forms: []
    });
    const matches = {
      findById: vi.fn().mockResolvedValue(persistedMatch)
    };
    const service = new MatchSyncService(matches as never, {} as never, {} as never, {} as never);
    vi.spyOn(service as never, "syncByMatchId").mockRejectedValue(new Error("provider detail failed"));

    const context = await service.ensureAnalysisContext("api-football:1394692");

    expect(context).toMatchObject({
      matchId: "api-football:1394692",
      source: {
        provider: "api-football",
        externalMatchId: "1394692"
      },
      coverage: {
        baseData: "fresh",
        form: "partial"
      }
    });
  });
});

function createCachedMatch(input: { provider: string; matchId: string; kickoffAt?: string }): MatchContext {
  return {
    matchId: input.matchId,
    kickoffAt: input.kickoffAt ?? "2026-04-10T17:00:00.000Z",
    kickoffTimezone: "UTC",
    league: "Premier League",
    leagueId: "PL",
    country: "England",
    season: 2025,
    status: "TIMED",
    venue: "Example Stadium",
    venueCity: "London",
    venueCountry: "England",
    referee: "Referee Name",
    homeTeam: {
      id: "home-team",
      name: "Home Team"
    },
    awayTeam: {
      id: "away-team",
      name: "Away Team"
    },
    source: {
      provider: input.provider,
      externalMatchId: "50123",
      lastSyncedAt: "2026-03-29T00:00:00.000Z",
      dataState: "fresh"
    },
    coverage: {
      baseData: "fresh",
      form: "fresh"
    },
    form: []
  };
}

function createPersistedMatch(input: {
  matchId: string;
  provider: string;
  externalMatchId: string | null;
  league: string;
  leagueId: string | null;
  syncedAt?: Date;
  forms?: Array<{
    teamId: string;
    teamName: string;
    homeAwayFlag: "home" | "away";
    syncedAt: Date;
    provider: string;
    dataState: "fresh" | "partial" | "stale";
  }>;
}) {
  const syncedAt = input.syncedAt ?? new Date();

  return {
    id: input.matchId,
    date: new Date("2026-04-10T17:00:00.000Z"),
    kickoffTimezone: "UTC",
    league: input.league,
    leagueId: input.leagueId,
    country: "Turkey",
    season: 2025,
    status: "TIMED",
    venue: "Example Stadium",
    venueCity: "Istanbul",
    venueCountry: "Turkey",
    referee: "Referee Name",
    homeTeam: "Home Team",
    homeTeamId: "home-team",
    awayTeam: "Away Team",
    awayTeamId: "away-team",
    stats: null,
    forms:
      input.forms ??
      [
        {
          teamId: "home-team",
          teamName: "Home Team",
          homeAwayFlag: "home",
          last5Results: ["W", "D", "W", "L", "W"],
          avgGoalsScored: 1.6,
          avgGoalsConceded: 1.0,
          strengthRating: 0.62,
          xgFor: 1.55,
          xgAgainst: 1.01,
          xgDiff: 0.54,
          xgSampleSize: 5,
          xgSource: "provider",
          syncedAt,
          provider: input.provider,
          dataState: "fresh"
        },
        {
          teamId: "away-team",
          teamName: "Away Team",
          homeAwayFlag: "away",
          last5Results: ["W", "W", "D", "W", "L"],
          avgGoalsScored: 1.8,
          avgGoalsConceded: 0.9,
          strengthRating: 0.67,
          xgFor: 1.71,
          xgAgainst: 0.88,
          xgDiff: 0.83,
          xgSampleSize: 5,
          xgSource: "provider",
          syncedAt,
          provider: input.provider,
          dataState: "fresh"
        }
      ],
    oddsSnapshots: [],
    predictions: [],
    sources: [
      {
        provider: input.provider,
        externalMatchId: input.externalMatchId,
        dataState: "fresh",
        lastSyncedAt: syncedAt,
        isPrimary: true
      }
    ]
  };
}

function buildStandings(
  rows: Array<{
    teamName: string;
    position: number;
    points: number;
    matchesPlayed: number;
  }>
) {
  return rows.map((row) => ({
    teamId: row.teamName.toLowerCase().replace(/\s+/g, "-"),
    teamName: row.teamName,
    position: row.position,
    points: row.points,
    goalDifference: row.points - 40,
    matchesPlayed: row.matchesPlayed
  }));
}

async function loadModule() {
  return import("../src/services/match-sync-service.js");
}

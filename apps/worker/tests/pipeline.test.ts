import { describe, expect, it } from "vitest";
import type { IntelligencePayload, ManualIntelligenceInput, MatchContext } from "@match-analyze/contracts";

process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.JWT_SECRET ??= "test-secret";
process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

function dedupeWarnings(items: string[]) {
  return [...new Set(items)];
}

it("never de-vigs overlapping SGP combinations as mutually exclusive outcomes", async () => {
  const { attachFairProbabilities } = await import("../src/pipeline.js");
  const quotes = ["over25_btts_yes", "home_over25", "home_btts_yes"].map(selection => ({
    source: "opticodds-sgp:betmgm", bookmaker: "BetMGM", market: "joint", selection,
    phase: "closing", oddsValue: 2.7, impliedProbability: 1 / 2.7, fairProbability: null,
    capturedAt: "2026-09-07T10:00:00Z", metadata: { quoteKind: "bookmaker_sgp" }
  }));
  const enriched = attachFairProbabilities(quotes);
  expect(enriched).toHaveLength(3);
  expect(enriched.every(quote => quote.fairProbability === null)).toBe(true);
  expect(enriched[0]?.metadata?.quoteKind).toBe("bookmaker_sgp");
});

function buildMatchContext(): MatchContext {
  return {
    matchId: "demo-match",
    kickoffAt: "2026-04-11T11:30:00Z",
    kickoffTimezone: "UTC",
    league: "Premier League",
    leagueId: "39",
    country: "England",
    season: 2026,
    status: "NS",
    venue: "Emirates Stadium",
    venueCity: "London",
    venueCountry: "England",
    referee: "Ref A",
    homeTeam: { id: "arsenal", name: "Arsenal" },
    awayTeam: { id: "bournemouth", name: "Bournemouth" },
    source: {
      provider: "api-football",
      externalMatchId: "123",
      lastSyncedAt: "2026-04-10T08:00:00Z",
      dataState: "fresh"
    },
    coverage: {
      baseData: "fresh",
      form: "stale"
    },
    form: [
      {
        teamId: "arsenal",
        teamName: "Arsenal",
        homeAwayFlag: "home",
        last5Results: ["W", "D", "W", "L", "W"],
        avgGoalsScored: 1.4,
        avgGoalsConceded: 1.0,
        strengthRating: 0.62,
        syncedAt: "2026-03-15T10:00:00Z",
        provider: "api-football",
        dataState: "fresh"
      },
      {
        teamId: "bournemouth",
        teamName: "Bournemouth",
        homeAwayFlag: "away",
        last5Results: ["L", "D", "W", "L", "D"],
        avgGoalsScored: 1.0,
        avgGoalsConceded: 1.4,
        strengthRating: 0.44,
        syncedAt: "2026-03-15T10:00:00Z",
        provider: "api-football",
        dataState: "fresh"
      }
    ]
  };
}

function buildRecentMatches(teamId: string, teamName: string, side: "home" | "away") {
  return Array.from({ length: 5 }, (_, index) => {
    const isHome = side === "home";
    return {
      id: `${teamId}-${index}`,
      date: new Date(`2026-03-${20 - index}T15:00:00Z`),
      homeTeam: isHome ? teamName : `Opponent ${index}`,
      awayTeam: isHome ? `Opponent ${index}` : teamName,
      homeTeamId: isHome ? teamId : `opp-${index}`,
      awayTeamId: isHome ? `opp-${index}` : teamId,
      referee: `Ref ${index}`,
      stats: {
        homeGoals: isHome ? 2 : 1,
        awayGoals: isHome ? 1 : 2,
        homeShots: isHome ? 15 : 10,
        awayShots: isHome ? 10 : 15,
        homeShotsOnTarget: isHome ? 6 : 4,
        awayShotsOnTarget: isHome ? 4 : 6,
        homeCorners: isHome ? 7 : 4,
        awayCorners: isHome ? 4 : 7,
        homeCards: isHome ? 2 : 3,
        awayCards: isHome ? 3 : 2
      }
    };
  });
}

describe("pipeline helpers", () => {
  it("deduplicates warning messages", () => {
    expect(dedupeWarnings(["a", "b", "a"])).toEqual(["a", "b"]);
  });

  it("selects historical market odds with the training source order", async () => {
    const { canonicalHistoricalMarketOdds } = await import("../src/pipeline.js");
    const capturedAt = new Date("2024-04-01T14:55:00Z");
    const rows = [
      ["preclose", "market-avg", "home", 2.1],
      ["preclose", "market-avg", "draw", 3.2],
      ["preclose", "market-avg", "away", 3.7],
      ["closing", "bet365", "home", 2.0],
      ["closing", "bet365", "draw", 3.3],
      ["closing", "bet365", "away", 3.9],
      ["closing", "pinnacle", "home", 1.98],
      ["closing", "pinnacle", "draw", 3.35],
      ["closing", "pinnacle", "away", 4.0]
    ].map(([phase, bookmaker, selection, oddsValue]) => ({
      phase: String(phase),
      bookmaker: String(bookmaker),
      selection: String(selection),
      oddsValue: Number(oddsValue),
      source: `football-data-co-uk:${bookmaker}`,
      capturedAt
    }));

    expect(
      canonicalHistoricalMarketOdds(rows, new Date("2024-04-01T15:00:00Z"))
    ).toEqual({
      homeOdds: 1.98,
      drawOdds: 3.35,
      awayOdds: 4,
      phase: "closing",
      source: "football-data-co-uk:pinnacle"
    });
  }, 15000);

  it("excludes stale Football-Data Pinnacle and falls back to real-book consensus", async () => {
    const { canonicalHistoricalMarketOdds } = await import("../src/pipeline.js");
    const capturedAt = new Date("2026-04-01T14:55:00Z");
    const rows = [
      ...["home", "draw", "away"].map((selection, index) => ({
        phase: "closing",
        bookmaker: "pinnacle",
        selection,
        oddsValue: [1.9, 3.4, 4.2][index]!,
        source: "football-data-co-uk:pinnacle",
        capturedAt
      })),
      ...["home", "draw", "away"].map((selection, index) => ({
        phase: "closing",
        bookmaker: "william-hill",
        selection,
        oddsValue: [2.0, 3.2, 4.0][index]!,
        source: "football-data-co-uk:william-hill",
        capturedAt
      }))
    ];

    expect(
      canonicalHistoricalMarketOdds(rows, new Date("2026-04-01T15:00:00Z"))
    ).toEqual({
      homeOdds: 2,
      drawOdds: 3.2,
      awayOdds: 4,
      phase: "closing",
      source: "derived:real-book-consensus"
    });
  });

  it("rebuilds stale team form from recent matches", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { AnalysisPipeline } = await import("../src/pipeline.js");
    const pipeline = new AnalysisPipeline();
    const matchContext = buildMatchContext();
    const homeMatches = buildRecentMatches("arsenal", "Arsenal", "home");
    const awayMatches = buildRecentMatches("bournemouth", "Bournemouth", "away");

    Object.defineProperty(pipeline, "matchRepository", {
      value: {
        findLatestTeamSeasonMetric: async () => null,
        findRecentMatchesForTeam: async ({ teamId }: { teamId?: string | null }) =>
          teamId === "arsenal" ? homeMatches : awayMatches
      }
    });

    await pipeline["ensureMatchContextForm"](matchContext, new Date(matchContext.kickoffAt));

    expect(matchContext.coverage.form).toBe("fresh");
    expect(matchContext.form).toHaveLength(2);
    expect(matchContext.form[0]?.provider).toBe("derived-local");
    expect(matchContext.form[0]?.xgSource).toBe("proxy-shots");
    expect(matchContext.form[0]?.last5Results).toEqual(["W", "W", "W", "W", "W"]);
    expect(matchContext.form[1]?.provider).toBe("derived-local");
    expect(matchContext.form[1]?.xgFor).not.toBeNull();
    expect(matchContext.form[1]?.xgAgainst).not.toBeNull();
  });

  it("uses cached free team season metrics before proxy-shot fallback", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { AnalysisPipeline } = await import("../src/pipeline.js");
    const pipeline = new AnalysisPipeline();
    const matchContext = buildMatchContext();
    matchContext.season = 2025;
    const requestedSeasons: Array<number | null> = [];

    Object.defineProperty(pipeline, "matchRepository", {
      value: {
        findLatestTeamSeasonMetric: async ({
          teamId,
          season
        }: {
          teamId?: string | null;
          season: number | null;
        }) => {
          requestedSeasons.push(season);
          return teamId === "arsenal"
            ? { xgFor: 1.91, xgAgainst: 0.94, sampleSize: 18 }
            : { xgFor: 1.38, xgAgainst: 1.42, sampleSize: 18 };
        },
        findRecentMatchesForTeam: async () => []
      }
    });

    await pipeline["ensureMatchContextForm"](matchContext, new Date(matchContext.kickoffAt));

    expect(matchContext.form[0]?.xgFor).toBe(1.91);
    expect(matchContext.form[0]?.xgSource).toBe("provider");
    expect(matchContext.form[1]?.xgAgainst).toBe(1.42);
    expect(matchContext.form[1]?.xgSource).toBe("provider");
    expect(requestedSeasons).toEqual([2025, 2025]);
  });

  it("does not orient a raw provider-local team id without name agreement", async () => {
    const { resolveTeamSideForMatch } = await import("../src/pipeline.js");
    const rawIdCollision = {
      homeTeamId: "65",
      homeTeam: "Chelsea",
      awayTeamId: "90",
      awayTeam: "  Nottingham   Forest ",
    };

    expect(
      resolveTeamSideForMatch(rawIdCollision, "65", "Nottingham Forest")
    ).toBe("away");
    expect(
      resolveTeamSideForMatch(
        { ...rawIdCollision, homeTeamId: "api-football:65" },
        "api-football:65",
        "Nottingham Forest"
      )
    ).toBe("home");
  });

  it("stops prediction when any required source capability is incomplete", async () => {
    const { assertCompletePredictionInputs } = await import("../src/pipeline.js");
    const formSnapshots = buildMatchContext().form.map((snapshot) => ({
      ...snapshot,
      dataState: "fresh" as const
    }));

    expect(() =>
      assertCompletePredictionInputs({
        baseData: "fresh",
        form: "fresh",
        intelligence: "fresh",
        odds: "fresh",
        formSnapshots
      })
    ).not.toThrow();

    expect(() =>
      assertCompletePredictionInputs({
        baseData: "fresh",
        form: "fresh",
        intelligence: "partial",
        odds: "fresh",
        formSnapshots: formSnapshots.map((snapshot, index) =>
          index === 1 ? { ...snapshot, last5Results: ["D", "L"] } : snapshot
        )
      })
    ).toThrow(/INSUFFICIENT_SOURCE_COVERAGE.*intelligence=partial.*away form=fresh, sample=2/);
  });

  it("builds H2H context from existing match data or returns null for too few samples", async () => {
    const now = new Date("2026-04-11T11:30:00Z");
    const mockRepo = {
      findH2HMatches: async () => []
    };
    const match = {
      homeTeamId: "1",
      homeTeam: "Arsenal",
      awayTeamId: "2",
      awayTeam: "Chelsea"
    };
    // Dynamic import of the h2h-enrichment module
    const { buildH2HContext } = await import("../src/h2h-enrichment.js");
    const nullContext = await buildH2HContext(mockRepo as never, match as never, now, "Premier League");
    expect(nullContext).toBeNull();
  });

  it("uses local H2H only when confidence is strong enough and accepts neutral provider fallback", async () => {
    const { shouldUseLocalH2HContext, resolveProviderH2HContext } = await import("../src/pipeline.js");
    const providerContext = {
      sampleSize: 4,
      recencyDays: 180,
      sameCompetitionSupport: 1,
      teamIdentityConfidence: 0.9,
      squadRegimeContinuityConfidence: 0.5,
      homeWins: 2,
      awayWins: 1,
      draws: 1,
      avgHomeGoals: 1.5,
      avgAwayGoals: 1,
      avgTotalCorners: null,
      avgTotalCards: null,
      homeH2hGoalShare: 0.66,
      recencyWeight: 0.7,
      overallConfidence: 0.4
    };

    expect(shouldUseLocalH2HContext({ ...providerContext, overallConfidence: 0.44 })).toBe(false);
    expect(shouldUseLocalH2HContext({ ...providerContext, overallConfidence: 0.45 })).toBe(true);
    expect(
      resolveProviderH2HContext([
        {
          sourcePayload: {
            apiFootballH2hContext: providerContext
          }
        }
      ])
    ).toMatchObject(providerContext);
    expect(
      resolveProviderH2HContext([
        {
          sourcePayload: {
            apiFootballH2hContext: { ...providerContext, overallConfidence: 0.2 }
          }
        }
      ])
    ).toBeNull();
  });

  it("queues scheduled odds captures with stable phase job ids", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { AnalysisPipeline } = await import("../src/pipeline.js");
    const pipeline = new AnalysisPipeline();
    Object.defineProperty(pipeline, "matchRepository", {
      value: {
        findMatchesNeedingOddsCapture: async () => [
          { matchId: "match-1", phase: "opening", estimatedCost: 1, priority: 160 },
          { matchId: "match-2", phase: "closing", estimatedCost: 5, priority: 400 }
        ]
      }
    });
    Object.defineProperty(pipeline, "oddsRepository", {
      value: {
        estimateOddsApiCreditsSince: async () => 0
      }
    });
    const added: Array<{ name: string; data: unknown; options: unknown }> = [];
    const count = await pipeline.enqueueScheduledOddsCaptures({
      add: async (name, data, options) => {
        added.push({ name, data, options });
      }
    });

    expect(count).toBe(2);
    expect(added[0]?.options).toMatchObject({ jobId: "odds-capture-opening-match-1" });
    expect(added[1]?.options).toMatchObject({ jobId: "odds-capture-closing-match-2" });
  });

  it("passes persisted competition state into scrape provider context", async () => {
    const { buildScrapeProviderContext } = await import("../src/scrape-provider-context.js");
    const matchContext = buildMatchContext();
    const competitionState = {
      tablePosition: 1,
      points: 76,
      matchesPlayed: 34,
      gamesRemaining: 4,
      pointsToTitle: 0,
      pointsToEurope: 0,
      pointsToSafety: 0,
      pressureType: "title",
      mustWinIndex: 0.92,
      deadRubber: false,
      rotationIncentive: 0.02
    };
    const providerContext = await buildScrapeProviderContext(
      {
        findLatestTeamSeasonMetric: async () => null,
        findRecentLineupAppearances: async () => []
      } as never,
      {
        sources: [
          {
            provider: "api-football",
            externalMatchId: "123",
            dataState: "fresh",
            lastSyncedAt: new Date("2026-04-10T08:00:00Z"),
            sourcePayload: {
              teamContext: {
                home: {
                  teamSide: "home",
                  teamName: "Arsenal",
                  competitionState,
                  motivation: 1.3
                },
                away: null
              }
            }
          }
        ]
      } as never,
      matchContext,
      new Date(matchContext.kickoffAt)
    );

    expect(providerContext.teamContext.home?.competitionState?.pressureType).toBe("title");
    expect(providerContext.teamContext.home?.motivation).toBe(1.3);
  });

  it("does not trust stale local rest days or sparse lineup history", async () => {
    const { buildScrapeProviderContext } = await import("../src/scrape-provider-context.js");
    const matchContext = buildMatchContext();
    const oldMatchDate = new Date("2026-01-20T15:00:00Z");
    const providerContext = await buildScrapeProviderContext(
      {
        findLatestTeamSeasonMetric: async () => null,
        findRecentLineupAppearances: async ({ teamId }: { teamId?: string | null }) =>
          teamId === "arsenal"
            ? [
                {
                  teamId: "arsenal",
                  teamName: "Arsenal",
                  matchId: "old-1",
                  matchDate: oldMatchDate,
                  playerName: "Old Starter",
                  position: "CM",
                  started: true,
                  minutesPlayed: 90,
                  source: "api-football",
                  metadata: null
                }
              ]
            : []
      } as never,
      {
        sources: [
          {
            provider: "api-football",
            externalMatchId: "123",
            dataState: "fresh",
            lastSyncedAt: new Date("2026-04-10T08:00:00Z"),
            sourcePayload: {
              teamContext: {
                home: {
                  teamSide: "home",
                  teamName: "Arsenal",
                  lastMatchAt: oldMatchDate.toISOString(),
                  restDays: 81,
                  motivation: 1.1
                },
                away: null
              }
            }
          }
        ]
      } as never,
      matchContext,
      new Date(matchContext.kickoffAt)
    );

    expect(providerContext.teamContext.home?.restDays).toBeNull();
    expect(providerContext.teamContext.home?.lastMatchAt).toBeNull();
    expect(providerContext.lineupHistory.home).toEqual([]);
  });

  it("enriches absences with lineup-history starter and replacement context", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { AnalysisPipeline } = await import("../src/pipeline.js");
    const pipeline = new AnalysisPipeline();
    const matchContext = buildMatchContext();
    const intelligence = buildIntelligencePayload();

    Object.defineProperty(pipeline, "matchRepository", {
      value: {
        findRecentLineupAppearances: async ({ teamId }: { teamId?: string | null }) =>
          teamId === "arsenal" ? buildLineupAppearances("arsenal", "Arsenal") : buildLineupAppearances("bournemouth", "Bournemouth"),
        findLatestTeamSeasonMetric: async () => null,
        findRecentMatchesForTeam: async () => []
      }
    });

    await pipeline["enrichIntelligenceWithFreeData"](
      intelligence,
      matchContext,
      new Date(matchContext.kickoffAt)
    );

    const absence = intelligence.home.absences[0];
    expect(absence?.starterProbability).not.toBeNull();
    expect(absence?.replacementQuality).not.toBeNull();
    expect(absence?.note).toContain("Likely replacement");
    expect(intelligence.home.lineupConfidence).toBeGreaterThan(0.75);
    expect(intelligence.home.rotationRisk).toBeLessThan(0.3);
  });

  it("keeps sparse lineup history neutral during worker enrichment", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { AnalysisPipeline } = await import("../src/pipeline.js");
    const pipeline = new AnalysisPipeline();
    const matchContext = buildMatchContext();
    const intelligence = buildIntelligencePayload();
    const originalConfidence = intelligence.home.lineupConfidence;
    const originalRotation = intelligence.home.rotationRisk;

    Object.defineProperty(pipeline, "matchRepository", {
      value: {
        findRecentLineupAppearances: async ({ teamId }: { teamId?: string | null }) =>
          teamId === "arsenal"
            ? [
                lineupRow("arsenal", "Arsenal", "2026-01-20T15:00:00Z", "Old Starter", "CM", true, 90)
              ]
            : [],
        findLatestTeamSeasonMetric: async () => null,
        findRecentMatchesForTeam: async () => []
      }
    });

    await pipeline["enrichIntelligenceWithFreeData"](
      intelligence,
      matchContext,
      new Date(matchContext.kickoffAt)
    );

    expect(intelligence.home.lineupConfidence).toBe(originalConfidence);
    expect(intelligence.home.rotationRisk).toBe(originalRotation);
    expect(intelligence.formNotes).not.toContain(
      "Local lineup-history cache adjusted starter certainty and replacement quality."
    );
  });

  it("persists conservative scraper xG and venue context only when source evidence is present", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { AnalysisPipeline } = await import("../src/pipeline.js");
    const pipeline = new AnalysisPipeline();
    const matchContext = buildMatchContext();
    const intelligence = buildIntelligencePayload();
    intelligence.home.xgFor = 1.91;
    intelligence.home.xgAgainst = 0.84;
    intelligence.home.xgSource = "provider";
    intelligence.away.xgFor = 1.72;
    intelligence.away.xgAgainst = 1.08;
    intelligence.away.xgSource = "provider";
    intelligence.venueContext = {
      summary: null,
      venueLatitude: 51.5549,
      venueLongitude: -0.1084,
      venueAltitudeM: 42.25,
      venueGeoSource: "overpass",
      venueAltitudeSource: "open-topo-data",
      venueSourceUrls: [
        "https://overpass-api.de/api/interpreter?data=query",
        "https://api.opentopodata.org/v1/aster30m?locations=51.554900%2C-0.108400"
      ]
    };
    intelligence.sourceEvidence = [
      {
        signal: "xg",
        provider: "understat",
        sourceUrl: "https://understat.com/getLeagueData/EPL/2026",
        teamSide: "home",
        note: "Arsenal current-season xG/xGA gap-fill."
      },
      {
        signal: "xg",
        provider: "understat",
        sourceUrl: "https://understat.com/getLeagueData/EPL/2026",
        teamSide: "away",
        note: "Bournemouth current-season xG/xGA gap-fill."
      },
      {
        signal: "venue",
        provider: "open-topo-data",
        sourceUrl: "https://api.opentopodata.org/v1/aster30m?locations=51.554900%2C-0.108400",
        note: "Venue altitude gap-fill."
      }
    ];
    const persistedMetrics: unknown[] = [];
    const persistedWeather: unknown[] = [];

    Object.defineProperty(pipeline, "matchRepository", {
      value: {
        upsertTeamSeasonMetric: async (input: unknown) => {
          persistedMetrics.push(input);
        },
        mergeMatchWeatherDetails: async (_matchId: string, details: unknown) => {
          persistedWeather.push(details);
        }
      }
    });

    await pipeline["persistConsumedScraperGapFill"]("demo-match", matchContext, intelligence);

    expect(matchContext.weather?.venueAltitudeM).toBe(42.25);
    expect(persistedWeather[0]).toMatchObject({
      venueAltitudeM: 42.25,
      venueAltitudeSource: "open-topo-data"
    });
    expect(persistedMetrics).toHaveLength(2);
    expect(persistedMetrics[0]).toMatchObject({
      source: "understat",
      xgFor: 1.91,
      xgAgainst: 0.84
    });
  });

  it("builds a shrunken referee profile from local foul, card, and penalty history", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { AnalysisPipeline } = await import("../src/pipeline.js");
    const pipeline = new AnalysisPipeline();
    const matchContext = buildMatchContext();

    Object.defineProperty(pipeline, "matchRepository", {
      value: {
        findLatestRefereeSeasonProfile: async () => null,
        upsertRefereeSeasonProfile: async () => null,
        findRefereeProfile: async () =>
          Array.from({ length: 6 }, (_, index) => ({
            id: `ref-${index}`,
            date: new Date(`2026-03-${20 - index}T15:00:00Z`),
            stats: {
              homeFouls: 13 + index,
              awayFouls: 11,
              homeCards: 3,
              awayCards: 2,
              homeYellowCards: null,
              awayYellowCards: null,
              homeRedCards: null,
              awayRedCards: null,
              extraStats:
                index < 3
                  ? {
                      apiFootballEvents: {
                        homePenalties: 1,
                        awayPenalties: 0
                      }
                    }
                  : null
            }
          }))
      }
    });

    const profile = await pipeline["buildRefereeProfile"](
      matchContext,
      new Date(matchContext.kickoffAt)
    );

    expect(profile).toMatchObject({
      referee: "Ref A",
      sampleSize: 6,
      foulsPerMatch: 26.5,
      cardsPerMatch: 5,
      penaltiesPerMatch: 0.5,
      homePenaltyShare: 1,
      homeCardDifferential: 1,
      source: "local-match-stats"
    });
    expect(profile?.shrinkageWeight).toBeGreaterThan(0);
  });

  it("keeps odds fresh when manual market odds are supplied", async () => {
    const { applyManualMarketOdds } = await import("../src/pipeline.js");
    const odds = {
      snapshots: [],
      warnings: ["The Odds API quota appears to be exhausted; manual odds entry is required."],
      dataState: "partial" as const
    };

    applyManualMarketOdds(odds, {
      oneXTwo: { home: 1.91, draw: 3.45, away: 4.2 },
      totals25: { over: 1.88, under: 1.96 },
      btts: { yes: 1.72, no: 2.05 }
    });

    expect(odds.dataState).toBe("fresh");
    expect(odds.snapshots).toHaveLength(7);
    const oneXTwo = odds.snapshots.filter((snapshot) => snapshot.market === "1x2");
    const oneXTwoFairTotal = oneXTwo.reduce(
      (sum, snapshot) => sum + (snapshot.fairProbability ?? 0),
      0
    );
    const proportionalHome =
      1 / 1.91 / (1 / 1.91 + 1 / 3.45 + 1 / 4.2);
    expect(oneXTwoFairTotal).toBeCloseTo(1, 3);
    expect(oneXTwo.find((snapshot) => snapshot.selection === "home")?.fairProbability).not.toBeCloseTo(
      proportionalHome,
      4
    );
    expect(odds.warnings).toContain(
      "Manual 1X2, totals, and BTTS odds were supplied for this analysis rerun."
    );
  });

  it("keeps odds partial when manual market odds are supplied alongside other warnings", async () => {
    const { applyManualMarketOdds } = await import("../src/pipeline.js");
    const odds = {
      snapshots: [],
      warnings: ["One bookmaker adapter timed out."],
      dataState: "partial" as const
    };

    applyManualMarketOdds(odds, {
      oneXTwo: { home: 1.91, draw: 3.45, away: 4.2 },
      totals25: { over: 1.88, under: 1.96 },
      btts: { yes: 1.72, no: 2.05 }
    });

    expect(odds.dataState).toBe("partial");
    expect(odds.warnings).toContain("One bookmaker adapter timed out.");
  });

  it("attaches market-specific CLV maturity metadata to bettable odds snapshots", async () => {
    const { applyClvReportMetadataToOddsSnapshots } = await import("../src/pipeline.js");
    const snapshots = [
      {
        source: "the-odds-api:pinnacle",
        bookmaker: "Pinnacle",
        market: "totals",
        selection: "over",
        phase: "preclose",
        lineValue: 2.5,
        oddsValue: 2.1,
        impliedProbability: 0.4762,
        fairProbability: 0.48,
        metadata: { providerRequestCost: 1 }
      },
      {
        source: "the-odds-api:pinnacle",
        bookmaker: "Pinnacle",
        market: "1x2",
        selection: "home",
        phase: "preclose",
        lineValue: null,
        oddsValue: 1.9,
        impliedProbability: 0.5263,
        fairProbability: 0.52
      }
    ];

    const enriched = applyClvReportMetadataToOddsSnapshots(snapshots, {
      generatedAt: "2026-05-17T12:00:00.000Z",
      sampleSize: 140,
      global: {
        sampleSize: 140,
        clvMean: 0.011,
        clvHitRate: 0.57,
        averageEntryOdds: 2.02,
        averageClosingOdds: 2,
        averageEntryEdge: 0.04,
        averageClosingEdge: 0.03,
        edgeRetentionRate: 0.72,
        roi: 0.02,
        winRate: 0.53
      },
      markets: [
        {
          market: "1x2",
          sampleSize: 44,
          clvMean: 0.004,
          clvHitRate: 0.52,
          averageEntryOdds: 2.1,
          averageClosingOdds: 2.09,
          averageEntryEdge: 0.03,
          averageClosingEdge: 0.02,
          edgeRetentionRate: 0.61,
          roi: 0.01,
          winRate: 0.5
        },
        {
          market: "goals_total",
          sampleSize: 31,
          clvMean: 0.019,
          clvHitRate: 0.65,
          averageEntryOdds: 1.94,
          averageClosingOdds: 1.9,
          averageEntryEdge: 0.05,
          averageClosingEdge: 0.035,
          edgeRetentionRate: 0.75,
          roi: 0.05,
          winRate: 0.56
        },
        {
          market: "btts",
          sampleSize: 65,
          clvMean: 0.01,
          clvHitRate: 0.55,
          averageEntryOdds: 1.96,
          averageClosingOdds: 1.94,
          averageEntryEdge: 0.04,
          averageClosingEdge: 0.03,
          edgeRetentionRate: 0.7,
          roi: 0.01,
          winRate: 0.52
        }
      ]
    });

    expect(enriched[0]?.metadata).toMatchObject({
      providerRequestCost: 1,
      clvSampleSize: 31,
      globalClvSampleSize: 140,
      clvHitRate: 0.65,
      clvReportGeneratedAt: "2026-05-17T12:00:00.000Z"
    });
    expect(enriched[1]?.metadata).toMatchObject({
      clvSampleSize: 44,
      globalClvSampleSize: 140,
      clvMean: 0.004
    });
  });

  it("attaches fair probabilities to opposite-signed spread selections", async () => {
    const { attachFairProbabilities } = await import("../src/pipeline.js");

    const enriched = attachFairProbabilities([
      {
        source: "the-odds-api:pinnacle",
        bookmaker: "pinnacle",
        market: "spreads",
        selection: "home",
        phase: "closing",
        lineValue: -0.5,
        oddsValue: 2.05,
        impliedProbability: 1 / 2.05,
        capturedAt: "2026-05-17T08:55:00.000Z"
      },
      {
        source: "the-odds-api:pinnacle",
        bookmaker: "pinnacle",
        market: "spreads",
        selection: "away",
        phase: "closing",
        lineValue: 0.5,
        oddsValue: 1.82,
        impliedProbability: 1 / 1.82,
        capturedAt: "2026-05-17T08:55:00.000Z"
      }
    ]);

    expect(enriched[0]?.fairProbability).toBeGreaterThan(0);
    expect(enriched[1]?.fairProbability).toBeGreaterThan(0);
    expect((enriched[0]?.fairProbability ?? 0) + (enriched[1]?.fairProbability ?? 0)).toBeCloseTo(1, 3);
  });

  it("uses capture time to demote post-kickoff odds even with a pre-match phase label", async () => {
    const { demoteInPlayOddsSnapshots } = await import("../src/pipeline.js");
    const kickoff = new Date("2026-05-17T14:00:00.000Z");
    const warnings: string[] = [];

    const result = demoteInPlayOddsSnapshots(
      [
        {
          source: "the-odds-api:pinnacle",
          market: "1x2",
          selection: "home",
          phase: "live",
          oddsValue: 1.5,
          impliedProbability: 1 / 1.5,
          capturedAt: "2026-05-17T14:20:00.000Z"
        },
        {
          source: "the-odds-api:pinnacle",
          market: "1x2",
          selection: "draw",
          phase: "live",
          oddsValue: 4.2,
          impliedProbability: 1 / 4.2,
          capturedAt: "2026-05-17T12:00:00.000Z"
        },
        {
          source: "historical:bet365",
          market: "1x2",
          selection: "away",
          phase: "closing",
          oddsValue: 6.0,
          impliedProbability: 1 / 6.0,
          capturedAt: "2026-06-01T00:00:00.000Z"
        }
      ],
      kickoff,
      warnings
    );

    expect(result[0]?.phase).toBe("in_play");
    expect(result[1]?.phase).toBe("live");
    expect(result[2]?.phase).toBe("in_play");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("2 odds snapshot(s)");
    expect(warnings[0]).toContain("demoted to in-play");
  });

  it("marks intelligence fresh when manual intelligence is supplied", async () => {
    const { applyManualIntelligence } = await import("../src/pipeline.js");
    const intelligence = buildIntelligencePayload();
    intelligence.dataState = "partial";
    intelligence.warnings = ["No reliable, date-stamped injury/suspension or confirmed lineup news found"];

    const manualIntelligence: ManualIntelligenceInput = {
      injuries: ["Arsenal: Bukayo Saka passed fit after final training check."],
      lineups: ["Arsenal: expected unchanged front line."],
      formNotes: ["Manual analyst review confirmed current team context."],
      home: {
        restDays: 7,
        tacticalNotes: ["Manual note: home side expected to press high from kickoff."],
        absences: [
          {
            playerName: "Riccardo Calafiori",
            position: "CB",
            status: "out",
            impactScore: 0.41,
            keyPlayerTier: "rotation",
            note: "Manual injury update."
          }
        ]
      }
    };

    applyManualIntelligence(intelligence, manualIntelligence);

    expect(intelligence.dataState).toBe("fresh");
    expect(intelligence.provider).toBe("manual-user");
    expect(intelligence.warnings).toEqual([]);
    expect(intelligence.injuries).toEqual([
      "Arsenal: Bukayo Saka passed fit after final training check."
    ]);
    expect(intelligence.lineups).toContain("Arsenal: expected unchanged front line.");
    expect(intelligence.formNotes).toContain("Manual analyst review confirmed current team context.");
    expect(intelligence.home.restDays).toBe(7);
    expect(intelligence.home.tacticalNotes).toContain(
      "Manual note: home side expected to press high from kickoff."
    );
    expect(intelligence.home.absences).toHaveLength(1);
    expect(intelligence.home.absences[0]?.playerName).toBe("Riccardo Calafiori");
    expect(intelligence.home.absences[0]?.status).toBe("out");
  });

  it("merges manual intelligence with existing team context when fields are omitted", async () => {
    const { applyManualIntelligence } = await import("../src/pipeline.js");
    const intelligence = buildIntelligencePayload();
    intelligence.dataState = "partial";
    intelligence.warnings = ["current-season per-match xg/xga values could not be retrieved from trusted sources in this session"];

    const existingAwayRotationRisk = intelligence.away.rotationRisk;
    const existingAwayLineupConfidence = intelligence.away.lineupConfidence;
    const existingAwayRestDays = intelligence.away.restDays;

    const manualIntelligence: ManualIntelligenceInput = {
      away: {
        xgFor: 1.22,
        xgAgainst: 1.48
      }
    };

    applyManualIntelligence(intelligence, manualIntelligence);

    expect(intelligence.dataState).toBe("fresh");
    expect(intelligence.provider).toBe("manual-user");
    expect(intelligence.warnings).toEqual([]);
    expect(intelligence.away.xgFor).toBe(1.22);
    expect(intelligence.away.xgAgainst).toBe(1.48);
    expect(intelligence.away.xgDiff).toBeCloseTo(-0.26, 4);
    expect(intelligence.away.xgSource).toBe("manual-user");
    expect(intelligence.away.rotationRisk).toBe(existingAwayRotationRisk);
    expect(intelligence.away.lineupConfidence).toBe(existingAwayLineupConfidence);
    expect(intelligence.away.restDays).toBe(existingAwayRestDays);
    expect(intelligence.injuries).toEqual(["Arsenal: Oleksandr Zinchenko doubtful"]);
  });

  it("accepts external prediction advice only for the fresh matching fixture", async () => {
    process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
    process.env.REDIS_URL ??= "redis://localhost:6379";
    process.env.JWT_SECRET ??= "test-secret";
    process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret";

    const { resolveExternalPredictionContext } = await import("../src/pipeline.js");
    const prediction = {
      provider: "api-football",
      fixtureId: "123",
      percent: { home: "55%", draw: "25%", away: "20%" }
    };

    expect(
      resolveExternalPredictionContext({
        sources: [
          {
            externalMatchId: "123",
            dataState: "fresh",
            externalPrediction: prediction
          }
        ]
      })?.probabilities
    ).toEqual({ home: 0.55, draw: 0.25, away: 0.2 });

    expect(
      resolveExternalPredictionContext({
        sources: [
          {
            externalMatchId: "different-fixture",
            dataState: "fresh",
            externalPrediction: prediction
          }
        ]
      })
    ).toBeNull();

    expect(
      resolveExternalPredictionContext({
        sources: [
          {
            externalMatchId: "123",
            dataState: "stale",
            externalPrediction: prediction
          }
        ]
      })
    ).toBeNull();
  });
});

function buildIntelligencePayload(): IntelligencePayload {
  return {
    injuries: ["Arsenal: Oleksandr Zinchenko doubtful"],
    suspensions: [],
    lineups: ["Arsenal: lineup confidence 81%, rotation risk 18%."],
    formNotes: [],
    home: {
      teamId: "arsenal",
      teamName: "Arsenal",
      absences: [
        {
          playerName: "Oleksandr Zinchenko",
          position: "FB",
          status: "doubtful",
          impactScore: 0.35,
          sourceImpactScore: 0.35,
          playerImportanceScore: 0.46,
          keyPlayerTier: "rotation",
          seasonAppearances: null,
          seasonMinutesPlayed: null,
          marketValueEur: null,
          minutesShare: null,
          attackImpact: null,
          defenseImpact: null,
          replacementQuality: null,
          starterProbability: null,
          note: "Fitness managed."
        }
      ],
      rotationRisk: 0.18,
      restDays: 6,
      motivation: 1.1,
      lineupConfidence: 0.81,
      tacticalNotes: [],
      teamProfile: {
        attackRating: 0.82,
        defenseRating: 0.79,
        tempoRating: 0.73,
        aggressionRating: 0.48,
        setPieceRating: 0.69
      },
      availabilityPenalty: -0.12,
      attackAvailabilityPenalty: -0.06,
      defenseAvailabilityPenalty: -0.05,
      squadStability: 0.9,
      xgFor: null,
      xgAgainst: null,
      xgDiff: null,
      xgSource: null
    },
    away: {
      teamId: "bournemouth",
      teamName: "Bournemouth",
      absences: [],
      rotationRisk: 0.24,
      restDays: 5,
      motivation: 0.4,
      lineupConfidence: 0.74,
      tacticalNotes: [],
      teamProfile: {
        attackRating: 0.58,
        defenseRating: 0.52,
        tempoRating: 0.61,
        aggressionRating: 0.46,
        setPieceRating: 0.49
      },
      availabilityPenalty: 0,
      attackAvailabilityPenalty: 0,
      defenseAvailabilityPenalty: 0,
      squadStability: 1,
      xgFor: null,
      xgAgainst: null,
      xgDiff: null,
      xgSource: null
    },
    provider: "scraper-service",
    dataState: "fresh",
    collectedAt: "2026-04-11T10:00:00Z",
    warnings: []
  };
}

function buildLineupAppearances(teamId: string, teamName: string) {
  const dates = [
    "2026-04-06T15:00:00Z",
    "2026-04-02T15:00:00Z",
    "2026-03-29T15:00:00Z",
    "2026-03-25T15:00:00Z",
    "2026-03-20T15:00:00Z"
  ];

  if (teamId === "arsenal") {
    return dates.flatMap((date, index) => [
      lineupRow(teamId, teamName, date, "Oleksandr Zinchenko", "FB", index % 2 === 0, index % 2 === 0 ? 74 : 18),
      lineupRow(teamId, teamName, date, "Riccardo Calafiori", "FB", true, 82),
      lineupRow(teamId, teamName, date, "Jurrien Timber", "FB", index % 2 === 1, index % 2 === 1 ? 84 : 21),
      lineupRow(teamId, teamName, date, "William Saliba", "CB", true, 90),
      lineupRow(teamId, teamName, date, "Declan Rice", "DM", true, 88),
      lineupRow(teamId, teamName, date, "Bukayo Saka", "Winger", true, 85)
    ]);
  }

  return dates.flatMap((date) => [
    lineupRow(teamId, teamName, date, "Illia Zabarnyi", "CB", true, 90),
    lineupRow(teamId, teamName, date, "Milos Kerkez", "FB", true, 88),
    lineupRow(teamId, teamName, date, "Tyler Adams", "DM", true, 80),
    lineupRow(teamId, teamName, date, "Justin Kluivert", "AM", true, 84),
    lineupRow(teamId, teamName, date, "Antoine Semenyo", "Winger", true, 86)
  ]);
}

function lineupRow(
  teamId: string,
  teamName: string,
  matchDate: string,
  playerName: string,
  position: string,
  started: boolean,
  minutesPlayed: number
) {
  return {
    teamId,
    teamName,
    matchId: `${teamId}:${matchDate}:${playerName}`,
    matchDate: new Date(matchDate),
    playerName,
    position,
    started,
    minutesPlayed
  };
}

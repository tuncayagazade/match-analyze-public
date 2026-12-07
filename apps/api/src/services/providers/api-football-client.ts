import { providerKeys, loadEnv } from "@match-analyze/config";
import type { H2HContext } from "@match-analyze/contracts";
import type { MatchSearchQuery } from "@match-analyze/contracts";
import type {
  NormalizedFixture,
  NormalizedExternalPrediction,
  NormalizedLineupAppearance,
  NormalizedMatchStats,
  NormalizedTeamStatisticsProfile,
  NormalizedTeamForm,
  NormalizedTeamStanding,
  NormalizedTopPlayerSignal,
  JsonObject,
  SourceHealthWarnings
} from "./provider-types.js";

const env = loadEnv();

type ApiFootballEnvelope<T> = {
  response?: T;
  errors?: Record<string, string> | [];
  paging?: {
    current?: number;
    total?: number;
  };
};

type ApiFootballFixture = {
  fixture?: {
    id?: number;
    date?: string;
    timezone?: string;
    venue?: {
      name?: string | null;
      city?: string | null;
      capacity?: number | string | null;
      surface?: string | null;
      address?: string | null;
    };
    status?: {
      short?: string | null;
      long?: string | null;
      elapsed?: number | null;
    };
    referee?: string | null;
  };
  league?: {
    id?: number;
    name?: string;
    country?: string | null;
    season?: number | null;
  };
  teams?: {
    home?: {
      id?: number;
      name?: string;
    };
    away?: {
      id?: number;
      name?: string;
    };
  };
  goals?: {
    home?: number | null;
    away?: number | null;
  };
};

type ApiFootballVenue = {
  id?: number | null;
  name?: string | null;
  address?: string | null;
  city?: string | null;
  country?: string | null;
  capacity?: number | string | null;
  surface?: string | null;
};

export type ApiFootballVenueDetails = {
  venueName?: string;
  venueCity?: string;
  venueCountry?: string;
  venueAddress?: string;
  venueCapacity?: number | string;
  venueSurface?: string;
};

type ApiFootballFixtureStatisticsItem = {
  type?: string | null;
  value?: number | string | null;
};

type ApiFootballFixtureStatisticsTeam = {
  team?: {
    id?: number | null;
    name?: string | null;
  };
  statistics?: ApiFootballFixtureStatisticsItem[];
};

type ApiFootballFixtureEvent = {
  time?: {
    elapsed?: number | null;
    extra?: number | null;
  };
  team?: {
    id?: number | null;
    name?: string | null;
  };
  player?: {
    id?: number | null;
    name?: string | null;
  };
  type?: string | null;
  detail?: string | null;
  comments?: string | null;
};

type ApiFootballLeagueCoverage = {
  fixtures?: {
    events?: boolean | null;
    lineups?: boolean | null;
    statistics_fixtures?: boolean | null;
    statistics_players?: boolean | null;
  };
  players?: boolean | null;
  predictions?: boolean | null;
  odds?: boolean | null;
  injuries?: boolean | null;
};

type ApiFootballLeague = {
  league?: {
    id?: number | null;
    name?: string | null;
    country?: string | null;
  };
  seasons?: Array<{
    year?: number | null;
    coverage?: ApiFootballLeagueCoverage | null;
  }>;
};

type ApiFootballStandingsRow = {
  rank?: number | null;
  points?: number | null;
  goalsDiff?: number | null;
  all?: {
    played?: number | null;
  } | null;
  team?: {
    id?: number | null;
    name?: string | null;
  } | null;
};

type ApiFootballStandingGroup = {
  league?: {
    standings?: ApiFootballStandingsRow[][];
  } | null;
};

type ApiFootballLineupPlayer = {
  player?: {
    id?: number | null;
    name?: string | null;
    pos?: string | null;
  };
};

type ApiFootballFixtureLineup = {
  team?: {
    id?: number | null;
    name?: string | null;
  };
  formation?: string | null;
  startXI?: ApiFootballLineupPlayer[];
  substitutes?: ApiFootballLineupPlayer[];
};

type ApiFootballFixturePlayerStatistics = {
  games?: {
    minutes?: number | null;
    number?: number | null;
    position?: string | null;
    rating?: string | number | null;
    captain?: boolean | null;
    substitute?: boolean | null;
  } | null;
  fouls?: {
    drawn?: number | null;
    committed?: number | null;
  } | null;
  cards?: {
    yellow?: number | null;
    red?: number | null;
  } | null;
  penalty?: {
    won?: number | null;
    commited?: number | null;
    scored?: number | null;
    missed?: number | null;
    saved?: number | null;
  } | null;
  goals?: {
    total?: number | null;
    conceded?: number | null;
    assists?: number | null;
    saves?: number | null;
  } | null;
};

type ApiFootballFixturePlayerRow = {
  player?: {
    id?: number | null;
    name?: string | null;
  } | null;
  statistics?: ApiFootballFixturePlayerStatistics[];
};

type ApiFootballFixturePlayersTeam = {
  team?: {
    id?: number | null;
    name?: string | null;
  } | null;
  players?: ApiFootballFixturePlayerRow[];
};

type ApiFootballTeamStatistics = {
  fixtures?: {
    played?: { total?: number | null } | null;
    wins?: { total?: number | null } | null;
    draws?: { total?: number | null } | null;
    loses?: { total?: number | null } | null;
  } | null;
  goals?: {
    for?: {
      total?: { total?: number | null } | null;
      average?: { total?: string | number | null } | null;
    } | null;
    against?: {
      total?: { total?: number | null } | null;
      average?: { total?: string | number | null } | null;
    } | null;
  } | null;
  clean_sheet?: { total?: number | null } | null;
  failed_to_score?: { total?: number | null } | null;
  lineups?: Array<{ formation?: string | null; played?: number | null }> | null;
  cards?: Record<string, unknown> | null;
  penalty?: {
    scored?: { total?: number | null } | null;
    missed?: { total?: number | null } | null;
  } | null;
};

type ApiFootballPlayerRankingRow = {
  player?: {
    name?: string | null;
  } | null;
  statistics?: Array<{
    team?: {
      name?: string | null;
    } | null;
    games?: {
      position?: string | null;
      rating?: string | number | null;
      minutes?: number | null;
    } | null;
    goals?: {
      total?: number | null;
      assists?: number | null;
    } | null;
    cards?: {
      yellow?: number | null;
      red?: number | null;
    } | null;
  }>;
};

type ApiFootballPredictionRow = {
  predictions?: {
    winner?: {
      name?: string | null;
      comment?: string | null;
    } | null;
    percent?: {
      home?: string | null;
      draw?: string | null;
      away?: string | null;
    } | null;
    advice?: string | null;
    goals?: unknown;
  } | null;
  comparison?: unknown;
};

type ApiFootballPredictionPercent = NonNullable<
  NonNullable<ApiFootballPredictionRow["predictions"]>["percent"]
>;

type ApiFootballLeagueSelection = {
  leagueId: string;
  canonicalName: string;
  terms: string[];
};

const apiFootballLeagueSelections: ApiFootballLeagueSelection[] = [
  {
    leagueId: "203",
    canonicalName: "Turkish League",
    terms: ["203", "super lig", "superlig", "turkish", "turkey", "turkiye", "turkish league"]
  },
  {
    leagueId: "94",
    canonicalName: "Primeira Liga",
    terms: ["94", "primeira liga", "liga portugal", "portugal", "portuguese", "portuguese league"]
  },
  {
    leagueId: "88",
    canonicalName: "Eredivisie",
    terms: ["88", "eredivisie", "netherlands", "dutch", "holland", "netherlands league"]
  },
  {
    leagueId: "3",
    canonicalName: "UEFA Europa League",
    terms: ["uel", "europa league", "uefa europa league"]
  },
  {
    leagueId: "1",
    canonicalName: "FIFA World Cup",
    terms: ["1", "wc", "world cup", "fifa world cup", "fifa", "international stage"]
  }
];

const apiFootballDefaultUpcomingDays = 2;
const apiFootballMaxWindowFixtures = 20;
const apiFootballRoundWindowDays = 3;
const apiFootballRequestTimeoutMs = 8000;
const apiFootballMaxAttempts = 3;
const apiFootballBaseBackoffMs = env.NODE_ENV === "test" ? 0 : 200;
export const API_FOOTBALL_FREE_PLAN_NEXT_ERROR_MESSAGE =
  "Free plans do not have access to the Next parameter.";
export const API_FOOTBALL_FREE_PLAN_SEASON_ERROR_MESSAGE =
  "Free plans do not have access to this season, try from 2022 to 2024.";

export type ApiFootballSearchDiagnostics = {
  leagueLabel: string;
  blockedDate: string | null;
  blockedDateMessage: string | null;
  blockedWindowStart: string | null;
  blockedWindowEnd: string | null;
  exactMessages: string[];
};

export type ApiFootballSearchResult = {
  fixtures: NormalizedFixture[];
  diagnostics: ApiFootballSearchDiagnostics | null;
};

export type ApiFootballProviderCoverage = {
  events?: boolean;
  lineups?: boolean;
  statistics?: boolean;
  players?: boolean;
  predictions?: boolean;
  odds?: boolean;
  injuries?: boolean;
};

export type ApiFootballEndpointResult<T> = {
  data: T;
  warnings: SourceHealthWarnings[];
};

export class ApiFootballClient {
  private readonly unsupportedMappingSeasons = new Set<number>();

  async searchFixtures(query: MatchSearchQuery) {
    if (!env.API_FOOTBALL_KEY) {
      return {
        fixtures: [],
        diagnostics: null
      } satisfies ApiFootballSearchResult;
    }

    const leagueSelection = resolveLeagueSelection(query.league);
    if (leagueSelection) {
      const result = await this.searchFixturesFromDateFeed(query, leagueSelection);
      const diagnostics = createMappedLeagueDiagnostics(leagueSelection, result);

      return {
        fixtures: filterFixtures(result.fixtures, query, leagueSelection),
        diagnostics
      } satisfies ApiFootballSearchResult;
    }

    const params = new URLSearchParams();
    if (query.date) {
      params.set("date", query.date);
    } else {
      params.set("next", "20");
    }

    if (query.league && /^\d+$/.test(query.league)) {
      params.set("league", query.league);
      params.set("season", String(resolveSeason(query.date)));
    }

    const fixtures = await this.request<ApiFootballFixture[]>(`/fixtures?${params.toString()}`);
    return {
      fixtures: filterFixtures(fixtures, query, leagueSelection).slice(0, apiFootballMaxWindowFixtures),
      diagnostics: null
    } satisfies ApiFootballSearchResult;
  }

  async getFixtureById(externalMatchId: string) {
    if (!env.API_FOOTBALL_KEY) {
      return null;
    }

    const healthWarnings: SourceHealthWarnings[] = [];
    const fixtures = await this.request<ApiFootballFixture[]>(`/fixtures?id=${encodeURIComponent(externalMatchId)}`);

    const [statistics, events] = await Promise.all([
      this.getFixtureStats(externalMatchId).catch((err) => {
        healthWarnings.push(toSourceHealthWarning("statistics", err));
        return null;
      }),
      this.getFixtureEvents(externalMatchId).catch((err) => {
        healthWarnings.push(toSourceHealthWarning("events", err));
        return [];
      })
    ]);

    return fixtures
      .map((fixture) => normalizeFixture(fixture, mergeMatchStats(statistics, toApiFootballEventStats(events, fixture)), healthWarnings))
      .find((fixture): fixture is NormalizedFixture => fixture !== null) ?? null;
  }

  async getRecentFixturesWithStats(
    teamId: string,
    teamName: string,
    season?: number | null,
    limit = 5
  ) {
    if (!env.API_FOOTBALL_KEY) {
      return [] as NormalizedFixture[];
    }

    const params = new URLSearchParams();
    params.set("team", teamId);
    params.set("last", String(limit));
    if (season) {
      params.set("season", String(season));
    }

    const fixtures = await this.request<ApiFootballFixture[]>(`/fixtures?${params.toString()}`);
    const normalized: NormalizedFixture[] = [];

    for (const fixture of fixtures) {
      const status = fixture.fixture?.status?.short ?? "";
      if (!["FT", "AET", "PEN"].includes(status)) {
        continue;
      }

      const fixtureId = fixture.fixture?.id;
      if (!fixtureId) {
        continue;
      }

      const healthWarnings: SourceHealthWarnings[] = [];
      let statisticsFailed = false;
      const [statistics, events] = await Promise.all([
        this.getFixtureStats(String(fixtureId)).catch((err) => {
          statisticsFailed = true;
          healthWarnings.push(toSourceHealthWarning("statistics", err));
          return null;
        }),
        this.getFixtureEvents(String(fixtureId)).catch((err) => {
          healthWarnings.push(toSourceHealthWarning("events", err));
          return [];
        })
      ]);
      if (statistics === null && !statisticsFailed) {
        healthWarnings.push({
          endpoint: "statistics",
          provider: providerKeys.apiFootball,
          message: "API-Football returned no fixture statistics rows for a recent finished fixture.",
          degradedAt: new Date().toISOString()
        });
      }
      if (events.length === 0 && fixture.fixture?.status?.short === "FT") {
        healthWarnings.push({
          endpoint: "events",
          provider: providerKeys.apiFootball,
          message: "No fixture events returned",
          degradedAt: new Date().toISOString()
        });
      }
      const mapped = normalizeFixture(fixture, mergeMatchStats(statistics, toApiFootballEventStats(events, fixture)), healthWarnings);
      if (mapped) {
        normalized.push(mapped);
      }
    }

    return normalized.filter((fixture) =>
      fixture.homeTeamId === teamId ||
      fixture.awayTeamId === teamId ||
      fixture.homeTeam.toLowerCase() === teamName.toLowerCase() ||
      fixture.awayTeam.toLowerCase() === teamName.toLowerCase()
    );
  }

  async getCompetitionCoverage(leagueId: string, season?: number | null) {
    if (!env.API_FOOTBALL_KEY || !leagueId) {
      return null as ApiFootballProviderCoverage | null;
    }

    const params = new URLSearchParams();
    params.set("id", leagueId);
    if (season) {
      params.set("season", String(season));
    }

    const leagues = await this.request<ApiFootballLeague[]>(`/leagues?${params.toString()}`);
    const league = leagues.find((item) => String(item.league?.id ?? "") === String(leagueId));
    const coverage = league?.seasons?.find((item) =>
      season == null ? true : item.year === season
    )?.coverage;

    if (!coverage) {
      return null;
    }

    const normalizedCoverage: ApiFootballProviderCoverage = {};

    if (coverage.fixtures?.events != null) {
      normalizedCoverage.events = coverage.fixtures.events;
    }
    if (coverage.fixtures?.lineups != null) {
      normalizedCoverage.lineups = coverage.fixtures.lineups;
    }
    if (coverage.fixtures?.statistics_fixtures != null) {
      normalizedCoverage.statistics = coverage.fixtures.statistics_fixtures;
    }

    const playersCoverage = coverage.players ?? coverage.fixtures?.statistics_players;
    if (playersCoverage != null) {
      normalizedCoverage.players = playersCoverage;
    }
    if (coverage.predictions != null) {
      normalizedCoverage.predictions = coverage.predictions;
    }
    if (coverage.odds != null) {
      normalizedCoverage.odds = coverage.odds;
    }
    if (coverage.injuries != null) {
      normalizedCoverage.injuries = coverage.injuries;
    }

    return Object.keys(normalizedCoverage).length > 0 ? normalizedCoverage : null;
  }

  async findMappedFixture(reference: NormalizedFixture) {
    if (!env.API_FOOTBALL_KEY) {
      return null as NormalizedFixture | null;
    }
    if (reference.season && this.unsupportedMappingSeasons.has(reference.season)) {
      return null as NormalizedFixture | null;
    }

    const date = reference.date.toISOString().slice(0, 10);
    const params = new URLSearchParams();
    params.set("date", date);
    const mappedLeagueId = resolveMappedLeagueId(reference);
    if (mappedLeagueId) {
      params.set("league", mappedLeagueId);
    }
    if (reference.season) {
      params.set("season", String(reference.season));
    }

    let fixtures: ApiFootballFixture[];
    try {
      fixtures = await this.request<ApiFootballFixture[]>(`/fixtures?${params.toString()}`);
    } catch (error) {
      if (reference.season && isFreePlanSeasonRestriction(error)) {
        this.unsupportedMappingSeasons.add(reference.season);
      }
      throw error;
    }
    return (
      fixtures
        .map((fixture) => normalizeFixture(fixture))
        .filter((fixture): fixture is NormalizedFixture => fixture !== null)
        .find((fixture) => fixtureMatchesReference(fixture, reference)) ?? null
    );
  }

  async getRecentLineupHistory(
    teamId: string,
    teamName: string,
    season?: number | null,
    limit = 5
  ) {
    const result = await this.getRecentLineupHistoryWithHealth(teamId, teamName, season, limit);
    return result.data;
  }

  async getRecentLineupHistoryWithHealth(
    teamId: string,
    teamName: string,
    season?: number | null,
    limit = 5
  ): Promise<ApiFootballEndpointResult<NormalizedLineupAppearance[]>> {
    if (!env.API_FOOTBALL_KEY) {
      return { data: [], warnings: [] };
    }

    const params = new URLSearchParams();
    params.set("team", teamId);
    params.set("last", String(limit));
    if (season) {
      params.set("season", String(season));
    }

    const fixtures = await this.request<ApiFootballFixture[]>(`/fixtures?${params.toString()}`);
    const appearances: NormalizedLineupAppearance[] = [];
    const warnings: SourceHealthWarnings[] = [];

    for (const fixture of fixtures) {
      const status = fixture.fixture?.status?.short ?? "";
      if (!["FT", "AET", "PEN"].includes(status)) {
        continue;
      }

      const fixtureId = fixture.fixture?.id;
      if (!fixtureId || !fixture.fixture?.date) {
        continue;
      }

      const lineups = await this.request<ApiFootballFixtureLineup[]>(
        `/fixtures/lineups?fixture=${encodeURIComponent(String(fixtureId))}`
      ).catch((err) => {
        warnings.push(toSourceHealthWarning("lineups", err));
        return [] as ApiFootballFixtureLineup[];
      });
      if (lineups.length === 0) {
        warnings.push({
          endpoint: "lineups",
          provider: providerKeys.apiFootball,
          message: `API-Football returned no lineup rows for recent fixture ${fixtureId}.`,
          degradedAt: new Date().toISOString()
        });
      }

      const playerStats = await this.getFixturePlayerStats(String(fixtureId)).catch((err) => {
        warnings.push(toSourceHealthWarning("players", err));
        return new Map<string, Map<string, JsonObject>>();
      });
      appearances.push(
        ...toApiFootballLineupAppearances(
          lineups,
          playerStats,
          String(fixtureId),
          new Date(fixture.fixture.date),
          teamId,
          teamName
        )
      );
    }

    return {
      data: appearances,
      warnings: dedupeSourceHealthWarnings(warnings)
    };
  }

  async getTeamStatisticsProfile(input: {
    teamId: string;
    teamName: string;
    leagueId?: string | null;
    leagueName?: string | null;
    season?: number | null;
  }) {
    if (!env.API_FOOTBALL_KEY || !input.leagueId || !input.season) {
      return null as NormalizedTeamStatisticsProfile | null;
    }

    const params = new URLSearchParams();
    params.set("team", input.teamId);
    params.set("league", input.leagueId);
    params.set("season", String(input.season));

    const payload = await this.request<ApiFootballTeamStatistics>(
      `/teams/statistics?${params.toString()}`
    );

    return toTeamStatisticsProfile(payload, input);
  }

  async getTopPlayerSignals(input: {
    leagueId?: string | null;
    season?: number | null;
  }) {
    const result = await this.getTopPlayerSignalsWithHealth(input);
    return result.data;
  }

  async getTopPlayerSignalsWithHealth(input: {
    leagueId?: string | null;
    season?: number | null;
  }): Promise<ApiFootballEndpointResult<NormalizedTopPlayerSignal[]>> {
    if (!env.API_FOOTBALL_KEY || !input.leagueId || !input.season) {
      return { data: [], warnings: [] };
    }

    const params = new URLSearchParams();
    params.set("league", input.leagueId);
    params.set("season", String(input.season));

    const endpoints: Array<{
      path: string;
      kind: NormalizedTopPlayerSignal["kind"];
    }> = [
      { path: "/players/topscorers", kind: "scorer" },
      { path: "/players/topassists", kind: "assist" },
      { path: "/players/topyellowcards", kind: "yellow_card" },
      { path: "/players/topredcards", kind: "red_card" }
    ];

    const warnings: SourceHealthWarnings[] = [];
    const groups = await Promise.all(
      endpoints.map(async (endpoint) =>
        this.request<ApiFootballPlayerRankingRow[]>(`${endpoint.path}?${params.toString()}`)
          .then((rows) => toTopPlayerSignals(rows, endpoint.kind))
          .catch((err) => {
            warnings.push(toSourceHealthWarning("players", err));
            return [] as NormalizedTopPlayerSignal[];
          })
      )
    );

    const data = groups.flat();
    if (data.length === 0 && warnings.length === 0) {
      warnings.push({
        endpoint: "players",
        provider: providerKeys.apiFootball,
        message: `API-Football returned no top-player rows for league ${input.leagueId} season ${input.season}.`,
        degradedAt: new Date().toISOString()
      });
    }

    return {
      data,
      warnings: dedupeSourceHealthWarnings(warnings)
    };
  }

  async getPredictionComparison(externalMatchId: string) {
    if (!env.API_FOOTBALL_KEY || !externalMatchId) {
      return null as NormalizedExternalPrediction | null;
    }

    const rows = await this.request<ApiFootballPredictionRow[]>(
      `/predictions?fixture=${encodeURIComponent(externalMatchId)}`
    ).catch(() => [] as ApiFootballPredictionRow[]);

    return toExternalPrediction(rows[0], externalMatchId);
  }

  async getHeadToHeadContext(
    homeTeamId: string | null | undefined,
    awayTeamId: string | null | undefined,
    leagueId?: string | null,
    kickoffAt?: Date | null
  ) {
    if (!env.API_FOOTBALL_KEY || !homeTeamId || !awayTeamId) {
      return null as H2HContext | null;
    }

    const params = new URLSearchParams();
    params.set("h2h", `${homeTeamId}-${awayTeamId}`);
    params.set("last", "20");
    if (leagueId) {
      params.set("league", leagueId);
    }

    const fixtures = await this.request<ApiFootballFixture[]>(
      `/fixtures/headtohead?${params.toString()}`
    ).catch(() => [] as ApiFootballFixture[]);

    return toApiFootballH2HContext(fixtures, {
      homeTeamId,
      awayTeamId,
      leagueId: leagueId ?? null,
      kickoffAt: kickoffAt ?? null
    });
  }

  async getVenueDetails(name: string | null | undefined, city?: string | null, country?: string | null) {
    if (!env.API_FOOTBALL_KEY || !name?.trim()) {
      return null as ApiFootballVenueDetails | null;
    }

    const params = new URLSearchParams();
    params.set("search", name.trim());
    const venues = await this.request<ApiFootballVenue[]>(`/venues?${params.toString()}`).catch(
      () => [] as ApiFootballVenue[]
    );
    const matched = findStrongVenueMatch(venues, name, city, country);
    if (!matched) {
      return null;
    }

    return stripNullishJson({
      venueName: matched.name ?? null,
      venueCity: matched.city ?? null,
      venueCountry: matched.country ?? null,
      venueAddress: matched.address ?? null,
      venueCapacity: matched.capacity ?? null,
      venueSurface: matched.surface ?? null
    }) as ApiFootballVenueDetails;
  }

  async getTeamForm(
    teamId: string,
    teamName: string,
    homeAwayFlag: "home" | "away",
    season?: number | null,
    kickoffAt?: Date | null
  ) {
    if (!env.API_FOOTBALL_KEY) {
      return null;
    }

    const params = new URLSearchParams();
    params.set("team", teamId);
    if (season) {
      params.set("season", String(season));
    }
    if (isValidDate(kickoffAt)) {
      params.set("to", formatDate(kickoffAt));
      params.set("status", "FT-AET-PEN");
    } else {
      params.set("last", "5");
    }

    const fixtures = await this.request<ApiFootballFixture[]>(`/fixtures?${params.toString()}`);
    const recentFixtures = selectFixturesBeforeKickoff(fixtures, kickoffAt).slice(0, 5);
    const normalized = recentFixtures
      .map((fixture) => normalizeFixture(fixture))
      .filter((fixture): fixture is NormalizedFixture => fixture !== null);

    if (normalized.length === 0) {
      return null;
    }

    const results = recentFixtures
      .map((fixture) => outcomeForTeam(fixture, Number(teamId)))
      .filter((value): value is "W" | "D" | "L" => value !== null);

    const goalsFor = recentFixtures
      .map((fixture) => goalsForTeam(fixture, Number(teamId)))
      .filter((value): value is number => value !== null);

    const goalsAgainst = recentFixtures
      .map((fixture) => goalsAgainstTeam(fixture, Number(teamId)))
      .filter((value): value is number => value !== null);

    return {
      teamId,
      teamName,
      last5Results: results,
      avgGoalsScored: average(goalsFor),
      avgGoalsConceded: average(goalsAgainst),
      homeAwayFlag,
      strengthRating: normalizedStrengthRating(results),
      lastMatchAt: normalized[0]?.date ?? null
    } satisfies NormalizedTeamForm;
  }

  async getStandings(leagueId: string, season?: number | null) {
    if (!env.API_FOOTBALL_KEY || !leagueId) {
      return [] as NormalizedTeamStanding[];
    }

    const params = new URLSearchParams();
    params.set("league", leagueId);
    if (season) {
      params.set("season", String(season));
    }

    const payload = await this.request<ApiFootballStandingGroup[]>(
      `/standings?${params.toString()}`
    );
    const rows =
      payload.flatMap((group) => group.league?.standings ?? []).find((table) => table.length > 0) ??
      [];

    return rows.flatMap((row) => {
        const teamName = row.team?.name?.trim();
        const position = row.rank ?? null;
        const points = row.points ?? null;
        const goalDifference = row.goalsDiff ?? null;
        const matchesPlayed = row.all?.played ?? null;
        if (!teamName || position == null || points == null || goalDifference == null || matchesPlayed == null) {
          return [];
        }

        return [
          {
            teamId: row.team?.id != null ? String(row.team.id) : null,
            teamName,
            position,
            points,
            goalDifference,
            matchesPlayed
          } satisfies NormalizedTeamStanding
        ];
      });
  }

  private async searchFixturesFromDateFeed(
    query: MatchSearchQuery,
    leagueSelection: ApiFootballLeagueSelection
  ) {
    const dates = query.date ? [query.date] : buildUpcomingDates(apiFootballDefaultUpcomingDays);
    const collected: ApiFootballFixture[] = [];
    const seenFixtureIds = new Set<number>();
    let firstMatchedDateIndex: number | null = null;
    let blockedDate: string | null = null;
    let blockedDateMessage: string | null = null;

    for (const [dateIndex, date] of dates.entries()) {
      const fixtures = await this.request<ApiFootballFixture[]>(
        `/fixtures?date=${encodeURIComponent(date)}`
      ).catch((error) => {
        const restrictionMessage = getFreePlanDateRestrictionMessage(error);
        if (restrictionMessage) {
          blockedDate = date;
          blockedDateMessage = restrictionMessage;
          return [] as ApiFootballFixture[];
        }

        throw error;
      });

      for (const fixture of fixtures) {
        if (String(fixture.league?.id ?? "") !== leagueSelection.leagueId) {
          continue;
        }

        const fixtureId = fixture.fixture?.id;
        if (!fixtureId || seenFixtureIds.has(fixtureId)) {
          continue;
        }

        if (firstMatchedDateIndex === null) {
          firstMatchedDateIndex = dateIndex;
        }
        seenFixtureIds.add(fixtureId);
        collected.push(fixture);
      }

      if (!query.date && collected.length >= apiFootballMaxWindowFixtures) {
        break;
      }

      if (
        !query.date &&
        firstMatchedDateIndex !== null &&
        dateIndex - firstMatchedDateIndex >= apiFootballRoundWindowDays - 1
      ) {
        break;
      }
    }

    if (!query.date && collected.length === 0 && !blockedDateMessage) {
      const probeDate = shiftDateValue(dates[dates.length - 1] ?? new Date().toISOString().slice(0, 10), 1);
      const probeMessage = await this.probeDateRestriction(probeDate);
      if (probeMessage) {
        blockedDate = probeDate;
        blockedDateMessage = probeMessage;
      }
    }

    return {
      fixtures: collected,
      blockedDate,
      blockedDateMessage
    };
  }

  private async request<T>(path: string) {
    const payload = await this.requestEnvelope<T>(path);
    return payload.response ?? ([] as unknown as T);
  }

  private async getFixtureStats(externalMatchId: string) {
    const rows = await this.request<ApiFootballFixtureStatisticsTeam[]>(
      `/fixtures/statistics?fixture=${encodeURIComponent(externalMatchId)}`
    );

    return toApiFootballMatchStats(rows);
  }

  private async getFixtureEvents(externalMatchId: string) {
    const rows = await this.request<ApiFootballFixtureEvent[]>(
      `/fixtures/events?fixture=${encodeURIComponent(externalMatchId)}`
    );

    return rows;
  }

  private async getFixturePlayerStats(externalMatchId: string) {
    const rows = await this.request<ApiFootballFixturePlayersTeam[]>(
      `/fixtures/players?fixture=${encodeURIComponent(externalMatchId)}`
    );

    return toFixturePlayerStatsByTeam(rows);
  }

  private async requestEnvelope<T>(path: string) {
    const url = new URL(path, env.API_FOOTBALL_BASE_URL);
    let lastError: unknown;

    for (let attempt = 1; attempt <= apiFootballMaxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), apiFootballRequestTimeoutMs);
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: {
            "x-apisports-key": env.API_FOOTBALL_KEY ?? ""
          }
        });

        if (!response.ok) {
          throw new ApiFootballHttpError(path, response.status, response.statusText);
        }

        const payload = (await response.json()) as unknown;
        if (!isApiFootballEnvelope<T>(payload)) {
          throw new ApiFootballEnvelopeError(path);
        }
        if (payload.errors && apiFootballErrorsSize(payload.errors) > 0) {
          throw new ApiFootballRequestError(path, payload.errors);
        }

        return payload;
      } catch (error) {
        lastError = mapApiFootballFetchError(path, error);
        if (!shouldRetryApiFootballError(lastError) || attempt === apiFootballMaxAttempts) {
          throw lastError;
        }
        await sleep(apiFootballBaseBackoffMs * attempt);
      } finally {
        clearTimeout(timeout);
      }
    }

    throw lastError instanceof Error ? lastError : new Error(`API-Football request failed for ${path}.`);
  }

  private async probeDateRestriction(date: string) {
    try {
      await this.request<ApiFootballFixture[]>(`/fixtures?date=${encodeURIComponent(date)}`);
      return null;
    } catch (error) {
      return getFreePlanDateRestrictionMessage(error);
    }
  }
}

class ApiFootballRequestError extends Error {
  constructor(
    readonly path: string,
    readonly errors: Record<string, string> | []
  ) {
    const details = formatApiFootballErrors(errors);
    super(
      `API-Football returned an error payload for ${path}.` +
        (details ? ` ${details}` : "")
    );
    this.name = "ApiFootballRequestError";
  }
}

class ApiFootballHttpError extends Error {
  constructor(
    readonly path: string,
    readonly statusCode: number,
    readonly statusText: string
  ) {
    super(`API-Football request failed for ${path}: ${statusCode} ${statusText}`);
    this.name = "ApiFootballHttpError";
  }
}

class ApiFootballTimeoutError extends Error {
  constructor(readonly path: string) {
    super(`API-Football request timed out for ${path}.`);
    this.name = "ApiFootballTimeoutError";
  }
}

class ApiFootballEnvelopeError extends Error {
  constructor(readonly path: string) {
    super(`API-Football returned an invalid response envelope for ${path}.`);
    this.name = "ApiFootballEnvelopeError";
  }
}

function normalizeFixture(
  fixture: ApiFootballFixture,
  stats: NormalizedMatchStats | null = null,
  healthWarnings: SourceHealthWarnings[] = []
): NormalizedFixture | null {
  const fixtureId = fixture.fixture?.id;
  const homeTeam = fixture.teams?.home?.name;
  const awayTeam = fixture.teams?.away?.name;
  if (!fixtureId || !homeTeam || !awayTeam || !fixture.fixture?.date || !fixture.league?.name) {
    return null;
  }

  const providerMetadata = buildApiFootballProviderMetadata(fixture);

  return {
    matchId: `${providerKeys.apiFootball}:${fixtureId}`,
    provider: providerKeys.apiFootball,
    externalMatchId: String(fixtureId),
    date: new Date(fixture.fixture.date),
    kickoffTimezone: fixture.fixture.timezone ?? null,
    league: resolveCanonicalLeagueName(fixture.league.id, fixture.league.name),
    leagueId: fixture.league.id ? String(fixture.league.id) : null,
    country: fixture.league.country ?? null,
    season: fixture.league.season ?? null,
    status: fixture.fixture.status?.short ?? fixture.fixture.status?.long ?? null,
    homeTeam,
    homeTeamId: fixture.teams?.home?.id ? String(fixture.teams.home.id) : null,
    awayTeam,
    awayTeamId: fixture.teams?.away?.id ? String(fixture.teams.away.id) : null,
    venue: fixture.fixture.venue?.name ?? null,
    venueCity: fixture.fixture.venue?.city ?? null,
    venueCountry: fixture.league.country ?? null,
    referee: fixture.fixture.referee ?? null,
    stats: {
      homeGoals: fixture.goals?.home ?? stats?.homeGoals ?? null,
      awayGoals: fixture.goals?.away ?? stats?.awayGoals ?? null,
      homeCorners: stats?.homeCorners ?? null,
      awayCorners: stats?.awayCorners ?? null,
      homeCards: stats?.homeCards ?? null,
      awayCards: stats?.awayCards ?? null,
      homeShots: stats?.homeShots ?? null,
      awayShots: stats?.awayShots ?? null,
      homeShotsOnTarget: stats?.homeShotsOnTarget ?? null,
      awayShotsOnTarget: stats?.awayShotsOnTarget ?? null,
      homeFouls: stats?.homeFouls ?? null,
      awayFouls: stats?.awayFouls ?? null,
      homeYellowCards: stats?.homeYellowCards ?? null,
      awayYellowCards: stats?.awayYellowCards ?? null,
      homeRedCards: stats?.homeRedCards ?? null,
      awayRedCards: stats?.awayRedCards ?? null,
      ...(stats?.extraStats !== undefined ? { extraStats: stats.extraStats } : {})
    },
    sourcePayload: fixture,
    sourceHealthWarnings: healthWarnings.length > 0 ? healthWarnings : null,
    ...(providerMetadata ? { providerMetadata } : {})
  };
}

function buildApiFootballProviderMetadata(fixture: ApiFootballFixture): JsonObject | undefined {
  const venue = fixture.fixture?.venue;
  const metadata: JsonObject = {};

  if (venue?.name) {
    metadata.venueName = venue.name;
  }
  if (venue?.city) {
    metadata.venueCity = venue.city;
  }
  if (venue?.capacity !== undefined && venue.capacity !== null) {
    metadata.venueCapacity = venue.capacity;
  }
  if (venue?.surface) {
    metadata.venueSurface = venue.surface;
  }
  if (venue?.address) {
    metadata.venueAddress = venue.address;
  }

  if (fixture.fixture?.status?.long) {
    metadata.statusDescription = fixture.fixture.status.long;
  }
  if (fixture.fixture?.status?.elapsed !== undefined && fixture.fixture.status.elapsed !== null) {
    metadata.elapsedMinutes = fixture.fixture.status.elapsed;
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function toApiFootballH2HContext(
  fixtures: ApiFootballFixture[],
  input: {
    homeTeamId: string;
    awayTeamId: string;
    leagueId?: string | null;
    kickoffAt?: Date | null;
  }
): H2HContext | null {
  const kickoffAt = input.kickoffAt ?? new Date();
  const homeTeamId = Number(input.homeTeamId);
  const awayTeamId = Number(input.awayTeamId);
  if (!Number.isFinite(homeTeamId) || !Number.isFinite(awayTeamId)) {
    return null;
  }

  const rows = fixtures
    .filter((fixture) => {
      const status = fixture.fixture?.status?.short ?? "";
      const date = fixture.fixture?.date ? new Date(fixture.fixture.date) : null;
      return ["FT", "AET", "PEN"].includes(status) && date && date.getTime() < kickoffAt.getTime();
    })
    .sort((left, right) => {
      const leftDate = left.fixture?.date ? Date.parse(left.fixture.date) : 0;
      const rightDate = right.fixture?.date ? Date.parse(right.fixture.date) : 0;
      return rightDate - leftDate;
    })
    .slice(0, 20);

  if (rows.length < 3) {
    return null;
  }

  let sameCompCount = 0;
  let homeWins = 0;
  let awayWins = 0;
  let draws = 0;
  let totalHomeGoals = 0;
  let totalAwayGoals = 0;
  let goalSampleCount = 0;
  let recencyWeight = 0;
  let maxRecencyDays = 0;

  for (const row of rows) {
    const rowDate = row.fixture?.date ? new Date(row.fixture.date) : null;
    if (rowDate) {
      const daysAgo = Math.max(0, (kickoffAt.getTime() - rowDate.getTime()) / 86_400_000);
      maxRecencyDays = Math.max(maxRecencyDays, daysAgo);
      recencyWeight += Math.exp(-daysAgo / 365);
    }

    if (input.leagueId && String(row.league?.id ?? "") === String(input.leagueId)) {
      sameCompCount += 1;
    }

    const fixtureHomeId = row.teams?.home?.id;
    const fixtureAwayId = row.teams?.away?.id;
    const homeGoalsRaw = row.goals?.home;
    const awayGoalsRaw = row.goals?.away;
    if (
      fixtureHomeId == null ||
      fixtureAwayId == null ||
      homeGoalsRaw == null ||
      awayGoalsRaw == null ||
      ![fixtureHomeId, fixtureAwayId].includes(homeTeamId) ||
      ![fixtureHomeId, fixtureAwayId].includes(awayTeamId)
    ) {
      continue;
    }

    const homeGoals = fixtureHomeId === homeTeamId ? homeGoalsRaw : awayGoalsRaw;
    const awayGoals = fixtureAwayId === awayTeamId ? awayGoalsRaw : homeGoalsRaw;
    goalSampleCount += 1;
    totalHomeGoals += homeGoals;
    totalAwayGoals += awayGoals;

    if (homeGoals > awayGoals) {
      homeWins += 1;
    } else if (awayGoals > homeGoals) {
      awayWins += 1;
    } else {
      draws += 1;
    }
  }

  if (goalSampleCount < 3) {
    return null;
  }

  const sampleSize = rows.length;
  const sameCompetitionSupport = input.leagueId ? sameCompCount / sampleSize : 0.35;
  const recencyNormalized = sampleSize > 0 ? recencyWeight / sampleSize : 0;
  const recencyDays = goalSampleCount > 0 ? maxRecencyDays : null;
  const teamIdentityConfidence = 0.9;
  const overallConfidence = roundTo(
    clampToUnit(
      0.30 * (sampleSize >= 8 ? 1 : sampleSize / 8) +
      0.25 * sameCompetitionSupport +
      0.20 * recencyNormalized +
      0.15 * teamIdentityConfidence +
      0.10 * (goalSampleCount >= 5 ? 1 : goalSampleCount / 5)
    ),
    4
  );

  if (overallConfidence < 0.35 || (recencyDays !== null && recencyDays > 730)) {
    return null;
  }

  return {
    sampleSize,
    recencyDays: recencyDays !== null ? roundTo(recencyDays, 1) : null,
    sameCompetitionSupport: roundTo(sameCompetitionSupport, 4),
    teamIdentityConfidence,
    squadRegimeContinuityConfidence: 0.5,
    homeWins,
    awayWins,
    draws,
    avgHomeGoals: roundTo(totalHomeGoals / goalSampleCount, 4),
    avgAwayGoals: roundTo(totalAwayGoals / goalSampleCount, 4),
    avgTotalCorners: null,
    avgTotalCards: null,
    homeH2hGoalShare: homeWins + awayWins > 0 ? roundTo(homeWins / (homeWins + awayWins), 4) : null,
    recencyWeight: roundTo(recencyNormalized, 4),
    overallConfidence
  };
}

function findStrongVenueMatch(
  venues: ApiFootballVenue[],
  name: string,
  city?: string | null,
  country?: string | null
) {
  const normalizedName = normalizeFixtureTeamName(name);
  const normalizedCity = city ? normalizeFixtureTeamName(city) : "";
  const normalizedCountry = country ? normalizeFixtureTeamName(country) : "";

  return venues.find((venue) => {
    const venueName = venue.name ? normalizeFixtureTeamName(venue.name) : "";
    if (!venueName || venueName !== normalizedName) {
      return false;
    }

    const venueCity = venue.city ? normalizeFixtureTeamName(venue.city) : "";
    const venueCountry = venue.country ? normalizeFixtureTeamName(venue.country) : "";
    const cityMatches = !normalizedCity || venueCity === normalizedCity;
    const countryMatches = !normalizedCountry || venueCountry === normalizedCountry;
    return cityMatches && countryMatches;
  }) ?? null;
}

function resolveMappedLeagueId(reference: NormalizedFixture) {
  const byLeagueId = footballDataToApiFootballLeagueId[reference.leagueId ?? ""];
  if (byLeagueId) {
    return byLeagueId;
  }

  return footballDataToApiFootballLeagueId[normalizeLeagueCode(reference.league)] ?? null;
}

function fixtureMatchesReference(candidate: NormalizedFixture, reference: NormalizedFixture) {
  const sameDate = candidate.date.toISOString().slice(0, 10) === reference.date.toISOString().slice(0, 10);
  if (!sameDate) {
    return false;
  }

  return (
    normalizeFixtureTeamName(candidate.homeTeam) === normalizeFixtureTeamName(reference.homeTeam) &&
    normalizeFixtureTeamName(candidate.awayTeam) === normalizeFixtureTeamName(reference.awayTeam)
  );
}

function normalizeFixtureTeamName(value: string) {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .replace(/\b(fc|cf|afc|sc|ac|club|de|sk|jk)\b/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizePlayerKey(value: string) {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function normalizeLeagueCode(value: string) {
  return value.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function toApiFootballLineupAppearances(
  lineups: ApiFootballFixtureLineup[],
  playerStatsByTeam: Map<string, Map<string, JsonObject>>,
  matchId: string,
  matchDate: Date,
  teamId: string,
  teamName: string
) {
  const lineup = lineups.find((item) => {
    const lineupTeamId = String(item.team?.id ?? "");
    const lineupTeamName = String(item.team?.name ?? "");
    return (
      (lineupTeamId && lineupTeamId === teamId) ||
      normalizeFixtureTeamName(lineupTeamName) === normalizeFixtureTeamName(teamName)
    );
  });

  if (!lineup?.startXI?.length && !playerStatsByTeam.get(teamId)?.size) {
    return [] as NormalizedLineupAppearance[];
  }

  const starterEntries = (lineup?.startXI ?? []).flatMap((entry) => {
    const playerName = entry.player?.name?.trim();
    if (!playerName) {
      return [];
    }
    const stats = playerStatsByTeam
      .get(teamId)
      ?.get(normalizePlayerKey(playerName));

    return [
      {
        teamId,
        teamName,
        matchId,
        matchDate,
        playerName,
        position: entry.player?.pos ?? null,
        started: true,
        minutesPlayed: 90,
        source: providerKeys.apiFootball,
        metadata: {
          formation: lineup?.formation ?? null,
          ...(stats ? { fixturePlayerStats: stats } : {})
        }
      } satisfies NormalizedLineupAppearance
    ];
  });

  const starterKeys = new Set(starterEntries.map((entry) => normalizePlayerKey(entry.playerName)));
  const substituteEntries = [...(playerStatsByTeam.get(teamId)?.entries() ?? [])].flatMap(
    ([playerKey, stats]) => {
      if (starterKeys.has(playerKey)) {
        return [];
      }

      const minutes = asNumber(stats.minutes);
      const playerName = typeof stats.playerName === "string" ? stats.playerName : "";
      if (!playerName || minutes === null || minutes <= 0) {
        return [];
      }

      return [
        {
          teamId,
          teamName,
          matchId,
          matchDate,
          playerName,
          position: typeof stats.position === "string" ? stats.position : null,
          started: false,
          minutesPlayed: Math.round(minutes),
          source: providerKeys.apiFootball,
          metadata: {
            formation: lineup?.formation ?? null,
            fixturePlayerStats: stats
          }
        } satisfies NormalizedLineupAppearance
      ];
    }
  );

  return [...starterEntries, ...substituteEntries];
}

function toFixturePlayerStatsByTeam(rows: ApiFootballFixturePlayersTeam[]) {
  const byTeam = new Map<string, Map<string, JsonObject>>();

  for (const teamRow of rows) {
    const teamId = String(teamRow.team?.id ?? "").trim();
    if (!teamId) {
      continue;
    }

    const players = new Map<string, JsonObject>();
    for (const item of teamRow.players ?? []) {
      const playerName = item.player?.name?.trim();
      if (!playerName) {
        continue;
      }
      const stats = item.statistics?.[0];
      if (!stats) {
        continue;
      }

      players.set(normalizePlayerKey(playerName), stripNullishJson({
        playerName,
        playerId: item.player?.id ?? null,
        rating: parseStatisticNumber(stats.games?.rating),
        minutes: stats.games?.minutes ?? null,
        shirtNumber: stats.games?.number ?? null,
        position: stats.games?.position ?? null,
        captain: stats.games?.captain ?? null,
        substitute: stats.games?.substitute ?? null,
        foulsDrawn: stats.fouls?.drawn ?? null,
        foulsCommitted: stats.fouls?.committed ?? null,
        yellowCards: stats.cards?.yellow ?? null,
        redCards: stats.cards?.red ?? null,
        goals: stats.goals?.total ?? null,
        goalsConceded: stats.goals?.conceded ?? null,
        assists: stats.goals?.assists ?? null,
        saves: stats.goals?.saves ?? null,
        penaltiesWon: stats.penalty?.won ?? null,
        penaltiesCommitted: stats.penalty?.commited ?? null,
        penaltiesScored: stats.penalty?.scored ?? null,
        penaltiesMissed: stats.penalty?.missed ?? null,
        penaltiesSaved: stats.penalty?.saved ?? null
      }));
    }

    if (players.size > 0) {
      byTeam.set(teamId, players);
    }
  }

  return byTeam;
}

function toApiFootballMatchStats(rows: ApiFootballFixtureStatisticsTeam[]) {
  if (!rows.length) {
    return null;
  }

  const [homeRow, awayRow] = rows;
  const homeStats = apiFootballStatisticsMap(homeRow?.statistics ?? []);
  const awayStats = apiFootballStatisticsMap(awayRow?.statistics ?? []);

  const homeYellowCards = statisticNumber(homeStats, "yellow cards");
  const awayYellowCards = statisticNumber(awayStats, "yellow cards");
  const homeRedCards = statisticNumber(homeStats, "red cards");
  const awayRedCards = statisticNumber(awayStats, "red cards");

  return {
    homeGoals: null,
    awayGoals: null,
    homeCorners: statisticNumber(homeStats, "corner kicks"),
    awayCorners: statisticNumber(awayStats, "corner kicks"),
    homeCards: combineCards(homeYellowCards, homeRedCards),
    awayCards: combineCards(awayYellowCards, awayRedCards),
    homeShots: statisticNumber(homeStats, "total shots"),
    awayShots: statisticNumber(awayStats, "total shots"),
    homeShotsOnTarget: statisticNumber(homeStats, "shots on goal"),
    awayShotsOnTarget: statisticNumber(awayStats, "shots on goal"),
    homeFouls: statisticNumber(homeStats, "fouls"),
    awayFouls: statisticNumber(awayStats, "fouls"),
    homeYellowCards,
    awayYellowCards,
    homeRedCards,
    awayRedCards
  } satisfies NormalizedMatchStats;
}

function toTeamStatisticsProfile(
  stats: ApiFootballTeamStatistics,
  input: {
    teamId: string;
    teamName: string;
    leagueId?: string | null;
    leagueName?: string | null;
    season?: number | null;
  }
) {
  const played = stats.fixtures?.played?.total ?? 0;
  if (played <= 0) {
    return null;
  }

  const goalsForPerMatch =
    parseStatisticNumber(stats.goals?.for?.average?.total) ??
    ((stats.goals?.for?.total?.total ?? 0) / played);
  const goalsAgainstPerMatch =
    parseStatisticNumber(stats.goals?.against?.average?.total) ??
    ((stats.goals?.against?.total?.total ?? 0) / played);
  const cleanSheets = stats.clean_sheet?.total ?? 0;
  const failedToScore = stats.failed_to_score?.total ?? 0;
  const scoredPenalties = stats.penalty?.scored?.total ?? 0;
  const missedPenalties = stats.penalty?.missed?.total ?? 0;
  const commonFormation = mostPlayedFormation(stats.lineups ?? []);
  const cardTotal = apiFootballCardTotal(stats.cards);

  const attackRating = clampToUnit(goalsForPerMatch / 2.2);
  const defenseRating = clampToUnit(0.68 - goalsAgainstPerMatch / 4 + cleanSheets / Math.max(played * 2, 1));
  const tempoRating = clampToUnit((goalsForPerMatch + goalsAgainstPerMatch) / 3.2);
  const aggressionRating = clampToUnit(cardTotal / Math.max(played * 4.5, 1));
  const setPieceRating = clampToUnit((scoredPenalties + missedPenalties) / Math.max(played * 0.35, 1));

  return {
    teamId: input.teamId,
    teamName: input.teamName,
    season: input.season ?? null,
    competition: input.leagueName ?? null,
    competitionCode: input.leagueId ?? null,
    goalsForPerMatch: roundTo(goalsForPerMatch, 4),
    goalsAgainstPerMatch: roundTo(goalsAgainstPerMatch, 4),
    sampleSize: played,
    teamProfile: {
      attackRating: roundTo(attackRating, 4),
      defenseRating: roundTo(defenseRating, 4),
      tempoRating: roundTo(tempoRating, 4),
      aggressionRating: roundTo(aggressionRating, 4),
      setPieceRating: roundTo(setPieceRating, 4),
      crossingReliance: commonFormation && /3|5/.test(commonFormation) ? 0.58 : 0.5,
      aerialReliance: commonFormation && /4-4-2|3-5-2/.test(commonFormation) ? 0.57 : 0.5,
      shortPassingReliance: commonFormation && /4-3-3|4-2-3-1|3-4-3/.test(commonFormation) ? 0.58 : 0.5
    },
    metadata: stripNullishJson({
      provider: providerKeys.apiFootball,
      source: "teams/statistics",
      fixturesPlayed: played,
      goalsForPerMatch: roundTo(goalsForPerMatch, 4),
      goalsAgainstPerMatch: roundTo(goalsAgainstPerMatch, 4),
      cleanSheets,
      failedToScore,
      scoredPenalties,
      missedPenalties,
      cardTotal,
      commonFormation
    })
  } satisfies NormalizedTeamStatisticsProfile;
}

function toTopPlayerSignals(
  rows: ApiFootballPlayerRankingRow[],
  kind: NormalizedTopPlayerSignal["kind"]
) {
  return rows.flatMap((row, index) => {
    const playerName = row.player?.name?.trim();
    const stat = row.statistics?.[0];
    if (!playerName || !stat) {
      return [];
    }
    const goals = stat.goals?.total ?? null;
    const assists = stat.goals?.assists ?? null;
    const yellowCards = stat.cards?.yellow ?? null;
    const redCards = stat.cards?.red ?? null;
    const rating = parseStatisticNumber(stat.games?.rating);
    const minutes = stat.games?.minutes ?? null;
    const scoreBase =
      kind === "scorer"
        ? (goals ?? 0) / 20
        : kind === "assist"
          ? (assists ?? 0) / 14
          : kind === "yellow_card"
            ? (yellowCards ?? 0) / 12
            : (redCards ?? 0) / 4;
    const score = clampToUnit(Math.max(scoreBase, rating ? rating / 10 : 0, minutes ? minutes / 3200 : 0));

    return [
      stripNullishJson({
        playerName,
        teamName: stat.team?.name ?? null,
        position: stat.games?.position ?? null,
        kind,
        rank: index + 1,
        score: roundTo(score, 4),
        goals,
        assists,
        yellowCards,
        redCards
      }) as NormalizedTopPlayerSignal
    ];
  });
}

function toExternalPrediction(
  row: ApiFootballPredictionRow | undefined,
  externalMatchId: string
) {
  const prediction = row?.predictions;
  if (!prediction) {
    return null;
  }

  return stripNullishJson({
    provider: "api-football",
    fixtureId: externalMatchId,
    winnerName: prediction.winner?.name ?? null,
    winnerComment: prediction.winner?.comment ?? null,
    advice: prediction.advice ?? null,
    percent: prediction.percent ?? null,
    probabilities: parsePredictionPercent(prediction.percent),
    goals: prediction.goals ?? null,
    comparison: row.comparison ?? null,
    comparisonOnly: true,
    collectedAt: new Date().toISOString()
  }) as NormalizedExternalPrediction;
}

function parsePredictionPercent(percent: ApiFootballPredictionPercent | null | undefined) {
  if (!percent || typeof percent !== "object") {
    return null;
  }
  const raw = percent as { home?: string | null; draw?: string | null; away?: string | null };
  const home = parsePercentValue(raw.home);
  const draw = parsePercentValue(raw.draw);
  const away = parsePercentValue(raw.away);
  if (home === null || draw === null || away === null) {
    return null;
  }
  const total = home + draw + away;
  if (total <= 0) {
    return null;
  }
  return {
    home: roundTo(home / total, 4),
    draw: roundTo(draw / total, 4),
    away: roundTo(away / total, 4)
  };
}

function parsePercentValue(value: string | null | undefined) {
  if (!value) {
    return null;
  }
  const parsed = Number(value.replace(/[^0-9.]+/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function toApiFootballEventStats(events: ApiFootballFixtureEvent[], fixture: ApiFootballFixture) {
  if (!events.length) {
    return null;
  }

  const summary = {
    homePenalties: 0,
    awayPenalties: 0,
    homeVarEvents: 0,
    awayVarEvents: 0,
    cardEventHints: 0,
    penaltyEventHints: 0
  };

  for (const event of events) {
    const side = inferEventSide(event, fixture);
    const type = normalizeStatisticKey(event.type);
    const detail = normalizeStatisticKey(event.detail);
    const comments = normalizeStatisticKey(event.comments);
    const eventText = `${type} ${detail} ${comments}`.trim();
    if (eventText.includes("penalty")) {
      summary.penaltyEventHints += 1;
    }
    if (detail.includes("penalty") && !detail.includes("cancel")) {
      if (side === "home") {
        summary.homePenalties += 1;
      } else if (side === "away") {
        summary.awayPenalties += 1;
      }
    }
    if (type === "var" || eventText.includes("var")) {
      if (side === "home") {
        summary.homeVarEvents += 1;
      } else if (side === "away") {
        summary.awayVarEvents += 1;
      }
    }
    if (type === "card" || eventText.includes("card")) {
      summary.cardEventHints += 1;
    }
  }

  return {
    extraStats: {
      apiFootballEvents: summary
    }
  } satisfies NormalizedMatchStats;
}

function inferEventSide(event: ApiFootballFixtureEvent, fixture: ApiFootballFixture) {
  const teamId = event.team?.id;
  if (teamId == null) {
    return null;
  }

  if (fixture.teams?.home?.id === teamId) {
    return "home";
  }
  if (fixture.teams?.away?.id === teamId) {
    return "away";
  }
  return null;
}

function mergeMatchStats(
  base: NormalizedMatchStats | null,
  eventStats: NormalizedMatchStats | null
): NormalizedMatchStats | null {
  if (!base && !eventStats) {
    return null;
  }

  const extraStats = mergeExtraStats(base?.extraStats, eventStats?.extraStats);
  return {
    ...(base ?? {}),
    ...(extraStats !== undefined ? { extraStats } : {})
  };
}

function mergeExtraStats(left: NormalizedMatchStats["extraStats"], right: NormalizedMatchStats["extraStats"]) {
  if (!left) {
    return right;
  }
  if (!right) {
    return left;
  }
  if (typeof left !== "object" || Array.isArray(left) || typeof right !== "object" || Array.isArray(right)) {
    return right;
  }
  return {
    ...left,
    ...right
  };
}

function apiFootballStatisticsMap(items: ApiFootballFixtureStatisticsItem[]) {
  const mapped = new Map<string, number | null>();
  for (const item of items) {
    const key = normalizeStatisticKey(item.type);
    if (!key) {
      continue;
    }
    mapped.set(key, parseStatisticNumber(item.value));
  }
  return mapped;
}

function statisticNumber(stats: Map<string, number | null>, key: string) {
  return stats.get(key) ?? null;
}

function mostPlayedFormation(lineups: Array<{ formation?: string | null; played?: number | null }>) {
  return [...lineups]
    .filter((item) => item.formation)
    .sort((left, right) => (right.played ?? 0) - (left.played ?? 0))[0]?.formation ?? null;
}

function apiFootballCardTotal(cards: Record<string, unknown> | null | undefined) {
  if (!cards) {
    return 0;
  }

  let total = 0;
  for (const bucket of Object.values(cards)) {
    if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) {
      continue;
    }
    const value = bucket as { total?: unknown };
    const parsed = parseStatisticNumber(value.total as number | string | null | undefined);
    total += parsed ?? 0;
  }
  return total;
}

function normalizeStatisticKey(value: string | null | undefined) {
  return value?.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ") ?? "";
}

function parseStatisticNumber(value: number | string | null | undefined) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== "string") {
    return null;
  }
  const digits = value.replace(/[^0-9.-]+/g, "");
  if (!digits) {
    return null;
  }
  const parsed = Number(digits);
  return Number.isFinite(parsed) ? parsed : null;
}

function asNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function combineCards(yellowCards: number | null, redCards: number | null) {
  if (yellowCards === null && redCards === null) {
    return null;
  }

  return (yellowCards ?? 0) + (redCards ?? 0);
}

function stripNullishJson(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined && item !== null)
  ) as JsonObject;
}

function toSourceHealthWarning(endpoint: string, error: unknown): SourceHealthWarnings {
  return {
    endpoint,
    provider: providerKeys.apiFootball,
    message: error instanceof Error ? error.message : `API-Football ${endpoint} endpoint failed.`,
    degradedAt: new Date().toISOString()
  };
}

function dedupeSourceHealthWarnings(warnings: SourceHealthWarnings[]) {
  const seen = new Set<string>();
  const deduped: SourceHealthWarnings[] = [];
  for (const warning of warnings) {
    const key = `${warning.provider ?? ""}:${warning.endpoint ?? ""}:${warning.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(warning);
  }
  return deduped;
}

function clampToUnit(value: number) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(Math.max(value, 0), 1);
}

function roundTo(value: number, digits: number) {
  return Number(value.toFixed(digits));
}

function isApiFootballEnvelope<T>(value: unknown): value is ApiFootballEnvelope<T> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function apiFootballErrorsSize(errors: Record<string, string> | []) {
  if (Array.isArray(errors)) {
    return errors.length;
  }
  return Object.keys(errors).length;
}

function formatApiFootballErrors(errors: Record<string, string> | []) {
  const values = Array.isArray(errors) ? errors : Object.values(errors);
  const details = values
    .map((value) => String(value).trim())
    .filter(Boolean)
    .join(" ");

  return details ? `Provider said: ${details}` : "";
}

function mapApiFootballFetchError(path: string, error: unknown) {
  if (error instanceof Error && error.name === "AbortError") {
    return new ApiFootballTimeoutError(path);
  }
  return error;
}

function shouldRetryApiFootballError(error: unknown) {
  if (error instanceof ApiFootballTimeoutError) {
    return true;
  }
  if (error instanceof ApiFootballHttpError) {
    return error.statusCode === 429 || error.statusCode >= 500;
  }
  if (error instanceof TypeError) {
    return true;
  }
  return false;
}

async function sleep(milliseconds: number) {
  if (milliseconds <= 0) {
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function resolveCanonicalLeagueName(leagueId: number | undefined, fallbackName: string) {
  const selection = apiFootballLeagueSelections.find((item) => item.leagueId === String(leagueId ?? ""));
  return selection?.canonicalName ?? fallbackName;
}

const footballDataToApiFootballLeagueId: Record<string, string> = {
  PL: "39",
  PD: "140",
  SA: "135",
  BL1: "78",
  FL1: "61",
  TSL: "203",
  CL: "2",
  EL: "3",
  WC: "1"
};

function createMappedLeagueDiagnostics(
  leagueSelection: ApiFootballLeagueSelection,
  result: {
    fixtures: ApiFootballFixture[];
    blockedDate: string | null;
    blockedDateMessage: string | null;
  }
): ApiFootballSearchDiagnostics | null {
  if (result.fixtures.length > 0 && !result.blockedDateMessage) {
    return null;
  }

  const blockedWindow = result.blockedDateMessage
    ? extractDateWindowFromRestriction(result.blockedDateMessage)
    : null;
  const exactMessages = [
    API_FOOTBALL_FREE_PLAN_NEXT_ERROR_MESSAGE,
    API_FOOTBALL_FREE_PLAN_SEASON_ERROR_MESSAGE,
    ...(result.blockedDateMessage ? [result.blockedDateMessage] : [])
  ];

  return {
    leagueLabel: leagueSelection.canonicalName,
    blockedDate: result.blockedDate,
    blockedDateMessage: result.blockedDateMessage,
    blockedWindowStart: blockedWindow?.start ?? null,
    blockedWindowEnd: blockedWindow?.end ?? null,
    exactMessages
  };
}

function filterFixtures(
  fixtures: ApiFootballFixture[],
  query: MatchSearchQuery,
  leagueSelection: ApiFootballLeagueSelection | null
) {
  return fixtures
    .map((fixture) => normalizeFixture(fixture))
    .filter((fixture): fixture is NormalizedFixture => fixture !== null)
    .filter((fixture) => {
      if (!query.q) {
        return true;
      }

      const search = query.q.toLowerCase();
      return (
        fixture.homeTeam.toLowerCase().includes(search) ||
        fixture.awayTeam.toLowerCase().includes(search)
      );
    })
    .filter((fixture) => {
      if (!query.league || /^\d+$/.test(query.league) || leagueSelection) {
        return true;
      }
      return fixture.league.toLowerCase().includes(query.league.toLowerCase());
    })
    .sort((left, right) => left.date.getTime() - right.date.getTime())
    .slice(0, apiFootballMaxWindowFixtures);
}

function resolveSeason(dateString?: string) {
  const value = dateString ? new Date(dateString) : new Date();
  const year = value.getUTCFullYear();
  const month = value.getUTCMonth() + 1;
  return month < 7 ? year - 1 : year;
}

function buildUpcomingDates(days: number) {
  const dates: string[] = [];
  const anchor = new Date();
  anchor.setUTCHours(0, 0, 0, 0);

  for (let offset = 0; offset < days; offset += 1) {
    const value = new Date(anchor);
    value.setUTCDate(value.getUTCDate() + offset);
    dates.push(value.toISOString().slice(0, 10));
  }

  return dates;
}

function getFreePlanDateRestrictionMessage(error: unknown) {
  if (!(error instanceof ApiFootballRequestError)) {
    return null;
  }

  return (
    Object.values(error.errors).find((message) =>
      /free plans do not have access to this date/i.test(message)
    ) ?? null
  );
}

function isFreePlanSeasonRestriction(error: unknown) {
  if (!(error instanceof ApiFootballRequestError)) {
    return false;
  }

  return Object.values(error.errors).some((message) =>
    /free plans do not have access to this season/i.test(message)
  );
}

function resolveLeagueSelection(league?: string) {
  const normalizedLeague = normalizeLeagueSearchText(league);
  if (!normalizedLeague) {
    return null;
  }

  return (
    apiFootballLeagueSelections.find((selection) =>
      selection.terms.some((term) => normalizedLeague.includes(term))
    ) ?? null
  );
}

function normalizeLeagueSearchText(value?: string) {
  return value?.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ") ?? "";
}

function extractDateWindowFromRestriction(message: string) {
  const match = message.match(/try from (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/i);
  if (!match) {
    return null;
  }

  return {
    start: match[1],
    end: match[2]
  };
}

function shiftDateValue(dateValue: string, offsetDays: number) {
  const anchor = new Date(`${dateValue}T00:00:00.000Z`);
  anchor.setUTCDate(anchor.getUTCDate() + offsetDays);
  return anchor.toISOString().slice(0, 10);
}

function average(values: number[]) {
  if (values.length === 0) {
    return 0;
  }
  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2));
}

function normalizedStrengthRating(results: Array<"W" | "D" | "L">) {
  if (results.length === 0) {
    return null;
  }

  const points = results.reduce((score, item) => score + (item === "W" ? 3 : item === "D" ? 1 : 0), 0);
  return Number((points / (results.length * 3)).toFixed(2));
}

function selectFixturesBeforeKickoff(
  fixtures: ApiFootballFixture[],
  kickoffAt?: Date | null
) {
  const cutoff = isValidDate(kickoffAt) ? kickoffAt.getTime() : null;

  return fixtures
    .filter((fixture) => {
      if (cutoff === null) {
        return true;
      }

      const matchTime = fixture.fixture?.date
        ? Date.parse(fixture.fixture.date)
        : Number.NaN;
      return Number.isFinite(matchTime) && matchTime < cutoff;
    })
    .sort((left, right) => apiFootballFixtureTimestamp(right) - apiFootballFixtureTimestamp(left));
}

function apiFootballFixtureTimestamp(fixture: ApiFootballFixture) {
  const timestamp = fixture.fixture?.date
    ? Date.parse(fixture.fixture.date)
    : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function formatDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

function isValidDate(value: Date | null | undefined): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function outcomeForTeam(fixture: ApiFootballFixture, teamId: number) {
  const homeId = fixture.teams?.home?.id;
  const awayId = fixture.teams?.away?.id;
  const homeGoals = fixture.goals?.home;
  const awayGoals = fixture.goals?.away;
  if (!homeId || !awayId || homeGoals == null || awayGoals == null) {
    return null;
  }

  if (homeGoals === awayGoals) {
    return "D";
  }

  const won = (homeId === teamId && homeGoals > awayGoals) || (awayId === teamId && awayGoals > homeGoals);
  return won ? "W" : "L";
}

function goalsForTeam(fixture: ApiFootballFixture, teamId: number) {
  if (fixture.teams?.home?.id === teamId) {
    return fixture.goals?.home ?? null;
  }
  if (fixture.teams?.away?.id === teamId) {
    return fixture.goals?.away ?? null;
  }
  return null;
}

function goalsAgainstTeam(fixture: ApiFootballFixture, teamId: number) {
  if (fixture.teams?.home?.id === teamId) {
    return fixture.goals?.away ?? null;
  }
  if (fixture.teams?.away?.id === teamId) {
    return fixture.goals?.home ?? null;
  }
  return null;
}

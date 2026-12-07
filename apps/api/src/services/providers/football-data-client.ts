import { loadEnv, providerKeys } from "@match-analyze/config";
import type { MatchSearchQuery } from "@match-analyze/contracts";
import type {
  JsonObject,
  NormalizedFixture,
  NormalizedMatchStats,
  NormalizedLineupAppearance,
  NormalizedTeamForm,
  NormalizedTeamStanding
} from "./provider-types.js";

const env = loadEnv();
export const footballDataWindowMs = 60_000;
export const footballDataMaxRequestsPerWindow = 8;
const footballDataRequestTimestamps: number[] = [];
export const footballDataDefaultUpcomingDays = 14;
const footballDataFormCandidateLimit = 20;

type FootballDataSearchEnvelope = {
  matches?: FootballDataMatch[];
};

export type FootballDataProviderDiagnostic = {
  provider: typeof providerKeys.footballData;
  endpoint: string;
  competitionCode?: string;
  status: "healthy" | "degraded";
  statusCode?: number;
  message?: string;
  normalizedFixtureCount?: number;
  lastUpdated?: string | null;
  warnings: string[];
};

export type FootballDataSearchResult = {
  fixtures: NormalizedFixture[];
  diagnostics: FootballDataProviderDiagnostic[];
};

type FootballDataMatch = {
  id?: number;
  utcDate?: string;
  status?: string | null;
  venue?: string | null;
  attendance?: number | string | null;
  matchday?: number | null;
  stage?: string | null;
  lastUpdated?: string | null;
  area?: {
    name?: string | null;
  };
  competition?: {
    id?: number;
    name?: string;
    code?: string | null;
  };
  season?: {
    startDate?: string | null;
  };
  homeTeam?: {
    id?: number;
    name?: string;
    statistics?: FootballDataTeamStatistics | null;
  };
  awayTeam?: {
    id?: number;
    name?: string;
    statistics?: FootballDataTeamStatistics | null;
  };
  statistics?: {
    home?: FootballDataTeamStatistics | null;
    away?: FootballDataTeamStatistics | null;
  };
  score?: {
    fullTime?: {
      home?: number | null;
      away?: number | null;
    };
  };
  homeTeamLineup?: FootballDataLineupEntry[];
  awayTeamLineup?: FootballDataLineupEntry[];
  lineups?: {
    home?: FootballDataLineupEntry[];
    away?: FootballDataLineupEntry[];
  };
  substitutions?: Array<{
    team?: {
      id?: number | null;
      name?: string | null;
    };
    minute?: number | null;
    playerIn?: FootballDataPlayerRef | null;
    playerOut?: FootballDataPlayerRef | null;
    replacement?: FootballDataPlayerRef | null;
    replaced?: FootballDataPlayerRef | null;
  }>;
  referees?: Array<{
    role?: string | null;
    name?: string | null;
  }>;
};

type FootballDataTeamStatistics = Record<string, number | string | null>;

type FootballDataTeamMatchesEnvelope = {
  matches?: FootballDataMatch[];
};

type FootballDataStandingsEnvelope = {
  standings?: Array<{
    type?: string | null;
    table?: Array<{
      position?: number | null;
      team?: {
        id?: number | null;
        name?: string | null;
      };
      points?: number | null;
      goalDifference?: number | null;
      playedGames?: number | null;
    }>;
  }>;
};

type FootballDataPlayerRef = {
  id?: number | null;
  name?: string | null;
  position?: string | null;
};

type FootballDataLineupEntry = {
  id?: number | null;
  name?: string | null;
  position?: string | null;
  shirtNumber?: number | null;
};

const leagueAliases: Array<{ code: string; terms: string[] }> = [
  { code: "PL", terms: ["pl", "premier", "premier league", "english", "england", "epl"] },
  { code: "PD", terms: ["pd", "la liga", "laliga", "spanish", "spain", "primera division"] },
  { code: "SA", terms: ["sa", "serie a", "italy", "italian"] },
  { code: "BL1", terms: ["bl1", "bundesliga", "germany", "german"] },
  { code: "FL1", terms: ["fl1", "ligue 1", "france", "french"] },
  { code: "TSL", terms: ["tsl", "super lig", "superlig", "turkish", "turkey", "turkish league"] },
  {
    code: "CL",
    terms: [
      "cl",
      "ucl",
      "champions league",
      "uefa champions league"
    ]
  },
  {
    code: "EL",
    terms: [
      "el",
      "uel",
      "europa league",
      "uefa europa league"
    ]
  },
  {
    code: "WC",
    terms: [
      "wc",
      "world cup",
      "fifa world cup",
      "fifa",
      "international stage"
    ]
  }
];

const canonicalCompetitionNames: Record<string, string> = {
  PL: "Premier League",
  PD: "La Liga",
  SA: "Serie A",
  BL1: "Bundesliga",
  FL1: "Ligue 1",
  TSL: "Turkish League",
  CL: "UEFA Champions League",
  EL: "UEFA Europa League",
  WC: "FIFA World Cup"
};

export class FootballDataClient {
  async searchFixtures(query: MatchSearchQuery) {
    return (await this.searchFixturesWithDiagnostics(query)).fixtures;
  }

  async searchFixturesWithDiagnostics(query: MatchSearchQuery): Promise<FootballDataSearchResult> {
    if (!hasFootballDataKey()) {
      return { fixtures: [], diagnostics: [] };
    }

    const competitionCodes = resolveCompetitionCodes(query.league);
    if (competitionCodes.length === 0) {
      return { fixtures: [], diagnostics: [] };
    }

    const fixtures: NormalizedFixture[] = [];
    const diagnostics: FootballDataProviderDiagnostic[] = [];
    for (const competitionCode of competitionCodes.slice(0, 3)) {
      const params = new URLSearchParams();
      params.set("status", "SCHEDULED,TIMED");

      if (query.date) {
        params.set("date", query.date);
      } else {
        const now = new Date();
        params.set("dateFrom", formatDate(now));
        params.set("dateTo", formatDate(addDays(now, footballDataDefaultUpcomingDays)));
      }

      const endpoint = `competitions/${encodeURIComponent(competitionCode)}/matches?${params.toString()}`;
      const fetched = await this.requestSearchEnvelope(endpoint, competitionCode);
      diagnostics.push(fetched.diagnostic);
      if (!fetched.payload) {
        continue;
      }

      const providerWarnings = fetched.diagnostic.warnings.map((message) => ({
        endpoint,
        provider: providerKeys.footballData,
        message,
        degradedAt: new Date().toISOString()
      }));
      const normalized = (fetched.payload.matches ?? [])
        .map((match) =>
          normalizeMatch(match, {
            endpoint,
            competitionCode,
            date: query.date ?? null,
            dateFrom: params.get("dateFrom"),
            dateTo: params.get("dateTo"),
            providerStatus: fetched.diagnostic.status,
            providerStatusCode: fetched.diagnostic.statusCode ?? null,
            lastUpdated: latestLastUpdated(fetched.payload?.matches ?? []),
            normalizedFixtureCount: fetched.diagnostic.normalizedFixtureCount ?? 0,
            warnings: fetched.diagnostic.warnings
          }, providerWarnings)
        )
        .filter((match): match is NormalizedFixture => match !== null)
        .filter((match) => {
          if (!query.q) {
            return true;
          }

          const search = query.q.toLowerCase();
          return (
            match.homeTeam.toLowerCase().includes(search) ||
            match.awayTeam.toLowerCase().includes(search)
          );
        })
        .filter((match) => {
          if (!query.league) {
            return true;
          }

          const requestedCodes = resolveCompetitionCodes(query.league);
          if (requestedCodes.length > 0) {
            return match.leagueId ? requestedCodes.includes(match.leagueId) : true;
          }

          return match.league.toLowerCase().includes(query.league.toLowerCase());
        });
      fixtures.push(...normalized);
      const diagnostic = diagnostics[diagnostics.length - 1];
      if (diagnostic) {
        diagnostic.normalizedFixtureCount = normalized.length;
      }
    }

    return { fixtures, diagnostics };
  }

  async getFixtureById(externalMatchId: string) {
    if (!hasFootballDataKey()) {
      return null;
    }

    const payload = await this.request<FootballDataMatch>(`matches/${encodeURIComponent(externalMatchId)}`);
    return normalizeMatch(payload);
  }

  async getTeamForm(
    teamId: string,
    teamName: string,
    homeAwayFlag: "home" | "away",
    season?: number | null,
    kickoffAt?: Date | null
  ) {
    if (!hasFootballDataKey()) {
      return null;
    }

    const hasKickoffCutoff = isValidDate(kickoffAt);
    const candidateLimit = hasKickoffCutoff ? footballDataFormCandidateLimit : 20;
    const allMatches = selectMatchesBeforeKickoff(
      await this.getRecentTeamMatches(teamId, season, candidateLimit, kickoffAt),
      kickoffAt
    );
    const numericTeamId = Number(teamId);
    const preferredMatches = allMatches.filter((match) =>
      homeAwayFlag === "home"
        ? match.homeTeam?.id === numericTeamId
        : match.awayTeam?.id === numericTeamId
    );
    const recentMatches =
      preferredMatches.length >= 3
        ? preferredMatches.slice(0, 5)
        : mergeUniqueMatches(preferredMatches, allMatches).slice(0, 5);

    const formSample = recentMatches
      .map((match) => toTeamMatchSample(match, Number(teamId)))
      .filter((match): match is TeamMatchSample => match !== null)
      .slice(0, 5);

    if (formSample.length === 0) {
      return null;
    }

    return {
      teamId,
      teamName,
      last5Results: formSample.map((item) => item.result),
      avgGoalsScored: average(formSample.map((item) => item.goalsFor)),
      avgGoalsConceded: average(formSample.map((item) => item.goalsAgainst)),
      homeAwayFlag,
      strengthRating: normalizedStrengthRating(formSample.map((item) => item.result)),
      lastMatchAt: recentMatches[0]?.utcDate ? new Date(recentMatches[0].utcDate) : null
    } satisfies NormalizedTeamForm;
  }

  async getCompetitionStandings(competitionCode: string, season?: number | null) {
    if (!hasFootballDataKey()) {
      return [] as NormalizedTeamStanding[];
    }

    const params = new URLSearchParams();
    if (season) {
      params.set("season", String(season));
    }

    const suffix = params.size > 0 ? `?${params.toString()}` : "";
    const payload = await this.request<FootballDataStandingsEnvelope>(
      `competitions/${encodeURIComponent(competitionCode)}/standings${suffix}`
    );

    const overallTable =
      payload.standings?.find((item) => (item.type ?? "").toUpperCase() === "TOTAL")?.table ??
      payload.standings?.[0]?.table ??
      [];

    return overallTable.flatMap((row) => {
        const teamName = row.team?.name?.trim();
        const position = row.position ?? null;
        const points = row.points ?? null;
        const goalDifference = row.goalDifference ?? null;
        const matchesPlayed = row.playedGames ?? null;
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

  async getRecentLineupHistory(
    teamId: string,
    teamName: string,
    season?: number | null,
    limit = 5
  ) {
    if (!hasFootballDataKey()) {
      return [] as NormalizedLineupAppearance[];
    }

    const params = new URLSearchParams();
    params.set("status", "FINISHED");
    params.set("limit", String(limit));
    if (season) {
      params.set("season", String(season));
    }

    const payload = await this.request<FootballDataTeamMatchesEnvelope>(
      `teams/${encodeURIComponent(teamId)}/matches?${params.toString()}`,
      {
        "X-Unfold-Lineups": "true",
        "X-Unfold-Subs": "true"
      }
    );

    return (payload.matches ?? []).flatMap((match) =>
      toTeamLineupAppearances(match, Number(teamId), teamName)
    );
  }

  private async request<T>(path: string, extraHeaders?: Record<string, string>) {
    assertFootballDataRateLimit();
    const url = new URL(stripLeadingSlashes(path), ensureTrailingSlash(env.FOOTBALL_DATA_BASE_URL));
    const response = await fetch(url, {
      headers: {
        "X-Auth-Token": env.FOOTBALL_DATA_API_KEY ?? "",
        ...(extraHeaders ?? {})
      }
    });

    if (!response.ok) {
      throw new FootballDataRequestError(response.status, `football-data request failed: ${response.status} ${response.statusText}`);
    }

    return (await response.json()) as T;
  }

  private async requestSearchEnvelope(endpoint: string, competitionCode: string) {
    try {
      const payload = await this.request<FootballDataSearchEnvelope>(endpoint);
      const warnings: string[] = [];
      if (!Array.isArray(payload.matches)) {
        warnings.push("football-data search returned a malformed payload without a matches array.");
      } else if (payload.matches.length === 0) {
        warnings.push("football-data search returned an empty matches array.");
      }

      return {
        payload: Array.isArray(payload.matches) ? payload : { matches: [] },
        diagnostic: {
          provider: providerKeys.footballData,
          endpoint,
          competitionCode,
          status: warnings.length > 0 ? "degraded" : "healthy",
          lastUpdated: latestLastUpdated(payload.matches ?? []),
          normalizedFixtureCount: Array.isArray(payload.matches) ? payload.matches.length : 0,
          warnings
        } satisfies FootballDataProviderDiagnostic
      };
    } catch (error) {
      if (error instanceof FootballDataRequestError && (error.statusCode === 404 || error.statusCode === 429)) {
        return {
          payload: null,
          diagnostic: {
            provider: providerKeys.footballData,
            endpoint,
            competitionCode,
            status: "degraded",
            statusCode: error.statusCode,
            normalizedFixtureCount: 0,
            warnings: [error.message]
          } satisfies FootballDataProviderDiagnostic
        };
      }

      if (error instanceof FootballDataRateLimitError) {
        return {
          payload: null,
          diagnostic: {
            provider: providerKeys.footballData,
            endpoint,
            competitionCode,
            status: "degraded",
            normalizedFixtureCount: 0,
            warnings: [error.message]
          } satisfies FootballDataProviderDiagnostic
        };
      }

      if (error instanceof SyntaxError) {
        return {
          payload: null,
          diagnostic: {
            provider: providerKeys.footballData,
            endpoint,
            competitionCode,
            status: "degraded",
            normalizedFixtureCount: 0,
            warnings: ["football-data search returned malformed JSON."]
          } satisfies FootballDataProviderDiagnostic
        };
      }

      throw error;
    }
  }

  private async getRecentTeamMatches(
    teamId: string,
    season: number | null | undefined,
    limit: number,
    kickoffAt?: Date | null
  ) {
    const params = new URLSearchParams();
    params.set("status", "FINISHED");
    params.set("limit", String(limit));
    if (season && !isValidDate(kickoffAt)) {
      params.set("season", String(season));
    }
    if (isValidDate(kickoffAt)) {
      params.set("dateFrom", formatDate(addDays(kickoffAt, -400)));
      params.set("dateTo", formatDate(kickoffAt));
    }

    const payload = await this.request<FootballDataTeamMatchesEnvelope>(
      `teams/${encodeURIComponent(teamId)}/matches?${params.toString()}`
    );

    return payload.matches ?? [];
  }
}

export class FootballDataRequestError extends Error {
  constructor(
    readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "FootballDataRequestError";
  }
}

export class FootballDataRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FootballDataRateLimitError";
  }
}

function normalizeMatch(
  match: FootballDataMatch,
  footballDataMetadata?: JsonObject,
  healthWarnings?: NonNullable<NormalizedFixture["sourceHealthWarnings"]>
): NormalizedFixture | null {
  const matchId = match.id;
  const homeTeam = match.homeTeam?.name;
  const awayTeam = match.awayTeam?.name;
  const competitionName = match.competition?.name;
  if (!matchId || !homeTeam || !awayTeam || !competitionName || !match.utcDate) {
    return null;
  }

  const referee = match.referees?.find((person) => person.role === "REFEREE")?.name ?? null;
  const seasonStartYear = match.season?.startDate ? new Date(match.season.startDate).getUTCFullYear() : null;
  const venue = normalizeOptionalString(match.venue);
  const country = normalizeOptionalString(match.area?.name);
  const lastUpdated = match.lastUpdated ?? null;

  const providerMetadata: JsonObject = {
    lastUpdated,
    matchDay: match.matchday ?? null,
    stage: match.stage ?? null
  };
  const sourcePayload: JsonObject = footballDataMetadata
    ? {
        raw: match as unknown as JsonObject,
        footballData: footballDataMetadata
      }
    : match as unknown as JsonObject;

  return {
    matchId: `${providerKeys.footballData}:${matchId}`,
    provider: providerKeys.footballData,
    externalMatchId: String(matchId),
    date: new Date(match.utcDate),
    kickoffTimezone: "UTC",
    league: normalizeCompetitionName(match.competition?.code, competitionName),
    leagueId: match.competition?.code ?? (match.competition?.id ? String(match.competition.id) : null),
    country,
    season: seasonStartYear,
    status: match.status ?? match.stage ?? null,
    homeTeam,
    homeTeamId: match.homeTeam?.id ? String(match.homeTeam.id) : null,
    awayTeam,
    awayTeamId: match.awayTeam?.id ? String(match.awayTeam.id) : null,
    venue,
    venueCity: null,
    venueCountry: country,
    referee,
    stats: normalizeFootballDataStats(match),
    sourcePayload,
    ...(healthWarnings?.length ? { sourceHealthWarnings: healthWarnings } : {}),
    providerMetadata
  };
}

function normalizeFootballDataStats(match: FootballDataMatch) {
  const homeStats = match.statistics?.home ?? match.homeTeam?.statistics ?? null;
  const awayStats = match.statistics?.away ?? match.awayTeam?.statistics ?? null;
  const attendance = normalizeAttendance(match.attendance);
  if (!homeStats && !awayStats && attendance === null) {
    return null;
  }

  const homeYellowCards = firstStatNumber(homeStats, [
    "yellow_cards",
    "yellowCards"
  ]);
  const awayYellowCards = firstStatNumber(awayStats, [
    "yellow_cards",
    "yellowCards"
  ]);
  const homeRedCards = firstStatNumber(homeStats, [
    "red_cards",
    "redCards"
  ]);
  const awayRedCards = firstStatNumber(awayStats, [
    "red_cards",
    "redCards"
  ]);

  return {
    homeGoals: match.score?.fullTime?.home ?? null,
    awayGoals: match.score?.fullTime?.away ?? null,
    homeCorners: firstStatNumber(homeStats, ["corner_kicks", "cornerKicks"]),
    awayCorners: firstStatNumber(awayStats, ["corner_kicks", "cornerKicks"]),
    homeCards: combineCards(homeYellowCards, homeRedCards),
    awayCards: combineCards(awayYellowCards, awayRedCards),
    homeShots: firstStatNumber(homeStats, ["shots", "total_shots", "totalShots"]),
    awayShots: firstStatNumber(awayStats, ["shots", "total_shots", "totalShots"]),
    homeShotsOnTarget: firstStatNumber(homeStats, ["shots_on_goal", "shotsOnGoal", "shots_on_target", "shotsOnTarget"]),
    awayShotsOnTarget: firstStatNumber(awayStats, ["shots_on_goal", "shotsOnGoal", "shots_on_target", "shotsOnTarget"]),
    homeYellowCards,
    awayYellowCards,
    homeRedCards,
    awayRedCards,
    attendance
  } satisfies NormalizedMatchStats;
}

function normalizeAttendance(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  if (typeof value === "string") {
    const parsed = Number(value.replace(/[^\d.]/g, ""));
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed);
    }
  }
  return null;
}

function firstStatNumber(
  stats: FootballDataTeamStatistics | null | undefined,
  keys: string[]
) {
  if (!stats) {
    return null;
  }

  for (const key of keys) {
    const value = stats[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }

  return null;
}

function combineCards(yellowCards: number | null, redCards: number | null) {
  if (yellowCards === null && redCards === null) {
    return null;
  }

  return (yellowCards ?? 0) + (redCards ?? 0);
}

function resolveCompetitionCodes(league?: string) {
  if (!league?.trim()) {
    return [];
  }

  const normalized = normalizeLeagueText(league);
  const supportedCodes = new Set(
    env.FREE_FIXTURE_COMPETITIONS.split(",")
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean)
  );
  if (/^[A-Z0-9,]+$/.test(league.trim())) {
    const exactMatches = league
      .split(",")
      .map((value) => value.trim().toUpperCase())
      .filter((value) => supportedCodes.has(value))
      .filter(Boolean);

    if (exactMatches.length > 0) {
      return [...new Set(exactMatches)].slice(0, 3);
    }
  }

  const matched = leagueAliases
    .filter((entry) => supportedCodes.has(entry.code))
    .filter((entry) => entry.terms.some((term) => normalized.includes(term)))
    .map((entry) => entry.code);

  if (matched.length > 0) {
    return [...new Set(matched)].slice(0, 3);
  }

  return [];
}

function normalizeLeagueText(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function normalizeOptionalString(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function normalizeCompetitionName(code: string | null | undefined, name: string) {
  const normalizedCode = code?.trim().toUpperCase();
  if (normalizedCode && canonicalCompetitionNames[normalizedCode]) {
    return canonicalCompetitionNames[normalizedCode];
  }

  return name;
}

function latestLastUpdated(matches: FootballDataMatch[]) {
  const values = matches
    .map((match) => match.lastUpdated)
    .filter((value): value is string => Boolean(value));
  return values.sort().at(-1) ?? null;
}

type TeamMatchSample = {
  result: "W" | "D" | "L";
  goalsFor: number;
  goalsAgainst: number;
};

function toTeamMatchSample(match: FootballDataMatch, teamId: number): TeamMatchSample | null {
  const homeId = match.homeTeam?.id;
  const awayId = match.awayTeam?.id;
  const homeGoals = match.score?.fullTime?.home;
  const awayGoals = match.score?.fullTime?.away;

  if (!homeId || !awayId || homeGoals == null || awayGoals == null) {
    return null;
  }

  const isHomeTeam = homeId === teamId;
  const isAwayTeam = awayId === teamId;
  if (!isHomeTeam && !isAwayTeam) {
    return null;
  }

  const goalsFor = isHomeTeam ? homeGoals : awayGoals;
  const goalsAgainst = isHomeTeam ? awayGoals : homeGoals;
  const result =
    goalsFor > goalsAgainst ? "W" : goalsFor < goalsAgainst ? "L" : "D";

  return { result, goalsFor, goalsAgainst };
}

function mergeUniqueMatches(primary: FootballDataMatch[], fallback: FootballDataMatch[]) {
  const merged: FootballDataMatch[] = [];
  const seen = new Set<number>();

  for (const item of [...primary, ...fallback]) {
    const id = item.id;
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    merged.push(item);
  }

  return merged;
}

function selectMatchesBeforeKickoff(
  matches: FootballDataMatch[],
  kickoffAt?: Date | null
) {
  const cutoff = isValidDate(kickoffAt) ? kickoffAt.getTime() : null;

  return matches
    .filter((match) => {
      if (cutoff === null) {
        return true;
      }

      const matchTime = match.utcDate ? Date.parse(match.utcDate) : Number.NaN;
      return Number.isFinite(matchTime) && matchTime < cutoff;
    })
    .sort((left, right) => matchTimestamp(right) - matchTimestamp(left));
}

function matchTimestamp(match: FootballDataMatch) {
  const timestamp = match.utcDate ? Date.parse(match.utcDate) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function toTeamLineupAppearances(
  match: FootballDataMatch,
  teamId: number,
  teamName: string
) {
  const matchId = match.id ? String(match.id) : null;
  const matchDate = match.utcDate ? new Date(match.utcDate) : null;
  if (!matchDate) {
    return [] as NormalizedLineupAppearance[];
  }

  const isHome = match.homeTeam?.id === teamId;
  const isAway = match.awayTeam?.id === teamId;
  if (!isHome && !isAway) {
    return [] as NormalizedLineupAppearance[];
  }

  const lineup = resolveLineup(match, isHome ? "home" : "away");
  if (lineup.length === 0) {
    return [];
  }

  const substitutionMap = buildSubstitutionMinutes(match, teamId);
  return lineup.map((player: FootballDataLineupEntry) => {
    const key = playerLookupKey(player.name ?? "");
    const substitution = substitutionMap.get(key);
    const baseAppearance: NormalizedLineupAppearance = {
      teamId: String(teamId),
      teamName,
      matchId,
      matchDate,
      playerName: player.name ?? "Unknown player",
      position: player.position ?? null,
      started: true,
      minutesPlayed: clampMinutes(substitution?.minutesPlayed ?? 90),
      source: providerKeys.footballData
    };

    return substitution
      ? {
          ...baseAppearance,
          metadata: {
            subbedInMinute: substitution.subbedInMinute,
            subbedOutMinute: substitution.subbedOutMinute
          }
        }
      : baseAppearance;
  });
}

function resolveLineup(match: FootballDataMatch, side: "home" | "away") {
  if (match.lineups?.[side]?.length) {
    return match.lineups[side] ?? [];
  }
  return side === "home"
    ? match.homeTeamLineup ?? []
    : match.awayTeamLineup ?? [];
}

function buildSubstitutionMinutes(match: FootballDataMatch, teamId: number) {
  const map = new Map<
    string,
    { subbedInMinute: number | null; subbedOutMinute: number | null; minutesPlayed: number }
  >();

  for (const substitution of match.substitutions ?? []) {
    if (substitution.team?.id !== teamId) {
      continue;
    }

    const minute = substitution.minute ?? null;
    const playerIn = substitution.playerIn ?? substitution.replacement ?? null;
    const playerOut = substitution.playerOut ?? substitution.replaced ?? null;

    if (playerIn?.name) {
      map.set(playerLookupKey(playerIn.name), {
        subbedInMinute: minute,
        subbedOutMinute: null,
        minutesPlayed: clampMinutes(90 - Math.max(minute ?? 90, 0))
      });
    }

    if (playerOut?.name) {
      map.set(playerLookupKey(playerOut.name), {
        subbedInMinute: null,
        subbedOutMinute: minute,
        minutesPlayed: clampMinutes(minute ?? 90)
      });
    }
  }

  return map;
}

function playerLookupKey(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ");
}

function clampMinutes(value: number) {
  return Math.max(0, Math.min(120, Math.round(value)));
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

function hasFootballDataKey() {
  return Boolean(env.FOOTBALL_DATA_API_KEY?.trim());
}

export function getFootballDataRateLimitSnapshot(now = Date.now()) {
  pruneExpiredFootballDataRequests(now);
  const usedRequests = footballDataRequestTimestamps.length;
  const oldestRequest = footballDataRequestTimestamps[0];
  const resetsInSeconds =
    oldestRequest === undefined ? 0 : Math.max(0, Math.ceil((footballDataWindowMs - (now - oldestRequest)) / 1000));

  return {
    provider: providerKeys.footballData,
    configured: hasFootballDataKey(),
    windowSeconds: Math.floor(footballDataWindowMs / 1000),
    maxRequests: footballDataMaxRequestsPerWindow,
    usedRequests,
    remainingRequests: Math.max(0, footballDataMaxRequestsPerWindow - usedRequests),
    resetsInSeconds,
    withinLimit: usedRequests < footballDataMaxRequestsPerWindow
  };
}

function addDays(value: Date, days: number) {
  const copy = new Date(value);
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

function formatDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

function isValidDate(value: Date | null | undefined): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function ensureTrailingSlash(value: string) {
  return value.endsWith("/") ? value : `${value}/`;
}

function stripLeadingSlashes(value: string) {
  return value.replace(/^\/+/, "");
}

function assertFootballDataRateLimit(now = Date.now()) {
  pruneExpiredFootballDataRequests(now);

  if (footballDataRequestTimestamps.length >= footballDataMaxRequestsPerWindow) {
    throw new FootballDataRateLimitError(
      "football-data free-tier protection is active. Please wait a moment before requesting another live fixture sync."
    );
  }

  footballDataRequestTimestamps.push(now);
}

function pruneExpiredFootballDataRequests(now: number) {
  while (
    footballDataRequestTimestamps.length > 0 &&
    footballDataRequestTimestamps[0] !== undefined &&
    now - footballDataRequestTimestamps[0] >= footballDataWindowMs
  ) {
    footballDataRequestTimestamps.shift();
  }
}

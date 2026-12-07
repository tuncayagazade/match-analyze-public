import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function main() {
  loadLocalEnv();

  const { loadEnv } = await import("@match-analyze/config");
  const { MatchRepository } = await import("@match-analyze/db");
  const {
    FootballDataClient,
    FootballDataRateLimitError,
    FootballDataRequestError,
    footballDataMaxRequestsPerWindow
  } = await import(
    "../../apps/api/src/services/providers/football-data-client.js"
  );
  const { ApiFootballClient } = await import(
    "../../apps/api/src/services/providers/api-football-client.js"
  );
  const { UnderstatClient } = await import(
    "../../apps/api/src/services/providers/understat-client.js"
  );

  const env = loadEnv();
  const repository = new MatchRepository();
  const apiFootball = new ApiFootballClient();
  const footballData = new FootballDataClient();
  const understat = new UnderstatClient();
  const args = parseArgs(process.argv.slice(2));
  const competitions =
    args.competitions.length > 0 ? args.competitions : defaultCompetitions(env);
  const season = args.season ?? inferCurrentSeasonStartYear(new Date());
  const lineupBudget = resolveLineupBudget(
    args,
    competitions.length,
    footballDataMaxRequestsPerWindow
  );
  const syncedAt = new Date();

  console.log(`Refreshing free data for competitions: ${competitions.join(", ")}`);
  console.log(`Using season start year: ${season}`);
  console.log(`Lineup refresh budget: ${lineupBudget} teams this run.`);

  let totalMetricWrites = 0;
  let totalLineupWrites = 0;
  let totalLineupTeamsRefreshed = 0;
  const metricsByCompetition = new Map<
    string,
    Map<
      string,
      {
        teamName: string;
        xgFor: number;
        xgAgainst: number;
        sampleSize: number | null | undefined;
        source: string;
      }
    >
  >();
  const lineupCandidates: Array<{
    teamId: string | null;
    teamName: string;
    season: number | null;
    competitionCode: string;
  }> = [];

  for (const competitionCode of competitions) {
    try {
      const metrics = await understat.getCompetitionTeamMetrics(competitionCode, season);
      metricsByCompetition.set(
        competitionCode,
        new Map(
          metrics.map((metric) => [
            normalizeTeamKey(metric.teamName),
            {
              teamName: metric.teamName,
              xgFor: metric.xgFor,
              xgAgainst: metric.xgAgainst,
              sampleSize: metric.sampleSize,
              source: metric.source
            }
          ])
        )
      );
      for (const metric of metrics) {
        await repository.upsertTeamSeasonMetric({
          ...metric,
          competition: metric.competition ?? competitionCode,
          syncedAt,
          metadata: {
            refreshedBy: "refresh-free-data",
            competitionCode
          }
        });
        totalMetricWrites += 1;
      }

      console.log(
        `${competitionCode}: stored ${metrics.length} team xG metric rows from free sources.`
      );
    } catch (error) {
      console.warn(
        `${competitionCode}: xG refresh failed from free source. ${formatError(error)}`
      );
    }

    if (!env.FOOTBALL_DATA_API_KEY?.trim()) {
      console.log(
        `${competitionCode}: skipping lineup-history refresh because FOOTBALL_DATA_API_KEY is not configured.`
      );
      continue;
    }

    try {
      const fixtures = await footballData.searchFixtures({ league: competitionCode });
      const teams = dedupeTeams(fixtures, competitionCode, season).filter((team) => team.teamId);
      lineupCandidates.push(...teams);
      console.log(
        `${competitionCode}: queued ${teams.length} lineup candidates from upcoming fixtures.`
      );

      const metricsForCompetition = metricsByCompetition.get(competitionCode) ?? new Map();
      for (const team of teams) {
        const matchedMetric = metricsForCompetition.get(normalizeTeamKey(team.teamName));
        if (!matchedMetric) {
          continue;
        }

        const teamProfile = await computeTeamProfileFromRecentMatches(
          repository,
          team.teamId,
          team.teamName,
          syncedAt,
          matchedMetric.xgFor,
          matchedMetric.xgAgainst
        );

        await repository.upsertTeamSeasonMetric({
          teamId: team.teamId ?? null,
          teamName: team.teamName,
          season: team.season ?? season,
          competition: competitionCode,
          competitionCode,
          xgFor: matchedMetric.xgFor,
          xgAgainst: matchedMetric.xgAgainst,
          sampleSize: matchedMetric.sampleSize ?? null,
          source: matchedMetric.source,
          syncedAt,
          metadata: {
            refreshedBy: "refresh-free-data",
            competitionCode,
            linkedTeamName: matchedMetric.teamName,
            teamProfile
          }
        });
        totalMetricWrites += 1;
      }
    } catch (error) {
      console.warn(
        `${competitionCode}: skipping fixture-driven profile and lineup candidate refresh. ${formatError(error)}`
      );
    }
  }

  if (env.FOOTBALL_DATA_API_KEY?.trim() && lineupBudget > 0 && lineupCandidates.length > 0) {
    const plannedTeams = await selectLineupTeamsForRefresh(
      repository,
      lineupCandidates,
      lineupBudget
    );

    if (plannedTeams.length === 0) {
      console.log("Lineup refresh: no eligible teams were selected for this run.");
    } else {
      console.log(
        `Lineup refresh: targeting ${plannedTeams.length} teams this run (${plannedTeams.map((team) => `${team.teamName} [${team.competitionCode}]`).join(", ")}).`
      );
    }

    for (const team of plannedTeams) {
      if (!team.teamId) {
        continue;
      }

      try {
        const refreshed = await refreshLineupHistoryForTeam({
          repository,
          apiFootball,
          footballData,
          team,
          season,
          syncedAt
        });

        if (refreshed.rowCount > 0) {
          totalLineupWrites += refreshed.rowCount;
          totalLineupTeamsRefreshed += 1;
          console.log(
            `${team.competitionCode}: refreshed ${team.teamName} lineup history with ${refreshed.rowCount} rows from ${refreshed.provider}.`
          );
        } else {
          console.log(
            `${team.competitionCode}: lineup refresh completed for ${team.teamName} with 0 rows (${refreshed.reason}).`
          );
        }
      } catch (error) {
        if (
          error instanceof FootballDataRateLimitError ||
          (error instanceof FootballDataRequestError &&
            [403, 429].includes(error.statusCode))
        ) {
          console.warn(
            `Lineup refresh paused after ${totalLineupTeamsRefreshed} teams because football-data free-tier limits were reached. Rerun later or lower --lineup-teams.`
          );
          break;
        }

        console.warn(
          `${team.competitionCode}: lineup refresh skipped for ${team.teamName}. ${formatError(error)}`
        );
      }
    }
  } else if (env.FOOTBALL_DATA_API_KEY?.trim() && lineupBudget <= 0) {
    console.log(
      "Lineup refresh skipped because the current competition set already consumes the football-data free request budget. Narrow --competitions or pass --lineup-teams explicitly on a smaller run."
    );
  }

  console.log(
    `Free-data refresh complete. xG rows written: ${totalMetricWrites}. Lineup rows written: ${totalLineupWrites}. Lineup teams refreshed: ${totalLineupTeamsRefreshed}.`
  );
}

type ParsedArgs = {
  competitions: string[];
  season?: number;
  lineupTeams?: number;
};

type LineupRefreshCandidate = {
  teamId: string | null;
  teamName: string;
  season: number | null;
  competitionCode: string;
};

type LineupSyncStateLookup = {
  findLatestLineupSyncStates(input: {
    source: string;
    teams: Array<{
      teamId?: string | null;
      teamName: string;
    }>;
  }): Promise<
    Array<{
      teamId: string | null;
      teamName: string;
      syncedAt: Date | null;
    }>
  >;
  upsertTeamLineupSyncState(input: {
    source: string;
    teamId?: string | null;
    teamName: string;
    competitionCode?: string | null;
    season?: number | null;
    lastAttemptAt: Date;
    lastSuccessAt?: Date | null;
    lastRowCount: number;
    metadata?: unknown;
  }): Promise<unknown>;
  replaceTeamLineupAppearances(input: {
    teamId?: string | null;
    teamName: string;
    source: string;
    appearances: Array<{
      teamId?: string | null;
      teamName: string;
      matchId?: string | null;
      matchDate: Date;
      playerName: string;
      position?: string | null;
      started: boolean;
      minutesPlayed: number;
      source: string;
      syncedAt?: Date | null;
      metadata?: unknown;
    }>;
  }): Promise<void>;
};

type ApiFootballLineupLookup = {
  getCompetitionCoverage(
    leagueId: string,
    season?: number | null
  ): Promise<{
    lineups?: boolean;
  } | null>;
  getRecentLineupHistory(
    teamId: string,
    teamName: string,
    season?: number | null,
    limit?: number
  ): Promise<
    Array<{
      teamId?: string | null;
      teamName: string;
      matchId?: string | null;
      matchDate: Date;
      playerName: string;
      position?: string | null;
      started: boolean;
      minutesPlayed: number;
      source: string;
      metadata?: unknown;
    }>
  >;
};

type FootballDataLineupLookup = {
  getRecentLineupHistory(
    teamId: string,
    teamName: string,
    season?: number | null,
    limit?: number
  ): Promise<
    Array<{
      teamId?: string | null;
      teamName: string;
      matchId?: string | null;
      matchDate: Date;
      playerName: string;
      position?: string | null;
      started: boolean;
      minutesPlayed: number;
      source: string;
      metadata?: unknown;
    }>
  >;
};

export async function refreshLineupHistoryForTeam(input: {
  repository: LineupSyncStateLookup;
  apiFootball: ApiFootballLineupLookup;
  footballData: FootballDataLineupLookup;
  team: LineupRefreshCandidate;
  season: number;
  syncedAt: Date;
}) {
  const targetSeason = input.team.season ?? input.season;
  const apiFootballLeagueId = apiFootballLeagueIdByCompetition[input.team.competitionCode];
  const baseMetadata = {
    refreshedBy: "refresh-free-data",
    competitionCode: input.team.competitionCode
  };
  let provider: "api-football" | "football-data" | null = null;
  let rowCount = 0;
  let reason: "success" | "unsupported" | "coverage_false" | "empty_response" | "rate_limited" =
    "unsupported";

  if (apiFootballLeagueId) {
    try {
      const coverage = await input.apiFootball.getCompetitionCoverage(
        apiFootballLeagueId,
        targetSeason
      );
      if (coverage?.lineups === false) {
        reason = "coverage_false";
        await input.repository.upsertTeamLineupSyncState({
          source: "api-football",
          teamId: input.team.teamId ?? null,
          teamName: input.team.teamName,
          competitionCode: input.team.competitionCode,
          season: targetSeason,
          lastAttemptAt: input.syncedAt,
          lastRowCount: 0,
          metadata: { ...baseMetadata, reason }
        });
      } else {
        const appearances = await input.apiFootball.getRecentLineupHistory(
          input.team.teamId ?? "",
          input.team.teamName,
          targetSeason,
          5
        );
        reason = appearances.length > 0 ? "success" : "empty_response";
        await input.repository.upsertTeamLineupSyncState({
          source: "api-football",
          teamId: input.team.teamId ?? null,
          teamName: input.team.teamName,
          competitionCode: input.team.competitionCode,
          season: targetSeason,
          lastAttemptAt: input.syncedAt,
          lastSuccessAt: appearances.length > 0 ? input.syncedAt : null,
          lastRowCount: appearances.length,
          metadata: { ...baseMetadata, reason }
        });

        if (appearances.length > 0) {
          provider = "api-football";
          rowCount = appearances.length;
          await input.repository.replaceTeamLineupAppearances({
            teamId: input.team.teamId ?? null,
            teamName: input.team.teamName,
            source: "api-football",
            appearances: appearances.map((appearance) => ({
              ...appearance,
              syncedAt: input.syncedAt,
              metadata: {
                ...baseMetadata,
                provider: "api-football"
              }
            }))
          });
          return { provider, rowCount, reason };
        }
      }
    } catch (error) {
      reason = isRateLimitedError(error) ? "rate_limited" : "empty_response";
      await input.repository.upsertTeamLineupSyncState({
        source: "api-football",
        teamId: input.team.teamId ?? null,
        teamName: input.team.teamName,
        competitionCode: input.team.competitionCode,
        season: targetSeason,
        lastAttemptAt: input.syncedAt,
        lastRowCount: 0,
        metadata: { ...baseMetadata, reason, error: formatError(error) }
      });
    }
  } else {
    await input.repository.upsertTeamLineupSyncState({
      source: "api-football",
      teamId: input.team.teamId ?? null,
      teamName: input.team.teamName,
      competitionCode: input.team.competitionCode,
      season: targetSeason,
      lastAttemptAt: input.syncedAt,
      lastRowCount: 0,
      metadata: { ...baseMetadata, reason: "unsupported" }
    });
  }

  try {
    const appearances = await input.footballData.getRecentLineupHistory(
      input.team.teamId ?? "",
      input.team.teamName,
      targetSeason,
      5
    );
    reason = appearances.length > 0 ? "success" : "empty_response";
    await input.repository.upsertTeamLineupSyncState({
      source: "football-data",
      teamId: input.team.teamId ?? null,
      teamName: input.team.teamName,
      competitionCode: input.team.competitionCode,
      season: targetSeason,
      lastAttemptAt: input.syncedAt,
      lastSuccessAt: appearances.length > 0 ? input.syncedAt : null,
      lastRowCount: appearances.length,
      metadata: { ...baseMetadata, reason }
    });

    if (appearances.length > 0) {
      provider = "football-data";
      rowCount = appearances.length;
      await input.repository.replaceTeamLineupAppearances({
        teamId: input.team.teamId ?? null,
        teamName: input.team.teamName,
        source: "football-data",
        appearances: appearances.map((appearance) => ({
          ...appearance,
          syncedAt: input.syncedAt,
          metadata: {
            ...baseMetadata,
            provider: "football-data"
          }
        }))
      });
    }
  } catch (error) {
    reason = isRateLimitedError(error) ? "rate_limited" : "empty_response";
    await input.repository.upsertTeamLineupSyncState({
      source: "football-data",
      teamId: input.team.teamId ?? null,
      teamName: input.team.teamName,
      competitionCode: input.team.competitionCode,
      season: targetSeason,
      lastAttemptAt: input.syncedAt,
      lastRowCount: 0,
      metadata: { ...baseMetadata, reason, error: formatError(error) }
    });
    throw error;
  }

  return { provider, rowCount, reason };
}

function parseArgs(argv: string[]): ParsedArgs {
  const competitionIndex = argv.findIndex((value) => value === "--competitions");
  const seasonIndex = argv.findIndex((value) => value === "--season");
  const lineupTeamsIndex = argv.findIndex((value) => value === "--lineup-teams");

  const competitions =
    competitionIndex >= 0 && argv[competitionIndex + 1]
      ? argv[competitionIndex + 1]!
          .split(",")
          .map((value) => value.trim().toUpperCase())
          .filter(Boolean)
      : [];

  const season =
    seasonIndex >= 0 && argv[seasonIndex + 1]
      ? Number(argv[seasonIndex + 1])
      : undefined;

  const lineupTeams =
    lineupTeamsIndex >= 0 && argv[lineupTeamsIndex + 1]
      ? Number(argv[lineupTeamsIndex + 1])
      : undefined;

  return {
    competitions,
    season: Number.isFinite(season) ? season : undefined,
    lineupTeams: Number.isFinite(lineupTeams) ? lineupTeams : undefined
  };
}

function defaultCompetitions(env: { FREE_FIXTURE_COMPETITIONS: string }) {
  return env.FREE_FIXTURE_COMPETITIONS.split(",")
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);
}

function inferCurrentSeasonStartYear(now: Date) {
  const month = now.getUTCMonth() + 1;
  const year = now.getUTCFullYear();
  return month >= 7 ? year : year - 1;
}

async function selectLineupTeamsForRefresh(
  repository: LineupSyncStateLookup,
  teams: LineupRefreshCandidate[],
  budget: number
) {
  const uniqueTeams = dedupeCandidateTeams(teams);
  if (budget <= 0 || uniqueTeams.length === 0) {
    return [] as typeof uniqueTeams;
  }

  const [apiFootballSyncStates, footballDataSyncStates] = await Promise.all([
    repository.findLatestLineupSyncStates({
      source: "api-football",
      teams: uniqueTeams
    }),
    repository.findLatestLineupSyncStates({
      source: "football-data",
      teams: uniqueTeams
    })
  ]);
  const syncStateByTeam = new Map<
    string,
    {
      teamId: string | null;
      teamName: string;
      syncedAt: Date | null;
    }
  >();

  for (const syncState of [...apiFootballSyncStates, ...footballDataSyncStates]) {
    const key = candidateTeamKey(syncState.teamId, syncState.teamName);
    const existing = syncStateByTeam.get(key);
    const existingSyncedAt = existing?.syncedAt?.getTime() ?? 0;
    const nextSyncedAt = syncState.syncedAt?.getTime() ?? 0;
    if (!existing || nextSyncedAt > existingSyncedAt) {
      syncStateByTeam.set(key, syncState);
    }
  }

  return uniqueTeams
    .sort((left, right) => {
      const leftState = syncStateByTeam.get(candidateTeamKey(left.teamId, left.teamName));
      const rightState = syncStateByTeam.get(candidateTeamKey(right.teamId, right.teamName));
      const leftSync = leftState?.syncedAt?.getTime() ?? 0;
      const rightSync = rightState?.syncedAt?.getTime() ?? 0;
      if (leftSync !== rightSync) {
        return leftSync - rightSync;
      }

      if (left.competitionCode !== right.competitionCode) {
        return left.competitionCode.localeCompare(right.competitionCode);
      }

      return left.teamName.localeCompare(right.teamName);
    })
    .slice(0, budget);
}

function dedupeCandidateTeams(
  teams: LineupRefreshCandidate[]
) {
  const deduped = new Map<string, LineupRefreshCandidate>();
  for (const team of teams) {
    const key = candidateTeamKey(team.teamId, team.teamName);
    if (!deduped.has(key)) {
      deduped.set(key, team);
    }
  }
  return [...deduped.values()];
}

function candidateTeamKey(teamId: string | null, teamName: string) {
  return `${teamId ?? "unknown"}:${teamName.trim().toLowerCase()}`;
}

function resolveLineupBudget(
  args: ParsedArgs,
  competitionCount: number,
  maxRequestsPerWindow: number
) {
  if (args.lineupTeams !== undefined) {
    return Math.max(0, Math.floor(args.lineupTeams));
  }

  return Math.max(0, maxRequestsPerWindow - competitionCount);
}

function dedupeTeams(
  fixtures: Array<{
    homeTeamId: string | null;
    homeTeam: string;
    awayTeamId: string | null;
    awayTeam: string;
    season: number | null;
  }>,
  competitionCode: string,
  defaultSeason: number
) {
  const items = new Map<
    string,
    {
      teamId: string | null;
      teamName: string;
      season: number | null;
      competitionCode: string;
    }
  >();

  for (const fixture of fixtures) {
    for (const team of [
      {
        teamId: fixture.homeTeamId,
        teamName: fixture.homeTeam
      },
      {
        teamId: fixture.awayTeamId,
        teamName: fixture.awayTeam
      }
    ]) {
      const key = `${team.teamId ?? team.teamName}:${competitionCode}`;
      if (items.has(key)) {
        continue;
      }
      items.set(key, {
        teamId: team.teamId,
        teamName: team.teamName,
        season: fixture.season ?? defaultSeason,
        competitionCode
      });
    }
  }

  return [...items.values()];
}

async function computeTeamProfileFromRecentMatches(
  repository: {
    findRecentMatchesForTeam(input: {
      teamId?: string | null;
      teamName: string;
      before: Date;
      limit?: number;
    }): Promise<
      Array<{
        homeTeam: string;
        awayTeam: string;
        homeTeamId: string | null;
        awayTeamId: string | null;
        stats: {
          homeGoals: number | null;
          awayGoals: number | null;
          homeShots: number | null;
          awayShots: number | null;
          homeShotsOnTarget: number | null;
          awayShotsOnTarget: number | null;
          homeCorners: number | null;
          awayCorners: number | null;
          homeCards: number | null;
          awayCards: number | null;
          homeFouls: number | null;
          awayFouls: number | null;
        } | null;
      }>
    >;
  },
  teamId: string,
  teamName: string,
  before: Date,
  xgFor: number,
  xgAgainst: number
) {
  const matches = await repository.findRecentMatchesForTeam({
    teamId,
    teamName,
    before,
    limit: 10
  });

  const samples = matches
    .map((match) => {
      if (!match.stats) {
        return null;
      }

      const isHome =
        (match.homeTeamId && match.homeTeamId === teamId) ||
        match.homeTeam.toLowerCase() === teamName.toLowerCase();

      return {
        shotsFor: isHome ? match.stats.homeShots ?? 0 : match.stats.awayShots ?? 0,
        shotsOnTargetFor: isHome
          ? match.stats.homeShotsOnTarget ?? 0
          : match.stats.awayShotsOnTarget ?? 0,
        cornersFor: isHome ? match.stats.homeCorners ?? 0 : match.stats.awayCorners ?? 0,
        cardsFor: isHome ? match.stats.homeCards ?? 0 : match.stats.awayCards ?? 0,
        foulsFor: isHome ? match.stats.homeFouls ?? 0 : match.stats.awayFouls ?? 0
      };
    })
    .filter((sample): sample is NonNullable<typeof sample> => sample !== null);

  const average = (values: number[]) =>
    values.length > 0
      ? values.reduce((sum, value) => sum + value, 0) / values.length
      : 0;

  const avgShots = average(samples.map((sample) => sample.shotsFor));
  const avgShotsOnTarget = average(samples.map((sample) => sample.shotsOnTargetFor));
  const avgCorners = average(samples.map((sample) => sample.cornersFor));
  const avgCards = average(samples.map((sample) => sample.cardsFor));
  const avgFouls = average(samples.map((sample) => sample.foulsFor));

  return {
    attackRating: roundTo(clampToUnit(0.5 + (xgFor - 1.35) / 1.4), 4),
    defenseRating: roundTo(clampToUnit(0.5 + (1.25 - xgAgainst) / 1.4), 4),
    tempoRating: roundTo(
      clampToUnit(0.3 + avgShots / 20 * 0.45 + avgCorners / 7 * 0.15 + avgShotsOnTarget / 6 * 0.1),
      4
    ),
    aggressionRating: roundTo(
      clampToUnit(0.28 + avgCards / 3.5 * 0.35 + avgFouls / 16 * 0.25),
      4
    ),
    setPieceRating: roundTo(
      clampToUnit(0.3 + avgCorners / 7 * 0.45 + avgShotsOnTarget / 6 * 0.05),
      4
    )
  };
}

function normalizeTeamKey(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[.&/_-]+/g, " ")
    .split(/\s+/)
    .filter((token) => token && !["fc", "cf", "club", "the"].includes(token))
    .join(" ");
}

function clampToUnit(value: number) {
  return Math.max(0, Math.min(1, value));
}

function roundTo(value: number, digits: number) {
  return Number(value.toFixed(digits));
}

function loadLocalEnv() {
  const envPath = resolve(process.cwd(), ".env");
  if (!existsSync(envPath)) {
    return;
  }

  const content = readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const delimiterIndex = trimmed.indexOf("=");
    if (delimiterIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, delimiterIndex).trim();
    const value = trimmed.slice(delimiterIndex + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = stripWrappingQuotes(value);
    }
  }
}

function stripWrappingQuotes(value: string) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function formatError(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return "Unknown error";
}

function isRateLimitedError(error: unknown) {
  if (error instanceof Error) {
    return /429|rate[- ]?limit/i.test(error.message);
  }
  return false;
}

const apiFootballLeagueIdByCompetition: Record<string, string> = {
  PL: "39",
  PD: "140",
  SA: "135",
  BL1: "78",
  FL1: "61",
  TSL: "203",
  CL: "2",
  P1: "94",
  N1: "88"
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

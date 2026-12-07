import type {
  InternalScrapeRequest,
  MatchContext,
  ScrapeLineupAppearance,
  ScrapeProviderContext,
  ScrapeTopPlayerSignal,
  TeamProfile,
  ScrapeTeamSeasonMetric
} from "@match-analyze/contracts";
import type { MatchRepository } from "@match-analyze/db";

type PersistedMatch = NonNullable<Awaited<ReturnType<MatchRepository["findById"]>>>;
const MAX_TRUSTED_REST_DAYS = 30;
const MIN_LINEUP_HISTORY_MATCHES = 3;
const MAX_LINEUP_HISTORY_AGE_DAYS = 45;

export async function buildScrapeProviderContext(
  matchRepository: MatchRepository,
  match: PersistedMatch,
  matchContext: MatchContext,
  kickoffAt: Date
): Promise<NonNullable<InternalScrapeRequest["providerContext"]>> {
  const [homeMetric, awayMetric, homeAppearances, awayAppearances] = await Promise.all([
    matchRepository.findLatestTeamSeasonMetric({
      teamId: matchContext.homeTeam.id,
      teamName: matchContext.homeTeam.name,
      season: matchContext.season,
      competition: matchContext.league,
      competitionCode: matchContext.leagueId
    }),
    matchRepository.findLatestTeamSeasonMetric({
      teamId: matchContext.awayTeam.id,
      teamName: matchContext.awayTeam.name,
      season: matchContext.season,
      competition: matchContext.league,
      competitionCode: matchContext.leagueId
    }),
    matchRepository.findRecentLineupAppearances({
      teamId: matchContext.homeTeam.id,
      teamName: matchContext.homeTeam.name,
      before: kickoffAt,
      limit: 180
    }),
    matchRepository.findRecentLineupAppearances({
      teamId: matchContext.awayTeam.id,
      teamName: matchContext.awayTeam.name,
      before: kickoffAt,
      limit: 180
    })
  ]);

  const teamSeasonMetrics: ScrapeTeamSeasonMetric[] = [
    ...(homeMetric
      ? [
          {
            teamSide: "home",
            teamId: homeMetric.teamId ?? null,
            teamName: homeMetric.teamName,
            xgFor: homeMetric.xgFor,
            xgAgainst: homeMetric.xgAgainst,
            sampleSize: homeMetric.sampleSize ?? null,
            source: homeMetric.source,
            syncedAt: homeMetric.syncedAt?.toISOString() ?? null,
            teamProfile: extractMetricTeamProfile(homeMetric.metadata),
            topPlayers: extractMetricTopPlayers(homeMetric.metadata)
          } satisfies ScrapeTeamSeasonMetric
        ]
      : []),
    ...(awayMetric
      ? [
          {
            teamSide: "away",
            teamId: awayMetric.teamId ?? null,
            teamName: awayMetric.teamName,
            xgFor: awayMetric.xgFor,
            xgAgainst: awayMetric.xgAgainst,
            sampleSize: awayMetric.sampleSize ?? null,
            source: awayMetric.source,
            syncedAt: awayMetric.syncedAt?.toISOString() ?? null,
            teamProfile: extractMetricTeamProfile(awayMetric.metadata),
            topPlayers: extractMetricTopPlayers(awayMetric.metadata)
          } satisfies ScrapeTeamSeasonMetric
        ]
      : [])
  ];

  const teamContext = extractSourceTeamContext(match.sources, kickoffAt);
  const homeLineupHistory = reliableLineupHistory(
    dedupeLineupHistory(
      homeAppearances.map((appearance) => toScrapeLineupAppearance("home", appearance))
    ),
    kickoffAt
  );
  const awayLineupHistory = reliableLineupHistory(
    dedupeLineupHistory(
      awayAppearances.map((appearance) => toScrapeLineupAppearance("away", appearance))
    ),
    kickoffAt
  );

  return {
    sources: match.sources.map((source) => ({
      provider: source.provider,
      externalMatchId: source.externalMatchId ?? null,
      lastSyncedAt: source.lastSyncedAt?.toISOString() ?? null,
      dataState: source.dataState,
      coverage: extractSourceCoverage(source.sourcePayload),
      externalPrediction: extractExternalPrediction(source.sourcePayload)
    })),
    teamSeasonMetrics,
    teamContext,
    lineupHistory: {
      home: homeLineupHistory,
      away: awayLineupHistory
    }
  } satisfies ScrapeProviderContext;
}

function extractMetricTeamProfile(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }

  const teamProfile = (metadata as { teamProfile?: unknown }).teamProfile;
  return isTeamProfile(teamProfile) ? teamProfile : null;
}

function extractMetricTopPlayers(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return [];
  }

  const topPlayers = (metadata as { topPlayers?: unknown }).topPlayers;
  if (!Array.isArray(topPlayers)) {
    return [];
  }

  return topPlayers.filter(isTopPlayerSignal);
}

function extractExternalPrediction(sourcePayload: unknown) {
  if (!sourcePayload || typeof sourcePayload !== "object" || Array.isArray(sourcePayload)) {
    return null;
  }

  const externalPrediction = (sourcePayload as { externalPrediction?: unknown }).externalPrediction;
  return externalPrediction && typeof externalPrediction === "object" && !Array.isArray(externalPrediction)
    ? (externalPrediction as Record<string, unknown>)
    : null;
}

function extractSourceTeamContext(
  sources: PersistedMatch["sources"],
  kickoffAt: Date
): ScrapeProviderContext["teamContext"] {
  const resolved: ScrapeProviderContext["teamContext"] = {
    home: null,
    away: null
  };

  for (const source of sources) {
    if (!source.sourcePayload || typeof source.sourcePayload !== "object" || Array.isArray(source.sourcePayload)) {
      continue;
    }

    const teamContextValue = (source.sourcePayload as { teamContext?: unknown }).teamContext;
    if (!teamContextValue || typeof teamContextValue !== "object" || Array.isArray(teamContextValue)) {
      continue;
    }

    const teamContext = teamContextValue as Record<string, unknown>;
    if (!resolved.home && isScrapeTeamContext(teamContext.home)) {
      resolved.home = sanitizeScrapeTeamContext(teamContext.home, kickoffAt);
    }
    if (!resolved.away && isScrapeTeamContext(teamContext.away)) {
      resolved.away = sanitizeScrapeTeamContext(teamContext.away, kickoffAt);
    }
  }

  return resolved;
}

function sanitizeScrapeTeamContext(
  context: NonNullable<ScrapeProviderContext["teamContext"]["home"]>,
  kickoffAt: Date
) {
  const restDays = trustedRestDays(context.restDays, context.lastMatchAt, kickoffAt);
  return {
    ...context,
    lastMatchAt: restDays === null ? null : context.lastMatchAt ?? null,
    restDays
  };
}

function trustedRestDays(
  restDays: number | null | undefined,
  lastMatchAt: string | null | undefined,
  kickoffAt: Date
) {
  const parsedRestDays =
    typeof restDays === "number" && Number.isFinite(restDays) ? Math.floor(restDays) : null;
  if (parsedRestDays !== null) {
    return parsedRestDays <= MAX_TRUSTED_REST_DAYS ? parsedRestDays : null;
  }

  const parsedLastMatch = lastMatchAt ? new Date(lastMatchAt) : null;
  if (!parsedLastMatch || Number.isNaN(parsedLastMatch.getTime())) {
    return null;
  }

  const inferred = Math.max(
    0,
    Math.floor((kickoffAt.getTime() - parsedLastMatch.getTime()) / 86_400_000)
  );
  return inferred <= MAX_TRUSTED_REST_DAYS ? inferred : null;
}

function extractSourceCoverage(sourcePayload: unknown) {
  if (!sourcePayload || typeof sourcePayload !== "object" || Array.isArray(sourcePayload)) {
    return undefined;
  }

  const coverageValue = (sourcePayload as { coverage?: unknown }).coverage;
  if (!coverageValue || typeof coverageValue !== "object" || Array.isArray(coverageValue)) {
    return undefined;
  }

  const coverage = coverageValue as Record<string, unknown>;
  const normalized = {
    events: asBoolean(coverage.events),
    lineups: asBoolean(coverage.lineups),
    statistics: asBoolean(coverage.statistics),
    players: asBoolean(coverage.players),
    predictions: asBoolean(coverage.predictions),
    odds: asBoolean(coverage.odds),
    injuries: asBoolean(coverage.injuries)
  };

  return Object.values(normalized).some((value) => value !== undefined) ? normalized : undefined;
}

function asBoolean(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

function toScrapeLineupAppearance(
  teamSide: "home" | "away",
  appearance: {
    playerName: string;
    position: string | null;
    started: boolean;
    minutesPlayed: number;
    matchDate: Date;
    matchId: string | null;
  source: string;
  metadata: unknown;
  }
) {
  return {
    teamSide,
    playerName: appearance.playerName,
    position: appearance.position ?? null,
    started: appearance.started,
    minutesPlayed: appearance.minutesPlayed,
    matchDate: appearance.matchDate.toISOString(),
    matchId: appearance.matchId ?? null,
    source: appearance.source,
    metadata:
      appearance.metadata && typeof appearance.metadata === "object" && !Array.isArray(appearance.metadata)
        ? (appearance.metadata as Record<string, unknown>)
        : null
  } satisfies ScrapeLineupAppearance;
}

function dedupeLineupHistory(appearances: ScrapeLineupAppearance[]) {
  const deduped = new Map<string, ScrapeLineupAppearance>();

  for (const appearance of appearances) {
    const key = [
      appearance.matchId ?? appearance.matchDate,
      appearance.playerName.trim().toLowerCase()
    ].join("|");
    const existing = deduped.get(key);
    if (!existing || appearance.minutesPlayed > existing.minutesPlayed) {
      deduped.set(key, appearance);
    }
  }

  return [...deduped.values()].sort((left, right) =>
    right.matchDate.localeCompare(left.matchDate)
  );
}

function reliableLineupHistory(appearances: ScrapeLineupAppearance[], kickoffAt: Date) {
  const matchKeys = distinctLineupMatchKeys(appearances);
  if (matchKeys.length < MIN_LINEUP_HISTORY_MATCHES) {
    return [];
  }

  const latestDate = appearances
    .map((appearance) => new Date(appearance.matchDate))
    .filter((value) => !Number.isNaN(value.getTime()))
    .sort((left, right) => right.getTime() - left.getTime())[0];
  if (!latestDate) {
    return [];
  }

  const ageDays = Math.floor((kickoffAt.getTime() - latestDate.getTime()) / 86_400_000);
  if (ageDays > MAX_LINEUP_HISTORY_AGE_DAYS) {
    return [];
  }

  return appearances;
}

function distinctLineupMatchKeys(appearances: ScrapeLineupAppearance[]) {
  return [
    ...new Set(
      appearances.map((appearance) => appearance.matchId ?? appearance.matchDate)
    )
  ];
}

function isTeamProfile(value: unknown): value is TeamProfile {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const profile = value as Record<string, unknown>;
  return [
    "attackRating",
    "defenseRating",
    "tempoRating",
    "aggressionRating",
    "setPieceRating"
  ].every((key) => typeof profile[key] === "number");
}

function isTopPlayerSignal(value: unknown): value is ScrapeTopPlayerSignal {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const signal = value as Record<string, unknown>;
  return (
    typeof signal.playerName === "string" &&
    ["scorer", "assist", "yellow_card", "red_card"].includes(String(signal.kind))
  );
}

function isScrapeTeamContext(value: unknown): value is NonNullable<ScrapeProviderContext["teamContext"]["home"]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const context = value as Record<string, unknown>;
  return (
    (context.teamSide === "home" || context.teamSide === "away") &&
    typeof context.teamName === "string"
  );
}

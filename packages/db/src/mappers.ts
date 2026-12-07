import type {
  DataState,
  MatchContext,
  MatchSourceMetadata,
  MatchWeatherContext,
  TeamFormSnapshot
} from "@match-analyze/contracts";
import type { Prisma } from "@prisma/client";

export const persistedMatchInclude = {
  stats: true,
  forms: {
    orderBy: [{ homeAwayFlag: "asc" }, { syncedAt: "desc" }, { createdAt: "desc" }]
  },
  oddsSnapshots: {
    orderBy: { capturedAt: "desc" },
    take: 200
  },
  predictions: {
    orderBy: { createdAt: "desc" },
    take: 1
  },
  sources: {
    orderBy: [{ isPrimary: "desc" }, { lastSyncedAt: "desc" }]
  }
} satisfies Prisma.MatchInclude;

export type PersistedMatch = Prisma.MatchGetPayload<{
  include: typeof persistedMatchInclude;
}>;

export function getPrimarySource(match: PersistedMatch): PersistedMatch["sources"][number] | null {
  return match.sources.find((source) => source.isPrimary) ?? match.sources[0] ?? null;
}

export function toMatchSourceMetadata(match: PersistedMatch): MatchSourceMetadata {
  const source = getPrimarySource(match);
  return {
    provider: source?.provider ?? "unknown",
    externalMatchId: source?.externalMatchId ?? null,
    lastSyncedAt: source?.lastSyncedAt?.toISOString() ?? null,
    dataState: (source?.dataState ?? "partial") as DataState
  };
}

export function toTeamFormSnapshots(match: PersistedMatch): TeamFormSnapshot[] {
  return match.forms.map((item) => ({
    teamId: item.teamId,
    teamName: item.teamName,
    homeAwayFlag: item.homeAwayFlag,
    last5Results: Array.isArray(item.last5Results) ? item.last5Results.map(String) : [],
    avgGoalsScored: item.avgGoalsScored,
    avgGoalsConceded: item.avgGoalsConceded,
    strengthRating: item.strengthRating ?? null,
    xgFor: item.xgFor ?? null,
    xgAgainst: item.xgAgainst ?? null,
    xgDiff: item.xgDiff ?? null,
    xgSampleSize: item.xgSampleSize ?? null,
    xgSource: (item.xgSource as "provider" | "proxy-shots" | "derived-goals" | null) ?? null,
    syncedAt: item.syncedAt?.toISOString() ?? null,
    provider: item.provider ?? null,
    dataState: item.dataState as DataState
  }));
}

export function toMatchContext(match: PersistedMatch): MatchContext {
  const source = getPrimarySource(match);
  const formStates = match.forms.map((item) => item.dataState as DataState);
  const coverage = {
    baseData: (source?.dataState ?? "partial") as DataState,
    form:
      formStates.length >= 2
        ? formStates.includes("partial")
          ? ("partial" as DataState)
          : formStates.includes("stale")
            ? ("stale" as DataState)
            : ("fresh" as DataState)
        : ("partial" as DataState)
  };

  return {
    matchId: match.id,
    kickoffAt: match.date.toISOString(),
    kickoffTimezone: match.kickoffTimezone ?? null,
    kickoffLocalHour: deriveKickoffLocalHour(match.date, match.kickoffTimezone),
    league: match.league,
    leagueId: match.leagueId ?? null,
    country: match.country ?? null,
    season: match.season ?? null,
    status: match.status ?? null,
    venue: match.venue ?? null,
    venueCity: match.venueCity ?? null,
    venueCountry: match.venueCountry ?? null,
    referee: match.referee ?? null,
    weather: toMatchWeatherContext(match),
    homeTeam: {
      id: match.homeTeamId ?? match.homeTeam,
      name: match.homeTeam
    },
    awayTeam: {
      id: match.awayTeamId ?? match.awayTeam,
      name: match.awayTeam
    },
    source: toMatchSourceMetadata(match),
    coverage,
    oddsCapture: toOddsCaptureStatus(match),
    form: toTeamFormSnapshots(match)
  };
}

function toOddsCaptureStatus(match: PersistedMatch): MatchContext["oddsCapture"] {
  const oddsApiSnapshots = match.oddsSnapshots.filter((snapshot) => snapshot.source.startsWith("the-odds-api:"));
  const phases = [
    ...new Set(
      oddsApiSnapshots
        .map((snapshot) => snapshot.phase)
        .filter((phase): phase is string => typeof phase === "string" && phase.length > 0)
    )
  ];
  const latest = oddsApiSnapshots[0] ?? null;
  return {
    isPrecaptured: phases.some((phase) => ["opening", "movement", "preclose", "closing"].includes(phase)),
    phases,
    lastPhase: latest?.phase ?? null,
    lastCapturedAt: latest?.capturedAt.toISOString() ?? null,
    snapshotCount: oddsApiSnapshots.length
  };
}

function toMatchWeatherContext(match: PersistedMatch): MatchWeatherContext | null {
  const details = isRecord(match.weatherDetails) ? match.weatherDetails : {};
  const venueCapacity = asNumber(details.venueCapacity);
  const attendance = match.stats?.attendance ?? asNumber(details.attendance);
  const occupancyPct =
    attendance !== null && venueCapacity !== null && venueCapacity > 0
      ? Math.min(Math.max(attendance / venueCapacity, 0), 1)
      : null;
  const summary =
    asString(details.summary) ??
    asString(details.description) ??
    match.weather ??
    null;
  const weather: MatchWeatherContext = {
    summary,
    temperatureC: asNumber(details.temperatureC),
    windSpeedMps: asNumber(details.windSpeedMps),
    humidityPct: asNumber(details.humidityPct),
    precipitationMm: asNumber(details.precipitationMm),
    venueLatitude: asNumber(details.venueLatitude) ?? match.venueLatitude ?? null,
    venueLongitude: asNumber(details.venueLongitude) ?? match.venueLongitude ?? null,
    venueCapacity: venueCapacity !== null ? Math.round(venueCapacity) : null,
    venueSurface: asString(details.venueSurface),
    attendance: attendance !== null ? Math.round(attendance) : null,
    occupancyPct,
    crowdRestriction: asString(details.crowdRestriction),
    isBehindClosedDoors: asBoolean(details.isBehindClosedDoors),
    isSameStadiumDerby: asBoolean(details.isSameStadiumDerby),
    venueAltitudeM: asNumber(details.venueAltitudeM),
    venueGeoSource: asString(details.venueGeoSource),
    venueAltitudeSource: asString(details.venueAltitudeSource),
    venueSourceUrls: asStringArray(details.venueSourceUrls),
    capturedAt: match.weatherUpdatedAt?.toISOString() ?? null
  };

  const hasAnyValue = Object.values(weather).some((value) => value !== null && value !== undefined);
  return hasAnyValue ? weather : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asBoolean(value: unknown) {
  return typeof value === "boolean" ? value : null;
}

function asStringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function deriveKickoffLocalHour(date: Date, timezone: string | null | undefined) {
  const zone = asString(timezone);
  if (!zone) {
    return null;
  }

  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      hourCycle: "h23",
      minute: "numeric",
      timeZone: zone
    }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    const minute = Number(parts.find((part) => part.type === "minute")?.value);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
      return null;
    }
    return Math.round((hour + minute / 60) * 100) / 100;
  } catch {
    return null;
  }
}

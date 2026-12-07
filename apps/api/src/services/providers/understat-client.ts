import { loadEnv } from "@match-analyze/config";
import type { NormalizedTeamSeasonMetric } from "./provider-types.js";

const env = loadEnv();

const understatLeagueMap: Record<string, string> = {
  PL: "EPL",
  PD: "La_liga",
  SA: "Serie_A",
  BL1: "Bundesliga",
  FL1: "Ligue_1"
};

type UnderstatTeamMetric = {
  teamName: string;
  matches: number;
  xgFor: number;
  xgAgainst: number;
};

type UnderstatLeaguePayload = {
  teams?: Record<
    string,
    {
      title?: string;
      history?: Array<{
        xG?: string | number | null;
        xGA?: string | number | null;
      }>;
    }
  >;
};

export class UnderstatClient {
  async getCompetitionTeamMetrics(competitionCode: string, season: number) {
    const understatLeague = understatLeagueMap[competitionCode];
    if (!understatLeague) {
      return [] as NormalizedTeamSeasonMetric[];
    }

    const url = new URL(
      `/getLeagueData/${understatLeague}/${season}`,
      env.UNDERSTAT_BASE_URL
    );
    const response = await fetch(url, {
      headers: {
        "X-Requested-With": "XMLHttpRequest",
        Referer: new URL(`/league/${understatLeague}/${season}`, env.UNDERSTAT_BASE_URL).toString()
      }
    });
    if (!response.ok) {
      throw new Error(
        `Understat request failed: ${response.status} ${response.statusText}`
      );
    }

    const payload = (await response.json()) as UnderstatLeaguePayload;
    const metrics = parseUnderstatLeagueMetrics(payload);
    return metrics.map((metric) => ({
      teamName: metric.teamName,
      season,
      competitionCode,
      xgFor: metric.xgFor,
      xgAgainst: metric.xgAgainst,
      sampleSize: metric.matches,
      source: "understat"
    }));
  }
}

export function parseUnderstatLeagueMetrics(
  payload: string | UnderstatLeaguePayload | Record<string, unknown>
) {
  const teams = resolveUnderstatTeamsPayload(payload);
  if (!teams) {
    return [] as UnderstatTeamMetric[];
  }

  return Object.values(teams)
    .map((team) => {
      const history = Array.isArray(team.history) ? team.history : [];
      const xgForValues = history
        .map((item) => toNumber(item.xG))
        .filter((value): value is number => value !== null);
      const xgAgainstValues = history
        .map((item) => toNumber(item.xGA))
        .filter((value): value is number => value !== null);
      const sampleSize = Math.min(xgForValues.length, xgAgainstValues.length);
      if (!team.title || sampleSize === 0) {
        return null;
      }

      return {
        teamName: team.title,
        matches: sampleSize,
        xgFor: roundTo(
          xgForValues.slice(0, sampleSize).reduce((sum, value) => sum + value, 0) /
            sampleSize,
          4
        ),
        xgAgainst: roundTo(
          xgAgainstValues.slice(0, sampleSize).reduce((sum, value) => sum + value, 0) /
            sampleSize,
          4
        )
      } satisfies UnderstatTeamMetric;
    })
    .filter((value): value is UnderstatTeamMetric => value !== null);
}

function resolveUnderstatTeamsPayload(
  payload: string | UnderstatLeaguePayload | Record<string, unknown>
) {
  if (typeof payload === "string") {
    const rawTeamsData = extractEscapedJsonPayload(payload, "teamsData");
    if (!rawTeamsData) {
      return null;
    }

    return JSON.parse(rawTeamsData) as NonNullable<UnderstatLeaguePayload["teams"]>;
  }

  const envelope = payload as UnderstatLeaguePayload;
  if (envelope.teams && typeof envelope.teams === "object") {
    return envelope.teams;
  }

  return payload as NonNullable<UnderstatLeaguePayload["teams"]>;
}

function extractEscapedJsonPayload(html: string, variableName: string) {
  const patterns = [
    new RegExp(`${variableName}\\s*=\\s*JSON\\.parse\\('([^']+)'\\)`),
    new RegExp(`\\("${variableName}",\\s*JSON\\.parse\\('([^']+)'\\)\\)`)
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (!match?.[1]) {
      continue;
    }

    return decodeEscapedJsonString(match[1]);
  }

  return null;
}

function decodeEscapedJsonString(value: string) {
  return JSON.parse(`"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`) as string;
}

function toNumber(value: string | number | null | undefined) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function roundTo(value: number, digits: number) {
  return Number(value.toFixed(digits));
}

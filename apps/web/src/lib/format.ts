import type { DataState } from "@match-analyze/contracts";

export function formatKickoff(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

export function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`;
}

export function formatDataState(value: DataState) {
  if (value === "fresh") {
    return "Fresh";
  }
  if (value === "stale") {
    return "Stale";
  }
  return "Partial";
}

export function formatMarketValue(value: unknown) {
  if (typeof value === "number") {
    if (value >= 0 && value <= 1) {
      return formatPercent(value);
    }
    return Number(value.toFixed(2)).toString();
  }

  if (typeof value === "string") {
    return value;
  }

  return JSON.stringify(value) ?? String(value);
}

export function formatDecimal(value: number, digits = 2) {
  return Number(value.toFixed(digits)).toString();
}

export function formatSignedNumber(value: number, digits = 2) {
  const rounded = Number(value.toFixed(digits));
  return rounded > 0 ? `+${rounded}` : `${rounded}`;
}

export function formatRelativeSync(value: string | null) {
  if (!value) {
    return "Unavailable";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

export function formatStageLabel(value: string) {
  return value
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function formatSourceProvider(value: string) {
  if (value === "demo-local") {
    return "Demo Sandbox";
  }

  if (value === "football-data") {
    return "Live Feed";
  }

  if (value === "football-data-co-uk") {
    return "Historical Import";
  }

  if (value === "oddsportal-oddsharvester") {
    return "World Cup Historical Odds";
  }

  return value
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

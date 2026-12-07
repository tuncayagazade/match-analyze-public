const nonActionableWarningFragments = [
  "verified only for listed players on transfermarkt",
  "some fields may be incomplete or season-specific",
  "listed players on transfermarkt",
  "season-specific",
  "rest days exact date of last competitive match unavailable",
  "restdays could not be verified",
  "exact date of last competitive match unavailable",
  "team profiles could not be grounded from current-season metrics",
  "openai team-context enrichment",
  "current-season per-match xg/xga",
  "current-season per-match xg data",
  "data access blocked (403) for primary sources",
  "not extractable from trusted sources in the given session",
  "not retrieved in this session",
  "no reliable, date-stamped injury/suspension or lineup information found",
  "no reliable, date-stamped injury/suspension or confirmed lineup news found",
  "no corroborated injury updates linked to this exact fixture time",
  "latest official club/press updates should be checked",
  "absences limited to reliable reports",
  "pending final squad announcement",
  "fixture schedule confirms",
  "sources searched include",
  "trusted sources in this session",
  "form and stakes context based on",
  "restday calculations rely on last competitive matches"
];

function isNonActionableTransfermarktWarning(normalized: string) {
  if (nonActionableWarningFragments.some((fragment) => normalized.includes(fragment))) {
    return true;
  }

  if (!normalized.includes("transfermarkt") || !normalized.includes("verified")) {
    return false;
  }

  return (
    normalized.includes("season") ||
    normalized.includes("data") ||
    normalized.includes("listed player") ||
    /\b\d{2}\/\d{2}\b/.test(normalized) ||
    /\b20\d{2}(?:\/\d{2})?\b/.test(normalized)
  );
}

export function isActionableAnalysisWarning(warning: string) {
  const normalized = warning.trim().toLowerCase();
  if (!normalized) {
    return false;
  }

  return !isNonActionableTransfermarktWarning(normalized);
}

export function getActionableAnalysisWarnings(warnings: string[]) {
  return warnings.filter(isActionableAnalysisWarning);
}

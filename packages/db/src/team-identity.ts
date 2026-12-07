const COMMON_TEAM_TOKENS = new Set([
  "ac",
  "afc",
  "cd",
  "cf",
  "club",
  "de",
  "fc",
  "football",
  "futbol",
  "rc",
  "sc",
  "sd",
  "ud"
]);

export function teamNameAliases(teamName: string) {
  const exact = teamName.trim().replace(/\s+/g, " ");
  if (!exact) {
    return [];
  }

  const aliases = new Set([exact]);
  const canonical = canonicalTeamName(teamName);
  if (
    canonical.split(" ").length >= 2 &&
    canonical.toLocaleLowerCase("en-US") !== exact.toLocaleLowerCase("en-US")
  ) {
    aliases.add(canonical);
  }

  return [...aliases];
}

export function teamNamesEquivalent(left: string, right: string) {
  const normalizedLeft = canonicalTeamName(left);
  const normalizedRight = canonicalTeamName(right);
  return Boolean(normalizedLeft && normalizedLeft === normalizedRight);
}

export function canonicalTeamName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("en-US")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((token) => token && !COMMON_TEAM_TOKENS.has(token))
    .join(" ")
    .trim();
}

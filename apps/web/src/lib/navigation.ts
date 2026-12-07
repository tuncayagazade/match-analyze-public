export function buildLoginRedirect(targetPath: string) {
  return `/login?redirect=${encodeURIComponent(targetPath)}`;
}

export function buildRegisterRedirect(targetPath: string) {
  return `/register?redirect=${encodeURIComponent(targetPath)}`;
}

export function buildMatchPath(matchId: string) {
  return `/matches/${encodeURIComponent(matchId)}`;
}

export function buildMatchAnalyzeIntentPath(matchId: string) {
  return `${buildMatchPath(matchId)}?autoAnalyze=1`;
}

export function buildAnalysisPath(jobId: string) {
  return `/analysis/${encodeURIComponent(jobId)}`;
}

export function buildAnalysisArchivePath() {
  return "/analyses";
}

export function buildAdminPath() {
  return "/admin";
}

export function resolveRedirectTarget(search: string, fallback = "/") {
  const params = new URLSearchParams(search);
  const redirect = params.get("redirect");
  if (!redirect || !redirect.startsWith("/") || redirect.startsWith("//")) {
    return fallback;
  }

  return redirect;
}

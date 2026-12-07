import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError, apiClient } from "../api/client";
import { useAuth } from "../auth/auth-context";
import { Alert, Badge, Button, Card, CardDescription, CardTitle, Spinner } from "../components/ui";
import { formatDataState, formatKickoff, formatPercent, formatRelativeSync } from "../lib/format";
import { buildAnalysisPath, buildLoginRedirect, buildMatchAnalyzeIntentPath } from "../lib/navigation";

export function MatchPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const { matchId } = useParams();
  const [searchParams] = useSearchParams();
  const shouldAutoAnalyze = searchParams.get("autoAnalyze") === "1";
  const autoTriggeredRef = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const matchQuery = useQuery({
    queryKey: ["match", matchId],
    queryFn: () => apiClient.getMatch(matchId!),
    enabled: Boolean(matchId),
    retry: false
  });

  const startAnalysis = useMutation({
    mutationFn: async (targetMatchId: string) =>
      auth.runWithAccessToken((token) => apiClient.startAnalysis({ matchId: targetMatchId }, token)),
    onMutate: () => {
      setActionError(null);
    },
    onSuccess: ({ jobId }) => {
      navigate(buildAnalysisPath(jobId), {
        state: {
          analysisContext: {
            matchId: matchQuery.data?.matchId,
            homeTeamName: matchQuery.data?.homeTeam.name,
            awayTeamName: matchQuery.data?.awayTeam.name,
            league: matchQuery.data?.league,
            kickoffAt: matchQuery.data?.kickoffAt
          }
        }
      });
    },
    onError: (error, targetMatchId) => {
      if (error instanceof ApiError && error.statusCode === 401) {
        navigate(buildLoginRedirect(buildMatchAnalyzeIntentPath(targetMatchId)));
        return;
      }

      setActionError(error instanceof Error ? error.message : "Could not start analysis.");
    }
  });

  useEffect(() => {
    if (!matchId || !shouldAutoAnalyze || autoTriggeredRef.current) {
      return;
    }

    if (auth.status === "bootstrapping" || !matchQuery.data) {
      return;
    }

    if (auth.status === "anonymous") {
      autoTriggeredRef.current = true;
      navigate(buildLoginRedirect(buildMatchAnalyzeIntentPath(matchId)), { replace: true });
      return;
    }

    autoTriggeredRef.current = true;
    startAnalysis.mutate(matchId);
  }, [auth.status, matchId, matchQuery.data, navigate, shouldAutoAnalyze, startAnalysis]);

  if (!matchId) {
    return (
      <Alert title="Match not found" tone="danger">
        Missing match identifier.
      </Alert>
    );
  }

  if (matchQuery.isLoading) {
    return (
      <Card>
        <Spinner label="Loading match context..." />
      </Card>
    );
  }

  if (matchQuery.error) {
    return (
      <Alert title="Could not load match" tone="danger">
        {matchQuery.error instanceof Error ? matchQuery.error.message : "Unknown match lookup failure."}
      </Alert>
    );
  }

  const match = matchQuery.data;
  if (!match) {
    return (
      <Alert title="Match not available" tone="danger">
        Match context is missing from the response.
      </Alert>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3">
        <Link className="terminal-mono text-sm font-semibold uppercase tracking-[0.18em] text-teal-200" to="/">
          Back to matches
        </Link>
        <Badge tone={match.source.dataState}>{formatDataState(match.source.dataState)}</Badge>
        <Badge tone={match.coverage.form}>Form {formatDataState(match.coverage.form)}</Badge>
        <Badge tone="neutral">{match.source.provider}</Badge>
      </div>

      <section className="grid items-start gap-5 lg:grid-cols-[1.35fr_0.65fr]">
        <Card>
          <p className="intel-kicker">{match.league}</p>
          <div className="mt-4 grid gap-4 md:grid-cols-[1fr_auto_1fr] md:items-center">
            <div>
              <p className="terminal-mono text-sm uppercase tracking-[0.26em] text-[var(--color-soft)]">Home</p>
              <h1 className="mt-2 text-4xl font-semibold text-ink">{match.homeTeam.name}</h1>
            </div>
            <div className="text-center text-xl text-[var(--color-soft)]">vs</div>
            <div className="md:text-right">
              <p className="terminal-mono text-sm uppercase tracking-[0.26em] text-[var(--color-soft)]">Away</p>
              <h2 className="mt-2 text-4xl font-semibold text-ink">{match.awayTeam.name}</h2>
            </div>
          </div>
          <p className="mt-6 text-base leading-7 text-[var(--color-muted)]">
            Kickoff {formatKickoff(match.kickoffAt)}
            {match.venue ? ` at ${match.venue}` : ""}
            {match.venueCity ? `, ${match.venueCity}` : ""}.
          </p>
        </Card>

        <Card className="bg-[linear-gradient(180deg,rgba(18,34,58,0.98),rgba(13,23,40,0.98))] text-white">
          <CardTitle className="text-white">Start Analysis</CardTitle>
          <CardDescription className="text-slate-200">
            The worker will reuse an active job for this fixture, stream stage progress over SSE, and persist a
            dashboard-ready result payload when the run completes.
          </CardDescription>
          <div className="mt-6 space-y-4">
            <Button
              busy={startAnalysis.isPending}
              disabled={auth.status === "bootstrapping"}
              onClick={() => {
                if (auth.status !== "authenticated") {
                  navigate(buildLoginRedirect(buildMatchAnalyzeIntentPath(match.matchId)));
                  return;
                }

                startAnalysis.mutate(match.matchId);
              }}
            >
              Analyze This Match
            </Button>
            <p className="text-sm leading-6 text-slate-200">
              {auth.status === "authenticated"
                ? "Signed in and ready. The dashboard will open as soon as the job is accepted."
                : "Anonymous browsing is allowed. Analyze actions redirect to login and then return here automatically."}
            </p>
          </div>
        </Card>
      </section>

      {actionError ? (
        <Alert title="Analysis could not start" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      {match.source.dataState !== "fresh" || match.coverage.form === "partial" ? (
        <Alert title="Source freshness warning" tone="warning">
          The base match context or required form coverage is degraded. Analysis can still run, but the report will
          flag any remaining fallback inputs explicitly.
        </Alert>
      ) : null}

      <section className="grid items-start gap-5 lg:grid-cols-3">
        <Card>
          <CardTitle>Source Freshness</CardTitle>
          <CardDescription>Provider sync metadata for the canonical match context.</CardDescription>
          <dl className="mt-4 space-y-3 text-sm text-[var(--color-copy)]">
            <div className="flex items-center justify-between gap-4">
              <dt>Provider</dt>
              <dd className="font-semibold">{match.source.provider}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>Data state</dt>
              <dd className="font-semibold">{formatDataState(match.source.dataState)}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>Form coverage</dt>
              <dd className="font-semibold">{formatDataState(match.coverage.form)}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>Last synced</dt>
              <dd className="font-semibold">{formatRelativeSync(match.source.lastSyncedAt)}</dd>
            </div>
          </dl>
        </Card>

        <Card>
          <CardTitle>Venue & Officials</CardTitle>
          <CardDescription>Matchday location and referee details from the provider-backed sync.</CardDescription>
          <dl className="mt-4 space-y-3 text-sm text-[var(--color-copy)]">
            <div className="flex items-center justify-between gap-4">
              <dt>Venue</dt>
              <dd className="font-semibold">{match.venue ?? "Unavailable"}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>City</dt>
              <dd className="font-semibold">{match.venueCity ?? "Unavailable"}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>Referee</dt>
              <dd className="font-semibold">{match.referee ?? "Unavailable"}</dd>
            </div>
          </dl>
        </Card>

        <Card>
          <CardTitle>Status Snapshot</CardTitle>
          <CardDescription>Fixture metadata from the provider-backed match sync service.</CardDescription>
          <dl className="mt-4 space-y-3 text-sm text-[var(--color-copy)]">
            <div className="flex items-center justify-between gap-4">
              <dt>Country</dt>
              <dd className="font-semibold">{match.country ?? "Unavailable"}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>Season</dt>
              <dd className="font-semibold">{match.season ?? "Unavailable"}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>Fixture status</dt>
              <dd className="font-semibold">{match.status ?? "Unavailable"}</dd>
            </div>
          </dl>
        </Card>
      </section>

      <Card>
        <CardTitle>Team Form Summary</CardTitle>
        <CardDescription>
          These normalized form snapshots are reused by the worker during the analysis run.
        </CardDescription>

        {match.form.length === 0 ? (
          <div className="mt-6">
            <Alert title="No form snapshots yet" tone="warning">
              The provider-backed match detail exists, but team form has not been synced yet for this fixture.
            </Alert>
          </div>
        ) : (
          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            {match.form.map((team) => (
              <Card key={`${team.teamId}-${team.homeAwayFlag}`} className="border-dashed bg-white/5 p-5">
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="text-xl font-semibold text-ink">{team.teamName}</h3>
                  <Badge tone={team.dataState}>{formatDataState(team.dataState)}</Badge>
                </div>
                <p className="mt-2 text-sm text-[var(--color-muted)]">
                  {team.homeAwayFlag === "home" ? "Home-side snapshot" : "Away-side snapshot"}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {team.last5Results.map((result, index) => (
                    <span
                      className="terminal-mono rounded-full border border-teal-500/18 bg-white/5 px-3 py-1 text-xs font-semibold uppercase tracking-[0.16em] text-slate-200"
                      key={`${team.teamId}-${index}`}
                    >
                      {result}
                    </span>
                  ))}
                </div>
                <dl className="mt-4 space-y-3 text-sm text-[var(--color-copy)]">
                  <div className="flex items-center justify-between gap-4">
                    <dt>Avg goals scored</dt>
                    <dd className="font-semibold">{team.avgGoalsScored.toFixed(2)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt>Avg goals conceded</dt>
                    <dd className="font-semibold">{team.avgGoalsConceded.toFixed(2)}</dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt>Strength rating</dt>
                    <dd className="font-semibold">
                      {team.strengthRating !== null ? formatPercent(team.strengthRating) : "Unavailable"}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <dt>Synced</dt>
                    <dd className="font-semibold">{formatRelativeSync(team.syncedAt)}</dd>
                  </div>
                </dl>
              </Card>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

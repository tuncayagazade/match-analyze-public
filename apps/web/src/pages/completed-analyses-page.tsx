import { useMemo, useState } from "react";
import type { BetRecommendation, CompletedAnalysisItem, DemoBetAccountResponse } from "@match-analyze/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { Link, Navigate } from "react-router-dom";
import { apiClient } from "../api/client";
import { useAuth } from "../auth/auth-context";
import { MotionCard, MotionItem, MotionReveal, MotionStagger } from "../components/motion-primitives";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardDescription,
  CardTitle,
  Input,
  Label,
  SectionHeading,
  Spinner,
  StatTile
} from "../components/ui";
import { cn } from "../lib/cn";
import { getActionableAnalysisWarnings } from "../lib/analysis-warnings";
import { formatDecimal, formatKickoff, formatPercent, formatRelativeSync, formatSignedNumber, formatSourceProvider } from "../lib/format";
import {
  buildAnalysisArchivePath,
  buildAnalysisPath,
  buildLoginRedirect,
  buildMatchPath
} from "../lib/navigation";

const archiveLimit = 12;

export function CompletedAnalysesPage() {
  const auth = useAuth();
  const queryClient = useQueryClient();

  const archiveQuery = useQuery({
    queryKey: ["analysis-completed", auth.user?.id ?? "anonymous", archiveLimit],
    queryFn: () =>
      auth.runWithAccessToken((token) => apiClient.listCompletedAnalyses(token, archiveLimit)),
    enabled: auth.status === "authenticated"
  });

  const demoBetQuery = useQuery({
    queryKey: ["demo-bets", auth.user?.id ?? "anonymous"],
    queryFn: () => auth.runWithAccessToken((token) => apiClient.getDemoBetAccount(token)),
    enabled: auth.status === "authenticated",
    retry: false
  });

  const placeDemoBetMutation = useMutation({
    mutationFn: async (input: { jobId: string; recommendationId: string; stake: number; allowNoPlay?: boolean }) =>
      auth.runWithAccessToken((token) =>
        apiClient.placeDemoBet(
          {
            jobId: input.jobId,
            recommendationId: input.recommendationId,
            stake: input.stake,
            ...(input.allowNoPlay ? { allowNoPlay: true } : {})
          },
          token
        )
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["demo-bets", auth.user?.id ?? "anonymous"] });
    }
  });

  const analyses = archiveQuery.data ?? [];
  const featuredAnalyses = analyses.slice(0, 2);
  const ledgerAnalyses = analyses.slice(2);
  const averageConfidence = useMemo(
    () =>
      analyses.length > 0
        ? analyses.reduce((total, item) => total + item.confidenceScore, 0) / analyses.length
        : 0,
    [analyses]
  );
  const totalWarnings = analyses.reduce((total, item) => total + getActionableAnalysisWarnings(item.warnings).length, 0);
  const freshestCompletedAt = analyses[0]?.completedAt ?? analyses[0]?.generatedAt ?? null;

  if (auth.status === "bootstrapping") {
    return (
      <Card>
        <Spinner label="Restoring archive access..." />
      </Card>
    );
  }

  if (auth.status !== "authenticated") {
    return <Navigate to={buildLoginRedirect(buildAnalysisArchivePath())} replace />;
  }

  return (
    <div className="space-y-8 pb-8">
      <section className="relative overflow-hidden border-b border-white/6 px-4 pb-10 pt-4 sm:px-6 lg:px-8">
        <MotionReveal className="page-shell" delay={0.05}>
          <div className="relative overflow-hidden rounded-[var(--radius-shell)] border border-white/8 bg-[linear-gradient(180deg,rgba(15,14,12,0.84),rgba(7,7,6,0.98))] px-6 py-8 shadow-[0_40px_120px_rgba(0,0,0,0.34)] sm:px-8 sm:py-9 lg:px-10">
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(199,251,69,0.11),transparent_23rem)]" />
            <div className="absolute right-[-12rem] top-[-7rem] h-[26rem] w-[26rem] rounded-full bg-[radial-gradient(circle,rgba(199,251,69,0.1),transparent_72%)] blur-3xl" />

            <div className="relative z-[1]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="broadcast-pill">
                    <span className="broadcast-dot broadcast-dot-live" />
                    <span className="terminal-mono text-[11px] text-[var(--color-copy)]">
                      Verdict Archive
                    </span>
                  </span>
                  <span className="terminal-mono text-[11px] uppercase tracking-[0.22em] text-[var(--color-soft)]">
                    Completed analysis vault
                  </span>
                </div>
                <Badge tone={archiveQuery.isFetching ? "warning" : "fresh"}>
                  {archiveQuery.isFetching ? "Refreshing archive" : "Archive synced"}
                </Badge>
              </div>

              <div className="mt-7 grid gap-8 xl:grid-cols-[1.2fr_0.8fr] xl:items-start">
                <div className="max-w-3xl space-y-4">
                  <p className="intel-kicker">Completed analyses</p>
                  <h1 className="max-w-3xl text-[2rem] font-semibold leading-[0.96] text-[var(--color-ink)] sm:text-[2.75rem] sm:leading-[0.94] md:text-[3.75rem]">
                    Reopen the last finished verdicts without losing the desk atmosphere.
                  </h1>
                  <p className="max-w-xl text-[0.95rem] leading-7 text-[var(--color-copy)]">
                    This archive keeps the completed work close: final summaries, confidence posture,
                    scoreline lean, and the exact fixture context that produced each report.
                  </p>
                  <div className="flex flex-wrap gap-2.5 pt-1">
                    <Link className={actionLinkClass("primary")} to="/">
                      Open live board
                    </Link>
                    <Button
                      variant="secondary"
                      size="md"
                      onClick={() => void archiveQuery.refetch()}
                      busy={archiveQuery.isFetching}
                    >
                      Refresh archive
                    </Button>
                  </div>
                </div>

                <div className="broadcast-panel relative rounded-[var(--radius-card)] p-5">
                  <div className="absolute inset-0 rounded-[var(--radius-card)] bg-[radial-gradient(circle_at_top_right,rgba(199,251,69,0.12),transparent_50%)]" />
                  <div className="relative">
                    <p className="terminal-mono ui-eyebrow">Archive signal</p>
                    <h2 className="ui-title-lg mt-3">
                      {analyses[0]
                        ? `${analyses[0].match.homeTeam.name} vs ${analyses[0].match.awayTeam.name}`
                        : "Waiting for the first finished report"}
                    </h2>
                    <p className="ui-subtitle max-w-md">
                      {analyses[0]
                        ? "The freshest completed report is pinned here first so the archive always opens on the most recent desk decision."
                        : "Once an analysis reaches completion, it will land here with the final summary and quick links back into the full verdict workspace."}
                    </p>
                    <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
                      <ArchiveStatTile
                        label="Stored"
                        value={String(analyses.length)}
                        body={analyses.length > 0 ? "Completed reports in the current window." : "No reports yet."}
                      />
                      <ArchiveStatTile
                        label="Average confidence"
                        value={analyses.length > 0 ? formatPercent(averageConfidence) : "Waiting"}
                        body="Mean confidence across the current archive slice."
                      />
                      <ArchiveStatTile
                        label="Warnings"
                        value={String(totalWarnings)}
                        body="Actionable warnings surfaced across completed reports."
                      />
                      <ArchiveStatTile
                        label="Last completed"
                        value={freshestCompletedAt ? formatArchiveStamp(freshestCompletedAt) : "Waiting"}
                        body="Most recent final handoff."
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-7 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
                <ArchiveHeroMetric
                  label="Featured cards"
                  value={String(featuredAnalyses.length)}
                  body="Lead reports highlighted at the top of the archive."
                />
                <ArchiveHeroMetric
                  label="Ledger entries"
                  value={String(ledgerAnalyses.length)}
                  body="Compact rows for the rest of the recent window."
                />
                <ArchiveHeroMetric
                  label="Desk owner"
                  value={auth.user?.email ?? "Signed in"}
                  body="Archive is scoped to your authenticated session."
                />
                <ArchiveHeroMetric
                  label="State"
                  value={archiveQuery.isLoading ? "Loading" : analyses.length > 0 ? "Ready" : "Empty"}
                  body="Pull completed verdicts back into view in one click."
                />
              </div>
            </div>
          </div>
        </MotionReveal>
      </section>

      <div className="page-shell space-y-8 px-4 sm:px-6 lg:px-8">
        {archiveQuery.error ? (
          <Alert title="Archive unavailable" tone="danger">
            {archiveQuery.error instanceof Error
              ? archiveQuery.error.message
              : "Could not load completed analyses."}
          </Alert>
        ) : null}

        {archiveQuery.isLoading && analyses.length === 0 ? (
          <div className="grid gap-5 xl:grid-cols-2">
            {Array.from({ length: 4 }, (_, index) => (
              <ArchiveSkeleton key={index} />
            ))}
          </div>
        ) : null}

        {!archiveQuery.isLoading && analyses.length === 0 ? (
          <Card className="overflow-hidden rounded-[2.2rem]">
            <p className="intel-kicker">Archive guide</p>
            <h2 className="mt-3 text-3xl font-semibold text-[var(--color-ink)]">
              No completed analyses yet.
            </h2>
            <p className="mt-3 max-w-2xl text-sm leading-7 text-[var(--color-muted)]">
              Run an analysis from the live fixture board and the finished verdict will appear here
              automatically with its summary, confidence, and direct links back to the full workspace.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Link className={actionLinkClass("primary")} to="/">
                Browse fixtures
              </Link>
            </div>
          </Card>
        ) : null}

        {featuredAnalyses.length > 0 ? (
          <MotionReveal delay={0.08}>
            <section className="space-y-5">
              <SectionHeading
                actions={<Badge tone="fresh">{featuredAnalyses.length} featured</Badge>}
                description="Summary, confidence split, market posture, and one-click return into the detailed report."
                eyebrow="Featured verdicts"
                title="Front-row access to the latest finished calls."
              />

              <MotionStagger className="grid gap-4 xl:grid-cols-2">
                {featuredAnalyses.map((analysis) => (
                  <MotionItem key={analysis.jobId}>
                    <FeaturedAnalysisCard
                      analysis={analysis}
                      demoBetError={placeDemoBetMutation.error instanceof Error ? placeDemoBetMutation.error.message : null}
                      demoBetState={demoBetQuery.data}
                      isPlacingDemoBet={placeDemoBetMutation.isPending}
                      onPlaceDemoBet={(recommendationId, stake, allowNoPlay) =>
                        placeDemoBetMutation.mutate({
                          jobId: analysis.jobId,
                          recommendationId,
                          stake,
                          ...(allowNoPlay ? { allowNoPlay: true } : {})
                        })
                      }
                    />
                  </MotionItem>
                ))}
              </MotionStagger>
            </section>
          </MotionReveal>
        ) : null}

        {ledgerAnalyses.length > 0 ? (
          <MotionReveal delay={0.12}>
            <section className="space-y-5">
              <SectionHeading
                actions={<Badge tone="neutral">{ledgerAnalyses.length} more</Badge>}
                description="A denser register for the rest of the completed work, tuned for scanning rather than spectacle."
                eyebrow="Ledger"
                title="The recent queue, flattened into a calm reading strip."
              />

              <MotionCard className="space-y-2.5 rounded-[var(--radius-card)] border border-[var(--color-line)] bg-[rgba(11,11,10,0.68)] p-2.5">
                {ledgerAnalyses.map((analysis) => (
                  <LedgerAnalysisRow
                    analysis={analysis}
                    demoBetError={placeDemoBetMutation.error instanceof Error ? placeDemoBetMutation.error.message : null}
                    demoBetState={demoBetQuery.data}
                    isPlacingDemoBet={placeDemoBetMutation.isPending}
                    key={analysis.jobId}
                    onPlaceDemoBet={(recommendationId, stake, allowNoPlay) =>
                      placeDemoBetMutation.mutate({
                        jobId: analysis.jobId,
                        recommendationId,
                        stake,
                        ...(allowNoPlay ? { allowNoPlay: true } : {})
                      })
                    }
                  />
                ))}
              </MotionCard>
            </section>
          </MotionReveal>
        ) : null}
      </div>
    </div>
  );
}

type ArchiveBetProps = {
  demoBetState: DemoBetAccountResponse | undefined;
  demoBetError: string | null;
  isPlacingDemoBet: boolean;
  onPlaceDemoBet: (recommendationId: string, stake: number, allowNoPlay?: boolean) => void;
};

function FeaturedAnalysisCard({
  analysis,
  demoBetState,
  demoBetError,
  isPlacingDemoBet,
  onPlaceDemoBet
}: { analysis: CompletedAnalysisItem } & ArchiveBetProps) {
  const dominantOutcome = getDominantOutcome(analysis);
  const warningCount = getActionableAnalysisWarnings(analysis.warnings).length;

  return (
    <Card className="relative h-full overflow-hidden border border-[var(--color-line)] bg-[linear-gradient(180deg,rgba(18,18,16,0.98),rgba(10,10,9,0.96))]">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(199,251,69,0.12),transparent_45%)]" />
      <div className="relative flex h-full flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="fresh">Completed</Badge>
            <Badge tone={badgeToneForCoverage(analysis)}>
              {formatSourceProvider(analysis.match.source.provider)}
            </Badge>
            <Badge tone={warningCount > 0 ? "warning" : "neutral"}>
              {warningCount} warnings
            </Badge>
          </div>
          <span className="terminal-mono ui-eyebrow shrink-0">
            {formatArchiveStamp(analysis.completedAt ?? analysis.generatedAt)}
          </span>
        </div>

        <div>
          <p className="terminal-mono ui-eyebrow">{analysis.match.league}</p>
          <h3 className="ui-title-lg mt-2">
            {analysis.match.homeTeam.name} vs {analysis.match.awayTeam.name}
          </h3>
          <p className="ui-body mt-3">{analysis.summary}</p>
        </div>

        {/* One tile shape for every readout so the card reads as a single grid
            instead of two rows with different proportions. */}
        <div className="grid gap-2.5 sm:grid-cols-3">
          <StatTile
            helper={`${formatPercent(dominantOutcome.value)} desk share`}
            label="Winner lean"
            size="sm"
            tone="signal"
            value={dominantOutcome.label}
          />
          <StatTile
            helper={`Exact ${formatPercent(analysis.scorelinePrediction.probability)}`}
            label="Likely score"
            size="sm"
            value={`${analysis.scorelinePrediction.homeGoals}-${analysis.scorelinePrediction.awayGoals}`}
          />
          <StatTile
            helper={`Kickoff ${formatKickoff(analysis.match.kickoffAt)}`}
            label="Confidence"
            size="sm"
            value={formatPercent(analysis.confidenceScore)}
          />
          <StatTile label="Goals" size="sm" value={formatNumberStat(analysis.marketReport.totalGoals)} />
          <StatTile label="Corners" size="sm" value={formatNumberStat(analysis.marketReport.totalCorners)} />
          <StatTile label="Cards" size="sm" value={formatNumberStat(analysis.marketReport.totalCards)} />
        </div>

        <ArchiveBetControls
          analysis={analysis}
          demoBetError={demoBetError}
          demoBetState={demoBetState}
          isPlacingDemoBet={isPlacingDemoBet}
          onPlaceDemoBet={onPlaceDemoBet}
        />

        <div className="mt-auto flex flex-wrap gap-2.5 pt-1">
          <Link className={actionLinkClass("primary")} to={buildAnalysisPath(analysis.jobId)}>
            Open analysis
          </Link>
          <Link className={actionLinkClass("secondary")} to={buildMatchPath(analysis.match.matchId)}>
            Open match
          </Link>
        </div>
      </div>
    </Card>
  );
}

function LedgerAnalysisRow({
  analysis,
  demoBetState,
  demoBetError,
  isPlacingDemoBet,
  onPlaceDemoBet
}: { analysis: CompletedAnalysisItem } & ArchiveBetProps) {
  const dominantOutcome = getDominantOutcome(analysis);
  const warningCount = getActionableAnalysisWarnings(analysis.warnings).length;
  const [betOpen, setBetOpen] = useState(false);

  return (
    <motion.div
      className="rounded-[var(--radius-panel)] border border-[var(--color-line)] bg-white/[0.03] px-4 py-4 transition hover:border-[rgba(199,251,69,0.2)] hover:bg-white/[0.05]"
      whileHover={{ y: -2 }}
      transition={{ duration: 0.18 }}
    >
      {/* Header: identity on the left, the two numbers that matter on the right.
          Fixed-width tiles keep every row's right edge on the same axis even
          when a team name wraps. */}
      <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="terminal-mono ui-eyebrow">{analysis.match.league}</p>
            <Badge tone={warningCount > 0 ? "warning" : "neutral"}>{warningCount} warnings</Badge>
            <Badge tone={badgeToneForCoverage(analysis)}>
              {analysis.match.coverage.form === "fresh" ? "Form fresh" : "Form degraded"}
            </Badge>
          </div>
          <h3 className="ui-title mt-2.5">
            {analysis.match.homeTeam.name} vs {analysis.match.awayTeam.name}
          </h3>
          <p className="ui-help mt-2 max-w-4xl">{analysis.summary}</p>
        </div>

        <div className="grid shrink-0 grid-cols-2 gap-2.5 xl:w-[20rem] [&>*]:min-h-[4.9rem]">
          <StatTile helper={formatPercent(dominantOutcome.value)} label="Lean" size="sm" value={dominantOutcome.label} />
          <StatTile
            helper={formatArchiveStamp(analysis.completedAt ?? analysis.generatedAt)}
            label="Confidence"
            size="sm"
            value={formatPercent(analysis.confidenceScore)}
          />
        </div>
      </div>

      {/* Footer: facts left, actions right, on a single baseline. */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/6 pt-3.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.875rem] text-[var(--color-muted)]">
          <span>{formatKickoff(analysis.match.kickoffAt)}</span>
          <span>{formatSourceProvider(analysis.match.source.provider)}</span>
          <span>
            Scoreline {analysis.scorelinePrediction.homeGoals}-{analysis.scorelinePrediction.awayGoals}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            aria-expanded={betOpen}
            className="terminal-mono inline-flex h-10 items-center rounded-full border border-[var(--color-line)] bg-white/[0.04] px-4 text-[11.5px] font-semibold uppercase tracking-[0.14em] text-[var(--color-copy)] transition hover:bg-white/[0.07]"
            onClick={() => setBetOpen((current) => !current)}
            type="button"
          >
            {betOpen ? "Hide bet" : "Demo bet"}
          </button>
          <Link className={actionLinkClass("ghost")} to={buildMatchPath(analysis.match.matchId)}>
            Match
          </Link>
          <Link className={actionLinkClass("secondary")} to={buildAnalysisPath(analysis.jobId)}>
            Reopen verdict
          </Link>
        </div>
      </div>

      {/* The staking form is secondary work, so it stays folded away and the
          ledger keeps its "calm reading strip" density. */}
      {betOpen ? (
        <div className="mt-3.5 border-t border-white/6 pt-3.5">
          <ArchiveBetControls
            analysis={analysis}
            demoBetError={demoBetError}
            demoBetState={demoBetState}
            isPlacingDemoBet={isPlacingDemoBet}
            onPlaceDemoBet={onPlaceDemoBet}
          />
        </div>
      ) : null}
    </motion.div>
  );
}

function ArchiveBetControls({
  analysis,
  demoBetState,
  demoBetError,
  isPlacingDemoBet,
  onPlaceDemoBet
}: { analysis: CompletedAnalysisItem } & ArchiveBetProps) {
  const [manualEnabled, setManualEnabled] = useState(false);
  const [stakeText, setStakeText] = useState("");
  const recommendation = firstArchiveRecommendation(analysis);
  const account = demoBetState?.account;
  const currentBets = [
    ...(demoBetState?.pendingBets ?? []),
    ...(demoBetState?.recentBets ?? [])
  ].filter((bet) => bet.jobId === analysis.jobId);
  const existingBet = recommendation?.id
    ? currentBets.find((bet) => bet.recommendationId === recommendation.id)
    : undefined;
  const kickoffPassed = Date.parse(analysis.match.kickoffAt) <= Date.now();
  const canUseManualOverride = Boolean(recommendation && (recommendation.status !== "play" || kickoffPassed));
  const isManualOverrideEnabled = canUseManualOverride && manualEnabled;
  const isPlaceableRecommendation = recommendation?.status === "play" || isManualOverrideEnabled;
  const isKickoffBlocked = kickoffPassed && !isManualOverrideEnabled;
  const stakeValue = stakeText || (account ? String(Math.max(account.defaultStake, 0)) : "");
  const stake = Number(stakeValue);
  const canPlace = Boolean(
    account &&
      recommendation?.id &&
      isPlaceableRecommendation &&
      recommendation.averageOdds &&
      stake > 0 &&
      stake <= account.balance &&
      !existingBet &&
      !isKickoffBlocked
  );

  if (!recommendation) {
    return null;
  }

  return (
    <div className="rounded-[var(--radius-panel)] border border-[rgba(199,251,69,0.16)] bg-black/[0.14] p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="terminal-mono ui-tile-label">Archive demo bet</p>
          <p className="mt-1.5 text-sm font-semibold text-[var(--color-ink)]">
            {recommendation.status === "play" ? recommendation.label : "No bet"}
          </p>
          <p className="ui-help mt-1">{formatArchiveBetLine(recommendation)}</p>
        </div>
        {existingBet ? (
          <Badge tone="fresh">{existingBet.status}</Badge>
        ) : null}
      </div>

      {demoBetError ? (
        <p className="mt-3 rounded-[0.9rem] border border-[rgba(251,102,116,0.28)] bg-[rgba(251,102,116,0.1)] px-3 py-2 text-xs text-[var(--color-ink)]">
          {demoBetError}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="min-w-[8rem] flex-1">
          <Label htmlFor={`archive-stake-${analysis.jobId}`}>Stake</Label>
          <Input
            disabled={!account || Boolean(existingBet) || !isPlaceableRecommendation || isKickoffBlocked}
            id={`archive-stake-${analysis.jobId}`}
            min="0"
            onChange={(event) => setStakeText(event.target.value)}
            step="0.01"
            type="number"
            value={stakeValue}
          />
        </div>
        <Button
          busy={isPlacingDemoBet}
          disabled={!canPlace}
          onClick={() => recommendation.id && onPlaceDemoBet(recommendation.id, stake, isManualOverrideEnabled)}
          size="sm"
          type="button"
          variant={isManualOverrideEnabled ? "secondary" : "primary"}
        >
          {existingBet ? "Placed" : isManualOverrideEnabled ? "Place manual bet" : "Place"}
        </Button>
      </div>

      {canUseManualOverride && !existingBet ? (
        <Button
          className="mt-3"
          disabled={!account}
          onClick={() => setManualEnabled((current) => !current)}
          size="sm"
          type="button"
          variant="secondary"
        >
          {isManualOverrideEnabled ? "Disable manual bet" : "Enable manual bet"}
        </Button>
      ) : null}
    </div>
  );
}

function ArchiveHeroMetric({ label, value, body }: { label: string; value: string; body: string }) {
  return <StatTile helper={body} label={label} value={value} />;
}

function ArchiveStatTile({ label, value, body }: { label: string; value: string; body: string }) {
  return <StatTile helper={body} label={label} size="sm" value={value} />;
}

function ArchiveSkeleton() {
  return (
    <div className="fixture-skeleton h-[22rem] rounded-[2rem] p-6">
      <div className="h-full rounded-[1.6rem] border border-white/6 bg-[rgba(0,0,0,0.12)]" />
    </div>
  );
}

function getDominantOutcome(analysis: CompletedAnalysisItem) {
  const entries = [
    { key: "home", label: analysis.match.homeTeam.name, value: analysis.winnerPrediction.home },
    { key: "draw", label: "Draw", value: analysis.winnerPrediction.draw },
    { key: "away", label: analysis.match.awayTeam.name, value: analysis.winnerPrediction.away }
  ];

  return entries.reduce((best, current) => (current.value > best.value ? current : best));
}

function firstArchiveRecommendation(analysis: CompletedAnalysisItem): BetRecommendation | null {
  return analysis.betRecommendations[0] ?? analysis.betRecommendation ?? null;
}

function formatArchiveBetLine(recommendation: BetRecommendation) {
  const probability =
    recommendation.modelProbability === null ? "N/A" : formatPercent(recommendation.modelProbability);
  const edge = recommendation.edge === null ? "N/A" : formatSignedNumber(recommendation.edge);
  const expectedValue =
    recommendation.expectedValue === null ? "N/A" : formatSignedNumber(recommendation.expectedValue);
  const odds =
    recommendation.averageOdds === null ? "N/A" : formatDecimal(recommendation.averageOdds, 2);

  if (recommendation.status === "play") {
    return `Model ${probability}, odds ${odds}, edge ${edge}, EV ${expectedValue}.`;
  }

  return `Closest checked: ${recommendation.selection ?? "N/A"}, model ${probability}, odds ${odds}, edge ${edge}, EV ${expectedValue}.`;
}

function badgeToneForCoverage(analysis: CompletedAnalysisItem) {
  if (analysis.match.coverage.baseData !== "fresh") {
    return "warning" as const;
  }
  if (analysis.match.coverage.form !== "fresh") {
    return "stale" as const;
  }
  return "fresh" as const;
}

function formatArchiveStamp(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatNumberStat(value: number) {
  return Number(value.toFixed(2)).toString();
}

function actionLinkClass(variant: "primary" | "secondary" | "ghost") {
  return cn(
    "terminal-mono inline-flex items-center justify-center rounded-full font-semibold uppercase tracking-[0.18em] transition duration-200",
    variant === "primary" &&
      "h-12 border border-[rgba(199,251,69,0.34)] bg-[var(--color-signal)] px-5 text-xs text-[#111109] shadow-[0_18px_40px_rgba(199,251,69,0.18)] hover:-translate-y-0.5 hover:bg-[var(--color-signal-strong)]",
    variant === "secondary" &&
      "h-12 border border-[var(--color-line-strong)] bg-white/[0.04] px-5 text-xs text-[var(--color-copy)] hover:-translate-y-0.5 hover:border-[rgba(199,251,69,0.22)] hover:bg-white/[0.07]",
    variant === "ghost" &&
      "h-10 px-3 text-[11px] text-[var(--color-copy)] hover:bg-white/[0.06]"
  );
}

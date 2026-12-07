import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AnalysisStatusEventSchema,
  ManualMarketOddsSchema,
  type AnalysisResult,
  type AnalysisStatusEvent,
  type BetRecommendation,
  type DemoBetAccountResponse,
  type DemoBetStakingResponse,
  type KeyPlayerTier,
  type ManualIntelligenceInput,
  type ManualMarketOdds,
  type PlayerAvailability,
  type PredictionContribution,
  type TeamIntelligenceSnapshot
} from "@match-analyze/contracts";
import { motion } from "motion/react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { apiClient } from "../api/client";
import { useAuth } from "../auth/auth-context";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardDescription,
  CardTitle,
  Input,
  Label,
  Panel,
  ProgressBar,
  Spinner,
  StatTile
} from "../components/ui";
import { MotionCard, MotionItem, MotionReveal, MotionStagger } from "../components/motion-primitives";
import { getActionableAnalysisWarnings } from "../lib/analysis-warnings";
import { cn } from "../lib/cn";
import { buildAbsenceMeta, formatKeyPlayerTier, sortAbsencesForDisplay } from "../lib/absence";
import {
  formatDataState,
  formatDecimal,
  formatKickoff,
  formatPercent,
  formatRelativeSync,
  formatSignedNumber,
  formatSourceProvider,
  formatStageLabel
} from "../lib/format";
import { buildAnalysisPath, buildMatchPath } from "../lib/navigation";

const stageOrder: AnalysisStatusEvent["stage"][] = [
  "base_data",
  "intelligence",
  "form",
  "odds",
  "historical",
  "prediction",
  "explanation",
  "compile"
];

type AnalysisNavigationState = {
  analysisContext?: {
    matchId?: string;
    homeTeamName?: string;
    awayTeamName?: string;
    league?: string;
    kickoffAt?: string;
  };
};

const manualOddsWarningFragments = [
  "Derived odds prior is not a live bookmaker market",
  "Using derived odds prior for missing markets because The Odds API did not return a complete live set",
  "manual odds entry is required",
  "manual odds entry may be required",
  "incomplete market coverage"
];

const manualIntelligenceWarningFragments = [
  "Base match context is not fully fresh",
  "No preloaded form snapshots were available",
  "current-season per-match xg/xga",
  "injury/suspension",
  "confirmed lineup",
  "team profiles could not be grounded",
  "trusted sources",
  "not retrieved in this session",
  "not extractable from trusted sources",
  "data access blocked"
];

type ManualIntelligenceSections = {
  summaries: boolean;
  absences: boolean;
  restDays: boolean;
  tacticalNotes: boolean;
  xg: boolean;
};

export function AnalysisPage() {
  const { jobId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const auth = useAuth();
  const [liveStatus, setLiveStatus] = useState<AnalysisStatusEvent | null>(null);
  const [timeline, setTimeline] = useState<AnalysisStatusEvent[]>([]);
  const [streamState, setStreamState] = useState<"connecting" | "live" | "closed" | "error">("connecting");
  const [manualPromptDismissed, setManualPromptDismissed] = useState(false);
  const [manualIntelligencePromptDismissed, setManualIntelligencePromptDismissed] = useState(false);
  const navigationState = location.state as AnalysisNavigationState | null;

  const statusQuery = useQuery({
    queryKey: ["analysis-status", jobId],
    queryFn: () => apiClient.getAnalysisStatus(jobId!),
    enabled: Boolean(jobId),
    retry: false
  });

  const currentStatus = selectVisibleAnalysisStatus(jobId, liveStatus, statusQuery.data);

  const resultQuery = useQuery({
    queryKey: ["analysis-result", jobId],
    queryFn: () => apiClient.getAnalysisResult(jobId!),
    enabled: Boolean(jobId && shouldHydrateCompletedAnalysis(currentStatus)),
    retry: false
  });

  const demoBetQuery = useQuery({
    queryKey: ["demo-bets", auth.user?.id ?? "anonymous"],
    queryFn: () => auth.runWithAccessToken((token) => apiClient.getDemoBetAccount(token)),
    enabled: auth.status === "authenticated" && Boolean(resultQuery.data),
    retry: false
  });

  // Kelly staking suggestions (half-Kelly + CLV-uncertainty shrinkage) for
  // this job's recommendations; falls back to the flat default stake.
  const stakingQuery = useQuery({
    queryKey: ["demo-bet-staking", jobId, auth.user?.id ?? "anonymous"],
    queryFn: () => auth.runWithAccessToken((token) => apiClient.getDemoBetStaking(jobId!, token)),
    enabled: auth.status === "authenticated" && Boolean(jobId && resultQuery.data),
    retry: false
  });

  const placeDemoBetMutation = useMutation({
    mutationFn: async (input: { recommendationId: string; stake: number; allowNoPlay?: boolean }) => {
      if (!jobId) {
        throw new Error("Missing analysis job id.");
      }

      return auth.runWithAccessToken((token) =>
        apiClient.placeDemoBet(
          {
            jobId,
            recommendationId: input.recommendationId,
            stake: input.stake,
            ...(input.allowNoPlay ? { allowNoPlay: true } : {})
          },
          token
        )
      );
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["demo-bets", auth.user?.id ?? "anonymous"] });
    }
  });

  const settleDemoBetsMutation = useMutation({
    mutationFn: async () => auth.runWithAccessToken((token) => apiClient.settleDemoBets(token)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["demo-bets", auth.user?.id ?? "anonymous"] });
    }
  });

  useEffect(() => {
    setLiveStatus(null);
    setTimeline([]);
    setStreamState("connecting");
  }, [jobId]);

  useEffect(() => {
    if (!jobId || !statusQuery.data || statusQuery.data.jobId !== jobId) {
      return;
    }

    setLiveStatus((current) =>
      current && current.jobId === statusQuery.data.jobId ? current : statusQuery.data
    );
    setTimeline((current) => appendStatusEvent(current, statusQuery.data));
  }, [jobId, statusQuery.data]);

  useEffect(() => {
    if (!jobId) {
      return;
    }

    const stream = apiClient.openAnalysisStatusStream(jobId);
    setStreamState("connecting");

    const handleStatusEvent = (event: MessageEvent<string>) => {
      try {
        const parsed = AnalysisStatusEventSchema.parse(JSON.parse(event.data));
        setLiveStatus(parsed);
        setTimeline((current) => appendStatusEvent(current, parsed));
        queryClient.setQueryData(["analysis-status", jobId], parsed);

        if (parsed.state === "failed" || (parsed.state === "completed" && parsed.progress === 100)) {
          stream.close();
          setStreamState("closed");
        }
      } catch {
        return;
      }
    };

    stream.onopen = () => setStreamState("live");
    stream.onerror = () => setStreamState((current) => (current === "closed" ? current : "error"));

    stream.addEventListener("analysis.status", handleStatusEvent as EventListener);
    stream.addEventListener("analysis.completed", handleStatusEvent as EventListener);
    stream.addEventListener("analysis.failed", handleStatusEvent as EventListener);

    return () => {
      stream.close();
      setStreamState("closed");
    };
  }, [jobId, queryClient]);

  const status = currentStatus;
  const rememberedAnalysisContext = useRememberedAnalysisContext(jobId, navigationState?.analysisContext);
  const matchHeading = resultMatchHeading(resultQuery.data, rememberedAnalysisContext);
  const manualPromptStorageKey = jobId ? `analysis-manual-odds-dismissed:${jobId}` : null;
  const manualIntelligencePromptStorageKey = jobId ? `analysis-manual-intelligence-dismissed:${jobId}` : null;
  const stageMap = useMemo(() => {
    const map = new Map<AnalysisStatusEvent["stage"], AnalysisStatusEvent>();
    for (const event of timeline) {
      map.set(event.stage, event);
    }
    return map;
  }, [timeline]);
  const analysisContextForNavigation = useMemo(
    () =>
      resultQuery.data
        ? {
            matchId: resultQuery.data.match.matchId,
            homeTeamName: resultQuery.data.match.homeTeam.name,
            awayTeamName: resultQuery.data.match.awayTeam.name,
            league: resultQuery.data.match.league,
            kickoffAt: resultQuery.data.match.kickoffAt
          }
        : rememberedAnalysisContext,
    [rememberedAnalysisContext, resultQuery.data]
  );

  const manualOddsMutation = useMutation({
    mutationFn: async (manualOdds: ManualMarketOdds) => {
      const targetMatchId = resultQuery.data?.match.matchId ?? rememberedAnalysisContext?.matchId;
      if (!targetMatchId) {
        throw new Error("Missing match context for manual odds rerun.");
      }

      return auth.runWithAccessToken((token) =>
        apiClient.startAnalysis(
          {
            matchId: targetMatchId,
            sourceJobId: jobId,
            manualOdds
          },
          token
        )
      );
    },
    onSuccess: (response) => {
      if (manualPromptStorageKey && typeof window !== "undefined") {
        window.sessionStorage.removeItem(manualPromptStorageKey);
      }

      navigate(buildAnalysisPath(response.jobId), {
        state: {
          analysisContext: analysisContextForNavigation
        }
      });
    }
  });

  const manualIntelligenceMutation = useMutation({
    mutationFn: async (manualIntelligence: ManualIntelligenceInput) => {
      const targetMatchId = resultQuery.data?.match.matchId ?? rememberedAnalysisContext?.matchId;
      if (!targetMatchId) {
        throw new Error("Missing match context for manual intelligence rerun.");
      }

      return auth.runWithAccessToken((token) =>
        apiClient.startAnalysis(
          {
            matchId: targetMatchId,
            sourceJobId: jobId,
            manualIntelligence
          },
          token
        )
      );
    },
    onSuccess: (response) => {
      if (manualIntelligencePromptStorageKey && typeof window !== "undefined") {
        window.sessionStorage.removeItem(manualIntelligencePromptStorageKey);
      }

      navigate(buildAnalysisPath(response.jobId), {
        state: {
          analysisContext: analysisContextForNavigation
        }
      });
    }
  });

  useEffect(() => {
    if (!manualPromptStorageKey || typeof window === "undefined") {
      setManualPromptDismissed(false);
      return;
    }

    setManualPromptDismissed(window.sessionStorage.getItem(manualPromptStorageKey) === "1");
  }, [manualPromptStorageKey]);

  useEffect(() => {
    if (!manualIntelligencePromptStorageKey || typeof window === "undefined") {
      setManualIntelligencePromptDismissed(false);
      return;
    }

    setManualIntelligencePromptDismissed(
      window.sessionStorage.getItem(manualIntelligencePromptStorageKey) === "1"
    );
  }, [manualIntelligencePromptStorageKey]);

  if (!jobId) {
    return (
      <Alert title="Analysis not found" tone="danger">
        Missing analysis identifier.
      </Alert>
    );
  }

  if (statusQuery.isLoading && !status) {
    return (
      <Card>
        <Spinner label="Loading analysis status..." />
      </Card>
    );
  }

  if (statusQuery.error && !status) {
    return (
      <Alert title="Could not load analysis" tone="danger">
        {statusQuery.error instanceof Error ? statusQuery.error.message : "Unknown analysis lookup failure."}
      </Alert>
    );
  }

  const result = resultQuery.data;
  const rawWarnings = result?.warnings ?? status?.warnings ?? [];
  const warnings = getActionableAnalysisWarnings(rawWarnings);
  const shouldPromptManualIntelligence = Boolean(
    result && !manualIntelligencePromptDismissed && needsManualIntelligencePrompt(result)
  );
  const shouldPromptManualOdds = Boolean(
    result && !shouldPromptManualIntelligence && !manualPromptDismissed && needsManualOddsPrompt(result)
  );

  const dismissManualOddsPrompt = () => {
    setManualPromptDismissed(true);
    if (manualPromptStorageKey && typeof window !== "undefined") {
      window.sessionStorage.setItem(manualPromptStorageKey, "1");
    }
  };

  const dismissManualIntelligencePrompt = () => {
    setManualIntelligencePromptDismissed(true);
    if (manualIntelligencePromptStorageKey && typeof window !== "undefined") {
      window.sessionStorage.setItem(manualIntelligencePromptStorageKey, "1");
    }
  };

  return (
    <div className="relative">
      {shouldPromptManualIntelligence && result ? (
        <ManualIntelligencePrompt
          matchHeading={matchHeading}
          result={result}
          isSubmitting={manualIntelligenceMutation.isPending}
          submitError={
            manualIntelligenceMutation.error instanceof Error
              ? manualIntelligenceMutation.error.message
              : null
          }
          onDismiss={dismissManualIntelligencePrompt}
          onSubmit={(manualIntelligence) => manualIntelligenceMutation.mutate(manualIntelligence)}
        />
      ) : null}

      {shouldPromptManualOdds && result ? (
        <ManualOddsPrompt
          matchHeading={matchHeading}
          result={result}
          isSubmitting={manualOddsMutation.isPending}
          submitError={manualOddsMutation.error instanceof Error ? manualOddsMutation.error.message : null}
          onDismiss={dismissManualOddsPrompt}
          onSubmit={(manualOdds) => manualOddsMutation.mutate(manualOdds)}
        />
      ) : null}

      <div
        className={cn(
          "space-y-5 transition duration-300",
          (shouldPromptManualIntelligence || shouldPromptManualOdds) &&
            "pointer-events-none select-none blur-[14px] saturate-[0.72]"
        )}
      >
        <HeroPanel
          matchHeading={matchHeading}
          rememberedAnalysisContext={rememberedAnalysisContext}
          result={result}
          status={status}
          streamState={streamState}
          warnings={warnings}
        />

        {status?.state === "failed" ? (
          <Alert title="Analysis failed" tone="danger">
            {status.message}
          </Alert>
        ) : null}

        {warnings.length > 0 ? (
          <Alert title="Actionable warnings" tone="warning">
            <ul className="ml-4 list-disc space-y-1.5">
              {warnings.map((warning, index) => (
                <li className="ui-longform pr-2 leading-6" key={`${warning}-${index}`}>
                  {warning}
                </li>
              ))}
            </ul>
          </Alert>
        ) : null}

        {!result && status?.state !== "failed" ? (
          <AnalysisPayloadLoadingCard matchHeading={matchHeading} status={status} resultIsFetching={resultQuery.isFetching} />
        ) : null}

        {resultQuery.error && status?.state === "completed" ? (
          <Alert title="Dashboard payload unavailable" tone="danger">
            {resultQuery.error instanceof Error ? resultQuery.error.message : "Could not fetch final analysis result."}
          </Alert>
        ) : null}

        {result ? (
          <div className="space-y-5">
            <>
              <MotionReveal delay={0.04}>
                <SummaryAiPrediction
                  demoBetError={placeDemoBetMutation.error instanceof Error ? placeDemoBetMutation.error.message : null}
                  demoBetState={demoBetQuery.data}
                  staking={stakingQuery.data}
                  isPlacingDemoBet={placeDemoBetMutation.isPending}
                  isSettlingDemoBets={settleDemoBetsMutation.isPending}
                  onPlaceDemoBet={(recommendationId, stake, allowNoPlay) =>
                    placeDemoBetMutation.mutate({
                      recommendationId,
                      stake,
                      ...(allowNoPlay ? { allowNoPlay: true } : {})
                    })
                  }
                  onSettleDemoBets={() => settleDemoBetsMutation.mutate()}
                  result={result}
                />
              </MotionReveal>
              <MotionReveal delay={0.08}>
                <PrimaryReport result={result} />
              </MotionReveal>
              <MotionReveal delay={0.12}>
                <IntelligenceAndDiagnostics result={result} stageMap={stageMap} />
              </MotionReveal>
              <MotionReveal delay={0.16}>
                <HistoricalAndReasoning result={result} />
              </MotionReveal>
            </>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function HeroPanel({
  matchHeading,
  rememberedAnalysisContext,
  result,
  status,
  streamState,
  warnings
}: {
  matchHeading: string;
  rememberedAnalysisContext: AnalysisNavigationState["analysisContext"];
  result: AnalysisResult | undefined;
  status: AnalysisStatusEvent | null | undefined;
  streamState: "connecting" | "live" | "closed" | "error";
  warnings: string[];
}) {
  return (
    <section className="grid items-start gap-5 xl:grid-cols-[1.15fr_0.85fr]">
      <Card className="broadcast-noise overflow-hidden rounded-[var(--radius-card)] border-[var(--color-line)] bg-[linear-gradient(180deg,rgba(19,17,15,0.98),rgba(10,10,9,0.98))] p-0 text-[var(--color-ink)] shadow-[0_28px_70px_rgba(0,0,0,0.28)]">
        <div className="p-[var(--pad-card)]">
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone={status?.state === "completed" ? "fresh" : status?.state === "failed" ? "warning" : "neutral"}>
              {status ? formatStageLabel(status.state) : "Loading"}
            </Badge>
            <Badge tone={streamState === "live" ? "fresh" : streamState === "error" ? "warning" : "neutral"}>
              Stream {formatStageLabel(streamState)}
            </Badge>
            {result ? (
              <Link className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-signal)] transition hover:text-[var(--color-ink)]" to={buildMatchPath(result.match.matchId)}>
                Open match context
              </Link>
            ) : null}
          </div>

          <div className="mt-5 grid gap-5 lg:grid-cols-[1.15fr_0.85fr]">
            <div>
              <p className="intel-kicker mb-2">Live verdict workspace</p>
              <h1 className="text-balance max-w-3xl text-[1.9rem] font-semibold leading-[0.98] text-[var(--color-ink)] sm:text-[2.25rem] sm:leading-[0.96] md:text-[3rem]">
                {matchHeading}
              </h1>
              <p className="ui-body mt-3 max-w-2xl">
                {result?.summary ??
                  status?.message ??
                  "The worker is staging data, enrichment, prediction, and explanation for the selected fixture."}
              </p>
              {!result ? (
                <AnalysisHeroLoadingVisual
                  matchHeading={matchHeading}
                  league={rememberedAnalysisContext?.league}
                  kickoffAt={rememberedAnalysisContext?.kickoffAt}
                  stageLabel={status ? formatStageLabel(status.stage) : "Queued"}
                  progress={status?.progress ?? 0}
                />
              ) : null}
            </div>

            <div className="ui-panel h-fit p-4 backdrop-blur">
              <p className="intel-kicker mb-3">Outcome split</p>
              <div className="space-y-3">
                <ProbabilityRail label={result?.match.homeTeam.name ?? "Home"} value={result?.prediction.winnerPrediction.home ?? 0} />
                <ProbabilityRail label="Draw" value={result?.prediction.winnerPrediction.draw ?? 0} />
                <ProbabilityRail label={result?.match.awayTeam.name ?? "Away"} value={result?.prediction.winnerPrediction.away ?? 0} />
              </div>
              <div className="mt-5 space-y-2 border-t border-white/6 pt-4">
                <ProgressBar label={`Pipeline progress ${status?.progress ?? 0}%`} value={status?.progress ?? 0} />
                <p className="ui-help">Current stage: {status ? formatStageLabel(status.stage) : "Pending"}</p>
                <p className="ui-help">Last update {status ? formatRelativeSync(status.updatedAt) : "Waiting"}</p>
              </div>
            </div>
          </div>

          <div className="ui-tile-grid mt-5">
            <HeroMetric
              label="Likely scoreline"
              value={result ? `${result.prediction.scorelinePrediction.homeGoals}-${result.prediction.scorelinePrediction.awayGoals}` : "Waiting"}
              secondary={result ? `Most likely exact score ${formatPercent(result.prediction.scorelinePrediction.probability)}` : "Poisson-derived"}
              compact={!result}
            />
            <HeroMetric
              label="Winner confidence"
              value={result ? formatPercent(result.prediction.marketConfidence.winner) : "Waiting"}
              secondary={result ? `${dominantOutcomeLabel(result)} | skill-and-sample confidence` : "Sample-weighted"}
              compact={!result}
            />
            <HeroMetric
              label="Coverage state"
              value={result ? coverageHeadline(result) : "Waiting"}
              secondary={result ? coverageSubline(result) : "Signals still loading"}
              compact={!result}
            />
          </div>
        </div>
      </Card>

      <Card className="h-fit">
        <CardTitle>Coverage Snapshot</CardTitle>
        <CardDescription>
          Yellow is now reserved for actionable degradation. Derived signals are called out separately.
        </CardDescription>
        <div className="mt-5 space-y-3">
          <MetricRow label="Fixture" value={matchHeading} />
          <MetricRow label="Warnings" value={String(warnings.length)} />
          <MetricRow
            label="League"
            value={result?.match.league ?? rememberedAnalysisContext?.league ?? "Selected fixture"}
          />
          <MetricRow label="Provider" value={result ? formatSourceProvider(result.match.source.provider) : "Preparing feeds"} />
          <MetricRow label="Odds basis" value={result ? formatOddsBasis(result.prediction.featureSummary.oddsBasis) : "Pending market context"} />
          <MetricRow label="Similarity basis" value={result ? formatSimilarityBasis(result.prediction.featureSummary.similarityBasis) : "Pending comparable matches"} />
          {result ? (
            <>
              <div className="flex flex-wrap gap-2">
                <Badge tone={result.match.coverage.baseData}>Base {formatDataState(result.match.coverage.baseData)}</Badge>
                <Badge tone={result.match.coverage.form}>Form {formatDataState(result.match.coverage.form)}</Badge>
                <Badge tone={result.sourceCoverage.intelligence}>Intelligence {formatDataState(result.sourceCoverage.intelligence)}</Badge>
                <Badge tone={result.sourceCoverage.odds}>Odds {formatDataState(result.sourceCoverage.odds)}</Badge>
              </div>
              <SoftPanel title="Derived inputs" body={result.prediction.featureSummary.derivedBlocks.length > 0 ? result.prediction.featureSummary.derivedBlocks.join(", ") : "None. All surfaced blocks were live-backed or fully populated."} />
              <SoftPanel title="Missing inputs" body={result.prediction.featureSummary.missingBlocks.length > 0 ? result.prediction.featureSummary.missingBlocks.join(", ") : "None. The report had all required blocks after fallback resolution."} />
            </>
          ) : (
            <AnalysisSnapshotLoading stateLabel={status ? formatStageLabel(status.stage) : "Queued"} />
          )}
        </div>
      </Card>
    </section>
  );
}

function AnalysisHeroLoadingVisual({
  matchHeading,
  league,
  kickoffAt,
  stageLabel,
  progress
}: {
  matchHeading: string;
  league: string | undefined;
  kickoffAt: string | undefined;
  stageLabel: string;
  progress: number;
}) {
  return (
    <MotionStagger className="analysis-loader-shell mt-7">
      <MotionItem className="analysis-loader-stage">
        <div className="analysis-loader-pitch">
          <div className="analysis-loader-scan" />
          <div className="analysis-loader-line analysis-loader-line-x" />
          <div className="analysis-loader-line analysis-loader-line-y" />
          <motion.div
            className="analysis-loader-node analysis-loader-node-home"
            animate={{ x: [0, 16, -10, 0], y: [0, 22, 30, 0] }}
            transition={{ duration: 5.8, repeat: Infinity, ease: "easeInOut" }}
          />
          <motion.div
            className="analysis-loader-node analysis-loader-node-away"
            animate={{ x: [0, -20, 12, 0], y: [0, 20, 8, 0] }}
            transition={{ duration: 6.4, repeat: Infinity, ease: "easeInOut", delay: 0.45 }}
          />
          <motion.div
            className="analysis-loader-node analysis-loader-node-ball"
            animate={{ x: [0, -22, 14, 0], y: [0, -18, -28, 0], scale: [1, 1.08, 0.96, 1] }}
            transition={{ duration: 4.8, repeat: Infinity, ease: "easeInOut", delay: 0.2 }}
          />
          <div className="analysis-loader-overlay">
            <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-signal)]">
              Analyzing selected fixture
            </p>
            <p className="text-balance mt-3 text-2xl font-semibold text-[var(--color-ink)]">{matchHeading}</p>
            <p className="mt-3 text-sm leading-6 text-[var(--color-copy)]">
              {league ?? "Match context selected"}
              {kickoffAt ? ` / ${formatKickoff(kickoffAt)}` : ""}
            </p>
          </div>
        </div>
      </MotionItem>
      <div className="grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
        <MotionItem className="analysis-loader-card">
          <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
            Live pipeline
          </p>
          <p className="mt-3 text-3xl font-semibold text-[var(--color-ink)]">{stageLabel}</p>
          <p className="mt-3 text-sm leading-6 text-[var(--color-copy)]">
            The stream is warming the match context, comparable fixtures, odds shape, and explanation layer.
          </p>
          <div className="mt-5">
            <ProgressBar label={`Pipeline progress ${progress}%`} value={progress} />
          </div>
        </MotionItem>
        <MotionItem className="analysis-loader-card">
          <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
            What lands next
          </p>
          <div className="mt-4 grid gap-3">
            <div className="analysis-loader-chip">Winner lean, scoreline mode, and totals markets</div>
            <div className="analysis-loader-chip">Coverage diagnostics and source freshness</div>
            <div className="analysis-loader-chip">Historical matches and explanation reasoning</div>
          </div>
        </MotionItem>
      </div>
    </MotionStagger>
  );
}

function AnalysisSnapshotLoading({ stateLabel }: { stateLabel: string }) {
  return (
    <div className="analysis-loader-card">
      <div className="flex items-center gap-3">
        <span className="broadcast-dot broadcast-dot-live" />
        <p className="text-sm font-medium text-[var(--color-copy)]">{stateLabel} coverage is compiling now.</p>
      </div>
      <div className="mt-5 space-y-3">
        <div className="fixture-skeleton h-4 rounded-full" />
        <div className="fixture-skeleton h-4 rounded-full" />
        <div className="fixture-skeleton h-4 w-4/5 rounded-full" />
      </div>
    </div>
  );
}

function AnalysisPayloadLoadingCard({
  matchHeading,
  status,
  resultIsFetching
}: {
  matchHeading: string;
  status: AnalysisStatusEvent | null | undefined;
  resultIsFetching: boolean;
}) {
  return (
    <Card className="rounded-[2rem] p-0">
      <div className="broadcast-noise rounded-[2rem] px-6 py-6">
        <div className="flex flex-wrap items-center gap-3">
          <Badge tone={resultIsFetching ? "fresh" : "neutral"}>
            {resultIsFetching ? "Hydrating dashboard" : "Compiling payload"}
          </Badge>
          <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
            {status ? formatStageLabel(status.stage) : "Queued"}
          </p>
        </div>
        <div className="mt-5 grid gap-5 lg:grid-cols-[0.95fr_1.05fr]">
          <div>
            <p className="intel-kicker">Loading analysis</p>
            <h2 className="text-balance mt-3 text-3xl font-semibold text-[var(--color-ink)]">{matchHeading}</h2>
            <p className="mt-3 max-w-2xl text-sm leading-7 text-[var(--color-copy)]">
              {resultIsFetching
                ? "The final report is being assembled into the dashboard now."
                : "The worker is still stitching the compiled payload together before the full report appears."}
            </p>
          </div>
          <div className="analysis-loader-card">
            <div className="analysis-loader-barline">
              <motion.span
                animate={{ x: ["-42%", "138%"] }}
                transition={{ duration: 1.5, repeat: Infinity, ease: "easeInOut" }}
              />
            </div>
            <div className="mt-5 space-y-3">
              <div className="fixture-skeleton h-4 rounded-full" />
              <div className="fixture-skeleton h-4 rounded-full" />
              <div className="fixture-skeleton h-4 w-3/4 rounded-full" />
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

function ManualIntelligencePrompt({
  matchHeading,
  result,
  isSubmitting,
  submitError,
  onDismiss,
  onSubmit
}: {
  matchHeading: string;
  result: AnalysisResult;
  isSubmitting: boolean;
  submitError: string | null;
  onDismiss: () => void;
  onSubmit: (manualIntelligence: ManualIntelligenceInput) => void;
}) {
  const [validationMessage, setValidationMessage] = useState<string | null>(null);
  const [values, setValues] = useState(() => buildManualIntelligenceFormState(result));
  const sections = useMemo(() => resolveManualIntelligenceSections(result), [result]);

  useEffect(() => {
    setValues(buildManualIntelligenceFormState(result));
    setValidationMessage(null);
  }, [result.jobId]);

  const handleSubmit = () => {
    const parsed = buildManualIntelligenceInput(values);

    if (!parsed.success) {
      setValidationMessage(parsed.message);
      return;
    }

    setValidationMessage(null);
    onSubmit(parsed.value);
  };

  return (
    <motion.div
      animate={{ opacity: 1 }}
      className="fixed inset-0 z-40 flex items-center justify-center bg-[rgba(7,7,6,0.5)] px-4 py-6 backdrop-blur-md"
      initial={{ opacity: 0 }}
      transition={{ duration: 0.24, ease: "easeOut" }}
    >
      <motion.div
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="ui-card broadcast-noise w-full max-w-[64rem] rounded-[var(--radius-shell)] border-[rgba(244,239,228,0.14)] bg-[linear-gradient(180deg,rgba(18,17,14,0.98),rgba(10,10,9,0.98))] p-0 shadow-[0_40px_120px_rgba(0,0,0,0.58)]"
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        transition={{ duration: 0.3, ease: "easeOut" }}
      >
        <div className="ui-scroll-list max-h-[86vh] px-6 py-6" style={{ maxHeight: "86vh" }}>
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="warning">Manual intelligence needed</Badge>
            <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
              Partial intelligence coverage
            </p>
          </div>

          <h2 className="ui-title-lg mt-4 max-w-[28ch]">
            Fill team intelligence inputs for {matchHeading}
          </h2>
          <p className="ui-body mt-2.5 max-w-[72ch]">
            Add only the concrete missing or untrusted intelligence data you have for this report. Ratings and model-managed profile fields stay system-controlled. Every field is optional. If you leave a field blank, the current scraped value is kept for the rerun.
          </p>

          <div className="ui-panel mt-5 p-4">
            <p className="terminal-mono ui-eyebrow ui-eyebrow-signal">Current captured run</p>
            <p className="ui-body mt-2.5">
              Home absences {result.intelligence.home.absences.length} / Away absences {result.intelligence.away.absences.length}
            </p>
            <p className="ui-body">
              Home lineup {formatPercent(result.intelligence.home.lineupConfidence)} / Away lineup {formatPercent(result.intelligence.away.lineupConfidence)}
            </p>
            <p className="ui-body">
              Home rotation {formatPercent(result.intelligence.home.rotationRisk)} / Away rotation {formatPercent(result.intelligence.away.rotationRisk)}
            </p>
            <p className="ui-help mt-2.5">
              {extractManualIntelligencePromptReason(result)}
            </p>
          </div>

          {sections.summaries ? (
            <div className="mt-5 grid gap-4 lg:grid-cols-2">
              <div>
                <Label htmlFor="manual-intelligence-injuries">Injury summary lines</Label>
                <textarea
                  id="manual-intelligence-injuries"
                  className="ui-textarea min-h-[7rem]"
                  onChange={(event) => setValues((current) => ({ ...current, injuries: event.target.value }))}
                  placeholder="One item per line"
                  value={values.injuries}
                />
              </div>
              <div>
                <Label htmlFor="manual-intelligence-suspensions">Suspension summary lines</Label>
                <textarea
                  id="manual-intelligence-suspensions"
                  className="ui-textarea min-h-[7rem]"
                  onChange={(event) => setValues((current) => ({ ...current, suspensions: event.target.value }))}
                  placeholder="One item per line"
                  value={values.suspensions}
                />
              </div>
              <div>
                <Label htmlFor="manual-intelligence-lineups">Lineup notes</Label>
                <textarea
                  id="manual-intelligence-lineups"
                  className="ui-textarea min-h-[7rem]"
                  onChange={(event) => setValues((current) => ({ ...current, lineups: event.target.value }))}
                  placeholder="One item per line"
                  value={values.lineups}
                />
              </div>
              <div>
                <Label htmlFor="manual-intelligence-form-notes">Context notes</Label>
                <textarea
                  id="manual-intelligence-form-notes"
                  className="ui-textarea min-h-[7rem]"
                  onChange={(event) => setValues((current) => ({ ...current, formNotes: event.target.value }))}
                  placeholder="One item per line"
                  value={values.formNotes}
                />
              </div>
            </div>
          ) : null}

          {sections.absences || sections.restDays || sections.tacticalNotes || sections.xg ? (
            <div className="mt-6 grid gap-6 xl:grid-cols-2">
              <ManualTeamIntelligencePanel
                title={`Home · ${result.intelligence.home.teamName}`}
                prefix="manual-home"
                values={values.home}
                sections={sections}
                onChange={(updater) =>
                  setValues((current) => ({
                    ...current,
                    home: updater(current.home)
                  }))
                }
              />
              <ManualTeamIntelligencePanel
                title={`Away · ${result.intelligence.away.teamName}`}
                prefix="manual-away"
                values={values.away}
                sections={sections}
                onChange={(updater) =>
                  setValues((current) => ({
                    ...current,
                    away: updater(current.away)
                  }))
                }
              />
            </div>
          ) : null}

          {validationMessage || submitError ? (
            <div className="mt-4">
              <Alert title="Manual intelligence check" tone="danger">
                {validationMessage ?? submitError}
              </Alert>
            </div>
          ) : null}

          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <Button onClick={onDismiss} size="sm" variant="secondary">
              Continue with current report
            </Button>
            <Button busy={isSubmitting} onClick={handleSubmit} size="sm">
              Rerun with manual intelligence
            </Button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

function ManualTeamIntelligencePanel({
  title,
  prefix,
  values,
  sections,
  onChange
}: {
  title: string;
  prefix: string;
  values: ManualTeamIntelligenceFormState;
  sections: ManualIntelligenceSections;
  onChange: (updater: (current: ManualTeamIntelligenceFormState) => ManualTeamIntelligenceFormState) => void;
}) {
  return (
    <div className="rounded-[1.6rem] border border-[var(--color-line)] bg-white/[0.03] p-4">
      <h3 className="text-lg font-semibold text-[var(--color-ink)]">{title}</h3>
      {sections.absences ? (
        <>
          <p className="mt-2 text-sm leading-7 text-[var(--color-copy)]">
            Absence rows use this format: <span className="font-semibold">Player | Position | Status | Impact | Tier | Note</span>
          </p>

          <div className="mt-4">
            <Label htmlFor={`${prefix}-absences`}>Absences</Label>
            <textarea
              id={`${prefix}-absences`}
              className="min-h-[10rem] w-full rounded-[1.1rem] border border-[var(--color-line)] bg-[rgba(255,255,255,0.03)] px-4 py-3 text-sm text-[var(--color-ink)] outline-none transition placeholder:text-[var(--color-soft)] focus:border-[rgba(199,251,69,0.34)] focus:ring-4 focus:ring-[rgba(199,251,69,0.08)]"
              onChange={(event) => onChange((current) => ({ ...current, absences: event.target.value }))}
              placeholder="Player | Position | Status | Impact | Tier | Note"
              value={values.absences}
            />
          </div>
        </>
      ) : null}

      {sections.restDays || sections.xg ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {sections.restDays ? (
            <div>
              <Label htmlFor={`${prefix}-rest-days`}>Rest days</Label>
              <Input
                id={`${prefix}-rest-days`}
                inputMode="numeric"
                min="0"
                onChange={(event) => onChange((current) => ({ ...current, restDays: event.target.value }))}
                placeholder="6"
                step="1"
                value={values.restDays}
              />
            </div>
          ) : null}
          {sections.xg ? (
            <div>
              <Label htmlFor={`${prefix}-xg-for`}>xG for</Label>
              <Input
                id={`${prefix}-xg-for`}
                inputMode="decimal"
                min="0"
                onChange={(event) => onChange((current) => ({ ...current, xgFor: event.target.value }))}
                placeholder="1.62"
                step="0.01"
                value={values.xgFor}
              />
            </div>
          ) : null}
          {sections.xg ? (
            <div>
              <Label htmlFor={`${prefix}-xg-against`}>xG against</Label>
              <Input
                id={`${prefix}-xg-against`}
                inputMode="decimal"
                min="0"
                onChange={(event) => onChange((current) => ({ ...current, xgAgainst: event.target.value }))}
                placeholder="1.05"
                step="0.01"
                value={values.xgAgainst}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {sections.tacticalNotes ? (
        <div className="mt-4">
          <Label htmlFor={`${prefix}-tactical-notes`}>Tactical notes</Label>
          <textarea
            id={`${prefix}-tactical-notes`}
            className="ui-textarea min-h-[7rem]"
            onChange={(event) => onChange((current) => ({ ...current, tacticalNotes: event.target.value }))}
            placeholder="One item per line"
            value={values.tacticalNotes}
          />
        </div>
      ) : null}

    </div>
  );
}

function ManualOddsPrompt({
  matchHeading,
  result,
  isSubmitting,
  submitError,
  onDismiss,
  onSubmit
}: {
  matchHeading: string;
  result: AnalysisResult;
  isSubmitting: boolean;
  submitError: string | null;
  onDismiss: () => void;
  onSubmit: (manualOdds: ManualMarketOdds) => void;
}) {
  const analyzedOdds = summarizeAnalyzedMarketOdds(result);
  const [values, setValues] = useState({
    home: analyzedOdds.homeOdds !== null ? analyzedOdds.homeOdds.toFixed(2) : "",
    draw: analyzedOdds.drawOdds !== null ? analyzedOdds.drawOdds.toFixed(2) : "",
    away: analyzedOdds.awayOdds !== null ? analyzedOdds.awayOdds.toFixed(2) : "",
    over25: analyzedOdds.over25Odds !== null ? analyzedOdds.over25Odds.toFixed(2) : "",
    under25: analyzedOdds.under25Odds !== null ? analyzedOdds.under25Odds.toFixed(2) : "",
    bttsYes: analyzedOdds.bttsYesOdds !== null ? analyzedOdds.bttsYesOdds.toFixed(2) : "",
    bttsNo: analyzedOdds.bttsNoOdds !== null ? analyzedOdds.bttsNoOdds.toFixed(2) : ""
  });
  const [validationMessage, setValidationMessage] = useState<string | null>(null);

  useEffect(() => {
    setValues({
      home: analyzedOdds.homeOdds !== null ? analyzedOdds.homeOdds.toFixed(2) : "",
      draw: analyzedOdds.drawOdds !== null ? analyzedOdds.drawOdds.toFixed(2) : "",
      away: analyzedOdds.awayOdds !== null ? analyzedOdds.awayOdds.toFixed(2) : "",
      over25: analyzedOdds.over25Odds !== null ? analyzedOdds.over25Odds.toFixed(2) : "",
      under25: analyzedOdds.under25Odds !== null ? analyzedOdds.under25Odds.toFixed(2) : "",
      bttsYes: analyzedOdds.bttsYesOdds !== null ? analyzedOdds.bttsYesOdds.toFixed(2) : "",
      bttsNo: analyzedOdds.bttsNoOdds !== null ? analyzedOdds.bttsNoOdds.toFixed(2) : ""
    });
    setValidationMessage(null);
  }, [
    analyzedOdds.awayOdds,
    analyzedOdds.bttsNoOdds,
    analyzedOdds.bttsYesOdds,
    analyzedOdds.drawOdds,
    analyzedOdds.homeOdds,
    analyzedOdds.over25Odds,
    analyzedOdds.under25Odds,
    result.jobId
  ]);

  const handleSubmit = () => {
    const parsed = ManualMarketOddsSchema.safeParse({
      oneXTwo: {
        home: Number(values.home),
        draw: Number(values.draw),
        away: Number(values.away)
      },
      totals25: {
        over: Number(values.over25),
        under: Number(values.under25)
      },
      btts: {
        yes: Number(values.bttsYes),
        no: Number(values.bttsNo)
      }
    });

    if (!parsed.success) {
      setValidationMessage(
        "Enter valid decimal odds above 1.00 for 1X2, Over/Under 2.5, and BTTS."
      );
      return;
    }

    setValidationMessage(null);
    onSubmit(parsed.data);
  };

  return (
    <motion.div
      animate={{ opacity: 1 }}
      className="fixed inset-0 z-40 flex items-center justify-center bg-[rgba(7,7,6,0.5)] px-4 py-6 backdrop-blur-md"
      initial={{ opacity: 0 }}
      transition={{ duration: 0.24, ease: "easeOut" }}
    >
      <motion.div
        animate={{ opacity: 1, y: 0, scale: 1 }}
        className="broadcast-card broadcast-noise w-full max-w-[32rem] overflow-hidden rounded-[2rem] border border-[rgba(244,239,228,0.14)] bg-[linear-gradient(180deg,rgba(18,17,14,0.98),rgba(10,10,9,0.98))] p-0 shadow-[0_40px_120px_rgba(0,0,0,0.58)]"
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        transition={{ duration: 0.3, ease: "easeOut" }}
      >
        <div className="px-6 py-6">
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone="warning">Manual odds needed</Badge>
            <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
              Partial odds coverage
            </p>
          </div>

          <h2 className="mt-4 max-w-[18ch] text-3xl font-semibold leading-[0.94] text-[var(--color-ink)]">
            Fill 1X2, totals, and BTTS odds for {matchHeading}
          </h2>
          <p className="mt-3 max-w-[48ch] text-sm leading-7 text-[var(--color-copy)]">
            We could not confirm a complete live bookmaker set for this report. Add the current decimal prices and rerun the analysis with your selected market context.
          </p>

          <div className="broadcast-panel mt-5 rounded-[1.5rem] p-4">
            <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--color-signal)]">
              Current captured run
            </p>
            <p className="mt-3 text-sm leading-7 text-[var(--color-copy)]">
              H {formatNullableStat(analyzedOdds.homeOdds)} / D {formatNullableStat(analyzedOdds.drawOdds)} / A {formatNullableStat(analyzedOdds.awayOdds)}
            </p>
            <p className="text-sm leading-7 text-[var(--color-copy)]">
              O2.5 {formatNullableStat(analyzedOdds.over25Odds)} / U2.5 {formatNullableStat(analyzedOdds.under25Odds)}
            </p>
            <p className="text-sm leading-7 text-[var(--color-copy)]">
              BTTS Yes {formatNullableStat(analyzedOdds.bttsYesOdds)} / No {formatNullableStat(analyzedOdds.bttsNoOdds)}
            </p>
            <p className="mt-2 text-xs leading-6 text-[var(--color-muted)]">
              {extractManualOddsPromptReason(result)}
            </p>
          </div>

          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            <div>
              <Label htmlFor="manual-home-odds">Home win</Label>
              <Input
                id="manual-home-odds"
                inputMode="decimal"
                min="1.01"
                onChange={(event) => setValues((current) => ({ ...current, home: event.target.value }))}
                placeholder="2.35"
                step="0.01"
                value={values.home}
              />
            </div>
            <div>
              <Label htmlFor="manual-draw-odds">Draw</Label>
              <Input
                id="manual-draw-odds"
                inputMode="decimal"
                min="1.01"
                onChange={(event) => setValues((current) => ({ ...current, draw: event.target.value }))}
                placeholder="3.50"
                step="0.01"
                value={values.draw}
              />
            </div>
            <div>
              <Label htmlFor="manual-away-odds">Away win</Label>
              <Input
                id="manual-away-odds"
                inputMode="decimal"
                min="1.01"
                onChange={(event) => setValues((current) => ({ ...current, away: event.target.value }))}
                placeholder="2.95"
                step="0.01"
                value={values.away}
              />
            </div>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="manual-over25-odds">Over 2.5</Label>
              <Input
                id="manual-over25-odds"
                inputMode="decimal"
                min="1.01"
                onChange={(event) => setValues((current) => ({ ...current, over25: event.target.value }))}
                placeholder="1.90"
                step="0.01"
                value={values.over25}
              />
            </div>
            <div>
              <Label htmlFor="manual-under25-odds">Under 2.5</Label>
              <Input
                id="manual-under25-odds"
                inputMode="decimal"
                min="1.01"
                onChange={(event) => setValues((current) => ({ ...current, under25: event.target.value }))}
                placeholder="1.95"
                step="0.01"
                value={values.under25}
              />
            </div>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="manual-btts-yes-odds">BTTS Yes</Label>
              <Input
                id="manual-btts-yes-odds"
                inputMode="decimal"
                min="1.01"
                onChange={(event) => setValues((current) => ({ ...current, bttsYes: event.target.value }))}
                placeholder="1.78"
                step="0.01"
                value={values.bttsYes}
              />
            </div>
            <div>
              <Label htmlFor="manual-btts-no-odds">BTTS No</Label>
              <Input
                id="manual-btts-no-odds"
                inputMode="decimal"
                min="1.01"
                onChange={(event) => setValues((current) => ({ ...current, bttsNo: event.target.value }))}
                placeholder="2.05"
                step="0.01"
                value={values.bttsNo}
              />
            </div>
          </div>

          {validationMessage || submitError ? (
            <div className="mt-4">
              <Alert title="Manual odds check" tone="danger">
                {validationMessage ?? submitError}
              </Alert>
            </div>
          ) : null}

          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <Button onClick={onDismiss} size="sm" variant="secondary">
              Continue with current report
            </Button>
            <Button busy={isSubmitting} onClick={handleSubmit} size="sm">
              Rerun with manual odds
            </Button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

type SummaryAiPredictionProps = {
  result: AnalysisResult;
  demoBetState: DemoBetAccountResponse | undefined;
  staking: DemoBetStakingResponse | undefined;
  demoBetError: string | null;
  isPlacingDemoBet: boolean;
  isSettlingDemoBets: boolean;
  onPlaceDemoBet: (recommendationId: string, stake: number, allowNoPlay?: boolean) => void;
  onSettleDemoBets: () => void;
};

function SummaryAiPrediction({
  result,
  demoBetState,
  staking,
  demoBetError,
  isPlacingDemoBet,
  isSettlingDemoBets,
  onPlaceDemoBet,
  onSettleDemoBets
}: SummaryAiPredictionProps) {
  const detailedAnalysis = result.explanation.detailedAnalysis;
  const betRecommendation = result.explanation.betRecommendation;
  const betRecommendations =
    result.explanation.betRecommendations.length > 0
      ? result.explanation.betRecommendations
      : betRecommendation
        ? [betRecommendation]
        : [];
  const signals = [
    "Probability model",
    "Team intelligence",
    "Historical matches",
    result.prediction.featureSummary.oddsBasis === "live" ? "Live odds context" : "Derived odds context"
  ];

  return (
    <section className="ui-card broadcast-noise relative p-[var(--pad-card)] text-[var(--color-ink)]">
      <div
        className="pointer-events-none absolute inset-0 opacity-70"
        aria-hidden="true"
        style={{
          background:
            "radial-gradient(circle at top right, rgba(199,251,69,0.14), transparent 28%), radial-gradient(circle at bottom left, rgba(255,255,255,0.08), transparent 24%)"
        }}
      />
      <div className="relative grid items-start gap-5 xl:grid-cols-[1.15fr_0.85fr]">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded-full border border-[rgba(199,251,69,0.22)] bg-[rgba(199,251,69,0.12)] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.24em] text-[var(--color-signal)]">
              Summary AI Prediction
            </span>
            <span className="rounded-full border border-[var(--color-line)] bg-white/[0.05] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-[var(--color-copy)]">
              {displayPredictionModelName(result.prediction.modelVersion)}
            </span>
          </div>
          {/* The hero already prints `result.summary`; repeating it here was
              pure duplication, so this block leads with the verdict instead. */}
          <p className="mt-4 max-w-4xl text-[1.15rem] leading-8 text-[var(--color-ink)]">
            {result.explanation.summary}
          </p>
          {detailedAnalysis ? (
            <p className="ui-body mt-3 max-w-3xl">{detailedAnalysis.verdict}</p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {signals.map((signal) => (
              <span
                className="terminal-mono inline-flex h-8 items-center rounded-full border border-[var(--color-line)] bg-white/[0.05] px-3.5 text-[11px] font-semibold uppercase tracking-[0.13em] text-[var(--color-copy)]"
                key={signal}
              >
                {signal}
              </span>
            ))}
          </div>
        </div>

        <div className="ui-panel p-4 backdrop-blur">
          <p className="terminal-mono ui-eyebrow ui-eyebrow-signal">Key readouts</p>
          <div className="mt-3 space-y-2">
            {result.explanation.reasons.slice(0, 4).map((reason, index) => (
              <div
                className="ui-panel-quiet ui-help px-3.5 py-2.5"
                key={`${reason}-${index}`}
              >
                {reason}
              </div>
            ))}
          </div>
          {detailedAnalysis ? (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {detailedAnalysis.marketRead.slice(0, 4).map((item, index) => (
                <div
                  className="ui-panel-quiet ui-help px-3.5 py-2.5"
                  key={`${item}-${index}`}
                >
                  {item}
                </div>
              ))}
            </div>
          ) : null}
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <StatTile label="Winner lean" size="sm" tone="signal" value={dominantOutcomeLabel(result)} />
            <StatTile label="Model confidence" size="sm" value={formatPercent(result.confidenceScore)} />
          </div>
        </div>
        <DemoBettingPanel
          demoBetError={demoBetError}
          demoBetState={demoBetState}
          staking={staking}
          isPlacingDemoBet={isPlacingDemoBet}
          isSettlingDemoBets={isSettlingDemoBets}
          onPlaceDemoBet={onPlaceDemoBet}
          onSettleDemoBets={onSettleDemoBets}
          recommendations={betRecommendations}
          result={result}
        />
      </div>
    </section>
  );
}

function DemoBettingPanel({
  result,
  recommendations,
  demoBetState,
  staking,
  demoBetError,
  isPlacingDemoBet,
  isSettlingDemoBets,
  onPlaceDemoBet,
  onSettleDemoBets
}: {
  result: AnalysisResult;
  recommendations: BetRecommendation[];
  demoBetState: DemoBetAccountResponse | undefined;
  staking: DemoBetStakingResponse | undefined;
  demoBetError: string | null;
  isPlacingDemoBet: boolean;
  isSettlingDemoBets: boolean;
  onPlaceDemoBet: (recommendationId: string, stake: number, allowNoPlay?: boolean) => void;
  onSettleDemoBets: () => void;
}) {
  const [stakeOverrides, setStakeOverrides] = useState<Record<string, string>>({});
  const [manualEnabled, setManualEnabled] = useState<Record<string, boolean>>({});
  const account = demoBetState?.account;
  const displayBalance = account?.balance ?? 100;
  const currentBets = [
    ...(demoBetState?.pendingBets ?? []),
    ...(demoBetState?.recentBets ?? [])
  ].filter((bet) => bet.jobId === result.jobId);
  const betByRecommendation = new Map(
    currentBets.map((bet) => [bet.recommendationId, bet])
  );
  const defaultStake = account ? Math.max(account.defaultStake, 0) : 0;
  // Kelly staking suggestions (half-Kelly + CLV-uncertainty shrinkage,
  // per-match cap). A suppressed suggestion falls back to the flat default.
  const kellyByRecommendation = new Map(
    (staking?.suggestions ?? [])
      .filter((suggestion) => suggestion.recommendationId !== null)
      .map((suggestion) => [suggestion.recommendationId as string, suggestion])
  );
  const kickoffPassed = Date.parse(result.match.kickoffAt) <= Date.now();

  return (
    <div className="xl:col-span-2 rounded-[1.7rem] border border-[rgba(199,251,69,0.2)] bg-[linear-gradient(135deg,rgba(199,251,69,0.095),rgba(255,255,255,0.045)_42%,rgba(0,0,0,0.18))] p-4 shadow-[0_22px_70px_rgba(0,0,0,0.22)]">
      <div className="grid gap-4 lg:grid-cols-[minmax(14rem,0.62fr)_minmax(0,1.38fr)]">
        <div className="rounded-[1.25rem] border border-[rgba(244,239,228,0.1)] bg-black/15 p-4">
          <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-[var(--color-signal)]">
            Demo betting ledger
          </p>
          <p className="mt-3 text-[clamp(2rem,4vw,3.2rem)] font-semibold leading-none text-[var(--color-ink)]">
            ${formatDecimal(displayBalance, 2)}
          </p>
          <p className="mt-2 text-xs leading-5 text-[var(--color-muted)]">
            Fixed $100 demo bankroll. Stakes prefill from the Kelly model (half-Kelly,
            shrunk by CLV-meter uncertainty, 5% per-match cap) and fall back to a flat 2%
            while the CLV sample is still small.
          </p>
          {kickoffPassed ? (
            <p className="mt-3 rounded-[1rem] border border-[var(--color-line)] bg-white/[0.04] px-3 py-2 text-xs leading-5 text-[var(--color-muted)]">
              Kickoff has passed, so normal demo bets are closed. Manual no-play overrides remain available for demo testing.
            </p>
          ) : null}
          <Button
            busy={isSettlingDemoBets}
            className="mt-4"
            disabled={!demoBetState}
            onClick={onSettleDemoBets}
            size="sm"
            type="button"
            variant="secondary"
          >
            Settle
          </Button>
        </div>
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.22em] text-[var(--color-soft)]">
              Bet suggestions
            </p>
            <p className="max-w-xl text-xs leading-5 text-[var(--color-muted)]">
              Stored real odds from this analysis, laid out as separate suggestion cards.
            </p>
          </div>
          {demoBetError ? (
            <p className="mt-3 rounded-[1rem] border border-[rgba(251,102,116,0.28)] bg-[rgba(251,102,116,0.1)] px-3 py-2 text-xs leading-5 text-[var(--color-ink)]">
              {demoBetError}
            </p>
          ) : null}
          <div className="mt-3 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr))]">
            {recommendations.slice(0, 3).map((recommendation, index) => {
              const recommendationId = recommendation.id ?? `${recommendation.market}-${recommendation.selection}-${index}`;
              const existingBet = recommendation.id ? betByRecommendation.get(recommendation.id) : undefined;
              const kellySuggestion = recommendation.id ? kellyByRecommendation.get(recommendation.id) : undefined;
              const kellyStake =
                kellySuggestion && !kellySuggestion.kellySuppressed && kellySuggestion.suggestedStake > 0
                  ? kellySuggestion.suggestedStake
                  : null;
              const stakeText =
                stakeOverrides[recommendationId] ??
                (kellyStake !== null ? String(kellyStake) : defaultStake > 0 ? String(defaultStake) : "");
              const stake = Number(stakeText);
              const canUseManualOverride = recommendation.status !== "play" || kickoffPassed;
              const isManualOverrideEnabled = canUseManualOverride && manualEnabled[recommendationId];
              const isPlaceableRecommendation = recommendation.status === "play" || isManualOverrideEnabled;
              const isKickoffBlocked = kickoffPassed && !isManualOverrideEnabled;
              const canPlace = Boolean(
                account &&
                  recommendation.id &&
                  isPlaceableRecommendation &&
                  recommendation.averageOdds &&
                  stake > 0 &&
                  stake <= account.balance &&
                  !existingBet &&
                  !isKickoffBlocked
              );

              return (
                <div
                  className={cn(
                    "flex min-h-[17rem] min-w-0 flex-col rounded-[1.2rem] border px-4 py-4",
                    recommendation.status === "play"
                      ? "border-[rgba(199,251,69,0.22)] bg-[rgba(199,251,69,0.08)]"
                      : "border-[var(--color-line)] bg-black/12"
                  )}
                  key={recommendationId}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="terminal-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
                        #{index + 1} {recommendation.status === "play" ? "Value play" : "No-play"}
                      </p>
                      <p className="mt-1 text-base font-semibold leading-6 text-[var(--color-ink)]">
                        {recommendation.status === "play" ? recommendation.label : "No bet"}
                      </p>
                    </div>
                    {existingBet ? (
                      <span className="rounded-full border border-[var(--color-line)] bg-white/[0.05] px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--color-copy)]">
                        {existingBet.status}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-3 text-xs leading-5 text-[var(--color-copy)]">
                    {formatBetRecommendationLine(recommendation)}
                  </p>
                  {recommendation.rationale[0] ? (
                    <p className="mt-2 line-clamp-3 text-xs leading-5 text-[var(--color-muted)]">
                      {recommendation.rationale[0]}
                    </p>
                  ) : null}
                  <div className="mt-auto grid min-w-0 gap-3 pt-4">
                    <div>
                      <Label htmlFor={`demo-stake-${recommendationId}`}>Stake</Label>
                      <Input
                        disabled={!account || Boolean(existingBet) || !isPlaceableRecommendation || isKickoffBlocked}
                        id={`demo-stake-${recommendationId}`}
                        min="0"
                        onChange={(event) =>
                          setStakeOverrides((current) => ({
                            ...current,
                            [recommendationId]: event.target.value
                          }))
                        }
                        step="0.01"
                        type="number"
                        value={stakeText}
                      />
                    </div>
                    <Button
                      busy={isPlacingDemoBet}
                      className="w-full"
                      disabled={!canPlace}
                      onClick={() => recommendation.id && onPlaceDemoBet(recommendation.id, stake, isManualOverrideEnabled)}
                      size="sm"
                      type="button"
                      variant={recommendation.status === "play" ? "primary" : "secondary"}
                    >
                      {existingBet ? "Placed" : isManualOverrideEnabled ? "Place manual bet" : "Place"}
                    </Button>
                    {canUseManualOverride && !existingBet ? (
                      <Button
                        className="w-full"
                        disabled={!account}
                        onClick={() =>
                          setManualEnabled((current) => ({
                            ...current,
                            [recommendationId]: !current[recommendationId]
                          }))
                        }
                        size="sm"
                        type="button"
                        variant="secondary"
                      >
                        {isManualOverrideEnabled ? "Disable manual bet" : "Enable manual bet"}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function PrimaryReport({ result }: { result: AnalysisResult }) {
  return (
    <section className="grid items-start gap-5 xl:grid-cols-[1.45fr_0.55fr]">
      <Card>
        <CardTitle>Primary Market Report</CardTitle>
        <CardDescription>
          The first read covers who is favored, what scoreline is most likely, and the main totals markets.
        </CardDescription>
        <div className="ui-tile-grid mt-5">
          <MarketTile label="Scoreline" value={`${result.prediction.scorelinePrediction.homeGoals}-${result.prediction.scorelinePrediction.awayGoals}`} helper={`Most likely exact result ${formatPercent(result.prediction.scorelinePrediction.probability)}`} />
          <MarketTile label="Total goals" value={formatDecimal(result.prediction.marketReport.totalGoals)} helper={`xG ${formatDecimal(result.prediction.expectedGoals.total)}`} />
          <MarketTile label="Over 2.5" value={formatPercent(result.prediction.marketReport.over25)} helper={`Model confidence ${formatPercent(result.prediction.marketConfidence.goals)}`} />
          <MarketTile label="BTTS" value={formatPercent(result.prediction.marketReport.btts)} helper={`Model confidence ${formatPercent(result.prediction.marketConfidence.btts)}`} />
          {result.prediction.handicapReport?.marketAvailable ? (
            <MarketTile
              label="Asian handicap"
              value={formatHandicapReport(result)}
              helper={`Model confidence ${formatPercent(result.prediction.marketConfidence.handicap ?? 0)}`}
            />
          ) : null}
          <MarketTile label="Corners / Cards" value={`${formatDecimal(result.prediction.marketReport.totalCorners)} / ${formatDecimal(result.prediction.marketReport.totalCards)}`} helper={`Model confidence ${formatPercent(Math.min(result.prediction.marketConfidence.corners, result.prediction.marketConfidence.cards))}`} />
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <SoftPanel
            title="How to read scoreline vs xG"
            body="xG is the average goals the model expects across all outcomes. The scoreline tile shows only the single most likely exact result, so 2-0 can still be the mode even when the combined chance of all 3+ goal scorelines makes Over 2.5 the stronger market."
          />
          <SoftPanel
            title="What confidence means"
            body="Confidence here is a bounded model-quality signal, not a promised hit rate. It is driven by how much the 1X2 forecast departs from the league baseline and how much effective historical sample the run retained. Freshness and missing data are shown separately in the diagnostics."
          />
        </div>
      </Card>

      <Card className="h-fit">
        <CardTitle>Match Context</CardTitle>
        <CardDescription>Canonical fixture context used by the worker for the final report.</CardDescription>
        <div className="mt-5 grid gap-2.5">
          <SurfaceMetric label="Kickoff" value={formatKickoff(result.match.kickoffAt)} />
          <SurfaceMetric label="Venue" value={result.match.venue ?? "Unavailable"} />
          <SurfaceMetric label="Provider" value={formatSourceProvider(result.match.source.provider)} />
        </div>
      </Card>
    </section>
  );
}

function HistoricalAndReasoning({ result }: { result: AnalysisResult }) {
  const analyzedOdds = summarizeAnalyzedMarketOdds(result);
  const historicalEvidence = result.prediction.historicalEvidence;

  return (
    <section className="grid items-start gap-5 xl:grid-cols-[1.35fr_0.65fr]">
      <Card>
        <CardTitle>Similar Past Matches</CardTitle>
        <CardDescription>
          Ranked against the analyzed match's exact 1X2 run-time odds so the closest market shape and resulting scorelines are easy to compare.
        </CardDescription>
        <div className="ui-panel mt-5 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="terminal-mono ui-eyebrow ui-eyebrow-signal">Analyzed 1X2</p>
              <p className="mt-1.5 text-xl font-semibold text-[var(--color-ink)]">
                H {formatNullableStat(analyzedOdds.homeOdds)} / D {formatNullableStat(analyzedOdds.drawOdds)} / A {formatNullableStat(analyzedOdds.awayOdds)}
              </p>
            </div>
            <div className="ui-help text-right">
              <p>{analyzedOdds.sourceCount} source {analyzedOdds.sourceCount === 1 ? "snapshot" : "snapshots"} from this run</p>
              <p className="mt-1 text-[var(--color-muted)]">Captured {formatRelativeSync(result.odds.collectedAt)}</p>
            </div>
          </div>
        </div>
        <div className="ui-tile-grid mt-5">
          <SurfaceMetric label="Sample size" value={String(result.prediction.historicalSummary.sampleSize)} />
          <SurfaceMetric label="Avg goals" value={formatDecimal(result.prediction.historicalSummary.avgTotalGoals)} />
          <SurfaceMetric label="Avg corners" value={formatDecimal(result.prediction.historicalSummary.avgTotalCorners)} />
        </div>
        {historicalEvidence ? (
          <div className="mt-4 grid gap-3">
            <SoftPanel
              title="Odds-Conditioned Evidence"
              body={`${historicalEvidence.devigMethod === "shin" ? "Shin-devigged" : historicalEvidence.devigMethod === "power" ? "Power-devigged" : "Multiplicative-devigged"} market ${formatPercent(historicalEvidence.marketBaseline.home)} / ${formatPercent(historicalEvidence.marketBaseline.draw)} / ${formatPercent(historicalEvidence.marketBaseline.away)}, empirical cluster ${formatPercent(historicalEvidence.empiricalProbabilities.home)} / ${formatPercent(historicalEvidence.empiricalProbabilities.draw)} / ${formatPercent(historicalEvidence.empiricalProbabilities.away)}, kernel ${formatPercent(historicalEvidence.kernelWeightedProbabilities.home)} / ${formatPercent(historicalEvidence.kernelWeightedProbabilities.draw)} / ${formatPercent(historicalEvidence.kernelWeightedProbabilities.away)}, and shrunk historical ${formatPercent(historicalEvidence.shrunkProbabilities.home)} / ${formatPercent(historicalEvidence.shrunkProbabilities.draw)} / ${formatPercent(historicalEvidence.shrunkProbabilities.away)}.`}
            />
            <div className="ui-tile-grid">
              <SurfaceMetric label="Kernel ESS" value={formatDecimal(historicalEvidence.uncertainty.effectiveSampleSize)} />
              <SurfaceMetric label="Entropy / Dispersion" value={`${formatDecimal(historicalEvidence.uncertainty.normalizedEntropy)} / ${formatDecimal(historicalEvidence.uncertainty.dispersion, 3)}`} />
              <SurfaceMetric label="Fallback to market" value={formatPercent(historicalEvidence.uncertainty.marketFallbackWeight)} />
            </div>
            {historicalEvidence.similarityModel || historicalEvidence.featureCoverage !== undefined ? (
              <div className="ui-tile-grid">
                <SurfaceMetric label="Similarity model" value={formatSimilarityModel(historicalEvidence.similarityModel)} />
                <SurfaceMetric label="Feature coverage" value={historicalEvidence.featureCoverage === undefined ? "N/A" : formatPercent(historicalEvidence.featureCoverage)} />
                <SurfaceMetric label="Gate status" value={historicalEvidence.gateStatus ?? "N/A"} />
              </div>
            ) : null}
            {historicalEvidence.featureDistance !== undefined || historicalEvidence.oddsDistance !== undefined || historicalEvidence.contextDistance !== undefined ? (
              <div className="ui-tile-grid">
                <SurfaceMetric label="Feature distance" value={historicalEvidence.featureDistance === null || historicalEvidence.featureDistance === undefined ? "N/A" : formatDecimal(historicalEvidence.featureDistance, 3)} />
                <SurfaceMetric label="Odds distance" value={historicalEvidence.oddsDistance === null || historicalEvidence.oddsDistance === undefined ? "N/A" : formatDecimal(historicalEvidence.oddsDistance, 3)} />
                <SurfaceMetric label="Context distance" value={historicalEvidence.contextDistance === null || historicalEvidence.contextDistance === undefined ? "N/A" : formatDecimal(historicalEvidence.contextDistance, 3)} />
              </div>
            ) : null}
            <div className="ui-tile-grid-wide">
              <SoftPanel
                title="Blend Split"
                body={`Contextual ${formatPercent(historicalEvidence.blend.contextualWeight)}, historical ${formatPercent(historicalEvidence.blend.historicalWeight)}, final ${formatPercent(historicalEvidence.blend.final.home)} / ${formatPercent(historicalEvidence.blend.final.draw)} / ${formatPercent(historicalEvidence.blend.final.away)}.`}
              />
              <SoftPanel
                title="Goals / BTTS Support"
                body={`Weighted goals ${formatNullableStat(historicalEvidence.goalSummary.weightedAvgTotalGoals ?? null)}, Over 2.5 ${formatPercent(historicalEvidence.goalSummary.weightedOver25Rate ?? 0)}, BTTS ${formatPercent(historicalEvidence.goalSummary.weightedBttsRate ?? 0)}.`}
              />
            </div>
          </div>
        ) : null}
        <div className="mt-5">
          <SoftPanel
            title="How similarity is ranked"
            body="Historical peers are retrieved directly in normalized 1X2 simplex space. kNN gives the transparent empirical neighborhood, kernel weighting is the main estimator, and sparse or unstable neighborhoods are shrunk back toward the market baseline before blending with the contextual model."
          />
        </div>
        {result.historical.items.length === 0 ? (
          <div className="mt-6">
            <Alert title="No similar matches" tone="warning">
              No comparable historical fixtures were found for this run.
            </Alert>
          </div>
        ) : (
          <MotionStagger className="ui-scroll-list mt-5 grid gap-2.5 pr-1 lg:grid-cols-2">
            {result.historical.items.map((item) => (
              <MotionItem key={item.id}>
                <div className="ui-panel-quiet flex h-full flex-col gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 truncate text-[1.05rem] font-semibold text-[var(--color-ink)]">
                        {item.homeTeam} vs {item.awayTeam}
                      </p>
                      <Badge tone="neutral">{formatPercent(item.similarity)}</Badge>
                    </div>
                    <p className="terminal-mono ui-eyebrow mt-1.5">{item.league}</p>
                    <div className="ui-help mt-2.5 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>Score {formatScoreline(item.homeGoals, item.awayGoals)}</span>
                      <span>{formatHistoricalResult(item.result)}</span>
                      <span>Goals {formatNullableStat(item.totalGoals)}</span>
                      <span>Corners {formatNullableStat(item.totalCorners)}</span>
                      <span>Cards {formatNullableStat(item.totalCards)}</span>
                    </div>
                  </div>
                  <div className="ui-help mt-auto flex flex-wrap items-baseline gap-x-3 border-t border-white/6 pt-2.5">
                    <span className="text-[var(--color-copy)]">
                      H {formatNullableStat(item.homeOdds)} / D {formatNullableStat(item.drawOdds)} / A{" "}
                      {formatNullableStat(item.awayOdds)}
                    </span>
                    <span>Dist {item.oddsDistance === null ? "N/A" : formatDecimal(item.oddsDistance, 3)}</span>
                    <span>
                      Weight{" "}
                      {item.kernelWeight === null || item.kernelWeight === undefined
                        ? "N/A"
                        : formatPercent(item.kernelWeight)}
                    </span>
                  </div>
                </div>
              </MotionItem>
            ))}
          </MotionStagger>
        )}
      </Card>

      <Card className="h-fit">
        <CardTitle>Reasoning &amp; Coverage</CardTitle>
        <CardDescription>
          Why the model leans this way, and which blocks were live-backed versus derived.
        </CardDescription>
        <div className="mt-5 space-y-2">
          {result.explanation.reasons.map((reason, index) => (
            <div key={`${reason}-${index}`} className="ui-panel-quiet ui-help px-3.5 py-2.5">
              {reason}
            </div>
          ))}
        </div>
        <div className="ui-scroll-list mt-4 space-y-2 pr-1">
          {result.prediction.breakdown.contributions.map((item) => (
            <ContributionRow contribution={item} key={`${item.key}-${item.side}`} />
          ))}
        </div>
      </Card>
    </section>
  );
}

function IntelligenceAndDiagnostics({
  result,
  stageMap
}: {
  result: AnalysisResult;
  stageMap: Map<AnalysisStatusEvent["stage"], AnalysisStatusEvent>;
}) {
  return (
    <section className="grid items-start gap-5 xl:grid-cols-[1.35fr_0.65fr]">
      <Card>
        <CardTitle>Team Intelligence</CardTitle>
        <CardDescription>
          Local match notes, availability, rotation, and team-profile context used by the prediction engine.
        </CardDescription>
        <div className="mt-5 grid gap-3 lg:grid-cols-2">
          <TeamIntelCard sideLabel="Home" snapshot={result.intelligence.home} />
          <TeamIntelCard sideLabel="Away" snapshot={result.intelligence.away} />
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <ListPanel title="Lineup notes" items={result.intelligence.lineups} emptyCopy="No lineup notes captured." />
          <ListPanel title="Context notes" items={result.intelligence.formNotes} emptyCopy="No form or context notes captured." />
        </div>
      </Card>

      <Card className="h-fit">
        <CardTitle>Diagnostics Rail</CardTitle>
        <CardDescription>
          Secondary inspection only. The main report above should already answer the match quickly.
        </CardDescription>
        <div className="mt-5 space-y-3">
          <FreshnessRow label="Match synced" value={result.dataFreshness.lastSyncedAt} />
          <FreshnessRow label="Form synced" value={result.dataFreshness.formSyncedAt} />
          <FreshnessRow label="Intelligence captured" value={result.dataFreshness.intelligenceCollectedAt} />
          <FreshnessRow label="Odds captured" value={result.dataFreshness.oddsCollectedAt} />
          <div className="flex flex-wrap gap-2">
            <Badge tone={result.sourceCoverage.baseData}>Base {formatDataState(result.sourceCoverage.baseData)}</Badge>
            <Badge tone={result.sourceCoverage.form}>Form {formatDataState(result.sourceCoverage.form)}</Badge>
            <Badge tone={result.sourceCoverage.intelligence}>Intelligence {formatDataState(result.sourceCoverage.intelligence)}</Badge>
            <Badge tone={result.sourceCoverage.odds}>Odds {formatDataState(result.sourceCoverage.odds)}</Badge>
          </div>
          <SoftPanel title="Agreement signals" body={result.prediction.featureSummary.agreementSignals.length > 0 ? result.prediction.featureSummary.agreementSignals.join(", ") : "No three-way agreement across form, history, and odds."} />
          <details className="ui-panel-quiet p-4">
            <summary className="cursor-pointer text-sm font-semibold text-[var(--color-ink)]">Stage timeline</summary>
            <div className="mt-4 grid gap-3">
              {stageOrder.map((stage) => {
                const event = stageMap.get(stage);
                return (
                  <div key={stage} className="ui-panel-quiet px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-[var(--color-ink)]">{formatStageLabel(stage)}</p>
                      <Badge tone={toneForStage(event?.state)}>{event ? formatStageLabel(event.state) : "Pending"}</Badge>
                    </div>
                    <p className="mt-2 text-sm leading-6 text-[var(--color-copy)]">{event?.message ?? "This stage has not started yet."}</p>
                  </div>
                );
              })}
            </div>
          </details>
        </div>
      </Card>
    </section>
  );
}

function useRememberedAnalysisContext(
  jobId: string | undefined,
  analysisContext: AnalysisNavigationState["analysisContext"]
) {
  const [rememberedContext, setRememberedContext] = useState(analysisContext);

  useEffect(() => {
    if (!jobId || typeof window === "undefined") {
      return;
    }

    if (analysisContext && hasNamedFixture(analysisContext)) {
      window.sessionStorage.setItem(`analysis-context:${jobId}`, JSON.stringify(analysisContext));
      setRememberedContext(analysisContext);
      return;
    }

    const persisted = window.sessionStorage.getItem(`analysis-context:${jobId}`);
    if (!persisted) {
      return;
    }

    try {
      const parsed = JSON.parse(persisted) as AnalysisNavigationState["analysisContext"];
      setRememberedContext(parsed);
    } catch {
      return;
    }
  }, [analysisContext, jobId]);

  return rememberedContext;
}

function hasNamedFixture(analysisContext: AnalysisNavigationState["analysisContext"]) {
  return Boolean(analysisContext?.homeTeamName && analysisContext?.awayTeamName);
}

function resultMatchHeading(
  result: AnalysisResult | undefined,
  analysisContext: AnalysisNavigationState["analysisContext"]
) {
  if (result) {
    return `${result.match.homeTeam.name} vs ${result.match.awayTeam.name}`;
  }

  if (hasNamedFixture(analysisContext)) {
    return `${analysisContext?.homeTeamName} vs ${analysisContext?.awayTeamName}`;
  }

  return "Selected match analysis";
}

function appendStatusEvent(events: AnalysisStatusEvent[], nextEvent: AnalysisStatusEvent) {
  const nextKey = `${nextEvent.stage}:${nextEvent.state}:${nextEvent.progress}:${nextEvent.message}:${nextEvent.updatedAt}`;
  if (events.some((event) => `${event.stage}:${event.state}:${event.progress}:${event.message}:${event.updatedAt}` === nextKey)) {
    return events;
  }

  return [...events, nextEvent].sort(
    (left, right) => new Date(left.updatedAt).getTime() - new Date(right.updatedAt).getTime()
  );
}

export function selectVisibleAnalysisStatus(
  jobId: string | undefined,
  liveStatus: AnalysisStatusEvent | null | undefined,
  fallbackStatus: AnalysisStatusEvent | null | undefined
) {
  if (!jobId) {
    return liveStatus ?? fallbackStatus ?? null;
  }

  if (liveStatus?.jobId === jobId) {
    return liveStatus;
  }

  if (fallbackStatus?.jobId === jobId) {
    return fallbackStatus;
  }

  return null;
}

export function shouldHydrateCompletedAnalysis(status: AnalysisStatusEvent | null | undefined) {
  return status?.state === "completed" && status.progress === 100;
}

function toneForStage(state: AnalysisStatusEvent["state"] | undefined) {
  if (state === "completed") {
    return "fresh" as const;
  }
  if (state === "warning" || state === "failed") {
    return "warning" as const;
  }
  return "neutral" as const;
}

function dominantOutcomeLabel(result: AnalysisResult) {
  const entries = Object.entries(result.prediction.winnerPrediction).sort((left, right) => right[1] - left[1]);
  const winner = entries[0]?.[0] ?? "home";
  return winner === "draw" ? "Draw lean" : winner === "home" ? `${result.match.homeTeam.name} lean` : `${result.match.awayTeam.name} lean`;
}

function formatBetRecommendationLine(
  recommendation: NonNullable<AnalysisResult["explanation"]["betRecommendation"]>
) {
  const probability =
    recommendation.modelProbability === null ? "N/A" : formatPercent(recommendation.modelProbability);
  const edge = recommendation.edge === null ? "N/A" : formatSignedNumber(recommendation.edge);
  const expectedValue =
    recommendation.expectedValue === null ? "N/A" : formatSignedNumber(recommendation.expectedValue);
  const odds =
    recommendation.averageOdds === null ? "N/A" : formatDecimal(recommendation.averageOdds, 2);

  if (recommendation.status === "play") {
    return `Model ${probability}, odds ${odds}, edge ${edge}, EV ${expectedValue}${formatRecommendationLineSuffix(recommendation)}.`;
  }

  return `Closest checked market: ${recommendation.selection ?? "N/A"}${formatRecommendationLineSuffix(recommendation)} at model ${probability}, odds ${odds}, edge ${edge}, EV ${expectedValue}.`;
}

function formatRecommendationLineSuffix(
  recommendation: NonNullable<AnalysisResult["explanation"]["betRecommendation"]>
) {
  return recommendation.market === "asian_handicap" && recommendation.lineValue !== null
    ? ` on ${formatSignedNumber(recommendation.lineValue)}`
    : "";
}

function formatHandicapReport(result: AnalysisResult) {
  const selections = result.prediction.handicapReport?.selections ?? [];
  if (selections.length === 0) {
    return "N/A";
  }
  const strongest = [...selections].sort(
    (left, right) => right.modelProbability - left.modelProbability
  )[0];
  return strongest
    ? `${strongest.label} ${formatPercent(strongest.modelProbability)}`
    : "N/A";
}

function coverageHeadline(result: AnalysisResult) {
  if (getActionableAnalysisWarnings(result.warnings).length > 0) {
    return "Action needed";
  }
  if (result.prediction.featureSummary.derivedBlocks.length > 0) {
    return "Derived mix";
  }
  return "Fully backed";
}

function coverageSubline(result: AnalysisResult) {
  if (result.prediction.featureSummary.missingBlocks.length > 0) {
    return `Missing ${result.prediction.featureSummary.missingBlocks.join(", ")}`;
  }
  if (result.prediction.featureSummary.derivedBlocks.length > 0) {
    return `Derived ${result.prediction.featureSummary.derivedBlocks.join(", ")}`;
  }
  return "No fallback blocks used";
}

function needsManualIntelligencePrompt(result: AnalysisResult) {
  const sections = resolveManualIntelligenceSections(result);
  return (
    result.sourceCoverage.intelligence === "partial" &&
    result.intelligence.provider !== "manual-user" &&
    Object.values(sections).some(Boolean)
  );
}

function extractManualIntelligencePromptReason(result: AnalysisResult) {
  const warning = getActionableAnalysisWarnings(result.warnings).find((item) =>
    manualIntelligenceWarningFragments.some((fragment) =>
      item.toLowerCase().includes(fragment.toLowerCase())
    )
  );

  if (warning) {
    return warning;
  }

  return "The intelligence block was only partially verified, so you can add the missing team information manually and rerun the report.";
}

function needsManualOddsPrompt(result: AnalysisResult) {
  if (result.odds.snapshots.some((snapshot) => snapshot.source === "manual-user")) {
    return false;
  }

  const hasLiveCoverage = hasCompleteLiveMarketCoverage(result.odds.snapshots);
  if (hasLiveCoverage) {
    return false;
  }

  const hasDegradedWarning = result.warnings.some((warning) =>
    manualOddsWarningFragments.some((fragment) =>
      warning.toLowerCase().includes(fragment.toLowerCase())
    )
  );

  return result.sourceCoverage.odds === "partial" && hasDegradedWarning;
}

function extractManualOddsPromptReason(result: AnalysisResult) {
  const warning = result.warnings.find((item) =>
    manualOddsWarningFragments.some((fragment) =>
      item.toLowerCase().includes(fragment.toLowerCase())
    )
  );

  if (warning) {
    return warning;
  }

  return "The captured odds set was incomplete or derived, so the live market bundle needs a cleaner manual input.";
}

function isDerivedOddsSnapshot(source: string, phase: string | null | undefined) {
  const normalizedSource = source.toLowerCase();
  const normalizedPhase = (phase ?? "").toLowerCase();

  return (
    normalizedSource.startsWith("derived") ||
    normalizedSource.includes("fallback") ||
    normalizedSource.includes("prior") ||
    normalizedPhase === "derived"
  );
}

function hasCompleteLiveMarketCoverage(snapshots: AnalysisResult["odds"]["snapshots"]) {
  return (
    hasLiveMarketSelections(snapshots, "1x2", ["home", "draw", "away"]) &&
    hasLiveMarketSelections(snapshots, "totals", ["over", "under"], 2.5) &&
    hasLiveMarketSelections(snapshots, "btts", ["yes", "no"])
  );
}

function hasLiveMarketSelections(
  snapshots: AnalysisResult["odds"]["snapshots"],
  market: string,
  selections: string[],
  lineValue?: number
) {
  const liveSelections = new Set(
    snapshots
      .filter((snapshot) => snapshot.market === market)
      .filter((snapshot) => lineValue === undefined || snapshot.lineValue === lineValue)
      .filter((snapshot) => !isDerivedOddsSnapshot(snapshot.source, snapshot.phase))
      .map((snapshot) => snapshot.selection)
  );

  return selections.every((selection) => liveSelections.has(selection));
}

function resolveManualIntelligenceSections(result: AnalysisResult): ManualIntelligenceSections {
  const warnings = result.warnings.map((warning) => warning.toLowerCase());

  const hasSummaryWarnings = warnings.some(
    (warning) =>
      warning.includes("injury/suspension") ||
      warning.includes("confirmed lineup") ||
      warning.includes("lineup information") ||
      warning.includes("lineup news")
  );

  const hasRestDaysWarnings = warnings.some(
    (warning) =>
      warning.includes("rest days") ||
      warning.includes("last competitive match unavailable") ||
      warning.includes("restdays could not be verified")
  );

  const hasXgWarnings = warnings.some(
    (warning) =>
      warning.includes("current-season per-match xg/xga") ||
      warning.includes("xg/xga")
  );

  const hasContextWarnings = warnings.some(
    (warning) =>
      warning.includes("trusted sources") ||
      warning.includes("not retrieved in this session") ||
      warning.includes("not extractable from trusted sources") ||
      warning.includes("data access blocked") ||
      warning.includes("base match context is not fully fresh") ||
      warning.includes("no preloaded form snapshots were available")
  );

  return {
    summaries: hasSummaryWarnings || result.intelligence.injuries.length === 0 || result.intelligence.lineups.length === 0,
    absences: hasSummaryWarnings,
    restDays: hasRestDaysWarnings,
    tacticalNotes: hasContextWarnings,
    xg: hasXgWarnings
  };
}

type ManualTeamIntelligenceFormState = {
  absences: string;
  restDays: string;
  tacticalNotes: string;
  xgFor: string;
  xgAgainst: string;
};

type ManualIntelligenceFormState = {
  injuries: string;
  suspensions: string;
  lineups: string;
  formNotes: string;
  home: ManualTeamIntelligenceFormState;
  away: ManualTeamIntelligenceFormState;
};

function buildManualIntelligenceFormState(result: AnalysisResult): ManualIntelligenceFormState {
  return {
    injuries: result.intelligence.injuries.join("\n"),
    suspensions: result.intelligence.suspensions.join("\n"),
    lineups: result.intelligence.lineups.join("\n"),
    formNotes: result.intelligence.formNotes.join("\n"),
    home: buildManualTeamIntelligenceFormState(result.intelligence.home),
    away: buildManualTeamIntelligenceFormState(result.intelligence.away)
  };
}

function buildManualTeamIntelligenceFormState(snapshot: TeamIntelligenceSnapshot): ManualTeamIntelligenceFormState {
  return {
    absences: snapshot.absences
      .map((absence) =>
        [
          absence.playerName,
          absence.position,
          absence.status,
          formatOptionalNumber(absence.impactScore),
          absence.keyPlayerTier ?? "",
          absence.note ?? ""
        ].join(" | ")
      )
      .join("\n"),
    restDays: snapshot.restDays !== null ? String(snapshot.restDays) : "",
    tacticalNotes: snapshot.tacticalNotes.join("\n"),
    xgFor: formatOptionalNumber(snapshot.xgFor),
    xgAgainst: formatOptionalNumber(snapshot.xgAgainst)
  };
}

function buildManualIntelligenceInput(
  values: ManualIntelligenceFormState
):
  | { success: true; value: ManualIntelligenceInput }
  | { success: false; message: string } {
  const homeAbsences = parseManualAbsences(values.home.absences);
  if (!homeAbsences.success) {
    return homeAbsences;
  }

  const awayAbsences = parseManualAbsences(values.away.absences);
  if (!awayAbsences.success) {
    return awayAbsences;
  }

  const parsed = {
    injuries: parseLines(values.injuries),
    suspensions: parseLines(values.suspensions),
    lineups: parseLines(values.lineups),
    formNotes: parseLines(values.formNotes),
    home: buildManualTeamIntelligenceInput(values.home, homeAbsences.value),
    away: buildManualTeamIntelligenceInput(values.away, awayAbsences.value)
  };

  return {
    success: true,
    value: compactObject(parsed)
  };
}

function buildManualTeamIntelligenceInput(
  values: ManualTeamIntelligenceFormState,
  absences: NonNullable<ManualIntelligenceInput["home"]>["absences"]
) {
  return compactObject({
    absences,
    restDays: parseOptionalInteger(values.restDays),
    tacticalNotes: parseLines(values.tacticalNotes),
    xgFor: parseOptionalNumber(values.xgFor),
    xgAgainst: parseOptionalNumber(values.xgAgainst)
  });
}

function parseManualAbsences(
  value: string
): { success: true; value: Array<{ playerName: string; position?: string; status?: "out" | "doubtful" | "suspended"; impactScore?: number; keyPlayerTier?: KeyPlayerTier | null; note?: string | null }> } | { success: false; message: string } {
  const lines = parseLines(value) ?? [];
  const items: Array<{ playerName: string; position?: string; status?: "out" | "doubtful" | "suspended"; impactScore?: number; keyPlayerTier?: KeyPlayerTier | null; note?: string | null }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const [playerNameRaw, positionRaw = "", statusRaw = "", impactRaw = "", tierRaw = "", ...noteParts] = line
      .split("|")
      .map((part) => part.trim());

    if (!playerNameRaw) {
      return {
        success: false,
        message: `Absence row ${index + 1} is missing the player name. Use "Player | Position | Status | Impact | Tier | Note".`
      };
    }

    const normalizedStatus = normalizeManualStatus(statusRaw);
    if (statusRaw && !normalizedStatus) {
      return {
        success: false,
        message: `Absence row ${index + 1} has an invalid status. Use out, doubtful, or suspended.`
      };
    }

    const normalizedTier = normalizeManualTier(tierRaw);
    if (tierRaw && normalizedTier === null) {
      return {
        success: false,
        message: `Absence row ${index + 1} has an invalid tier. Use core, important, rotation, or depth.`
      };
    }

    const impactScore = parseOptionalNumber(impactRaw);
    if (impactRaw.trim() && (impactScore === undefined || impactScore < 0 || impactScore > 1)) {
      return {
        success: false,
        message: `Absence row ${index + 1} has an invalid impact. Use a number between 0 and 1.`
      };
    }

    const item: {
      playerName: string;
      position?: string;
      status?: "out" | "doubtful" | "suspended";
      impactScore?: number;
      keyPlayerTier?: KeyPlayerTier | null;
      note?: string | null;
    } = {
      playerName: playerNameRaw
    };

    if (positionRaw) {
      item.position = positionRaw;
    }
    if (normalizedStatus !== undefined && normalizedStatus !== null) {
      item.status = normalizedStatus;
    }
    if (impactScore !== undefined) {
      item.impactScore = impactScore;
    }
    if (normalizedTier !== undefined) {
      item.keyPlayerTier = normalizedTier;
    }

    const note = noteParts.join(" | ").trim();
    if (note) {
      item.note = note;
    }

    items.push(item);
  }

  return {
    success: true,
    value: items
  };
}

function normalizeManualStatus(value: string | undefined) {
  const normalized = (value ?? "").trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (normalized === "out" || normalized === "doubtful" || normalized === "suspended") {
    return normalized;
  }
  return null;
}

function normalizeManualTier(value: string | undefined) {
  const normalized = (value ?? "").trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (
    normalized === "core" ||
    normalized === "important" ||
    normalized === "rotation" ||
    normalized === "depth"
  ) {
    return normalized;
  }
  return null;
}

function parseLines(value: string) {
  const items = value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);

  return items.length > 0 ? items : undefined;
}

function parseOptionalNumber(value: string) {
  const normalized = value.trim();
  if (!normalized) {
    return undefined;
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseOptionalInteger(value: string) {
  const parsed = parseOptionalNumber(value);
  if (parsed === undefined || !Number.isInteger(parsed)) {
    return undefined;
  }
  return parsed;
}

function formatOptionalNumber(value: number | null | undefined) {
  return value === null || value === undefined ? "" : String(value);
}

function compactObject<T extends Record<string, unknown>>(value: T) {
  const entries = Object.entries(value).filter(([, item]) => {
    if (item === undefined) {
      return false;
    }
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.keys(item as Record<string, unknown>).length > 0;
    }
    return true;
  });

  return Object.fromEntries(entries) as T;
}

function formatOddsBasis(value: "live" | "derived") {
  return value === "live" ? "Live market context" : "Derived odds prior";
}

function formatSimilarityBasis(value: "live_odds" | "derived_odds") {
  return value === "live_odds" ? "Live odds-first" : "Derived odds-first";
}

function formatSimilarityModel(value: "odds_only_current" | "hybrid_similarity_v1" | undefined) {
  if (value === "hybrid_similarity_v1") {
    return "Hybrid similarity v1";
  }
  if (value === "odds_only_current") {
    return "Odds-only current";
  }
  return "N/A";
}

function formatHistoricalResult(value: "home" | "draw" | "away" | null) {
  if (!value) {
    return "N/A";
  }
  return value === "home" ? "Home win" : value === "away" ? "Away win" : "Draw";
}

function formatNullableStat(value: number | null) {
  return value === null ? "N/A" : formatDecimal(value);
}

function formatScoreline(homeGoals: number | null, awayGoals: number | null) {
  return homeGoals === null || awayGoals === null ? "N/A" : `${homeGoals}-${awayGoals}`;
}

function summarizeAnalyzedMarketOdds(result: AnalysisResult) {
  const oneXTwoSnapshots = result.odds.snapshots.filter((snapshot) => snapshot.market === "1x2");

  return {
    homeOdds: averageOddsForSelection(result.odds.snapshots, "1x2", "home"),
    drawOdds: averageOddsForSelection(result.odds.snapshots, "1x2", "draw"),
    awayOdds: averageOddsForSelection(result.odds.snapshots, "1x2", "away"),
    over25Odds: averageOddsForSelection(result.odds.snapshots, "totals", "over", 2.5),
    under25Odds: averageOddsForSelection(result.odds.snapshots, "totals", "under", 2.5),
    bttsYesOdds: averageOddsForSelection(result.odds.snapshots, "btts", "yes"),
    bttsNoOdds: averageOddsForSelection(result.odds.snapshots, "btts", "no"),
    sourceCount: oneXTwoSnapshots.length,
  };
}

function averageOddsForSelection(
  snapshots: AnalysisResult["odds"]["snapshots"],
  market: string,
  selection: string,
  lineValue?: number
) {
  const values = snapshots
    .filter((snapshot) => snapshot.market === market)
    .filter((snapshot) => lineValue === undefined || snapshot.lineValue === lineValue)
    .filter((snapshot) => snapshot.selection === selection)
    .map((snapshot) => snapshot.oddsValue);

  if (values.length === 0) {
    return null;
  }

  return values.reduce((total, value) => total + value, 0) / values.length;
}

function ProbabilityRail({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3 text-sm text-[var(--color-copy)]">
        <span>{label}</span>
        <span className="font-semibold">{formatPercent(value)}</span>
      </div>
      <ProgressBar value={value * 100} />
    </div>
  );
}

function HeroMetric({
  label,
  value,
  secondary,
  compact = false
}: {
  label: string;
  value: string;
  secondary: string;
  compact?: boolean;
}) {
  return <StatTile helper={secondary} label={label} size={compact ? "sm" : "md"} value={value} />;
}

function MarketTile({ label, value, helper }: { label: string; value: string; helper: string }) {
  return <StatTile className="min-h-[7rem]" helper={helper} label={label} size="lg" value={value} />;
}

function SurfaceMetric({ label, value }: { label: string; value: string }) {
  return <StatTile label={label} size="sm" value={value} />;
}

function MetricRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-4 text-[0.95rem] text-[var(--color-copy)]">
      <dt>{label}</dt>
      <dd className="min-w-0 max-w-[64%] text-right font-semibold leading-6 text-[var(--color-ink)] break-words">{value}</dd>
    </div>
  );
}

function SoftPanel({ title, body }: { title: string; body: string }) {
  return <Panel title={title}>{body}</Panel>;
}

function ContributionRow({ contribution }: { contribution: PredictionContribution }) {
  return (
    <div className="ui-panel-quiet px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-semibold text-ink">{contribution.label}</p>
        <Badge tone={contribution.side === "away" ? "warning" : contribution.side === "home" ? "fresh" : "neutral"}>
          Effect {formatSignedNumber(contribution.effect)}
        </Badge>
      </div>
      <p className="mt-2 text-sm text-[var(--color-copy)]">
        Raw value {formatSignedNumber(contribution.value)}
        {contribution.note ? ` / ${contribution.note}` : ""}
      </p>
    </div>
  );
}

function TeamIntelCard({ sideLabel, snapshot }: { sideLabel: string; snapshot: TeamIntelligenceSnapshot }) {
  const absences = sortAbsencesForDisplay(snapshot.absences);

  return (
    <div className="ui-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="terminal-mono text-xs font-semibold uppercase tracking-[0.2em] text-[var(--color-soft)]">{sideLabel}</p>
          <h3 className="mt-1 text-lg font-semibold text-ink">{snapshot.teamName}</h3>
        </div>
        <Badge tone="neutral">Lineup {formatPercent(snapshot.lineupConfidence)}</Badge>
      </div>
      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <SurfaceMetric label="Rotation" value={formatPercent(snapshot.rotationRisk)} />
        <SurfaceMetric label="Rest days" value={snapshot.restDays !== null ? String(snapshot.restDays) : "N/A"} />
        <SurfaceMetric label="Motivation" value={formatSignedNumber(snapshot.motivation)} />
      </div>
      <div className="broadcast-panel mt-4 rounded-[1.4rem] px-4 py-3 text-sm text-[var(--color-copy)]">
        Availability penalty {formatSignedNumber(snapshot.availabilityPenalty)}
      </div>
      <div className="mt-4 space-y-2 text-sm text-[var(--color-copy)]">
        <p className="font-semibold text-ink">Absences</p>
        {absences.length === 0 ? (
          <p className="text-[var(--color-muted)]">No listed absences.</p>
        ) : (
          absences.map((absence, index) => (
            <AbsenceRow absence={absence} key={`${snapshot.teamId}-${absence.playerName}-${index}`} />
          ))
        )}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Badge tone="fresh">Attack {formatPercent(snapshot.teamProfile.attackRating)}</Badge>
        <Badge tone="fresh">Defense {formatPercent(snapshot.teamProfile.defenseRating)}</Badge>
        <Badge tone="neutral">Tempo {formatPercent(snapshot.teamProfile.tempoRating)}</Badge>
        <Badge tone="warning">Aggression {formatPercent(snapshot.teamProfile.aggressionRating)}</Badge>
        <Badge tone="neutral">Set pieces {formatPercent(snapshot.teamProfile.setPieceRating)}</Badge>
      </div>
      {snapshot.tacticalNotes.length > 0 ? (
        <div className="mt-4 space-y-2 text-sm leading-6 text-[var(--color-copy)]">
          {snapshot.tacticalNotes.map((note, index) => (
            <div key={`${snapshot.teamId}-note-${index}`} className="intel-panel rounded-[1.2rem] px-3 py-2">
              {note}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AbsenceRow({ absence }: { absence: PlayerAvailability }) {
  const keyPlayerLabel = formatKeyPlayerTier(absence.keyPlayerTier);

  return (
    <div className="intel-panel rounded-[1.2rem] px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-semibold text-ink">
          {absence.playerName} <span className="font-normal text-[var(--color-muted)]">[{absence.position}]</span>
        </p>
        {keyPlayerLabel ? (
          <Badge tone={absence.keyPlayerTier === "core" ? "fresh" : absence.keyPlayerTier === "important" ? "warning" : "neutral"}>
            {keyPlayerLabel}
          </Badge>
        ) : null}
      </div>
      <p className="text-[var(--color-copy)]">{buildAbsenceMeta(absence)}</p>
    </div>
  );
}

function ListPanel({ title, items, emptyCopy }: { title: string; items: string[]; emptyCopy: string }) {
  return (
    <div className="rounded-[1.5rem] border border-[var(--color-line)] bg-white/[0.03] p-4">
      <h3 className="text-base font-semibold text-ink">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-3 text-sm leading-6 text-[var(--color-muted)]">{emptyCopy}</p>
      ) : (
        <ul className="mt-3 space-y-2 text-sm leading-6 text-[var(--color-copy)]">
          {items.map((item, index) => (
            <li key={`${title}-${index}`}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FreshnessRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex items-center justify-between gap-4 text-sm text-[var(--color-copy)]">
      <dt>{label}</dt>
      <dd className="font-semibold text-ink">{formatRelativeSync(value)}</dd>
    </div>
  );
}

function displayPredictionModelName(modelVersion: string) {
  return modelVersion.startsWith("core-research-")
    ? "JJ-forecast v1.0 preview"
    : modelVersion;
}

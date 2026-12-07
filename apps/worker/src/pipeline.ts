import { cacheTtls, isFresh, loadEnv, providerKeys, redisChannels } from "@match-analyze/config";
import { AnalysisResultSchema, H2HContextSchema } from "@match-analyze/contracts";
import type {
  AnalysisResult,
  AnalysisStatusEvent,
  ClosingLineValueReport,
  DataFreshness,
  DataState,
  ExternalPredictionContext,
  H2HContext,
  InternalPredictResponse,
  IntelligencePayload,
  KeyPlayerTier,
  ManualIntelligenceInput,
  ManualMarketOdds,
  MatchContext,
  MatchWeatherContext,
  OddsSnapshot,
  PlayerAvailability,
  RefereeProfile,
  SourceCoverage,
  TeamFormSnapshot,
  TeamIntelligenceSnapshot,
  TeamEventHistory,
  TeamEventMatch
} from "@match-analyze/contracts";
import {
  AdminRepository,
  AnalysisRepository,
  ClosingLineValueRepository,
  MatchRepository,
  OddsRepository,
  PredictionRepository,
  getPrimarySource,
  teamNamesEquivalent,
  toMatchContext
} from "@match-analyze/db";
import { explain, predict, scrapeIntelligence, scrapeOdds, scrapeRefereeProfile } from "./service-clients.js";
import { redis, type AnalysisJobPayload, type OddsCaptureJobPayload } from "./queue.js";
import { buildScrapeProviderContext } from "./scrape-provider-context.js";
import { buildH2HContext } from "./h2h-enrichment.js";

type Stage = AnalysisStatusEvent["stage"];
const env = loadEnv();
const DERIVED_FORM_PROVIDER = "derived-local";
const MANUAL_MARKET_ODDS_WARNING =
  "Manual 1X2, totals, and BTTS odds were supplied for this analysis rerun.";
const MIN_LINEUP_HISTORY_MATCHES = 3;
const MAX_LINEUP_HISTORY_AGE_DAYS = 45;
// Covers the full imported history (current maximum is below 1,000 matches per
// team) while retaining a hard payload bound for pathological identities.
const MARKET_SURPRISE_HISTORY_LIMIT = 2000;
const PINNACLE_STALE_CUTOFF = new Date("2025-07-23T00:00:00.000Z");
const AGGREGATE_HISTORICAL_BOOKMAKERS = new Set([
  "market-avg",
  "market-max",
  "betbrain-avg",
  "betbrain-max"
]);
const MANUAL_ODDS_REPLACED_WARNING_FRAGMENTS = [
  "Derived odds prior is not a live bookmaker market",
  "OpenAI live-odds fallback returned invalid JSON.",
  "Using derived odds prior because no live odds source was confirmed",
  "The Odds API",
];
const MANUAL_INTELLIGENCE_REPLACED_WARNING_FRAGMENTS = [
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

export class AnalysisPipeline {
  private readonly analysisRepository = new AnalysisRepository();
  private readonly matchRepository = new MatchRepository();
  private readonly oddsRepository = new OddsRepository();
  private readonly predictionRepository = new PredictionRepository();
  private readonly closingLineValueRepository = new ClosingLineValueRepository();
  private readonly adminRepository = new AdminRepository();

  async process(job: AnalysisJobPayload) {
    if (job.sourceJobId) {
      await this.processManualRevision(job);
      return;
    }

    const warnings: string[] = [];

    try {
      await this.publish({
        jobId: job.jobId,
        stage: "base_data",
        state: "running",
        progress: 5,
        message: "Fetching base match data.",
        updatedAt: new Date().toISOString()
      });

      const { match, matchContext, baseDataState, freshness } = await this.ensureMatch(
        job.jobId,
        job.matchId,
        warnings
      );
      const scrapeProviderContext = await buildScrapeProviderContext(
        this.matchRepository,
        match,
        matchContext,
        match.date
      );
      const externalPrediction = resolveExternalPredictionContext(scrapeProviderContext);

      const intelligence = await this.runStage(
        "intelligence",
        20,
        "Scraping match intelligence.",
        job.jobId,
        warnings,
        async () =>
          scrapeIntelligence({
            jobId: job.jobId,
            matchId: job.matchId,
            targets: [],
            match: matchContext,
            providerContext: scrapeProviderContext
          })
      );
      if (job.manualIntelligence) {
        applyManualIntelligence(intelligence, job.manualIntelligence);
      }
      await this.recordSourceHealthFromScraper(
        "intelligence",
        job.jobId,
        job.matchId,
        intelligence.sourceHealth ?? []
      );
      await this.enrichIntelligenceWithFreeData(intelligence, matchContext, match.date);
      applyIntelligenceXgToForm(matchContext, intelligence);
      await this.persistConsumedScraperGapFill(job.matchId, matchContext, intelligence);

      await this.publish({
        jobId: job.jobId,
        stage: "form",
        state: "running",
        progress: 35,
        message: "Normalizing team form signals.",
        updatedAt: new Date().toISOString(),
        warnings: [...warnings, ...intelligence.warnings]
      });

      const formState = matchContext.coverage.form;
      const formWarnings = resolveFormWarnings(formState, intelligence);
      warnings.push(...formWarnings);
      await this.publish({
        jobId: job.jobId,
        stage: "form",
        state: formWarnings.length > 0 ? "warning" : "completed",
        progress: 45,
        message: formWarnings[0] ?? "Team form normalized.",
        updatedAt: new Date().toISOString(),
        warnings
      });

      const odds = await this.runStage(
        "odds",
        60,
        "Scraping and aggregating odds.",
        job.jobId,
        warnings,
        async () =>
          scrapeOdds({
            jobId: job.jobId,
            matchId: job.matchId,
            targets: [],
            match: matchContext,
            providerContext: scrapeProviderContext
          })
      );
      if (job.manualOdds) {
        applyManualMarketOdds(odds, job.manualOdds);
      }
      await this.recordSourceHealthFromScraper(
        "odds",
        job.jobId,
        job.matchId,
        odds.sourceHealth ?? []
      );
      odds.snapshots = attachFairProbabilities(odds.snapshots);
      odds.snapshots = applyClvReportMetadataToOddsSnapshots(
        odds.snapshots,
        await this.closingLineValueRepository.report()
      );
      odds.snapshots = demoteInPlayOddsSnapshots(odds.snapshots, match.date, warnings);

      if (odds.snapshots.length > 0) {
        await this.oddsRepository.insertSnapshots(
          job.matchId,
          odds.snapshots.map((snapshot) => ({
            source: snapshot.source,
            bookmaker: snapshot.bookmaker ?? null,
            market: snapshot.market,
            selection: snapshot.selection,
            phase: snapshot.phase ?? null,
            lineValue: snapshot.lineValue ?? null,
            oddsValue: snapshot.oddsValue,
            impliedProbability: snapshot.impliedProbability,
            fairProbability: snapshot.fairProbability ?? null,
            capturedAt: snapshot.capturedAt ?? null,
            metadata: snapshot.metadata ?? null
          }))
        );
      }

      assertCompletePredictionInputs({
        baseData: baseDataState,
        form: formState,
        intelligence: intelligence.dataState,
        odds: odds.dataState,
        formSnapshots: matchContext.form
      });

      await this.publish({
        jobId: job.jobId,
        stage: "historical",
        state: "running",
        progress: 68,
        message: "Querying historical similarity set.",
        updatedAt: new Date().toISOString(),
        warnings
      });

      const historicalCandidates = (await this.matchRepository.findSimilarMatches(job.matchId, 4000)).map(
        (candidate) => ({
          ...candidate,
          date: candidate.date.toISOString()
        })
      );
      const teamHistories = await this.buildTeamHistories(matchContext, match.date);
      const refereeProfile = await this.buildRefereeProfile(matchContext, match.date);
      const localH2hContext = await buildH2HContext(
        this.matchRepository,
        match,
        match.date,
        matchContext.league
      );
      const h2hContext = shouldUseLocalH2HContext(localH2hContext)
        ? localH2hContext
        : resolveProviderH2HContext(match.sources);
      await this.publish({
        jobId: job.jobId,
        stage: "historical",
        state: "completed",
        progress: 74,
        message: `Loaded ${historicalCandidates.length} historical candidates.`,
        updatedAt: new Date().toISOString(),
        warnings
      });

      const prediction = await this.runStage(
        "prediction",
        85,
        "Running prediction model.",
        job.jobId,
        warnings,
        async () =>
          predict({
            jobId: job.jobId,
            matchId: job.matchId,
            match: matchContext,
            historicalCandidates,
            teamHistories,
            refereeProfile,
            h2hContext,
            externalPrediction,
            intelligence,
            odds
          })
      );
      const predictionWarnings = resolvePredictionDataWarnings(prediction, matchContext, refereeProfile);
      if (predictionWarnings.length > 0) {
        warnings.push(...predictionWarnings);
        await this.publish({
          jobId: job.jobId,
          stage: "prediction",
          state: "warning",
          progress: 86,
          message: predictionWarnings[0] ?? "Prediction completed with degraded provider inputs.",
          updatedAt: new Date().toISOString(),
          warnings: dedupeWarnings(warnings)
        });
      }

      const predictedWinner = dominantWinner(prediction);
      const predictedCorners = asNumber(prediction.markets["corners_total"]);
      const predictedCards = asNumber(prediction.markets["cards_total"]);

      await this.predictionRepository.create(job.matchId, {
        ...(predictedWinner ? { predictedWinner } : {}),
        predictedGoalsOu: serializeJson({
          over_2_5: prediction.markets["over_2_5"] ?? null
        }),
        ...(predictedCorners !== undefined ? { predictedCorners } : {}),
        ...(predictedCards !== undefined ? { predictedCards } : {}),
        confidenceScore: prediction.confidenceScore,
        dataQualityScore: prediction.dataQualityScore,
        calibrationVersion: prediction.calibrationVersion,
        confidenceComponents: serializeJson(prediction.confidenceComponents),
        modelVersion: prediction.modelVersion,
        markets: serializeJson(prediction.markets)
      });

      const explanation = await this.runStage(
        "explanation",
        92,
        "Generating natural-language reasoning.",
        job.jobId,
        warnings,
        async () =>
          explain({
            jobId: job.jobId,
            matchId: job.matchId,
            match: matchContext,
            prediction,
            intelligence,
            odds
          })
      );

      await this.publish({
        jobId: job.jobId,
        stage: "compile",
        state: "running",
        progress: 97,
        message: "Compiling final analysis payload.",
        updatedAt: new Date().toISOString(),
        warnings
      });

      const sourceCoverage: SourceCoverage = {
        baseData: baseDataState,
        form: matchContext.coverage.form,
        intelligence: intelligence.dataState,
        odds: odds.dataState
      };

      const result: AnalysisResult = {
        jobId: job.jobId,
        matchId: job.matchId,
        summary: explanation.summary,
        confidenceScore: prediction.confidenceScore,
        winnerPrediction: prediction.winnerPrediction,
        markets: prediction.markets,
        match: matchContext,
        intelligence,
        odds,
        historical: {
          items: prediction.rankedHistoricalMatches
        },
        prediction: {
          ...prediction
        },
        explanation: {
          summary: explanation.summary,
          reasons: explanation.reasons,
          detailedAnalysis: explanation.detailedAnalysis,
          betRecommendation: explanation.betRecommendation,
          betRecommendations: explanation.betRecommendations
        },
        sourceCoverage,
        dataFreshness: {
          ...freshness,
          intelligenceCollectedAt: intelligence.collectedAt,
          oddsCollectedAt: odds.collectedAt
        },
        warnings: dedupeWarnings([
          ...warnings,
          ...intelligence.warnings,
          ...odds.warnings
        ]),
        generatedAt: new Date().toISOString()
      };

      await this.analysisRepository.storeResult(job.jobId, result);
      await redis.setex(`analysis:result:${job.jobId}`, cacheTtls.fullAnalysisSeconds, JSON.stringify(result));

      await this.publish({
        jobId: job.jobId,
        stage: "compile",
        state: "completed",
        progress: 100,
        message: "Analysis completed.",
        updatedAt: new Date().toISOString(),
        warnings: result.warnings
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Analysis pipeline failed.";
      await this.publish({
        jobId: job.jobId,
        stage: "compile",
        state: "failed",
        progress: 100,
        message,
        updatedAt: new Date().toISOString(),
        warnings
      });
      throw error;
    }
  }

  private async processManualRevision(job: AnalysisJobPayload) {
    const warnings: string[] = [];

    try {
      const sourceJob = await this.analysisRepository.findById(job.sourceJobId!);
      if (!sourceJob?.result) {
        throw new Error("Source analysis result is missing.");
      }

      const sourceResult = AnalysisResultSchema.parse(sourceJob.result);
      if (sourceResult.matchId !== job.matchId) {
        throw new Error("Source analysis result does not match the requested match.");
      }

      warnings.push(...filterWarningsForManualRevision(sourceResult.warnings, job));
      const matchContext = cloneAnalysisBlock(sourceResult.match);
      const intelligence = cloneAnalysisBlock(sourceResult.intelligence);
      const odds = cloneAnalysisBlock(sourceResult.odds);
      const historicalCandidates = (await this.matchRepository.findSimilarMatches(job.matchId, 4000)).map(
        (candidate) => ({
          ...candidate,
          date: candidate.date.toISOString()
        })
      );

      await this.publish({
        jobId: job.jobId,
        stage: "base_data",
        state: "completed",
        progress: 12,
        message: "Reusing base match data from the source analysis.",
        updatedAt: new Date().toISOString(),
        warnings
      });

      if (job.manualIntelligence) {
        applyManualIntelligence(intelligence, job.manualIntelligence);
        applyIntelligenceXgToForm(matchContext, intelligence);
      }

      await this.publish({
        jobId: job.jobId,
        stage: "intelligence",
        state: "completed",
        progress: 35,
        message: job.manualIntelligence
          ? "Manual intelligence applied to the source analysis context."
          : "Reusing intelligence from the source analysis.",
        updatedAt: new Date().toISOString(),
        warnings
      });

      await this.publish({
        jobId: job.jobId,
        stage: "form",
        state: "completed",
        progress: 45,
        message: job.manualIntelligence
          ? "Team form signals updated from manual intelligence."
          : "Reusing team form signals from the source analysis.",
        updatedAt: new Date().toISOString(),
        warnings
      });

      if (job.manualOdds) {
        applyManualMarketOdds(odds, job.manualOdds);
      }
      odds.snapshots = attachFairProbabilities(odds.snapshots);
      odds.snapshots = applyClvReportMetadataToOddsSnapshots(
        odds.snapshots,
        await this.closingLineValueRepository.report()
      );
      odds.snapshots = demoteInPlayOddsSnapshots(
        odds.snapshots,
        new Date(matchContext.kickoffAt),
        warnings
      );

      if (job.manualOdds && odds.snapshots.length > 0) {
        await this.oddsRepository.insertSnapshots(
          job.matchId,
          odds.snapshots.map((snapshot) => ({
            source: snapshot.source,
            bookmaker: snapshot.bookmaker ?? null,
            market: snapshot.market,
            selection: snapshot.selection,
            phase: snapshot.phase ?? null,
            lineValue: snapshot.lineValue ?? null,
            oddsValue: snapshot.oddsValue,
            impliedProbability: snapshot.impliedProbability,
            fairProbability: snapshot.fairProbability ?? null,
            capturedAt: snapshot.capturedAt ?? null,
            metadata: snapshot.metadata ?? null
          }))
        );
      }

      await this.publish({
        jobId: job.jobId,
        stage: "odds",
        state: odds.dataState === "fresh" ? "completed" : "warning",
        progress: 60,
        message: job.manualOdds
          ? "Manual market odds applied to the source analysis context."
          : "Reusing odds from the source analysis.",
        updatedAt: new Date().toISOString(),
        warnings: dedupeWarnings([...warnings, ...odds.warnings])
      });

      await this.publish({
        jobId: job.jobId,
        stage: "historical",
        state: "completed",
        progress: 74,
        message: `Loaded ${historicalCandidates.length} local historical candidates.`,
        updatedAt: new Date().toISOString(),
        warnings
      });

      const prediction = await this.runStage(
        "prediction",
        85,
        "Running prediction model with manual replacements.",
        job.jobId,
        warnings,
        async () =>
          predict({
            jobId: job.jobId,
            matchId: job.matchId,
            match: matchContext,
            historicalCandidates,
            teamHistories: { home: [], away: [] },
            refereeProfile: null,
            h2hContext: null,
            externalPrediction: null,
            intelligence,
            odds
          })
      );

      const predictedWinner = dominantWinner(prediction);
      const predictedCorners = asNumber(prediction.markets["corners_total"]);
      const predictedCards = asNumber(prediction.markets["cards_total"]);

      await this.predictionRepository.create(job.matchId, {
        ...(predictedWinner ? { predictedWinner } : {}),
        predictedGoalsOu: serializeJson({
          over_2_5: prediction.markets["over_2_5"] ?? null
        }),
        ...(predictedCorners !== undefined ? { predictedCorners } : {}),
        ...(predictedCards !== undefined ? { predictedCards } : {}),
        confidenceScore: prediction.confidenceScore,
        dataQualityScore: prediction.dataQualityScore,
        calibrationVersion: prediction.calibrationVersion,
        confidenceComponents: serializeJson(prediction.confidenceComponents),
        modelVersion: prediction.modelVersion,
        markets: serializeJson(prediction.markets)
      });

      const explanation = await this.runStage(
        "explanation",
        92,
        "Generating natural-language reasoning with manual replacements.",
        job.jobId,
        warnings,
        async () =>
          explain({
            jobId: job.jobId,
            matchId: job.matchId,
            match: matchContext,
            prediction,
            intelligence,
            odds
          })
      );

      await this.publish({
        jobId: job.jobId,
        stage: "compile",
        state: "running",
        progress: 97,
        message: "Compiling manual revision analysis payload.",
        updatedAt: new Date().toISOString(),
        warnings
      });

      const sourceCoverage: SourceCoverage = {
        baseData: sourceResult.sourceCoverage.baseData,
        form: matchContext.coverage.form,
        intelligence: intelligence.dataState,
        odds: odds.dataState
      };

      const result: AnalysisResult = {
        jobId: job.jobId,
        matchId: job.matchId,
        summary: explanation.summary,
        confidenceScore: prediction.confidenceScore,
        winnerPrediction: prediction.winnerPrediction,
        markets: prediction.markets,
        match: matchContext,
        intelligence,
        odds,
        historical: {
          items: prediction.rankedHistoricalMatches
        },
        prediction: {
          ...prediction
        },
        explanation: {
          summary: explanation.summary,
          reasons: explanation.reasons,
          detailedAnalysis: explanation.detailedAnalysis,
          betRecommendation: explanation.betRecommendation,
          betRecommendations: explanation.betRecommendations
        },
        sourceCoverage,
        dataFreshness: {
          ...sourceResult.dataFreshness,
          intelligenceCollectedAt: intelligence.collectedAt,
          oddsCollectedAt: odds.collectedAt
        },
        warnings: dedupeWarnings([
          ...warnings,
          ...intelligence.warnings,
          ...odds.warnings
        ]),
        generatedAt: new Date().toISOString()
      };

      await this.analysisRepository.storeResult(job.jobId, result);
      await redis.setex(`analysis:result:${job.jobId}`, cacheTtls.fullAnalysisSeconds, JSON.stringify(result));

      await this.publish({
        jobId: job.jobId,
        stage: "compile",
        state: "completed",
        progress: 100,
        message: "Manual revision analysis completed.",
        updatedAt: new Date().toISOString(),
        warnings: result.warnings
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Manual revision analysis failed.";
      await this.publish({
        jobId: job.jobId,
        stage: "compile",
        state: "failed",
        progress: 100,
        message,
        updatedAt: new Date().toISOString(),
        warnings
      });
    }
  }

  private async ensureMatch(jobId: string, matchId: string, warnings: string[]) {
    const existing = await this.matchRepository.findById(matchId);
    if (existing) {
      const source = getPrimarySource(existing);
      if (!source) {
        throw new Error("Match is missing provider-backed source metadata.");
      }

      const baseDataState = resolveBaseDataState(existing);
      const message =
        baseDataState === "fresh"
          ? "Base match data loaded from persisted provider sync."
          : baseDataState === "stale"
            ? "Base match data is stale; continuing with persisted context."
            : "Base match data is partial; continuing with persisted context.";
      if (baseDataState !== "fresh") {
        warnings.push(message);
      }

      await this.publish({
        jobId,
        stage: "base_data",
        state: baseDataState === "fresh" ? "completed" : "warning",
        progress: 12,
        message,
        updatedAt: new Date().toISOString(),
        warnings
      });

      const matchContext = toMatchContext(existing);
      matchContext.source.dataState = baseDataState;
      matchContext.coverage.baseData = baseDataState;
      matchContext.coverage.form = resolveFormState(existing);
      await this.ensureMatchContextForm(matchContext, existing.date);

      return {
        match: existing,
        matchContext,
        baseDataState,
        freshness: buildFreshness(existing)
      };
    }

    throw new Error("Base match data is missing. Sync the match before starting analysis.");
  }

  private async runStage<T>(
    stage: Stage,
    progress: number,
    message: string,
    jobId: string,
    warnings: string[],
    operation: () => Promise<T>
  ) {
    await this.publish({
      jobId,
      stage,
      state: "running",
      progress: Math.max(progress - 8, 0),
      message,
      updatedAt: new Date().toISOString(),
      warnings
    });

    try {
      const result = await operation();
      await this.publish({
        jobId,
        stage,
        state: "completed",
        progress,
        message: `${message} Complete.`,
        updatedAt: new Date().toISOString(),
        warnings
      });
      return result;
    } catch (error) {
      const warning = error instanceof Error ? error.message : `${stage} stage failed.`;
      warnings.push(warning);
      await this.publish({
        jobId,
        stage,
        state: "warning",
        progress,
        message: warning,
        updatedAt: new Date().toISOString(),
        warnings
      });
      throw error;
    }
  }

  private async recordSourceHealthFromScraper(
    stage: Stage,
    jobId: string,
    matchId: string,
    sourceHealth: Array<{
      provider: string;
      endpoint: string;
      status: "healthy" | "degraded" | "down";
      message: string;
      capturedAt: string;
    }>
  ) {
    if (sourceHealth.length === 0) {
      return;
    }

    await Promise.allSettled(
      sourceHealth.map((item) =>
        this.adminRepository.recordSourceHealth({
          sourceKey: item.provider,
          status: item.status,
          errorMessage: item.status === "healthy" ? null : item.message,
          metadata: {
            stage,
            jobId,
            matchId,
            endpoint: item.endpoint,
            capturedAt: item.capturedAt
          }
        })
      )
    );
  }

  async captureScheduledOdds(job: OddsCaptureJobPayload) {
    const match = await this.matchRepository.findById(job.matchId);
    if (!match) {
      throw new Error(`Match ${job.matchId} was not found for scheduled odds capture.`);
    }

    const matchContext = toMatchContext(match);
    const scrapeProviderContext = await buildScrapeProviderContext(
      this.matchRepository,
      match,
      matchContext,
      match.date
    );
    const odds = await scrapeOdds({
      jobId: oddsCaptureJobId(job.phase, job.matchId),
      matchId: job.matchId,
      targets: ["the-odds-api-scheduled", `phase:${job.phase}`],
      match: matchContext,
      providerContext: scrapeProviderContext
    });
    await this.recordSourceHealthFromScraper(
      "odds",
      oddsCaptureJobId(job.phase, job.matchId),
      job.matchId,
      odds.sourceHealth ?? []
    );
    odds.snapshots = attachFairProbabilities(odds.snapshots);
    odds.snapshots = demoteInPlayOddsSnapshots(odds.snapshots, match.date, []);

    await this.persistOddsSnapshots(job.matchId, odds.snapshots);
  }

  async enqueueScheduledOddsCaptures(queue: {
    add: (
      name: string,
      data: OddsCaptureJobPayload,
      options?: { jobId?: string; removeOnComplete?: number; removeOnFail?: number }
    ) => Promise<unknown>;
  }) {
    const [hourlyUsed, dailyUsed] = await Promise.all([
      this.oddsRepository.estimateOddsApiCreditsSince(new Date(Date.now() - 60 * 60 * 1000)),
      this.oddsRepository.estimateOddsApiCreditsSince(new Date(Date.now() - 24 * 60 * 60 * 1000))
    ]);
    let hourlyRemaining = Math.max(0, env.ODDS_CAPTURE_MAX_CREDITS_PER_HOUR - hourlyUsed);
    let dailyRemaining = Math.max(0, env.ODDS_CAPTURE_MAX_CREDITS_PER_DAY - dailyUsed);
    if (hourlyRemaining <= 0 || dailyRemaining <= 0) {
      return 0;
    }

    const candidates = await this.matchRepository.findMatchesNeedingOddsCapture(new Date(), {
      limit: env.ODDS_CAPTURE_MAX_JOBS_PER_SCAN * 3
    });
    let enqueued = 0;
    for (const candidate of candidates) {
      if (enqueued >= env.ODDS_CAPTURE_MAX_JOBS_PER_SCAN) {
        break;
      }
      const estimatedCost = candidate.estimatedCost ?? 1;
      if (estimatedCost > hourlyRemaining || estimatedCost > dailyRemaining) {
        continue;
      }
      await queue.add("capture", candidate, {
        jobId: oddsCaptureJobId(candidate.phase, candidate.matchId),
        removeOnComplete: 200,
        removeOnFail: 200
      });
      hourlyRemaining -= estimatedCost;
      dailyRemaining -= estimatedCost;
      enqueued += 1;
    }
    return enqueued;
  }

  private async persistOddsSnapshots(matchId: string, snapshots: OddsSnapshot[]) {
    if (snapshots.length === 0) {
      return;
    }

    await this.oddsRepository.insertSnapshots(
      matchId,
      snapshots.map((snapshot) => ({
        source: snapshot.source,
        bookmaker: snapshot.bookmaker ?? null,
        market: snapshot.market,
        selection: snapshot.selection,
        phase: snapshot.phase ?? null,
        lineValue: snapshot.lineValue ?? null,
        oddsValue: snapshot.oddsValue,
        impliedProbability: snapshot.impliedProbability,
        fairProbability: snapshot.fairProbability ?? null,
        capturedAt: snapshot.capturedAt ?? null,
        metadata: snapshot.metadata ?? null
      }))
    );
  }

  private async publish(event: AnalysisStatusEvent) {
    const normalized: AnalysisStatusEvent = {
      ...event,
      jobId: event.jobId,
      warnings: event.warnings ?? []
    };

    await this.analysisRepository.recordEvent(normalized);
    await redis.publish(redisChannels.analysisStatus, JSON.stringify(normalized));
  }

  private async ensureMatchContextForm(matchContext: MatchContext, kickoffAt: Date) {
    const persistedFormState = matchContext.coverage.form;
    const snapshotsBySide = new Map<"home" | "away", TeamFormSnapshot>();

    for (const side of ["home", "away"] as const) {
      const existing = matchContext.form.find((snapshot) => snapshot.homeAwayFlag === side);
      const team = side === "home" ? matchContext.homeTeam : matchContext.awayTeam;
      const shouldDerive =
        !existing ||
        persistedFormState !== "fresh" ||
        existing.dataState !== "fresh" ||
        existing.last5Results.length === 0;

      const derived = shouldDerive
        ? await this.deriveFormSnapshot(team.id, team.name, side, kickoffAt)
        : null;

      if (derived) {
        snapshotsBySide.set(side, derived);
        continue;
      }

      if (existing) {
        snapshotsBySide.set(
          side,
          normalizeExistingFormSnapshot(existing, persistedFormState)
        );
      }
    }

    matchContext.form = await Promise.all(
      (["home", "away"] as const)
        .flatMap((side) => {
          const snapshot = snapshotsBySide.get(side);
          return snapshot ? [snapshot] : [];
        })
        .map((snapshot) => this.enrichFormSnapshot(snapshot, kickoffAt, matchContext.season))
    );
    matchContext.coverage.form = resolveMatchContextFormState(matchContext.form);
  }

  private async enrichMatchContextForm(matchContext: MatchContext, kickoffAt: Date) {
    matchContext.form = await Promise.all(
      matchContext.form.map((snapshot) =>
        this.enrichFormSnapshot(snapshot, kickoffAt, matchContext.season)
      )
    );
  }

  private async enrichFormSnapshot(
    snapshot: TeamFormSnapshot,
    kickoffAt: Date,
    matchSeason: number | null
  ) {
    if (
      snapshot.xgFor != null &&
      snapshot.xgAgainst != null &&
      snapshot.xgDiff != null
    ) {
      return snapshot;
    }

    const teamMetric = await this.matchRepository.findLatestTeamSeasonMetric({
      teamId: snapshot.teamId,
      teamName: snapshot.teamName,
      season: matchSeason ?? extractSeason(kickoffAt),
      competition: null,
      competitionCode: null
    });

    if (teamMetric) {
      return {
        ...snapshot,
        xgFor: roundTo(teamMetric.xgFor, 4),
        xgAgainst: roundTo(teamMetric.xgAgainst, 4),
        xgDiff: roundTo(teamMetric.xgFor - teamMetric.xgAgainst, 4),
        xgSampleSize: teamMetric.sampleSize ?? null,
        xgSource: "provider" as const
      };
    }

    const recentMatches = await this.matchRepository.findRecentMatchesForTeam({
      teamId: snapshot.teamId,
      teamName: snapshot.teamName,
      before: kickoffAt,
      limit: 8
    });

    const proxy = buildXgProxyFromRecentMatches(
      recentMatches,
      snapshot.teamId,
      snapshot.teamName
    );

    if (!proxy) {
      const derivedFor = roundTo(Math.max(0.25, snapshot.avgGoalsScored * 0.94), 4);
      const derivedAgainst = roundTo(Math.max(0.2, snapshot.avgGoalsConceded * 0.96), 4);
      return {
        ...snapshot,
        xgFor: derivedFor,
        xgAgainst: derivedAgainst,
        xgDiff: roundTo(derivedFor - derivedAgainst, 4),
        xgSource: "derived-goals" as const
      };
    }

    return {
      ...snapshot,
      xgFor: proxy.xgFor,
      xgAgainst: proxy.xgAgainst,
      xgDiff: proxy.xgDiff,
      xgSource: "proxy-shots" as const
    };
  }

  private async enrichIntelligenceWithFreeData(
    intelligence: IntelligencePayload,
    matchContext: MatchContext,
    kickoffAt: Date
  ) {
    const [homeAppearances, awayAppearances] = await Promise.all([
      this.matchRepository.findRecentLineupAppearances({
        teamId: matchContext.homeTeam.id,
        teamName: matchContext.homeTeam.name,
        before: kickoffAt,
        limit: 180
      }),
      this.matchRepository.findRecentLineupAppearances({
        teamId: matchContext.awayTeam.id,
        teamName: matchContext.awayTeam.name,
        before: kickoffAt,
        limit: 180
      })
    ]);

    const reliableHomeAppearances = reliableLineupAppearances(homeAppearances, kickoffAt);
    const reliableAwayAppearances = reliableLineupAppearances(awayAppearances, kickoffAt);

    intelligence.home = enrichTeamSnapshotFromLineupHistory(
      intelligence.home,
      reliableHomeAppearances
    );
    intelligence.away = enrichTeamSnapshotFromLineupHistory(
      intelligence.away,
      reliableAwayAppearances
    );
    intelligence.lineups = dedupeWarnings([
      `${intelligence.home.teamName}: lineup confidence ${Math.round(
        intelligence.home.lineupConfidence * 100
      )}%, rotation risk ${Math.round(intelligence.home.rotationRisk * 100)}%.`,
      `${intelligence.away.teamName}: lineup confidence ${Math.round(
        intelligence.away.lineupConfidence * 100
      )}%, rotation risk ${Math.round(intelligence.away.rotationRisk * 100)}%.`,
      ...intelligence.lineups
    ]);

    if (reliableHomeAppearances.length > 0 || reliableAwayAppearances.length > 0) {
      intelligence.formNotes = dedupeWarnings([
        ...intelligence.formNotes,
        "Local lineup-history cache adjusted starter certainty and replacement quality."
      ]);
    }
  }

  private async persistConsumedScraperGapFill(
    matchId: string,
    matchContext: MatchContext,
    intelligence: IntelligencePayload
  ) {
    if (intelligence.sourceEvidence?.some((item) => item.signal === "venue") && intelligence.venueContext) {
      matchContext.weather = mergeWeatherContext(matchContext.weather ?? null, intelligence.venueContext);
      await this.matchRepository.mergeMatchWeatherDetails(matchId, {
        ...weatherContextToDetails(intelligence.venueContext),
        venueSourceUrls: mergeSourceUrls(
          matchContext.weather?.venueSourceUrls ?? [],
          intelligence.venueContext.venueSourceUrls ?? []
        )
      });
    }

    const xgSourcesBySide = new Map(
      (intelligence.sourceEvidence ?? [])
        .filter((item) => item.signal === "xg" && item.teamSide)
        .map((item) => [item.teamSide!, item])
    );
    if (xgSourcesBySide.size === 0) {
      return;
    }

    const syncedAt = new Date();
    await Promise.all(
      (["home", "away"] as const).flatMap((side) => {
        const evidence = xgSourcesBySide.get(side);
        const snapshot = side === "home" ? intelligence.home : intelligence.away;
        const team = side === "home" ? matchContext.homeTeam : matchContext.awayTeam;
        if (!evidence || snapshot.xgFor == null || snapshot.xgAgainst == null) {
          return [];
        }

        return [
          this.matchRepository.upsertTeamSeasonMetric({
            teamId: team.id,
            teamName: team.name,
            season: matchContext.season,
            competition: matchContext.league,
            competitionCode: matchContext.leagueId,
            xgFor: snapshot.xgFor,
            xgAgainst: snapshot.xgAgainst,
            sampleSize: null,
            source: evidence.provider,
            syncedAt,
            metadata: {
              sourceUrl: evidence.sourceUrl,
              sourceNote: evidence.note,
              xgSource: "provider"
            }
          })
        ];
      })
    );
  }

  private async deriveFormSnapshot(
    teamId: string,
    teamName: string,
    preferredSide: "home" | "away",
    kickoffAt: Date
  ): Promise<TeamFormSnapshot | null> {
    const recentMatches = await this.matchRepository.findRecentMatchesForTeam({
      teamId,
      teamName,
      before: kickoffAt,
      limit: 10
    });
    const sample = buildDerivedFormSample(recentMatches, teamId, teamName, preferredSide);

    if (sample.length === 0) {
      return null;
    }

    const avgGoalsScored = roundTo(
      sample.reduce((sum, item) => sum + item.goalsFor, 0) / sample.length,
      2
    );
    const avgGoalsConceded = roundTo(
      sample.reduce((sum, item) => sum + item.goalsAgainst, 0) / sample.length,
      2
    );
    const points = sample.reduce(
      (sum, item) => sum + (item.result === "W" ? 3 : item.result === "D" ? 1 : 0),
      0
    );
    const xgFor = roundTo(
      sample.reduce((sum, item) => sum + item.xgFor, 0) / sample.length,
      2
    );
    const xgAgainst = roundTo(
      sample.reduce((sum, item) => sum + item.xgAgainst, 0) / sample.length,
      2
    );
    const goalDiffRating = clampToUnit(0.5 + (avgGoalsScored - avgGoalsConceded) / 4);
    const strengthRating = roundTo(
      0.65 * (points / (sample.length * 3)) + 0.35 * goalDiffRating,
      3
    );

    return {
      teamId,
      teamName,
      homeAwayFlag: preferredSide,
      last5Results: sample.map((item) => item.result),
      avgGoalsScored,
      avgGoalsConceded,
      strengthRating,
      xgFor,
      xgAgainst,
      xgDiff: roundTo(xgFor - xgAgainst, 2),
      xgSampleSize: sample.length,
      xgSource: "proxy-shots",
      syncedAt: kickoffAt.toISOString(),
      provider: DERIVED_FORM_PROVIDER,
      dataState: sample.length >= 3 ? "fresh" : "partial"
    };
  }

  private async buildTeamHistories(matchContext: MatchContext, kickoffAt: Date): Promise<TeamEventHistory> {
    const [homeMatches, awayMatches] = await Promise.all([
      this.matchRepository.findRecentMarketMatchesForTeam({
        teamId: matchContext.homeTeam.id,
        teamName: matchContext.homeTeam.name,
        before: kickoffAt,
        limit: MARKET_SURPRISE_HISTORY_LIMIT
      }),
      this.matchRepository.findRecentMarketMatchesForTeam({
        teamId: matchContext.awayTeam.id,
        teamName: matchContext.awayTeam.name,
        before: kickoffAt,
        limit: MARKET_SURPRISE_HISTORY_LIMIT
      })
    ]);

    return {
      home: toTeamEventHistory(homeMatches, matchContext.homeTeam.id, matchContext.homeTeam.name),
      away: toTeamEventHistory(awayMatches, matchContext.awayTeam.id, matchContext.awayTeam.name)
    };
  }

  private async buildRefereeProfile(
    matchContext: MatchContext,
    kickoffAt: Date
  ): Promise<RefereeProfile | null> {
    if (!matchContext.referee) {
      return null;
    }

    const cachedProfile = await this.matchRepository.findLatestRefereeSeasonProfile({
      referee: matchContext.referee,
      competition: matchContext.league,
      season: matchContext.season ?? extractSeason(kickoffAt)
    });
    if (cachedProfile && cachedProfile.sampleSize >= 5) {
      return cachedProfile;
    }

    const rows = await this.matchRepository.findRefereeProfile({
      referee: matchContext.referee,
      before: kickoffAt,
      limit: 80
    });

    const localProfile = toRefereeProfile(matchContext.referee, rows);
    if (localProfile && localProfile.sampleSize >= 5) {
      await this.matchRepository.upsertRefereeSeasonProfile({
        referee: localProfile.referee,
        provider: localProfile.source,
        competition: matchContext.league,
        season: matchContext.season ?? extractSeason(kickoffAt),
        sampleSize: localProfile.sampleSize,
        foulsPerMatch: localProfile.foulsPerMatch ?? null,
        cardsPerMatch: localProfile.cardsPerMatch ?? null,
        yellowCardsPerMatch: localProfile.yellowCardsPerMatch ?? null,
        redCardsPerMatch: localProfile.redCardsPerMatch ?? null,
        penaltiesPerMatch: localProfile.penaltiesPerMatch ?? null,
        varMomentsPerMatch: localProfile.varMomentsPerMatch ?? null,
        homePenaltyShare: localProfile.homePenaltyShare ?? null,
        homeFoulDifferential: localProfile.homeFoulDifferential ?? null,
        homeCardDifferential: localProfile.homeCardDifferential ?? null,
        sourcePayload: serializeJson({
          warnings: localProfile.warnings ?? [],
          sourceUrls: localProfile.sourceUrls ?? []
        }),
        computedAt: new Date(localProfile.computedAt),
        syncedAt: new Date()
      });
      return localProfile;
    }

    const webProfile = await this.fetchParallelRefereeProfile(matchContext, kickoffAt);
    return webProfile ?? localProfile;
  }

  private async fetchParallelRefereeProfile(matchContext: MatchContext, kickoffAt: Date) {
    try {
      const result = await scrapeRefereeProfile({
        jobId: `referee-profile:${matchContext.matchId}`,
        matchId: matchContext.matchId,
        match: matchContext
      });
      if (!result.profile) {
        return null;
      }

      const profile = result.profile;
      await this.matchRepository.upsertRefereeSeasonProfile({
        referee: profile.referee,
        provider: profile.source,
        competition: matchContext.league,
        season: matchContext.season ?? extractSeason(kickoffAt),
        sampleSize: profile.sampleSize,
        foulsPerMatch: profile.foulsPerMatch ?? null,
        cardsPerMatch: profile.cardsPerMatch ?? null,
        yellowCardsPerMatch: profile.yellowCardsPerMatch ?? null,
        redCardsPerMatch: profile.redCardsPerMatch ?? null,
        penaltiesPerMatch: profile.penaltiesPerMatch ?? null,
        varMomentsPerMatch: profile.varMomentsPerMatch ?? null,
        homePenaltyShare: profile.homePenaltyShare ?? null,
        homeFoulDifferential: profile.homeFoulDifferential ?? null,
        homeCardDifferential: profile.homeCardDifferential ?? null,
        sourcePayload: serializeJson({
          warnings: dedupeWarnings([...(profile.warnings ?? []), ...result.warnings]),
          sourceUrls: profile.sourceUrls ?? [],
          provider: result.provider,
          dataState: result.dataState
        }),
        computedAt: new Date(profile.computedAt),
        syncedAt: result.collectedAt ? new Date(result.collectedAt) : new Date()
      });
      return profile;
    } catch (error) {
      return null;
    }
  }
}

function dominantWinner(prediction: InternalPredictResponse) {
  const entries = Object.entries(prediction.winnerPrediction);
  entries.sort((left, right) => right[1] - left[1]);
  return entries[0]?.[0];
}

function oddsCaptureJobId(phase: string, matchId: string) {
  return `odds-capture-${phase}-${matchId.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

function asNumber(value: unknown) {
  return typeof value === "number" ? value : undefined;
}

function dedupeWarnings(items: string[]) {
  return [...new Set(items)];
}

function cloneAnalysisBlock<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function filterWarningsForManualRevision(warnings: string[], job: AnalysisJobPayload) {
  const fragments = [
    ...(job.manualOdds ? MANUAL_ODDS_REPLACED_WARNING_FRAGMENTS : []),
    ...(job.manualIntelligence ? MANUAL_INTELLIGENCE_REPLACED_WARNING_FRAGMENTS : [])
  ];

  if (fragments.length === 0) {
    return warnings;
  }

  return warnings.filter(
    (warning) => !fragments.some((fragment) => warning.includes(fragment))
  );
}

function resolvePredictionDataWarnings(
  prediction: InternalPredictResponse,
  matchContext: MatchContext,
  refereeProfile: RefereeProfile | null
) {
  const warnings: string[] = [];
  const summary = prediction.featureSummary;
  const refereeName = matchContext.referee?.trim();

  if (refereeName && refereeProfile === null) {
    warnings.push(
      `Referee trend unavailable: no prior match-stat samples found for ${refereeName}.`
    );
    return warnings;
  }

  if (refereeName && summary.refereeFoulsPerMatch == null) {
    warnings.push(
      `Referee foul rate unavailable: stored samples for ${refereeName} do not include foul counts.`
    );
  }

  if (refereeName && refereeProfile !== null && refereeProfile.cardsPerMatch == null) {
    warnings.push(
      `Referee card rate unavailable: stored samples for ${refereeName} do not include card counts.`
    );
  }

  if (refereeName && summary.refereePenaltiesPerMatch == null) {
    warnings.push(
      `Referee penalty rate unavailable: stored samples for ${refereeName} do not include penalty events.`
    );
  }

  if (refereeName && refereeProfile !== null && refereeProfile.varMomentsPerMatch == null) {
    warnings.push(
      `Referee VAR rate unavailable: stored samples for ${refereeName} do not include VAR event counts.`
    );
  }

  if (refereeName && refereeProfile?.source === "parallel-search") {
    warnings.push(
      ...dedupeWarnings(refereeProfile.warnings ?? []).map(
        (warning) => `Referee web profile warning for ${refereeName}: ${warning}`
      )
    );
    if ((refereeProfile.sourceUrls ?? []).length === 0) {
      warnings.push(
        `Referee web profile for ${refereeName} did not include source URLs; prediction uses neutral missing fields.`
      );
    }
  }

  return warnings;
}

export function resolveExternalPredictionContext(providerContext: {
  sources?: Array<{
    externalMatchId?: string | null | undefined;
    dataState?: DataState | undefined;
    externalPrediction?: Record<string, unknown> | null | undefined;
  }>;
}): ExternalPredictionContext | null {
  for (const source of providerContext.sources ?? []) {
    const payload = source.externalPrediction;
    if (!payload || typeof payload !== "object") {
      continue;
    }

    const sourceFixtureId = source.externalMatchId?.trim();
    const predictionFixtureId =
      typeof payload.fixtureId === "string" ? payload.fixtureId.trim() : "";
    if (
      source.dataState !== "fresh" ||
      !sourceFixtureId ||
      !predictionFixtureId ||
      sourceFixtureId !== predictionFixtureId
    ) {
      continue;
    }

    const probabilities = parseExternalPredictionProbabilities(payload);
    if (!probabilities) {
      continue;
    }

    return {
      provider: typeof payload.provider === "string" ? payload.provider : "api-football",
      fixtureId: typeof payload.fixtureId === "string" ? payload.fixtureId : null,
      probabilities,
      advice: typeof payload.advice === "string" ? payload.advice : null,
      winnerName: typeof payload.winnerName === "string" ? payload.winnerName : null,
      comparison: parseExternalPredictionComparison(payload.comparison),
      impactMode: "advisory",
      collectedAt: typeof payload.collectedAt === "string" ? payload.collectedAt : null
    };
  }

  return null;
}

export function shouldUseLocalH2HContext(context: H2HContext | null) {
  return Boolean(context && context.overallConfidence >= 0.45);
}

export function resolveProviderH2HContext(
  sources: Array<{ sourcePayload?: unknown }> | undefined
): H2HContext | null {
  for (const source of sources ?? []) {
    if (!source.sourcePayload || typeof source.sourcePayload !== "object" || Array.isArray(source.sourcePayload)) {
      continue;
    }

    const payload = source.sourcePayload as { apiFootballH2hContext?: unknown };
    const parsed = H2HContextSchema.safeParse(payload.apiFootballH2hContext);
    if (parsed.success && parsed.data.overallConfidence >= 0.35) {
      return parsed.data;
    }
  }

  return null;
}

function parseExternalPredictionProbabilities(payload: Record<string, unknown>) {
  const probabilities = payload.probabilities;
  if (isProbabilityTriple(probabilities)) {
    return normalizeProbabilityTriple(probabilities);
  }

  const percent = payload.percent;
  if (!percent || typeof percent !== "object" || Array.isArray(percent)) {
    return null;
  }

  const raw = percent as Record<string, unknown>;
  const home = parsePercent(raw.home);
  const draw = parsePercent(raw.draw);
  const away = parsePercent(raw.away);
  if (home === null || draw === null || away === null) {
    return null;
  }

  return normalizeProbabilityTriple({ home, draw, away });
}

function isProbabilityTriple(value: unknown): value is { home: number; draw: number; away: number } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { home?: unknown }).home === "number" &&
    typeof (value as { draw?: unknown }).draw === "number" &&
    typeof (value as { away?: unknown }).away === "number"
  );
}

function normalizeProbabilityTriple(value: { home: number; draw: number; away: number }) {
  const home = Math.max(value.home, 0);
  const draw = Math.max(value.draw, 0);
  const away = Math.max(value.away, 0);
  const total = home + draw + away;
  if (total <= 0) {
    return null;
  }
  return {
    home: roundTo(home / total, 4),
    draw: roundTo(draw / total, 4),
    away: roundTo(away / total, 4)
  };
}

function parseExternalPredictionComparison(value: unknown): ExternalPredictionContext["comparison"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const comparison = value as Record<string, unknown>;
  return {
    formHome: comparisonPairValue(comparison.form, "home"),
    formAway: comparisonPairValue(comparison.form, "away"),
    attackHome: comparisonPairValue(comparison.att, "home") ?? comparisonPairValue(comparison.attack, "home"),
    attackAway: comparisonPairValue(comparison.att, "away") ?? comparisonPairValue(comparison.attack, "away"),
    defenseHome: comparisonPairValue(comparison.def, "home") ?? comparisonPairValue(comparison.defense, "home"),
    defenseAway: comparisonPairValue(comparison.def, "away") ?? comparisonPairValue(comparison.defense, "away"),
    h2hHome: comparisonPairValue(comparison.h2h, "home"),
    h2hAway: comparisonPairValue(comparison.h2h, "away"),
    goalsHome: comparisonPairValue(comparison.goals, "home"),
    goalsAway: comparisonPairValue(comparison.goals, "away"),
    totalHome: comparisonPairValue(comparison.total, "home"),
    totalAway: comparisonPairValue(comparison.total, "away"),
    poissonHome: comparisonPairValue(comparison.poisson_distribution, "home") ?? comparisonPairValue(comparison.poisson, "home"),
    poissonAway: comparisonPairValue(comparison.poisson_distribution, "away") ?? comparisonPairValue(comparison.poisson, "away")
  };
}

function comparisonPairValue(value: unknown, side: "home" | "away") {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return parsePercent((value as Record<string, unknown>)[side]);
}

function parsePercent(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1 ? value / 100 : value;
  }
  if (typeof value !== "string") {
    return null;
  }
  const parsed = Number(value.replace(/[^0-9.]+/g, ""));
  return Number.isFinite(parsed) ? parsed / 100 : null;
}

function serializeJson<T>(value: T) {
  return JSON.parse(JSON.stringify(value)) as T;
}

function resolveBaseDataState(match: Awaited<ReturnType<MatchRepository["findById"]>>): DataState {
  const source = match ? getPrimarySource(match) : null;
  if (!source) {
    return "partial";
  }

  if (isStaticLocalProvider(source.provider)) {
    return source.dataState as DataState;
  }

  if (!isFresh(source.lastSyncedAt, env.MATCH_SOURCE_STALE_MINUTES)) {
    return "stale";
  }

  return source.dataState as DataState;
}

function resolveFormState(match: Awaited<ReturnType<MatchRepository["findById"]>>): DataState {
  if (!match || match.forms.length < 2) {
    return "partial";
  }

  const derivedForms = match.forms.filter((form) => form.provider === "derived-local");
  if (derivedForms.length === match.forms.length && derivedForms.length > 0) {
    return derivedForms.some((form) => form.dataState === "partial") ? "partial" : "fresh";
  }

  const staticLocalForms = match.forms.filter((form) => isStaticLocalProvider(form.provider));
  if (staticLocalForms.length === match.forms.length && staticLocalForms.length > 0) {
    if (staticLocalForms.some((form) => form.dataState === "partial")) {
      return "partial";
    }
    if (staticLocalForms.some((form) => form.dataState === "stale")) {
      return "stale";
    }
    return "fresh";
  }

  const hasFreshForm = match.forms.some((form) => isFresh(form.syncedAt, env.FORM_SOURCE_STALE_MINUTES));
  return hasFreshForm ? "fresh" : "stale";
}

function resolveFormWarnings(formState: DataState, intelligence: IntelligencePayload): string[] {
  if (formState === "fresh") {
    return [];
  }

  if (hasCurrentSeasonXgCoverage(intelligence)) {
    return [];
  }

  return formState === "stale"
    ? ["Team form exists but is stale."]
    : ["Team form is missing or incomplete."];
}

function resolveMatchContextFormState(formSnapshots: TeamFormSnapshot[]): DataState {
  if (formSnapshots.length < 2) {
    return "partial";
  }

  if (formSnapshots.some((snapshot) => snapshot.dataState === "partial")) {
    return "partial";
  }

  if (formSnapshots.some((snapshot) => snapshot.dataState === "stale")) {
    return "stale";
  }

  return "fresh";
}

function hasCurrentSeasonXgCoverage(intelligence: IntelligencePayload) {
  return (
    intelligence.home.xgFor !== null &&
    intelligence.home.xgFor !== undefined &&
    intelligence.home.xgAgainst !== null &&
    intelligence.home.xgAgainst !== undefined &&
    intelligence.away.xgFor !== null &&
    intelligence.away.xgFor !== undefined &&
    intelligence.away.xgAgainst !== null &&
    intelligence.away.xgAgainst !== undefined
  );
}

function buildFreshness(match: Awaited<ReturnType<MatchRepository["findById"]>>): DataFreshness {
  const source = match ? getPrimarySource(match) : null;
  const freshestForm = match?.forms
    .map((form) => form.syncedAt)
    .filter((value): value is Date => value instanceof Date)
    .sort((left, right) => right.getTime() - left.getTime())[0];

  return {
    provider: source?.provider ?? "unknown",
    lastSyncedAt: source?.lastSyncedAt?.toISOString() ?? null,
    formSyncedAt: source?.formSyncedAt?.toISOString() ?? freshestForm?.toISOString() ?? null,
    intelligenceCollectedAt: null,
    oddsCollectedAt: null
  };
}

function isStaticLocalProvider(provider: string | null | undefined) {
  return (
    provider === providerKeys.demoLocal ||
    provider === providerKeys.footballDataCoUk ||
    provider === providerKeys.oddsportalOddsharvester
  );
}

function buildXgProxyFromRecentMatches(
  recentMatches: Awaited<ReturnType<MatchRepository["findRecentMatchesForTeam"]>>,
  teamId: string,
  teamName: string
) {
  if (recentMatches.length === 0) {
    return null;
  }

  let weightedFor = 0;
  let weightedAgainst = 0;
  let totalWeight = 0;

  for (const [index, item] of recentMatches.entries()) {
    const stats = item.stats;
    if (!stats) {
      continue;
    }

    const teamSide = resolveTeamSideForMatch(item, teamId, teamName);
    if (teamSide === null) {
      continue;
    }
    const isHome = teamSide === "home";

    const shotsFor = isHome ? stats.homeShots : stats.awayShots;
    const shotsAgainst = isHome ? stats.awayShots : stats.homeShots;
    const shotsOnTargetFor = isHome ? stats.homeShotsOnTarget : stats.awayShotsOnTarget;
    const shotsOnTargetAgainst = isHome ? stats.awayShotsOnTarget : stats.homeShotsOnTarget;
    const goalsFor = isHome ? stats.homeGoals : stats.awayGoals;
    const goalsAgainst = isHome ? stats.awayGoals : stats.homeGoals;

    const xgFor = estimateXgFromBoxScore(shotsFor, shotsOnTargetFor, goalsFor);
    const xgAgainst = estimateXgFromBoxScore(shotsAgainst, shotsOnTargetAgainst, goalsAgainst);
    const weight = Math.exp(-0.22 * index);

    weightedFor += xgFor * weight;
    weightedAgainst += xgAgainst * weight;
    totalWeight += weight;
  }

  if (totalWeight === 0) {
    return null;
  }

  const xgFor = roundTo(weightedFor / totalWeight, 4);
  const xgAgainst = roundTo(weightedAgainst / totalWeight, 4);
  return {
    xgFor,
    xgAgainst,
    xgDiff: roundTo(xgFor - xgAgainst, 4)
  };
}

function buildDerivedFormSample(
  recentMatches: Awaited<ReturnType<MatchRepository["findRecentMatchesForTeam"]>>,
  teamId: string,
  teamName: string,
  preferredSide: "home" | "away"
) {
  const preferredSamples: Array<{
    result: string;
    goalsFor: number;
    goalsAgainst: number;
    xgFor: number;
    xgAgainst: number;
  }> = [];
  const fallbackSamples: Array<{
    result: string;
    goalsFor: number;
    goalsAgainst: number;
    xgFor: number;
    xgAgainst: number;
  }> = [];

  for (const match of recentMatches) {
    const stats = match.stats;
    if (!stats || stats.homeGoals === null || stats.awayGoals === null) {
      continue;
    }

    const teamSide = resolveTeamSideForMatch(match, teamId, teamName);
    if (teamSide === null) {
      continue;
    }
    const isHome = teamSide === "home";
    const actualSide = isHome ? "home" : "away";
    const goalsFor = isHome ? stats.homeGoals : stats.awayGoals;
    const goalsAgainst = isHome ? stats.awayGoals : stats.homeGoals;
    const shotsFor = isHome ? stats.homeShots : stats.awayShots;
    const shotsAgainst = isHome ? stats.awayShots : stats.homeShots;
    const shotsOnTargetFor = isHome ? stats.homeShotsOnTarget : stats.awayShotsOnTarget;
    const shotsOnTargetAgainst = isHome ? stats.awayShotsOnTarget : stats.homeShotsOnTarget;
    const sample = {
      result: goalsFor > goalsAgainst ? "W" : goalsFor < goalsAgainst ? "L" : "D",
      goalsFor,
      goalsAgainst,
      xgFor: estimateXgFromBoxScore(shotsFor, shotsOnTargetFor, goalsFor),
      xgAgainst: estimateXgFromBoxScore(shotsAgainst, shotsOnTargetAgainst, goalsAgainst)
    };

    if (actualSide === preferredSide) {
      preferredSamples.push(sample);
    } else {
      fallbackSamples.push(sample);
    }
  }

  const sample = preferredSamples.slice(0, 5);
  if (sample.length < 5) {
    sample.push(...fallbackSamples.slice(0, 5 - sample.length));
  }

  return sample;
}

type LineupPlayerProfile = {
  playerName: string;
  position: string;
  starts: number;
  appearances: number;
  minutesPlayed: number;
  starterRate: number;
  minutesShare: number;
  playerScore: number;
};

function enrichTeamSnapshotFromLineupHistory(
  snapshot: TeamIntelligenceSnapshot,
  appearances: Array<{
    playerName: string;
    position: string | null;
    started: boolean;
    minutesPlayed: number;
    matchDate: Date;
    matchId: string | null;
  }>
) {
  const lineupProfiles = buildLineupPlayerProfiles(appearances);
  if (lineupProfiles.length === 0) {
    return snapshot;
  }

  const profileByName = new Map(
    lineupProfiles.map((profile) => [normalizePlayerKey(profile.playerName), profile])
  );
  const absentKeys = new Set(snapshot.absences.map((absence) => normalizePlayerKey(absence.playerName)));
  const enrichedAbsences = snapshot.absences.map((absence) =>
    enrichAbsenceFromLineupHistory(absence, profileByName, lineupProfiles, absentKeys)
  );
  const { availabilityPenalty, attackPenalty, defensePenalty, squadStability } =
    recomputeAbsencePenalties(enrichedAbsences);
  const lineupModel = buildLineupConfidenceModel(lineupProfiles);
  const historyWeight = clamp((lineupProfiles.length - 4) / 12, 0.18, 0.65);
  const existingWeight = 1 - historyWeight;

  return {
    ...snapshot,
    absences: enrichedAbsences,
    lineupConfidence: roundTo(
      clamp(
        snapshot.lineupConfidence * existingWeight +
          lineupModel.lineupConfidence * historyWeight,
        0.45,
        0.96
      ),
      4
    ),
    rotationRisk: roundTo(
      clamp(
        snapshot.rotationRisk * existingWeight +
          lineupModel.rotationRisk * historyWeight,
        0.05,
        0.6
      ),
      4
    ),
    availabilityPenalty,
    attackAvailabilityPenalty: attackPenalty,
    defenseAvailabilityPenalty: defensePenalty,
    squadStability
  };
}

function buildLineupPlayerProfiles(
  appearances: Array<{
    playerName: string;
    position: string | null;
    started: boolean;
    minutesPlayed: number;
    matchDate: Date;
    matchId: string | null;
  }>
) {
  const orderedMatches = distinctRecentMatchKeys(appearances).slice(0, 5);
  if (orderedMatches.length === 0) {
    return [] as LineupPlayerProfile[];
  }

  const allowedMatchKeys = new Set(orderedMatches);
  const filtered = appearances.filter((appearance) =>
    allowedMatchKeys.has(lineupMatchKey(appearance))
  );
  const matchCount = orderedMatches.length;
  const grouped = new Map<
    string,
    {
      playerName: string;
      position: string;
      starts: number;
      appearances: number;
      minutesPlayed: number;
    }
  >();

  for (const appearance of filtered) {
    const key = normalizePlayerKey(appearance.playerName);
    const current = grouped.get(key) ?? {
      playerName: appearance.playerName,
      position: normalizePosition(appearance.position),
      starts: 0,
      appearances: 0,
      minutesPlayed: 0
    };
    current.starts += appearance.started ? 1 : 0;
    current.appearances += appearance.started || appearance.minutesPlayed > 0 ? 1 : 0;
    current.minutesPlayed += Math.max(appearance.minutesPlayed, 0);
    if (current.position === "Unknown" && appearance.position) {
      current.position = normalizePosition(appearance.position);
    }
    grouped.set(key, current);
  }

  return [...grouped.values()]
    .map((value) => {
      const starterRate = clamp(value.starts / matchCount, 0, 1);
      const minutesShare = clamp(value.minutesPlayed / (matchCount * 90), 0, 1);
      return {
        ...value,
        starterRate: roundTo(starterRate, 4),
        minutesShare: roundTo(minutesShare, 4),
        playerScore: roundTo(clamp(0.65 * starterRate + 0.35 * minutesShare, 0.05, 0.99), 4)
      };
    })
    .sort((left, right) => right.playerScore - left.playerScore);
}

function reliableLineupAppearances<
  T extends {
    matchDate: Date;
    matchId: string | null;
  }
>(appearances: T[], kickoffAt: Date) {
  const matchKeys = new Set(
    appearances.map((appearance) => appearance.matchId ?? appearance.matchDate.toISOString())
  );
  if (matchKeys.size < MIN_LINEUP_HISTORY_MATCHES) {
    return [];
  }

  const latest = appearances
    .map((appearance) => appearance.matchDate)
    .sort((left, right) => right.getTime() - left.getTime())[0];
  if (!latest) {
    return [];
  }

  const ageDays = Math.floor((kickoffAt.getTime() - latest.getTime()) / 86_400_000);
  if (ageDays > MAX_LINEUP_HISTORY_AGE_DAYS) {
    return [];
  }

  return appearances;
}

function buildLineupConfidenceModel(lineupProfiles: LineupPlayerProfile[]) {
  const coreProfiles = lineupProfiles.slice(0, Math.min(lineupProfiles.length, 11));
  const averageCoreScore =
    coreProfiles.reduce((sum, profile) => sum + profile.playerScore, 0) /
    Math.max(coreProfiles.length, 1);
  const starterConcentration =
    coreProfiles.reduce((sum, profile) => sum + profile.starterRate, 0) /
    Math.max(coreProfiles.length, 1);
  const lineupConfidence = clamp(0.12 + 0.88 * averageCoreScore, 0.5, 0.94);
  const rotationRisk = clamp(
    0.08 + (1 - starterConcentration) * 0.52 + (1 - lineupConfidence) * 0.18,
    0.08,
    0.46
  );

  return {
    lineupConfidence: roundTo(lineupConfidence, 4),
    rotationRisk: roundTo(rotationRisk, 4)
  };
}

function enrichAbsenceFromLineupHistory(
  absence: PlayerAvailability,
  profileByName: Map<string, LineupPlayerProfile>,
  lineupProfiles: LineupPlayerProfile[],
  absentKeys: Set<string>
) {
  const normalizedKey = normalizePlayerKey(absence.playerName);
  const absentProfile = profileByName.get(normalizedKey);
  const normalizedPosition = normalizePosition(absence.position);
  const candidate = lineupProfiles
    .filter((profile) => normalizePlayerKey(profile.playerName) !== normalizedKey)
    .filter((profile) => !absentKeys.has(normalizePlayerKey(profile.playerName)))
    .map((profile) => ({
      profile,
      positionMatch: positionMatchScore(normalizedPosition, profile.position)
    }))
    .filter((candidateItem) => candidateItem.positionMatch >= 0.5)
    .sort((left, right) => {
      const leftScore =
        left.positionMatch * 0.4 +
        left.profile.starterRate * 0.35 +
        left.profile.minutesShare * 0.25;
      const rightScore =
        right.positionMatch * 0.4 +
        right.profile.starterRate * 0.35 +
        right.profile.minutesShare * 0.25;
      return rightScore - leftScore;
    })[0];

  const starterProbability = absentProfile?.playerScore ?? absence.starterProbability ?? null;
  const replacementQuality = candidate
    ? computeReplacementQuality(absentProfile, candidate.profile, candidate.positionMatch)
    : absence.replacementQuality ?? null;
  const note = candidate
    ? mergeAbsenceNote(absence.note, `Likely replacement: ${candidate.profile.playerName}.`)
    : absence.note;

  return {
    ...absence,
    starterProbability:
      starterProbability !== null && starterProbability !== undefined
        ? roundTo(starterProbability, 4)
        : null,
    replacementQuality:
      replacementQuality !== null && replacementQuality !== undefined
        ? roundTo(replacementQuality, 4)
        : null,
    note
  };
}

function recomputeAbsencePenalties(absences: PlayerAvailability[]) {
  let availabilityPenalty = 0;
  let attackPenalty = 0;
  let defensePenalty = 0;
  let totalChangePressure = 0;
  let defensiveUnitHits = 0;
  let centralUnitHits = 0;

  for (const absence of absences) {
    const weightedImpact = weightedAbsenceImpact(absence);
    const attackShare =
      absence.attackImpact ?? defaultAttackShare(normalizePosition(absence.position));
    const defenseShare = absence.defenseImpact ?? 1 - attackShare;
    availabilityPenalty -= weightedImpact;
    attackPenalty -= weightedImpact * attackShare;
    defensePenalty -= weightedImpact * defenseShare;
    totalChangePressure += weightedImpact;

    const normalizedPosition = normalizePosition(absence.position);
    if (DEFENSIVE_POSITIONS.has(normalizedPosition)) {
      defensiveUnitHits += 1;
    }
    if (CENTRAL_POSITIONS.has(normalizedPosition)) {
      centralUnitHits += 1;
    }
  }

  const nonLinearPenalty =
    0.06 * Math.max(defensiveUnitHits - 1, 0) +
    0.04 * Math.max(centralUnitHits - 1, 0);
  const stability = 1 - Math.min(totalChangePressure * 0.42 + nonLinearPenalty, 0.55);

  return {
    availabilityPenalty: roundTo(Math.max(availabilityPenalty, -0.35), 4),
    attackPenalty: roundTo(Math.max(attackPenalty, -0.35), 4),
    defensePenalty: roundTo(Math.max(defensePenalty, -0.35), 4),
    squadStability: roundTo(Math.max(stability, 0.45), 4)
  };
}

const DEFENSIVE_POSITIONS = new Set(["GK", "CB", "FB", "DM"]);
const CENTRAL_POSITIONS = new Set(["GK", "CB", "CM", "DM", "AM", "ST"]);

function weightedAbsenceImpact(absence: PlayerAvailability) {
  const replacementModifier =
    absence.replacementQuality == null ? 1 : 0.9 + 0.2 * (1 - absence.replacementQuality);
  return roundTo(clamp(absence.impactScore * replacementModifier, 0, 1), 4);
}

function defaultAttackShare(position: string) {
  if (position === "ST" || position === "Winger" || position === "AM") {
    return 0.78;
  }
  if (position === "CM" || position === "DM") {
    return 0.45;
  }
  if (position === "FB") {
    return 0.35;
  }
  if (position === "GK" || position === "CB") {
    return 0.15;
  }
  return 0.5;
}

function computeReplacementQuality(
  absentProfile: LineupPlayerProfile | undefined,
  replacementProfile: LineupPlayerProfile,
  positionMatch: number
) {
  const relativeRoleValue = absentProfile
    ? clamp(replacementProfile.playerScore / Math.max(absentProfile.playerScore, 0.2), 0.25, 1)
    : replacementProfile.playerScore;
  return clamp(
    0.45 * replacementProfile.starterRate +
      0.25 * positionMatch +
      0.2 * replacementProfile.minutesShare +
      0.1 * relativeRoleValue,
    0.12,
    0.95
  );
}

function distinctRecentMatchKeys(
  appearances: Array<{ matchDate: Date; matchId: string | null }>
) {
  const ordered = [...appearances].sort(
    (left, right) => right.matchDate.getTime() - left.matchDate.getTime()
  );
  const keys: string[] = [];
  const seen = new Set<string>();

  for (const appearance of ordered) {
    const key = lineupMatchKey(appearance);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    keys.push(key);
  }

  return keys;
}

function lineupMatchKey(input: { matchDate: Date; matchId: string | null }) {
  return input.matchId ?? input.matchDate.toISOString();
}

function normalizePlayerKey(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ");
}

function normalizePosition(position: string | null | undefined) {
  const value = (position ?? "").trim().toLowerCase();
  if (!value) {
    return "Unknown";
  }
  if (value.includes("goal") || value === "gk") {
    return "GK";
  }
  if (value === "cb" || value.includes("centre-back") || value.includes("center-back")) {
    return "CB";
  }
  if (
    value === "fb" ||
    value.includes("full-back") ||
    value.includes("wing-back") ||
    value.includes("right-back") ||
    value.includes("left-back")
  ) {
    return "FB";
  }
  if (value === "dm" || (value.includes("defensive") && value.includes("mid"))) {
    return "DM";
  }
  if (value === "cm" || value.includes("central midfielder") || value === "midfielder") {
    return "CM";
  }
  if (value === "am" || (value.includes("attacking") && value.includes("mid"))) {
    return "AM";
  }
  if (
    value === "st" ||
    value.includes("striker") ||
    value.includes("forward")
  ) {
    return "ST";
  }
  if (value.includes("winger") || value.includes("wide")) {
    return "Winger";
  }
  if (value.includes("defender")) {
    return "CB";
  }
  return position ?? "Unknown";
}

function positionMatchScore(targetPosition: string, candidatePosition: string) {
  if (targetPosition === candidatePosition) {
    return 1;
  }
  const target = normalizePosition(targetPosition);
  const candidate = normalizePosition(candidatePosition);
  const pair = `${target}:${candidate}`;
  if (
    new Set([
      "FB:CB",
      "CB:FB",
      "CM:DM",
      "DM:CM",
      "CM:AM",
      "AM:CM",
      "Winger:AM",
      "AM:Winger",
      "ST:Winger",
      "Winger:ST"
    ]).has(pair)
  ) {
    return 0.78;
  }
  if (target === "FB" && candidate === "Winger") {
    return 0.58;
  }
  if (target === "Winger" && candidate === "FB") {
    return 0.55;
  }
  if (target === "Unknown" || candidate === "Unknown") {
    return 0.5;
  }
  return 0.35;
}

function mergeAbsenceNote(currentNote: string | null | undefined, extraNote: string) {
  if (!currentNote) {
    return extraNote;
  }
  if (currentNote.includes(extraNote)) {
    return currentNote;
  }
  return `${currentNote} ${extraNote}`.trim();
}

function extractSeason(kickoffAt: Date) {
  return kickoffAt.getUTCFullYear();
}

export function resolveTeamSideForMatch(
  match: {
    homeTeamId?: string | null;
    awayTeamId?: string | null;
    homeTeam: string;
    awayTeam: string;
  },
  teamId: string,
  teamName: string
): "home" | "away" | null {
  if (teamId.includes(":")) {
    const homeIdMatches = match.homeTeamId === teamId;
    const awayIdMatches = match.awayTeamId === teamId;
    if (homeIdMatches !== awayIdMatches) {
      return homeIdMatches ? "home" : "away";
    }
    if (homeIdMatches) {
      return null;
    }
  }

  const homeMatches = teamNamesEquivalent(match.homeTeam, teamName);
  const awayMatches = teamNamesEquivalent(match.awayTeam, teamName);
  if (homeMatches === awayMatches) {
    return null;
  }
  return homeMatches ? "home" : "away";
}

export function assertCompletePredictionInputs(input: {
  baseData: DataState;
  form: DataState;
  intelligence: DataState;
  odds: DataState;
  formSnapshots: TeamFormSnapshot[];
}) {
  const incomplete: string[] = [];
  for (const [capability, state] of Object.entries({
    "base data": input.baseData,
    form: input.form,
    intelligence: input.intelligence,
    odds: input.odds
  })) {
    if (state !== "fresh") {
      incomplete.push(`${capability}=${state}`);
    }
  }

  for (const side of ["home", "away"] as const) {
    const snapshot = input.formSnapshots.find((candidate) => candidate.homeAwayFlag === side);
    if (!snapshot) {
      incomplete.push(`${side} form=missing`);
    } else if (snapshot.dataState !== "fresh" || snapshot.last5Results.length < 3) {
      incomplete.push(
        `${side} form=${snapshot.dataState}, sample=${snapshot.last5Results.length}`
      );
    }
  }

  if (incomplete.length > 0) {
    throw new Error(
      `INSUFFICIENT_SOURCE_COVERAGE: prediction stopped before model execution (${incomplete.join(
        ", "
      )}).`
    );
  }
}

function toTeamEventHistory(
  recentMatches: Awaited<ReturnType<MatchRepository["findRecentMarketMatchesForTeam"]>>,
  teamId: string,
  teamName: string
): TeamEventMatch[] {
  return recentMatches.flatMap((item) => {
    const stats = item.stats;
    if (!stats) {
      return [];
    }

    const teamSide = resolveTeamSideForMatch(item, teamId, teamName);
    if (teamSide === null) {
      return [];
    }
    const isHome = teamSide === "home";

    const goalsFor = isHome ? stats.homeGoals : stats.awayGoals;
    const goalsAgainst = isHome ? stats.awayGoals : stats.homeGoals;
    const cornersFor = isHome ? stats.homeCorners : stats.awayCorners;
    const cornersAgainst = isHome ? stats.awayCorners : stats.homeCorners;
    const cardsFor = isHome ? stats.homeCards : stats.awayCards;
    const cardsAgainst = isHome ? stats.awayCards : stats.homeCards;
    const foulsFor = isHome ? stats.homeFouls : stats.awayFouls;
    const foulsAgainst = isHome ? stats.awayFouls : stats.homeFouls;
    const yellowCardsFor = isHome ? stats.homeYellowCards : stats.awayYellowCards;
    const yellowCardsAgainst = isHome ? stats.awayYellowCards : stats.homeYellowCards;
    const redCardsFor = isHome ? stats.homeRedCards : stats.awayRedCards;
    const redCardsAgainst = isHome ? stats.awayRedCards : stats.homeRedCards;
    const shotsFor = isHome ? stats.homeShots : stats.awayShots;
    const shotsAgainst = isHome ? stats.awayShots : stats.homeShots;
    const shotsOnTargetFor = isHome ? stats.homeShotsOnTarget : stats.awayShotsOnTarget;
    const shotsOnTargetAgainst = isHome ? stats.awayShotsOnTarget : stats.homeShotsOnTarget;
    const venueSide: TeamEventMatch["venueSide"] = isHome ? "home" : "away";
    const historicalMarket = canonicalHistoricalMarketOdds(item.oddsSnapshots, item.date);

    return [
      {
        matchId: item.id,
        date: item.date.toISOString(),
        venueSide,
        goalsFor,
        goalsAgainst,
        totalGoals:
          goalsFor !== null && goalsAgainst !== null ? goalsFor + goalsAgainst : null,
        cornersFor,
        cornersAgainst,
        totalCorners:
          cornersFor !== null && cornersAgainst !== null ? cornersFor + cornersAgainst : null,
        cardsFor,
        cardsAgainst,
        totalCards:
          cardsFor !== null && cardsAgainst !== null ? cardsFor + cardsAgainst : null,
        foulsFor,
        foulsAgainst,
        yellowCardsFor,
        yellowCardsAgainst,
        redCardsFor,
        redCardsAgainst,
        shotsFor,
        shotsAgainst,
        shotsOnTargetFor,
        shotsOnTargetAgainst,
        marketHomeOdds: historicalMarket?.homeOdds ?? null,
        marketDrawOdds: historicalMarket?.drawOdds ?? null,
        marketAwayOdds: historicalMarket?.awayOdds ?? null,
        marketPhase: historicalMarket?.phase ?? null,
        marketSource: historicalMarket?.source ?? null,
        referee: item.referee ?? null
      }
    ];
  });
}

type HistoricalMarketSnapshot = {
  source: string;
  bookmaker: string | null;
  phase: string | null;
  selection: string;
  oddsValue: number;
  capturedAt: Date;
};

type CanonicalHistoricalMarketOdds = {
  homeOdds: number;
  drawOdds: number;
  awayOdds: number;
  phase: "closing" | "preclose";
  source: string;
};

export function canonicalHistoricalMarketOdds(
  snapshots: HistoricalMarketSnapshot[],
  matchDate: Date
): CanonicalHistoricalMarketOdds | null {
  for (const phase of ["closing", "preclose"] as const) {
    const sourceOrder =
      phase === "closing"
        ? ["market-avg", "pinnacle", "bet365"]
        : ["market-avg", "betbrain-avg", "pinnacle", "bet365"];
    const phaseRows = snapshots.filter(
      (snapshot) =>
        snapshot.phase === phase &&
        ["home", "draw", "away"].includes(snapshot.selection) &&
        Number.isFinite(snapshot.oddsValue) &&
        snapshot.oddsValue > 1
    );
    for (const bookmaker of sourceOrder) {
      const rows = phaseRows.filter(
        (snapshot) =>
          snapshot.bookmaker?.toLowerCase() === bookmaker &&
          !isExcludedHistoricalPinnacle(snapshot, matchDate)
      );
      const triplet = maxOddsTriplet(rows);
      if (triplet) {
        return {
          ...triplet,
          phase,
          source: rows.map((row) => row.source).sort().at(-1) ?? bookmaker
        };
      }
    }

    const consensusRows = phaseRows.filter((snapshot) => {
      const bookmaker = snapshot.bookmaker?.toLowerCase() ?? "";
      return (
        bookmaker.length > 0 &&
        !AGGREGATE_HISTORICAL_BOOKMAKERS.has(bookmaker) &&
        !isExcludedHistoricalPinnacle(snapshot, snapshot.capturedAt)
      );
    });
    const consensus = meanOddsTriplet(consensusRows);
    if (consensus) {
      return {
        ...consensus,
        phase,
        source: "derived:real-book-consensus"
      };
    }
  }
  return null;
}

function isExcludedHistoricalPinnacle(snapshot: HistoricalMarketSnapshot, asOf: Date) {
  return (
    snapshot.bookmaker?.toLowerCase() === "pinnacle" &&
    snapshot.source.toLowerCase().startsWith("football-data-co-uk:") &&
    asOf >= PINNACLE_STALE_CUTOFF
  );
}

function maxOddsTriplet(rows: HistoricalMarketSnapshot[]) {
  return oddsTriplet(rows, (values) => Math.max(...values));
}

function meanOddsTriplet(rows: HistoricalMarketSnapshot[]) {
  return oddsTriplet(
    rows,
    (values) => values.reduce((total, value) => total + value, 0) / values.length
  );
}

function oddsTriplet(
  rows: HistoricalMarketSnapshot[],
  aggregate: (values: number[]) => number
): Pick<CanonicalHistoricalMarketOdds, "homeOdds" | "drawOdds" | "awayOdds"> | null {
  const values = (selection: "home" | "draw" | "away") =>
    rows.filter((row) => row.selection === selection).map((row) => row.oddsValue);
  const home = values("home");
  const draw = values("draw");
  const away = values("away");
  if (home.length === 0 || draw.length === 0 || away.length === 0) {
    return null;
  }
  return {
    homeOdds: aggregate(home),
    drawOdds: aggregate(draw),
    awayOdds: aggregate(away)
  };
}

function toRefereeProfile(
  referee: string,
  rows: Awaited<ReturnType<MatchRepository["findRefereeProfile"]>>
): RefereeProfile | null {
  const samples = rows.flatMap((row) => {
    const stats = row.stats;
    if (!stats) {
      return [];
    }

    const homeFouls = stats.homeFouls;
    const awayFouls = stats.awayFouls;
    const homeCards = combineCards(stats.homeCards, stats.homeYellowCards, stats.homeRedCards);
    const awayCards = combineCards(stats.awayCards, stats.awayYellowCards, stats.awayRedCards);
    const penalties = extractApiFootballEventSummary(stats.extraStats);
    const hasAnySignal =
      homeFouls !== null ||
      awayFouls !== null ||
      homeCards !== null ||
      awayCards !== null ||
      penalties.homePenalties + penalties.awayPenalties > 0;

    if (!hasAnySignal) {
      return [];
    }

    return [
      {
        homeFouls,
        awayFouls,
        homeCards,
        awayCards,
        homeYellowCards: stats.homeYellowCards,
        awayYellowCards: stats.awayYellowCards,
        homeRedCards: stats.homeRedCards,
        awayRedCards: stats.awayRedCards,
        homePenalties: penalties.homePenalties,
        awayPenalties: penalties.awayPenalties,
        homeVarMoments: penalties.homeVarMoments,
        awayVarMoments: penalties.awayVarMoments
      }
    ];
  });

  const sampleSize = samples.length;
  if (sampleSize === 0) {
    return null;
  }

  const foulTotals = samples
    .map((sample) => nullableSum(sample.homeFouls, sample.awayFouls))
    .filter((value): value is number => value !== null);
  const cardTotals = samples
    .map((sample) => nullableSum(sample.homeCards, sample.awayCards))
    .filter((value): value is number => value !== null);
  const yellowCardTotals = samples
    .map((sample) => nullableSum(sample.homeYellowCards, sample.awayYellowCards))
    .filter((value): value is number => value !== null);
  const redCardTotals = samples
    .map((sample) => nullableSum(sample.homeRedCards, sample.awayRedCards))
    .filter((value): value is number => value !== null);
  const penaltyTotals = samples.map((sample) => sample.homePenalties + sample.awayPenalties);
  const penaltyTotal = penaltyTotals.reduce((sum, value) => sum + value, 0);
  const homePenaltyTotal = samples.reduce((sum, value) => sum + value.homePenalties, 0);
  const varMomentTotal = samples.reduce(
    (sum, value) => sum + value.homeVarMoments + value.awayVarMoments,
    0
  );
  const foulDifferentials = samples
    .map((sample) => nullableDifference(sample.homeFouls, sample.awayFouls))
    .filter((value): value is number => value !== null);
  const cardDifferentials = samples
    .map((sample) => nullableDifference(sample.homeCards, sample.awayCards))
    .filter((value): value is number => value !== null);

  const shrinkageWeight = sampleSize < 5 ? 0 : sampleSize / (sampleSize + 20);

  return {
    referee,
    sampleSize,
    foulsPerMatch: averageNullable(foulTotals),
    cardsPerMatch: averageNullable(cardTotals),
    yellowCardsPerMatch: averageNullable(yellowCardTotals),
    redCardsPerMatch: averageNullable(redCardTotals),
    penaltiesPerMatch: roundTo(penaltyTotal / sampleSize, 4),
    varMomentsPerMatch: roundTo(varMomentTotal / sampleSize, 4),
    homePenaltyShare: penaltyTotal > 0 ? roundTo(homePenaltyTotal / penaltyTotal, 4) : null,
    homeFoulDifferential: averageNullable(foulDifferentials),
    homeCardDifferential: averageNullable(cardDifferentials),
    shrinkageWeight: roundTo(shrinkageWeight, 4),
    source: "local-match-stats",
    computedAt: new Date().toISOString(),
    warnings: []
  };
}

function combineCards(
  cards: number | null,
  yellowCards: number | null,
  redCards: number | null
) {
  if (cards !== null) {
    return cards;
  }
  if (yellowCards === null && redCards === null) {
    return null;
  }
  return (yellowCards ?? 0) + (redCards ?? 0);
}

function extractApiFootballEventSummary(extraStats: unknown) {
  const summary = {
    homePenalties: 0,
    awayPenalties: 0,
    homeVarMoments: 0,
    awayVarMoments: 0
  };

  if (!extraStats || typeof extraStats !== "object" || Array.isArray(extraStats)) {
    return summary;
  }

  const events = (extraStats as { apiFootballEvents?: unknown }).apiFootballEvents;
  if (!events || typeof events !== "object" || Array.isArray(events)) {
    return summary;
  }

  const eventSummary = events as Record<string, unknown>;
  return {
    homePenalties: asFiniteNumber(eventSummary.homePenalties) ?? 0,
    awayPenalties: asFiniteNumber(eventSummary.awayPenalties) ?? 0,
    homeVarMoments: asFiniteNumber(eventSummary.homeVarEvents) ?? 0,
    awayVarMoments: asFiniteNumber(eventSummary.awayVarEvents) ?? 0
  };
}

function nullableSum(left: number | null, right: number | null) {
  if (left === null && right === null) {
    return null;
  }
  return (left ?? 0) + (right ?? 0);
}

function nullableDifference(left: number | null, right: number | null) {
  if (left === null || right === null) {
    return null;
  }
  return left - right;
}

function averageNullable(values: number[]) {
  if (values.length === 0) {
    return null;
  }
  return roundTo(values.reduce((sum, value) => sum + value, 0) / values.length, 4);
}

function asFiniteNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function estimateXgFromBoxScore(
  shots: number | null | undefined,
  shotsOnTarget: number | null | undefined,
  goals: number | null | undefined
) {
  const shotCount = shots ?? 0;
  const onTargetCount = shotsOnTarget ?? 0;
  const goalCount = goals ?? 0;
  const base = shotCount * 0.09 + onTargetCount * 0.18 + goalCount * 0.3;
  return Math.max(0.15, base);
}

function roundTo(value: number, digits: number) {
  return Number(value.toFixed(digits));
}

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(high, value));
}

function clampToUnit(value: number) {
  return Math.max(0, Math.min(1, value));
}

function normalizeExistingFormSnapshot(snapshot: TeamFormSnapshot, persistedFormState: DataState): TeamFormSnapshot {
  if (persistedFormState !== "stale") {
    return snapshot;
  }

  return {
    ...snapshot,
    dataState: "stale"
  };
}

function mergeWeatherContext(
  current: MatchWeatherContext | null,
  gapFill: MatchWeatherContext
): MatchWeatherContext {
  return {
    summary: current?.summary ?? gapFill.summary ?? null,
    temperatureC: current?.temperatureC ?? gapFill.temperatureC ?? null,
    windSpeedMps: current?.windSpeedMps ?? gapFill.windSpeedMps ?? null,
    humidityPct: current?.humidityPct ?? gapFill.humidityPct ?? null,
    precipitationMm: current?.precipitationMm ?? gapFill.precipitationMm ?? null,
    venueLatitude: current?.venueLatitude ?? gapFill.venueLatitude ?? null,
    venueLongitude: current?.venueLongitude ?? gapFill.venueLongitude ?? null,
    venueCapacity: current?.venueCapacity ?? gapFill.venueCapacity ?? null,
    venueSurface: current?.venueSurface ?? gapFill.venueSurface ?? null,
    attendance: current?.attendance ?? gapFill.attendance ?? null,
    occupancyPct: current?.occupancyPct ?? gapFill.occupancyPct ?? null,
    crowdRestriction: current?.crowdRestriction ?? gapFill.crowdRestriction ?? null,
    isBehindClosedDoors: current?.isBehindClosedDoors ?? gapFill.isBehindClosedDoors ?? null,
    isSameStadiumDerby: current?.isSameStadiumDerby ?? gapFill.isSameStadiumDerby ?? null,
    venueAltitudeM: current?.venueAltitudeM ?? gapFill.venueAltitudeM ?? null,
    venueGeoSource: current?.venueGeoSource ?? gapFill.venueGeoSource ?? null,
    venueAltitudeSource: current?.venueAltitudeSource ?? gapFill.venueAltitudeSource ?? null,
    venueSourceUrls: mergeSourceUrls(current?.venueSourceUrls ?? [], gapFill.venueSourceUrls ?? []),
    capturedAt: current?.capturedAt ?? gapFill.capturedAt ?? null
  };
}

function weatherContextToDetails(context: MatchWeatherContext) {
  return stripNullish({
    venueLatitude: context.venueLatitude,
    venueLongitude: context.venueLongitude,
    venueCapacity: context.venueCapacity,
    venueSurface: context.venueSurface,
    venueAltitudeM: context.venueAltitudeM,
    venueGeoSource: context.venueGeoSource,
    venueAltitudeSource: context.venueAltitudeSource,
    venueSourceUrls: context.venueSourceUrls
  });
}

function stripNullish(input: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== null && value !== undefined)
  );
}

function mergeSourceUrls(left: string[], right: string[]) {
  return [...new Set([...left, ...right].filter(Boolean))];
}

function applyIntelligenceXgToForm(matchContext: MatchContext, intelligence: IntelligencePayload) {
  matchContext.form = matchContext.form.map((snapshot) => {
    const enrichment =
      snapshot.homeAwayFlag === "home" ? intelligence.home : intelligence.away;
    if (
      enrichment.xgFor === undefined ||
      enrichment.xgFor === null ||
      enrichment.xgAgainst === undefined ||
      enrichment.xgAgainst === null
    ) {
      return snapshot;
    }

    return {
      ...snapshot,
      xgFor: roundTo(enrichment.xgFor, 4),
      xgAgainst: roundTo(enrichment.xgAgainst, 4),
      xgDiff: roundTo(
        enrichment.xgDiff ?? enrichment.xgFor - enrichment.xgAgainst,
        4
      ),
      xgSource: "provider" as const
    };
  });
}

export function attachFairProbabilities(snapshots: OddsSnapshot[]) {
  const grouped = new Map<string, OddsSnapshot[]>();
  for (const snapshot of snapshots) {
    const lineKey =
      ["asian_handicap", "spreads"].includes(snapshot.market) && snapshot.lineValue !== null && snapshot.lineValue !== undefined
        ? Math.abs(snapshot.lineValue)
        : snapshot.lineValue ?? "";
    const groupKey = [
      snapshot.source,
      snapshot.market,
      snapshot.phase ?? "",
      lineKey,
    ].join("|");
    const current = grouped.get(groupKey) ?? [];
    current.push(snapshot);
    grouped.set(groupKey, current);
  }

  const fairByKey = new Map<string, number>();
  for (const [groupKey, items] of grouped.entries()) {
    // These conjunctions overlap. Normalizing their inverses as mutually
    // exclusive outcomes invents a fair close and a false CLV signal.
    if (items[0]?.market === "joint") {
      continue;
    }
    if (items.length < 2) {
      continue;
    }

    if (items[0]?.market === "1x2") {
      const ordered = ["home", "draw", "away"].map((selection) =>
        items.find((item) => item.selection === selection)
      );
      if (ordered.every(Boolean)) {
        const fair = shinFairProbabilities(ordered.map((item) => item!.oddsValue));
        for (const [index, selection] of ["home", "draw", "away"].entries()) {
          fairByKey.set(`${groupKey}|${selection}`, fair[index] ?? 0);
        }
        continue;
      }
    }

    // Two-way markets get the same Shin treatment as 1X2 (research: Shin
    // de-vig corrects the favourite-longshot skew that proportional keeps);
    // shinFairProbabilities itself falls back to proportional when the
    // booksum carries no overround.
    const twoWay = twoWaySelections(items[0]?.market ?? "");
    if (twoWay) {
      const ordered = twoWay.map((selection) =>
        items.find((item) => item.selection === selection)
      );
      if (ordered.every(Boolean)) {
        const fair = shinFairProbabilities(ordered.map((item) => item!.oddsValue));
        for (const [index, selection] of twoWay.entries()) {
          fairByKey.set(`${groupKey}|${selection}`, fair[index] ?? 0);
        }
        continue;
      }
    }

    const totalInverse = items.reduce((sum, item) => sum + 1 / item.oddsValue, 0);
    if (totalInverse <= 0) {
      continue;
    }
    for (const item of items) {
      fairByKey.set(`${groupKey}|${item.selection}`, roundTo((1 / item.oddsValue) / totalInverse, 4));
    }
  }

  return snapshots.map((snapshot) => ({
    ...snapshot,
    fairProbability:
      fairByKey.get(
        [
          snapshot.source,
          snapshot.market,
          snapshot.phase ?? "",
          ["asian_handicap", "spreads"].includes(snapshot.market) && snapshot.lineValue !== null && snapshot.lineValue !== undefined
            ? Math.abs(snapshot.lineValue)
            : snapshot.lineValue ?? "",
        ].join("|") + `|${snapshot.selection}`
      ) ?? snapshot.fairProbability
  }));
}

export function applyClvReportMetadataToOddsSnapshots(
  snapshots: OddsSnapshot[],
  report: ClosingLineValueReport
): OddsSnapshot[] {
  const reportsByMarket = new Map(report.markets.map((marketReport) => [marketReport.market, marketReport]));

  return snapshots.map((snapshot) => {
    const market = clvMarketForSnapshot(snapshot.market);
    if (!market) {
      return snapshot;
    }

    const marketReport = reportsByMarket.get(market);
    if (!marketReport) {
      return snapshot;
    }

    return {
      ...snapshot,
      metadata: {
        ...metadataRecord(snapshot.metadata),
        clvSampleSize: marketReport.sampleSize,
        clvMean: marketReport.clvMean,
        clvHitRate: marketReport.clvHitRate,
        clvAverageClosingEdge: marketReport.averageClosingEdge,
        clvEdgeRetentionRate: marketReport.edgeRetentionRate,
        // Basis marker: clvMean is fair-close based when fairBasisShare > 0
        // (see packages/db/src/clv.ts); lets future training condition on it.
        clvBasisFairShare: marketReport.fairBasisShare,
        globalClvSampleSize: report.global.sampleSize,
        globalClvMean: report.global.clvMean,
        globalClvHitRate: report.global.clvHitRate,
        clvReportGeneratedAt: report.generatedAt
      }
    };
  });
}

function clvMarketForSnapshot(market: string): ClosingLineValueReport["markets"][number]["market"] | null {
  if (market === "1x2" || market === "btts") {
    return market;
  }
  if (market === "totals" || market === "ou_2_5") {
    return "goals_total";
  }
  if (market === "asian_handicap" || market === "spreads") {
    return "asian_handicap";
  }
  return null;
}

function metadataRecord(metadata: OddsSnapshot["metadata"]) {
  return metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};
}

export function applyManualMarketOdds(
  odds: { snapshots: OddsSnapshot[]; warnings: string[]; dataState: DataState },
  manualOdds: ManualMarketOdds
) {
  const capturedAt = new Date().toISOString();
  const manualSnapshots = buildManualMarketSnapshots(manualOdds, capturedAt);
  const preservedSnapshots = odds.snapshots.filter(
    (snapshot) => !["1x2", "totals", "btts"].includes(snapshot.market)
  );
  odds.snapshots = [...preservedSnapshots, ...manualSnapshots];
  odds.warnings = dedupeWarnings(
    odds.warnings
      .filter(
        (warning) =>
          !MANUAL_ODDS_REPLACED_WARNING_FRAGMENTS.some((fragment) => warning.includes(fragment))
      )
      .concat(MANUAL_MARKET_ODDS_WARNING)
  );
  odds.dataState = odds.warnings.some((warning) => warning !== MANUAL_MARKET_ODDS_WARNING)
    ? "partial"
    : "fresh";
}

export function applyManualIntelligence(
  intelligence: IntelligencePayload,
  manualIntelligence: ManualIntelligenceInput
) {
  intelligence.home = mergeManualTeamIntelligence(
    intelligence.home,
    manualIntelligence.home
  );
  intelligence.away = mergeManualTeamIntelligence(
    intelligence.away,
    manualIntelligence.away
  );

  intelligence.injuries = dedupeWarnings([
    ...(manualIntelligence.injuries ?? intelligence.injuries)
  ]);
  intelligence.suspensions = dedupeWarnings([
    ...(manualIntelligence.suspensions ?? intelligence.suspensions)
  ]);
  intelligence.lineups = dedupeWarnings([
    ...(manualIntelligence.lineups ?? intelligence.lineups)
  ]);
  intelligence.formNotes = dedupeWarnings([
    ...(manualIntelligence.formNotes ?? intelligence.formNotes)
  ]);
  intelligence.provider = "manual-user";
  intelligence.collectedAt = new Date().toISOString();
  intelligence.warnings = [];
  intelligence.dataState = "fresh";
}

function mergeManualTeamIntelligence(
  snapshot: TeamIntelligenceSnapshot,
  manualTeam: ManualIntelligenceInput["home"] | undefined
): TeamIntelligenceSnapshot {
  if (!manualTeam) {
    return snapshot;
  }

  const nextAbsences =
    manualTeam.absences === undefined
      ? snapshot.absences
      : manualTeam.absences.map((absence) =>
          mergeManualAbsence(
            snapshot.absences.find(
              (item) =>
                normalizePlayerKey(item.playerName) === normalizePlayerKey(absence.playerName)
            ),
            absence
          )
        );

  const penalties =
    manualTeam.absences === undefined
      ? {
          availabilityPenalty: snapshot.availabilityPenalty,
          attackPenalty: snapshot.attackAvailabilityPenalty ?? 0,
          defensePenalty: snapshot.defenseAvailabilityPenalty ?? 0,
          squadStability: snapshot.squadStability ?? 1
        }
      : recomputeAbsencePenalties(nextAbsences);

  const nextXgFor =
    manualTeam.xgFor !== undefined ? manualTeam.xgFor : snapshot.xgFor;
  const nextXgAgainst =
    manualTeam.xgAgainst !== undefined ? manualTeam.xgAgainst : snapshot.xgAgainst;
  const nextXgDiff =
    nextXgFor != null && nextXgAgainst != null
      ? roundTo(nextXgFor - nextXgAgainst, 4)
      : snapshot.xgDiff;

  return {
    ...snapshot,
    absences: nextAbsences,
    restDays:
      manualTeam.restDays !== undefined ? manualTeam.restDays : snapshot.restDays,
    tacticalNotes: dedupeWarnings([
      ...(manualTeam.tacticalNotes ?? snapshot.tacticalNotes)
    ]),
    teamProfile: snapshot.teamProfile,
    availabilityPenalty: penalties.availabilityPenalty,
    attackAvailabilityPenalty: penalties.attackPenalty,
    defenseAvailabilityPenalty: penalties.defensePenalty,
    squadStability: penalties.squadStability,
    xgFor: nextXgFor,
    xgAgainst: nextXgAgainst,
    xgDiff: nextXgDiff,
    xgSource:
      manualTeam.xgFor !== undefined || manualTeam.xgAgainst !== undefined
        ? "manual-user"
        : snapshot.xgSource
  };
}

function mergeManualAbsence(
  existing: PlayerAvailability | undefined,
  manualAbsence: NonNullable<NonNullable<ManualIntelligenceInput["home"]>["absences"]>[number]
): PlayerAvailability {
  return {
    playerName: manualAbsence.playerName,
    position: manualAbsence.position ?? existing?.position ?? "Unknown",
    status: manualAbsence.status ?? existing?.status ?? "out",
    impactScore: manualAbsence.impactScore ?? existing?.impactScore ?? 0.18,
    sourceImpactScore:
      manualAbsence.impactScore ?? existing?.sourceImpactScore ?? existing?.impactScore ?? null,
    playerImportanceScore: existing?.playerImportanceScore ?? manualAbsence.impactScore ?? null,
    keyPlayerTier:
      manualAbsence.keyPlayerTier !== undefined
        ? manualAbsence.keyPlayerTier
        : existing?.keyPlayerTier ?? inferKeyTierFromImpact(manualAbsence.impactScore ?? existing?.impactScore),
    seasonAppearances: existing?.seasonAppearances ?? null,
    seasonMinutesPlayed: existing?.seasonMinutesPlayed ?? null,
    marketValueEur: existing?.marketValueEur ?? null,
    minutesShare: existing?.minutesShare ?? null,
    attackImpact: existing?.attackImpact ?? null,
    defenseImpact: existing?.defenseImpact ?? null,
    replacementQuality: existing?.replacementQuality ?? null,
    starterProbability: existing?.starterProbability ?? null,
    note:
      manualAbsence.note !== undefined
        ? manualAbsence.note
        : existing?.note ?? null
  };
}

function inferKeyTierFromImpact(impactScore: number | null | undefined): KeyPlayerTier | null {
  if (impactScore == null) {
    return null;
  }
  if (impactScore >= 0.7) {
    return "core";
  }
  if (impactScore >= 0.5) {
    return "important";
  }
  if (impactScore >= 0.3) {
    return "rotation";
  }
  return "depth";
}

const PRE_MATCH_ODDS_PHASES = new Set(["closing", "preclose", "movement", "opening", "derived"]);

export function demoteInPlayOddsSnapshots(
  snapshots: OddsSnapshot[],
  kickoffAt: Date,
  warnings: string[]
): OddsSnapshot[] {
  const kickoffMs = kickoffAt.getTime();
  if (!Number.isFinite(kickoffMs)) {
    return snapshots;
  }
  let demoted = 0;
  const result = snapshots.map((snapshot) => {
    const phase = (snapshot.phase ?? "").trim().toLowerCase();
    if (phase === "in_play") {
      return snapshot;
    }
    const capturedMs = snapshot.capturedAt ? new Date(snapshot.capturedAt).getTime() : Number.NaN;
    if (Number.isFinite(capturedMs) && capturedMs >= kickoffMs) {
      demoted += 1;
      return { ...snapshot, phase: "in_play" };
    }
    if (PRE_MATCH_ODDS_PHASES.has(phase) || Number.isFinite(capturedMs)) {
      return snapshot;
    }
    const fallbackCapturedMs = Date.now();
    if (fallbackCapturedMs < kickoffMs) {
      return snapshot;
    }
    demoted += 1;
    return { ...snapshot, phase: "in_play" };
  });
  if (demoted > 0) {
    warnings.push(
      `${demoted} odds snapshot(s) were captured at or after kickoff and were demoted to in-play; ` +
        "they are excluded from the pre-match market baseline."
    );
  }
  return result;
}

function buildManualMarketSnapshots(
  manualOdds: ManualMarketOdds,
  capturedAt: string
): OddsSnapshot[] {
  return [
    ...buildManualSelectionSnapshots(
      "1x2",
      manualOdds.oneXTwo,
      capturedAt
    ),
    ...buildManualSelectionSnapshots(
      "totals",
      manualOdds.totals25,
      capturedAt,
      { lineValue: 2.5 }
    ),
    ...buildManualSelectionSnapshots("btts", manualOdds.btts, capturedAt)
  ];
}

function buildManualSelectionSnapshots(
  market: string,
  values: Record<string, number>,
  capturedAt: string,
  options?: { lineValue?: number }
): OddsSnapshot[] {
  const entries = Object.entries(values).map(([selection, oddsValue]) => ({
    selection,
    oddsValue,
    impliedProbability: 1 / oddsValue
  }));
  const fairProbabilities = manualFairProbabilities(market, entries);

  return entries.map((entry, index) => ({
    source: "manual-user",
    bookmaker: "manual-user",
    market,
    selection: entry.selection,
    phase: "live",
    ...(options?.lineValue !== undefined ? { lineValue: options.lineValue } : {}),
    oddsValue: roundTo(entry.oddsValue, 2),
    impliedProbability: roundTo(entry.impliedProbability, 4),
    fairProbability: fairProbabilities[index] ?? null,
    capturedAt
  }));
}

function manualFairProbabilities(
  market: string,
  entries: { selection: string; oddsValue: number; impliedProbability: number }[]
) {
  const completeSelections =
    market === "1x2" ? ["home", "draw", "away"] : twoWaySelections(market);
  if (
    completeSelections &&
    completeSelections.every((selection) =>
      entries.some((entry) => entry.selection === selection)
    )
  ) {
    const ordered = completeSelections.map((selection) =>
      entries.find((entry) => entry.selection === selection)!
    );
    const fair = shinFairProbabilities(ordered.map((item) => item.oddsValue));
    const fairBySelection = new Map(
      ordered.map((entry, index) => [
        entry.selection,
        fair[index] ?? null
      ])
    );
    return entries.map((entry) => fairBySelection.get(entry.selection) ?? null);
  }

  const total = entries.reduce((sum, entry) => sum + entry.impliedProbability, 0);
  return entries.map((entry) =>
    total > 0 ? roundTo(entry.impliedProbability / total, 4) : null
  );
}

function twoWaySelections(market: string): string[] | null {
  if (market === "totals" || market === "ou_2_5") {
    return ["over", "under"];
  }
  if (market === "btts") {
    return ["yes", "no"];
  }
  if (market === "asian_handicap" || market === "spreads") {
    return ["home", "away"];
  }
  return null;
}

function shinFairProbabilities(odds: number[]) {
  const inverseOdds = odds.map((price) => 1 / price);
  const overround = inverseOdds.reduce((sum, value) => sum + value, 0);
  if (overround <= 1) {
    return normalizeProbabilities(inverseOdds);
  }

  let zLow = 0;
  let zHigh = 0.999;
  let best = normalizeProbabilities(inverseOdds);
  for (let index = 0; index < 60; index += 1) {
    const zMid = (zLow + zHigh) / 2;
    const probabilities = inverseOdds.map((implied) =>
      Math.max(
        0,
        (Math.sqrt(zMid * zMid + (4 * (1 - zMid) * implied * implied) / overround) - zMid) /
          (2 * (1 - zMid))
      )
    );
    const total = probabilities.reduce((sum, value) => sum + value, 0);
    if (total <= 0) {
      break;
    }
    best = normalizeProbabilities(probabilities);
    if (Math.abs(total - 1) < 1e-7) {
      break;
    }
    if (total > 1) {
      zLow = zMid;
    } else {
      zHigh = zMid;
    }
  }
  return best;
}

function normalizeProbabilities(values: number[]) {
  const total = values.reduce((sum, value) => sum + Math.max(value, 0), 0);
  if (total <= 0) {
    return values.map(() => null);
  }
  return values.map((value) => roundTo(Math.max(value, 0) / total, 4));
}

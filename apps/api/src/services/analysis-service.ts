import { Queue } from "bullmq";
import { cacheTtls, queueNames } from "@match-analyze/config";
import {
  CompletedAnalysesResponseSchema,
  AnalysisResultSchema,
  AnalysisStatusEventSchema,
  StartAnalysisSchema,
  type StartAnalysisInput,
  type AnalysisResult,
  type AnalysisStatusEvent,
  type CompletedAnalysisItem
} from "@match-analyze/contracts";
import { AnalysisRepository } from "@match-analyze/db";
import { analysisResultCacheKey, redis } from "../lib/redis.js";
import { HttpError } from "../lib/http-error.js";
import { MatchSyncService } from "./match-sync-service.js";

type AnalysisJobPayload = {
  jobId: string;
  matchId: string;
  sourceJobId?: string;
  manualOdds?: StartAnalysisInput["manualOdds"];
  manualIntelligence?: StartAnalysisInput["manualIntelligence"];
  startedById?: string;
};

type AnalysisRequester = {
  userId: string;
  role: "user" | "admin";
};

export class AnalysisService {
  private readonly queue = new Queue<AnalysisJobPayload>(queueNames.analysis, {
    connection: redis
  });

  constructor(
    private readonly analysisRepository = new AnalysisRepository(),
    private readonly matchSyncService = new MatchSyncService()
  ) {}

  async startAnalysis(input: StartAnalysisInput, startedById?: string) {
    const normalized = StartAnalysisSchema.parse(input);
    if (normalized.sourceJobId) {
      await this.assertManualRevisionSource(normalized, startedById);
    } else {
      await this.matchSyncService.ensureAnalysisContext(normalized.matchId);
    }

    const existing =
      normalized.sourceJobId === undefined &&
      normalized.manualOdds === undefined &&
      normalized.manualIntelligence === undefined
        ? await this.analysisRepository.findActiveByMatchId(normalized.matchId, startedById)
        : null;
    if (existing) {
      return {
        jobId: existing.id,
        reused: true
      };
    }

    const job = await this.analysisRepository.createQueuedJob(normalized.matchId, startedById);
    const payload: AnalysisJobPayload = {
      jobId: job.id,
      matchId: normalized.matchId,
      ...(normalized.sourceJobId ? { sourceJobId: normalized.sourceJobId } : {}),
      ...(normalized.manualOdds ? { manualOdds: normalized.manualOdds } : {}),
      ...(normalized.manualIntelligence ? { manualIntelligence: normalized.manualIntelligence } : {}),
      ...(startedById ? { startedById } : {})
    };

    await this.queue.add(
      queueNames.analysis,
      payload,
      {
        jobId: job.id,
        removeOnComplete: 200,
        removeOnFail: 200
      }
    );

    return {
      jobId: job.id,
      reused: false
    };
  }

  private async assertManualRevisionSource(normalized: StartAnalysisInput, startedById?: string) {
    if (!normalized.manualOdds && !normalized.manualIntelligence) {
      throw new HttpError(
        400,
        "A source analysis job can only be supplied with manual replacement data.",
        "ANALYSIS_SOURCE_REQUIRES_MANUAL_DATA"
      );
    }

    const sourceJob = await this.analysisRepository.findById(normalized.sourceJobId!);
    if (!sourceJob) {
      throw new HttpError(404, "Source analysis job not found.", "ANALYSIS_SOURCE_NOT_FOUND");
    }

    if (!startedById || sourceJob.startedById !== startedById) {
      throw new HttpError(403, "You do not have access to this analysis job.", "ANALYSIS_FORBIDDEN");
    }

    if (sourceJob.status !== "completed" || !sourceJob.result) {
      throw new HttpError(
        409,
        "Manual replacement data can only revise a completed analysis.",
        "ANALYSIS_SOURCE_NOT_COMPLETED"
      );
    }

    const sourceResult = AnalysisResultSchema.parse(sourceJob.result);
    if (sourceResult.matchId !== normalized.matchId) {
      throw new HttpError(
        400,
        "Manual replacement data must target the same match as the source analysis.",
        "ANALYSIS_SOURCE_MATCH_MISMATCH"
      );
    }
  }

  async getStatus(jobId: string, requester: AnalysisRequester) {
    const job = await this.analysisRepository.findById(jobId);
    if (!job) {
      throw new HttpError(404, "Analysis job not found.");
    }

    assertCanReadJob(job, requester);

    const lastEvent = job.events.at(-1);
    const event: AnalysisStatusEvent = {
      jobId: job.id,
      stage: job.currentStage ?? "base_data",
      state: resolveAnalysisState(job.status, lastEvent?.state),
      progress: job.progress,
      message:
        lastEvent?.message ??
        (job.status === "completed"
          ? "Analysis completed."
          : job.status === "failed"
            ? job.errorMessage ?? "Analysis failed."
            : "Analysis queued."),
      updatedAt: job.updatedAt.toISOString(),
      warnings: Array.isArray(job.warnings) ? (job.warnings as string[]) : []
    };

    return AnalysisStatusEventSchema.parse(event);
  }

  async getResult(jobId: string, requester: AnalysisRequester) {
    const job = await this.analysisRepository.findById(jobId);
    if (!job) {
      throw new HttpError(404, "Analysis job not found.");
    }

    assertCanReadJob(job, requester);

    const cached = await redis.get(analysisResultCacheKey(jobId));
    if (cached) {
      return AnalysisResultSchema.parse(JSON.parse(cached));
    }

    if (!job.result) {
      throw new HttpError(404, "Analysis result is not ready yet.");
    }

    const parsed = AnalysisResultSchema.parse(job.result);
    await redis.setex(analysisResultCacheKey(jobId), cacheTtls.fullAnalysisSeconds, JSON.stringify(parsed));
    return parsed;
  }

  async listCompleted(requester: AnalysisRequester, limit = 12) {
    const jobs = await this.analysisRepository.listCompletedByUser(
      requester.userId,
      clampCompletedAnalysisLimit(limit)
    );

    const items = jobs.flatMap((job) => {
      if (!job.result) {
        return [];
      }

      const parsed = AnalysisResultSchema.safeParse(job.result);
      if (!parsed.success) {
        return [];
      }

      return [
        {
          jobId: job.id,
          completedAt: job.completedAt?.toISOString() ?? null,
          generatedAt: parsed.data.generatedAt,
          summary: parsed.data.summary,
          confidenceScore: parsed.data.confidenceScore,
          winnerPrediction: parsed.data.winnerPrediction,
          scorelinePrediction: parsed.data.prediction.scorelinePrediction,
          marketReport: parsed.data.prediction.marketReport,
          betRecommendation: parsed.data.explanation.betRecommendation,
          betRecommendations: parsed.data.explanation.betRecommendations,
          warnings: parsed.data.warnings,
          match: parsed.data.match
        } satisfies CompletedAnalysisItem
      ];
    });

    return CompletedAnalysesResponseSchema.parse({ items }).items;
  }

  async cacheResult(jobId: string, result: AnalysisResult) {
    await this.analysisRepository.storeResult(jobId, result);
    await redis.setex(analysisResultCacheKey(jobId), cacheTtls.fullAnalysisSeconds, JSON.stringify(result));
  }
}

function clampCompletedAnalysisLimit(value: number) {
  return Math.max(1, Math.min(24, Math.trunc(value) || 12));
}

function resolveAnalysisState(
  jobStatus: "queued" | "running" | "completed" | "failed",
  lastEventState?: AnalysisStatusEvent["state"]
): AnalysisStatusEvent["state"] {
  if (lastEventState === "warning") {
    return "warning";
  }

  if (jobStatus === "failed") {
    return "failed";
  }

  if (jobStatus === "completed") {
    return "completed";
  }

  if (jobStatus === "queued") {
    return "queued";
  }

  return "running";
}

function assertCanReadJob(
  job: Awaited<ReturnType<AnalysisRepository["findById"]>>,
  requester: AnalysisRequester
) {
  if (!job) {
    return;
  }

  if (requester.role === "admin") {
    return;
  }

  if (!job.startedById || job.startedById !== requester.userId) {
    throw new HttpError(403, "You do not have access to this analysis job.", "ANALYSIS_FORBIDDEN");
  }
}

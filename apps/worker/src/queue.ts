import { Redis } from "ioredis";
import { Queue, Worker } from "bullmq";
import { loadEnv, queueNames } from "@match-analyze/config";

const env = loadEnv();

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  lazyConnect: true
});

export type AnalysisJobPayload = {
  jobId: string;
  matchId: string;
  sourceJobId?: string;
  manualOdds?: {
    oneXTwo: {
      home: number;
      draw: number;
      away: number;
    };
    totals25: {
      over: number;
      under: number;
    };
    btts: {
      yes: number;
      no: number;
    };
  };
  manualIntelligence?: {
    injuries?: string[];
    suspensions?: string[];
    lineups?: string[];
    formNotes?: string[];
    home?: {
      absences?: Array<{
        playerName: string;
        position?: string;
        status?: "out" | "doubtful" | "suspended";
        impactScore?: number;
        keyPlayerTier?: "core" | "important" | "rotation" | "depth" | null;
        note?: string | null;
      }>;
      restDays?: number | null;
      tacticalNotes?: string[];
      xgFor?: number | null;
      xgAgainst?: number | null;
    };
    away?: {
      absences?: Array<{
        playerName: string;
        position?: string;
        status?: "out" | "doubtful" | "suspended";
        impactScore?: number;
        keyPlayerTier?: "core" | "important" | "rotation" | "depth" | null;
        note?: string | null;
      }>;
      restDays?: number | null;
      tacticalNotes?: string[];
      xgFor?: number | null;
      xgAgainst?: number | null;
    };
  };
  startedById?: string;
};

export type OddsCapturePhase = "opening" | "movement" | "preclose" | "closing";

export type OddsCaptureJobPayload = {
  matchId: string;
  phase: OddsCapturePhase;
  estimatedCost?: number;
};

export function createAnalysisQueue() {
  return new Queue<AnalysisJobPayload>(queueNames.analysis, {
    connection: redis
  });
}

export function createOddsCaptureQueue() {
  return new Queue<OddsCaptureJobPayload>(queueNames.oddsCapture, {
    connection: redis
  });
}

export function createAnalysisWorker(
  processor: (payload: AnalysisJobPayload) => Promise<void>
) {
  return new Worker<AnalysisJobPayload>(
    queueNames.analysis,
    async (job) => processor(job.data),
    {
      connection: redis,
      concurrency: env.WORKER_CONCURRENCY
    }
  );
}

export function createOddsCaptureWorker(
  processor: (payload: OddsCaptureJobPayload) => Promise<void>
) {
  return new Worker<OddsCaptureJobPayload>(
    queueNames.oddsCapture,
    async (job) => processor(job.data),
    {
      connection: redis,
      concurrency: 1
    }
  );
}

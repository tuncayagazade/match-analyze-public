import { Queue } from "bullmq";
import { loadEnv, queueNames } from "@match-analyze/config";
import { prisma } from "@match-analyze/db";
import {
  AdminSystemStatusSchema,
  type AdminSystemDependency,
  type AdminSystemStatus
} from "@match-analyze/contracts";
import { redis } from "../lib/redis.js";

const env = loadEnv();
const LOCALHOST_FALLBACK_HOSTS = new Set(["scraper-service", "ml-service"]);

type DependencyProbe = () => Promise<Omit<AdminSystemDependency, "key" | "label">>;

type SystemStatusOverrides = {
  database?: DependencyProbe;
  redis?: DependencyProbe;
  scraperService?: DependencyProbe;
  mlService?: DependencyProbe;
  analysisQueue?: DependencyProbe;
};

export class SystemStatusService {
  private readonly queue: Queue;

  constructor(
    private readonly overrides: SystemStatusOverrides = {},
    queue = new Queue(queueNames.analysis, {
      connection: redis
    })
  ) {
    this.queue = queue;
  }

  async getStatus(): Promise<AdminSystemStatus> {
    const dependencies = await Promise.all([
      this.runProbe("database", "PostgreSQL", this.overrides.database ?? (() => this.probeDatabase())),
      this.runProbe("redis", "Redis", this.overrides.redis ?? (() => this.probeRedis())),
      this.runProbe(
        "scraper-service",
        "Scraper Service",
        this.overrides.scraperService ?? (() => this.probeHttpService(env.SCRAPER_SERVICE_URL))
      ),
      this.runProbe(
        "ml-service",
        "ML Service",
        this.overrides.mlService ?? (() => this.probeHttpService(env.ML_SERVICE_URL))
      ),
      this.runProbe(
        "analysis-queue",
        "Analysis Queue",
        this.overrides.analysisQueue ?? (() => this.probeAnalysisQueue())
      )
    ]);

    return AdminSystemStatusSchema.parse({
      checkedAt: new Date().toISOString(),
      dependencies
    });
  }

  private async runProbe(
    key: AdminSystemDependency["key"],
    label: string,
    probe: DependencyProbe
  ): Promise<AdminSystemDependency> {
    const result = await probe();
    return {
      key,
      label,
      ...result
    };
  }

  private async probeDatabase(): Promise<Omit<AdminSystemDependency, "key" | "label">> {
    const startedAt = Date.now();

    try {
      await prisma.$queryRaw`SELECT 1`;
      return {
        status: "healthy",
        responseTimeMs: Date.now() - startedAt,
        detail: null
      };
    } catch (error) {
      return {
        status: "down",
        responseTimeMs: Date.now() - startedAt,
        detail: toErrorMessage(error)
      };
    }
  }

  private async probeRedis(): Promise<Omit<AdminSystemDependency, "key" | "label">> {
    const startedAt = Date.now();

    try {
      const response = await redis.ping();
      if (response !== "PONG") {
        return {
          status: "degraded",
          responseTimeMs: Date.now() - startedAt,
          detail: `Unexpected ping response: ${response}.`
        };
      }

      return {
        status: "healthy",
        responseTimeMs: Date.now() - startedAt,
        detail: null
      };
    } catch (error) {
      return {
        status: "down",
        responseTimeMs: Date.now() - startedAt,
        detail: toErrorMessage(error)
      };
    }
  }

  private async probeHttpService(baseUrl: string): Promise<Omit<AdminSystemDependency, "key" | "label">> {
    const startedAt = Date.now();
    const errors: string[] = [];

    for (const candidate of resolveCandidateUrls(baseUrl)) {
      try {
        const response = await fetch(new URL("/health", candidate), {
          signal: AbortSignal.timeout(3_000)
        });

        if (!response.ok) {
          errors.push(`${candidate}: ${response.status} ${response.statusText}`);
          continue;
        }

        const payload = (await response.json()) as { ok?: boolean };
        return {
          status: payload.ok === true ? "healthy" : "degraded",
          responseTimeMs: Date.now() - startedAt,
          detail: payload.ok === true ? null : "Service responded without an ok=true health payload."
        };
      } catch (error) {
        errors.push(`${candidate}: ${toErrorMessage(error)}`);
      }
    }

    return {
      status: "down",
      responseTimeMs: Date.now() - startedAt,
      detail: errors.join(" | ")
    };
  }

  private async probeAnalysisQueue(): Promise<Omit<AdminSystemDependency, "key" | "label">> {
    const startedAt = Date.now();

    try {
      const stats = await this.queue.getJobCounts("waiting", "active", "completed", "failed", "delayed");
      const failedJobs = stats.failed ?? 0;

      return {
        status: failedJobs > 0 ? "degraded" : "healthy",
        responseTimeMs: Date.now() - startedAt,
        detail:
          failedJobs > 0
            ? `${failedJobs} failed job${failedJobs === 1 ? "" : "s"} detected in the queue.`
            : null,
        stats
      };
    } catch (error) {
      return {
        status: "down",
        responseTimeMs: Date.now() - startedAt,
        detail: toErrorMessage(error)
      };
    }
  }
}

function toErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unknown health probe error.";
}

function resolveCandidateUrls(baseUrl: string) {
  const parsed = new URL(baseUrl);
  const candidates = [parsed.toString()];

  if (LOCALHOST_FALLBACK_HOSTS.has(parsed.hostname)) {
    const loopback = new URL(parsed.toString());
    loopback.hostname = "127.0.0.1";
    candidates.push(loopback.toString());

    const localhost = new URL(parsed.toString());
    localhost.hostname = "localhost";
    candidates.push(localhost.toString());
  }

  return [...new Set(candidates)];
}

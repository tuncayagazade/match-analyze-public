import { createHash } from "node:crypto";
import { Redis } from "ioredis";
import { loadEnv } from "@match-analyze/config";

const env = loadEnv();

export const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
  lazyConnect: true
});

export const redisSubscriber = redis.duplicate();

export function analysisResultCacheKey(jobId: string) {
  return `analysis:result:${jobId}`;
}

export function matchDetailCacheKey(matchId: string) {
  return `matches:detail:${matchId}`;
}

export function matchSearchCacheKey(query: Record<string, string | number | undefined>) {
  const serialized = JSON.stringify(
    Object.keys(query)
      .sort()
      .reduce<Record<string, string | number | undefined>>((result, key) => {
        result[key] = query[key];
        return result;
      }, {})
  );
  const hash = createHash("sha256").update(serialized).digest("hex");
  return `matches:search:${hash}`;
}

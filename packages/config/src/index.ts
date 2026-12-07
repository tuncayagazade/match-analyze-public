import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_ORIGIN: z.string().url().default("http://localhost:5173"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(3),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(1),
  JWT_REFRESH_SECRET: z.string().min(1),
  ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  SCRAPER_SERVICE_URL: z.string().url().default("http://scraper-service:8001"),
  ML_SERVICE_URL: z.string().url().default("http://ml-service:8002"),
  API_FOOTBALL_BASE_URL: z.string().url().default("https://v3.football.api-sports.io"),
  FOOTBALL_DATA_BASE_URL: z.string().url().default("https://api.football-data.org/v4"),
  UNDERSTAT_BASE_URL: z.string().url().default("https://understat.com"),
  OPENWEATHERMAP_BASE_URL: z.string().url().default("https://api.openweathermap.org"),
  OPENAI_API_KEY: z.string().optional(),
  API_FOOTBALL_KEY: z.string().optional(),
  FOOTBALL_DATA_API_KEY: z.string().optional(),
  OPENWEATHERMAP_KEY: z.string().optional(),
  MATCH_SOURCE_STALE_MINUTES: z.coerce.number().int().positive().default(360),
  WEATHER_SOURCE_STALE_MINUTES: z.coerce.number().int().positive().default(180),
  FORM_SOURCE_STALE_MINUTES: z.coerce.number().int().positive().default(60),
  PROXY_USERNAME: z.string().optional(),
  PROXY_PASSWORD: z.string().optional(),
  PROXY_HOST: z.string().optional(),
  SCRAPE_TARGETS: z.string().default("1xbet,bet365,williamhill,betway,pinnacle"),
  FREE_FIXTURE_COMPETITIONS: z.string().default("PL,PD,SA,BL1,FL1,TSL,CL,EL,WC"),
  ODDS_CAPTURE_ENABLED: z
    .preprocess((value) => parseBooleanEnv(value), z.boolean())
    .default(false),
  ODDS_CAPTURE_INTERVAL_SECONDS: z.coerce.number().int().positive().default(900),
  ODDS_CAPTURE_MAX_JOBS_PER_SCAN: z.coerce.number().int().positive().default(8),
  ODDS_CAPTURE_MAX_CREDITS_PER_HOUR: z.coerce.number().int().nonnegative().default(30),
  ODDS_CAPTURE_MAX_CREDITS_PER_DAY: z.coerce.number().int().nonnegative().default(300)
});

export type AppEnv = z.infer<typeof envSchema>;

export const cacheTtls = {
  matchBaseDataSeconds: 60 * 60 * 6,
  oddsSeconds: 60 * 5,
  similaritySeconds: 60 * 60 * 24,
  fullAnalysisSeconds: 60 * 30,
  teamFormSeconds: 60 * 60
} as const;

export const queueNames = {
  analysis: "analysis-jobs",
  oddsCapture: "odds-capture-jobs"
} as const;

export const redisChannels = {
  analysisStatus: "analysis:status"
} as const;

export const authCookies = {
  accessToken: "match_analyze_access",
  refreshToken: "match_analyze_refresh"
} as const;

export const providerKeys = {
  demoLocal: "demo-local",
  apiFootball: "api-football",
  footballData: "football-data",
  footballDataCoUk: "football-data-co-uk",
  oddsportalOddsharvester: "oddsportal-oddsharvester",
  openWeatherMap: "openweathermap"
} as const;

export function loadEnv(input: NodeJS.ProcessEnv = process.env): AppEnv {
  return envSchema.parse(input);
}

function parseBooleanEnv(value: unknown) {
  if (typeof value !== "string") {
    return value;
  }
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

export function getDefaultScrapeTargets(env: AppEnv): string[] {
  return env.SCRAPE_TARGETS.split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function minutesToMilliseconds(minutes: number) {
  return minutes * 60 * 1000;
}

export function isFresh(lastSyncedAt: Date | string | null | undefined, staleMinutes: number) {
  if (!lastSyncedAt) {
    return false;
  }

  const value = typeof lastSyncedAt === "string" ? new Date(lastSyncedAt) : lastSyncedAt;
  return Date.now() - value.getTime() < minutesToMilliseconds(staleMinutes);
}

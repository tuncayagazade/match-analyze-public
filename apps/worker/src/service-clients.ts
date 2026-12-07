import { loadEnv } from "@match-analyze/config";
import {
  InternalExplainRequestSchema,
  InternalExplainResponseSchema,
  InternalPredictRequestSchema,
  InternalPredictResponseSchema,
  InternalRefereeProfileRequestSchema,
  InternalRefereeProfileResponseSchema,
  InternalScrapeRequestSchema,
  IntelligencePayloadSchema,
  OddsPayloadSchema,
  type InternalExplainRequest,
  type InternalPredictRequest,
  type InternalRefereeProfileRequest,
  type InternalScrapeRequest
} from "@match-analyze/contracts";

const env = loadEnv();
const LOCALHOST_FALLBACK_HOSTS = new Set(["scraper-service", "ml-service"]);
const INTERNAL_REQUEST_ATTEMPTS = 3;
const INTERNAL_REQUEST_RETRY_DELAY_MS = 350;

export async function scrapeIntelligence(input: InternalScrapeRequest) {
  const payload = InternalScrapeRequestSchema.parse(input);
  const response = await fetchJson(`${env.SCRAPER_SERVICE_URL}/internal/scrape/intelligence`, {
    method: "POST",
    body: JSON.stringify(payload)
  });

  return IntelligencePayloadSchema.parse(response);
}

export async function scrapeOdds(input: InternalScrapeRequest) {
  const payload = InternalScrapeRequestSchema.parse(input);
  const response = await fetchJson(`${env.SCRAPER_SERVICE_URL}/internal/scrape/odds`, {
    method: "POST",
    body: JSON.stringify(payload)
  });

  return OddsPayloadSchema.parse(response);
}

export async function scrapeRefereeProfile(input: InternalRefereeProfileRequest) {
  const payload = InternalRefereeProfileRequestSchema.parse(input);
  const response = await fetchJson(`${env.SCRAPER_SERVICE_URL}/internal/scrape/referee-profile`, {
    method: "POST",
    body: JSON.stringify(payload)
  });

  return InternalRefereeProfileResponseSchema.parse(response);
}

export async function predict(input: InternalPredictRequest) {
  const payload = InternalPredictRequestSchema.parse(input);
  const response = await fetchJson(`${env.ML_SERVICE_URL}/internal/predict`, {
    method: "POST",
    body: JSON.stringify(payload)
  });

  return InternalPredictResponseSchema.parse(response);
}

export async function explain(input: InternalExplainRequest) {
  const payload = InternalExplainRequestSchema.parse(input);
  const response = await fetchJson(`${env.ML_SERVICE_URL}/internal/explain`, {
    method: "POST",
    body: JSON.stringify(payload)
  });

  return InternalExplainResponseSchema.parse(response);
}

async function fetchJson(url: string, init: RequestInit) {
  const requestInit: RequestInit = {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {})
    }
  };
  const errors: string[] = [];

  for (const candidate of resolveCandidateUrls(url)) {
    let lastError = "Unknown internal request error.";

    for (let attempt = 1; attempt <= INTERNAL_REQUEST_ATTEMPTS; attempt += 1) {
      try {
        const response = await fetch(candidate, requestInit);
        if (!response.ok) {
          const detail = await readErrorDetail(response);
          throw new InternalHttpError(
            detail
              ? `${response.status} ${response.statusText}: ${detail}`
              : `${response.status} ${response.statusText}`,
            response.status
          );
        }

        return response.json();
      } catch (error) {
        lastError = error instanceof Error ? error.message : "Unknown internal request error.";
        if (attempt < INTERNAL_REQUEST_ATTEMPTS && shouldRetryInternalRequest(error)) {
          await delay(INTERNAL_REQUEST_RETRY_DELAY_MS * attempt);
          continue;
        }

        break;
      }
    }

    errors.push(`${candidate}: ${lastError}`);
  }

  throw new Error(`Internal service request failed. ${errors.join(" | ")}`);
}

async function readErrorDetail(response: Response) {
  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const payload = await response.json();
      return typeof payload?.detail === "string"
        ? payload.detail
        : JSON.stringify(payload);
    }

    const text = await response.text();
    return text.trim() || null;
  } catch {
    return null;
  }
}

function resolveCandidateUrls(url: string) {
  const parsed = new URL(url);
  const candidates = [parsed.toString()];

  if (LOCALHOST_FALLBACK_HOSTS.has(parsed.hostname)) {
    const localhost = new URL(parsed.toString());
    localhost.hostname = "127.0.0.1";
    candidates.push(localhost.toString());

    const loopback = new URL(parsed.toString());
    loopback.hostname = "localhost";
    candidates.push(loopback.toString());
  }

  return [...new Set(candidates)];
}

class InternalHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "InternalHttpError";
  }
}

function shouldRetryInternalRequest(error: unknown) {
  if (error instanceof InternalHttpError) {
    return [502, 503, 504].includes(error.status);
  }

  if (!(error instanceof Error)) {
    return true;
  }

  return /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(error.message);
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

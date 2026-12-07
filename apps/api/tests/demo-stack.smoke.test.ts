import { describe, expect, it } from "vitest";
import {
  AdminScrapeTargetsResponseSchema,
  AdminSystemStatusResponseSchema,
  AnalysisResultResponseSchema,
  AnalysisStartResponseSchema,
  AnalysisStatusEventSchema,
  ApiErrorResponseSchema,
  AuthResponseSchema,
  MatchDetailResponseSchema,
  MatchSearchResponseSchema
} from "@match-analyze/contracts";

const shouldRun = process.env.RUN_DEMO_STACK_TESTS === "1";
const baseUrl = process.env.DEMO_STACK_BASE_URL ?? "http://localhost:4000";

describe.skipIf(!shouldRun)("demo stack smoke flow", () => {
  it(
    "runs auth, search, detail, analysis, and result flow against the live demo stack",
    async () => {
      const email = `demo-smoke-${Date.now()}@example.com`;
      const password = "Password123!";

      const registerResponse = await fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          email,
          password
        })
      });

      expect(registerResponse.status).toBe(201);
      let cookieHeader = readCookieHeader(registerResponse);
      const registerPayload = AuthResponseSchema.parse(await registerResponse.json());
      let accessToken = registerPayload.accessToken;

      const refreshResponse = await fetch(`${baseUrl}/api/auth/refresh`, {
        method: "POST",
        headers: {
          cookie: cookieHeader
        }
      });

      expect(refreshResponse.status).toBe(200);
      cookieHeader = readCookieHeader(refreshResponse) || cookieHeader;
      accessToken = AuthResponseSchema.parse(await refreshResponse.json()).accessToken;

      const searchResponse = await fetch(`${baseUrl}/api/matches/search`);
      expect(searchResponse.status).toBe(200);
      const searchPayload = MatchSearchResponseSchema.parse(await searchResponse.json());
      expect(searchPayload.items.every((item) => item.source.provider !== "football-data-co-uk")).toBe(true);
      const demoMatch = searchPayload.items.find((item) => item.source.provider === "demo-local");
      expect(demoMatch).toBeDefined();
      if (!demoMatch) {
        return;
      }

      const detailResponse = await fetch(
        `${baseUrl}/api/matches/${encodeURIComponent(demoMatch.matchId)}`
      );
      expect(detailResponse.status).toBe(200);
      const detailPayload = MatchDetailResponseSchema.parse(await detailResponse.json());
      expect(detailPayload.match.form.length).toBeGreaterThanOrEqual(2);
      expect(detailPayload.match.venue).toBeTruthy();

      const startResponse = await fetch(`${baseUrl}/api/analysis/start`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${accessToken}`
        },
        body: JSON.stringify({
          matchId: demoMatch.matchId
        })
      });

      expect(startResponse.status).toBe(202);
      const startPayload = AnalysisStartResponseSchema.parse(await startResponse.json());

      let finalStatus = await waitForAnalysisCompletion(startPayload.jobId, accessToken);
      expect(finalStatus.state).toBe("completed");

      const resultResponse = await fetch(
        `${baseUrl}/api/analysis/${encodeURIComponent(startPayload.jobId)}/result`,
        {
          headers: {
            authorization: `Bearer ${accessToken}`
          }
        }
      );
      expect(resultResponse.status).toBe(200);
      const resultPayload = AnalysisResultResponseSchema.parse(await resultResponse.json());
      expect(resultPayload.result.match.matchId).toBe(demoMatch.matchId);
      expect(Array.isArray(resultPayload.result.historical.items)).toBe(true);

      const providerErrorResponse = await fetch(
        `${baseUrl}/api/matches/${encodeURIComponent("api-football:999999999")}`
      );
      expect(providerErrorResponse.status).toBe(503);
      const providerError = ApiErrorResponseSchema.parse(await providerErrorResponse.json());
      expect(providerError.code).toBe("LIVE_SYNC_NOT_CONFIGURED");

      const logoutResponse = await fetch(`${baseUrl}/api/auth/logout`, {
        method: "POST",
        headers: {
          cookie: cookieHeader
        }
      });
      expect(logoutResponse.status).toBe(204);

      const adminLoginResponse = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          email: "admin@demo.local",
          password: "DemoAdmin123!"
        })
      });
      expect(adminLoginResponse.status).toBe(200);
      const adminAccessToken = AuthResponseSchema.parse(await adminLoginResponse.json()).accessToken;

      const scrapeTargetsResponse = await fetch(`${baseUrl}/api/admin/scrape-targets`, {
        headers: {
          authorization: `Bearer ${adminAccessToken}`
        }
      });
      expect(scrapeTargetsResponse.status).toBe(200);
      expect(AdminScrapeTargetsResponseSchema.parse(await scrapeTargetsResponse.json()).items.length).toBeGreaterThan(0);

      const systemStatusResponse = await fetch(`${baseUrl}/api/admin/system-status`, {
        headers: {
          authorization: `Bearer ${adminAccessToken}`
        }
      });
      expect(systemStatusResponse.status).toBe(200);
      expect(
        AdminSystemStatusResponseSchema.parse(await systemStatusResponse.json()).systemStatus.dependencies.length
      ).toBeGreaterThanOrEqual(5);
    },
    60_000
  );
});

async function waitForAnalysisCompletion(jobId: string, accessToken: string) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/analysis/${encodeURIComponent(jobId)}/status`, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`
      }
    });

    expect(response.status).toBe(200);
    const payload = AnalysisStatusEventSchema.parse(await response.json());
    if (payload.state === "failed") {
      throw new Error(`Analysis failed during smoke test: ${payload.message}`);
    }

    if (payload.state === "completed" && payload.progress === 100) {
      return payload;
    }

    await delay(1_000);
  }

  throw new Error(`Analysis did not complete within the smoke test window for job ${jobId}.`);
}

function readCookieHeader(response: Response) {
  const setCookies =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie")!]
        : [];

  return setCookies
    .map((value) => value.split(";")[0]?.trim())
    .filter((value): value is string => Boolean(value))
    .join("; ");
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

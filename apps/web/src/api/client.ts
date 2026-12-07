import { z } from "zod";
import {
  AdminModelMetricsResponseSchema,
  ScrapeTargetSchema,
  AdminSystemStatusResponseSchema,
  AdminSourceHealthResponseSchema,
  AdminScrapeTargetsResponseSchema,
  CompletedAnalysesResponseSchema,
  DemoBetAccountResponseSchema,
  DemoBetSettleResponseSchema,
  DemoBetStakingResponseSchema,
  AnalysisResultResponseSchema,
  AnalysisStartResponseSchema,
  AnalysisStatusEventSchema,
  ApiErrorResponseSchema,
  AuthLoginSchema,
  AuthRegisterSchema,
  AuthResponseSchema,
  MatchDetailResponseSchema,
  MatchSearchQuerySchema,
  MatchSearchResponseSchema,
  PlaceDemoBetResponseSchema,
  PlaceDemoBetSchema,
  ProviderBudgetResponseSchema,
  StartAnalysisSchema,
  ScrapeTargetUpsertSchema,
  type AdminModelMetrics,
  type AdminSystemStatus,
  type CompletedAnalysisItem,
  type DemoBetAccountResponse,
  type DemoBetSettleResponse,
  type DemoBetStakingResponse,
  type AnalysisResult,
  type AnalysisStatusEvent,
  type ApiErrorIssues,
  type AuthLoginInput,
  type AuthRegisterInput,
  type AuthResponse,
  type MatchContext,
  type MatchSearchQuery,
  type MatchSearchResponse,
  type PlaceDemoBetInput,
  type PlaceDemoBetResponse,
  type ProviderBudget,
  type ScrapeTarget,
  type ScrapeTargetUpsertInput,
  type SourceHealth,
  type StartAnalysisInput
} from "@match-analyze/contracts";

export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string | undefined;
  readonly issues: ApiErrorIssues | undefined;

  constructor(
    statusCode: number,
    message: string,
    options?: { code: string | undefined; issues: ApiErrorIssues | undefined }
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = options?.code;
    this.issues = options?.issues;
  }
}

type RequestOptions<T> = {
  method?: "GET" | "POST" | "PUT";
  body?: unknown;
  schema?: z.ZodType<T, z.ZodTypeDef, unknown>;
  accessToken?: string;
  headers?: Record<string, string>;
};

async function apiRequest<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
  const requestInit: RequestInit = {
    method: options.method ?? "GET",
    credentials: "include",
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.accessToken ? { authorization: `Bearer ${options.accessToken}` } : {}),
      ...options.headers
    }
  };

  if (options.body !== undefined) {
    requestInit.body = JSON.stringify(options.body);
  }

  const response = await fetch(path, requestInit);

  if (!response.ok) {
    const payload = await readErrorPayload(response);
    throw new ApiError(response.status, formatErrorMessage(payload, response.status), {
      code: payload?.code,
      issues: payload?.issues
    });
  }

  if (response.status === 204 || !options.schema) {
    return undefined as T;
  }

  return options.schema.parse(await response.json());
}

async function readErrorPayload(response: Response) {
  try {
    const payload = await response.json();
    const parsed = ApiErrorResponseSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function formatErrorMessage(
  payload: z.infer<typeof ApiErrorResponseSchema> | null,
  statusCode: number
) {
  if (!payload) {
    return `Request failed with status ${statusCode}.`;
  }

  const extras = [
    ...(payload.issues?.formErrors ?? []),
    ...Object.entries(payload.issues?.fieldErrors ?? {}).flatMap(([field, issues]) =>
      issues.map((issue) => `${field}: ${issue}`)
    )
  ];

  if (extras.length === 0) {
    return payload.message;
  }

  return `${payload.message} ${extras.join(" ")}`.trim();
}

function toSearchParams(query: MatchSearchQuery) {
  const searchParams = new URLSearchParams();
  if (query.q) {
    searchParams.set("q", query.q);
  }
  if (query.league) {
    searchParams.set("league", query.league);
  }
  if (query.date) {
    searchParams.set("date", query.date);
  }
  searchParams.set("limit", String(query.limit));
  searchParams.set("offset", String(query.offset));
  const suffix = searchParams.toString();
  return suffix ? `?${suffix}` : "";
}

export const apiClient = {
  async register(input: AuthRegisterInput): Promise<AuthResponse> {
    return apiRequest("/api/auth/register", {
      method: "POST",
      body: AuthRegisterSchema.parse(input),
      schema: AuthResponseSchema
    });
  },

  async login(input: AuthLoginInput): Promise<AuthResponse> {
    return apiRequest("/api/auth/login", {
      method: "POST",
      body: AuthLoginSchema.parse(input),
      schema: AuthResponseSchema
    });
  },

  async refresh(): Promise<AuthResponse> {
    return apiRequest("/api/auth/refresh", {
      method: "POST",
      schema: AuthResponseSchema
    });
  },

  async logout() {
    await apiRequest("/api/auth/logout", {
      method: "POST"
    });
  },

  async searchMatches(query: MatchSearchQuery): Promise<MatchSearchResponse> {
    const normalized = MatchSearchQuerySchema.parse(query);
    return apiRequest(`/api/matches/search${toSearchParams(normalized)}`, {
      schema: MatchSearchResponseSchema
    });
  },

  async getMatch(matchId: string): Promise<MatchContext> {
    const response = await apiRequest(`/api/matches/${encodeURIComponent(matchId)}`, {
      schema: MatchDetailResponseSchema
    });
    return response.match;
  },

  async getProviderBudget(): Promise<ProviderBudget> {
    const response = await apiRequest("/api/matches/provider-budget", {
      schema: ProviderBudgetResponseSchema
    });
    return response.budget;
  },

  async startAnalysis(input: StartAnalysisInput, accessToken: string) {
    return apiRequest("/api/analysis/start", {
      method: "POST",
      body: StartAnalysisSchema.parse(input),
      accessToken,
      schema: AnalysisStartResponseSchema
    });
  },

  async getAnalysisStatus(jobId: string): Promise<AnalysisStatusEvent> {
    return apiRequest(`/api/analysis/${encodeURIComponent(jobId)}/status`, {
      schema: AnalysisStatusEventSchema,
      headers: {
        accept: "application/json"
      }
    });
  },

  async getAnalysisResult(jobId: string): Promise<AnalysisResult> {
    const response = await apiRequest(`/api/analysis/${encodeURIComponent(jobId)}/result`, {
      schema: AnalysisResultResponseSchema
    });
    return response.result;
  },

  async listCompletedAnalyses(accessToken: string, limit = 12): Promise<CompletedAnalysisItem[]> {
    const searchParams = new URLSearchParams({ limit: String(limit) });
    const response = await apiRequest(`/api/analysis/completed?${searchParams.toString()}`, {
      accessToken,
      schema: CompletedAnalysesResponseSchema
    });
    return response.items;
  },

  async getDemoBetAccount(accessToken: string): Promise<DemoBetAccountResponse> {
    return apiRequest("/api/demo-bets/account", {
      accessToken,
      schema: DemoBetAccountResponseSchema
    });
  },

  async getDemoBetStaking(jobId: string, accessToken: string): Promise<DemoBetStakingResponse> {
    return apiRequest(`/api/demo-bets/staking/${encodeURIComponent(jobId)}`, {
      accessToken,
      schema: DemoBetStakingResponseSchema
    });
  },

  async placeDemoBet(input: PlaceDemoBetInput, accessToken: string): Promise<PlaceDemoBetResponse> {
    return apiRequest("/api/demo-bets", {
      method: "POST",
      body: PlaceDemoBetSchema.parse(input),
      accessToken,
      schema: PlaceDemoBetResponseSchema
    });
  },

  async settleDemoBets(accessToken: string): Promise<DemoBetSettleResponse> {
    return apiRequest("/api/demo-bets/settle", {
      method: "POST",
      accessToken,
      schema: DemoBetSettleResponseSchema
    });
  },

  async getScrapeTargets(accessToken: string): Promise<ScrapeTarget[]> {
    const response = await apiRequest("/api/admin/scrape-targets", {
      accessToken,
      schema: AdminScrapeTargetsResponseSchema
    });
    return response.items;
  },

  async upsertScrapeTarget(input: ScrapeTargetUpsertInput, accessToken: string): Promise<ScrapeTarget> {
    const response = await apiRequest("/api/admin/scrape-targets", {
      method: "PUT",
      body: ScrapeTargetUpsertSchema.parse(input),
      accessToken,
      schema: z
        .object({
          item: ScrapeTargetSchema
        })
        .strict()
    });
    return response.item;
  },

  async getSourceHealth(accessToken: string): Promise<SourceHealth[]> {
    const response = await apiRequest("/api/admin/source-health", {
      accessToken,
      schema: AdminSourceHealthResponseSchema
    });
    return response.items;
  },

  async getModelMetrics(accessToken: string): Promise<AdminModelMetrics> {
    const response = await apiRequest("/api/admin/model-metrics", {
      accessToken,
      schema: AdminModelMetricsResponseSchema
    });
    return response.metrics;
  },

  async getSystemStatus(accessToken: string): Promise<AdminSystemStatus> {
    const response = await apiRequest("/api/admin/system-status", {
      accessToken,
      schema: AdminSystemStatusResponseSchema
    });
    return response.systemStatus;
  },

  openAnalysisStatusStream(jobId: string) {
    return new EventSource(`/api/analysis/${encodeURIComponent(jobId)}/status`, {
      withCredentials: true
    });
  }
};

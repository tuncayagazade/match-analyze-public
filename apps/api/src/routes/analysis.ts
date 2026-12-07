import { Router } from "express";
import { AnalysisService } from "../services/analysis-service.js";
import { AnalysisStatusBroker } from "../services/analysis-status-broker.js";
import { asyncHandler } from "../lib/async-handler.js";
import { requireRouteParam } from "../lib/request.js";
import { CompletedAnalysesResponseSchema, StartAnalysisSchema } from "@match-analyze/contracts";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";

const analysisService = new AnalysisService();
const statusBroker = new AnalysisStatusBroker();
export const analysisRouter = Router();
const completedAnalysesQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(24).optional()
  })
  .strict();

analysisRouter.post(
  "/start",
  requireAuth,
  asyncHandler(async (request, response) => {
    const input = StartAnalysisSchema.parse(request.body);
    const result = await analysisService.startAnalysis(input, request.auth?.userId);
    response.status(202).json(result);
  })
);

analysisRouter.get(
  "/completed",
  requireAuth,
  asyncHandler(async (request, response) => {
    const query = completedAnalysesQuerySchema.parse(request.query);
    const payload = CompletedAnalysesResponseSchema.parse({
      items: await analysisService.listCompleted(request.auth!, query.limit)
    });
    response.json(payload);
  })
);

analysisRouter.get(
  "/:jobId/status",
  requireAuth,
  asyncHandler(async (request, response) => {
    const jobId = requireRouteParam(request.params.jobId, "jobId");
    const initialStatus = await analysisService.getStatus(jobId, request.auth!);
    const accepts = request.headers.accept ?? "";

    if (!accepts.includes("text/event-stream")) {
      response.json(initialStatus);
      return;
    }

    await statusBroker.stream(jobId, response, initialStatus);
  })
);

analysisRouter.get(
  "/:jobId/result",
  requireAuth,
  asyncHandler(async (request, response) => {
    const jobId = requireRouteParam(request.params.jobId, "jobId");
    const result = await analysisService.getResult(jobId, request.auth!);
    response.json({ result });
  })
);

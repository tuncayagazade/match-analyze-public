import { Router } from "express";
import {
  DemoBetAccountResponseSchema,
  DemoBetSettleResponseSchema,
  DemoBetStakingResponseSchema,
  PlaceDemoBetResponseSchema,
  PlaceDemoBetSchema
} from "@match-analyze/contracts";
import { asyncHandler } from "../lib/async-handler.js";
import { requireAuth } from "../middleware/auth.js";
import { DemoBetService } from "../services/demo-bet-service.js";

const demoBetService = new DemoBetService();
export const demoBetsRouter = Router();

demoBetsRouter.get(
  "/account",
  requireAuth,
  asyncHandler(async (request, response) => {
    const payload = DemoBetAccountResponseSchema.parse(
      await demoBetService.getAccount(request.auth!.userId)
    );
    response.json(payload);
  })
);

demoBetsRouter.get(
  "/staking/:jobId",
  requireAuth,
  asyncHandler(async (request, response) => {
    const jobId = String(request.params.jobId ?? "");
    const payload = DemoBetStakingResponseSchema.parse(
      await demoBetService.getStakingSuggestions(request.auth!.userId, jobId)
    );
    response.json(payload);
  })
);

demoBetsRouter.post(
  "/",
  requireAuth,
  asyncHandler(async (request, response) => {
    const input = PlaceDemoBetSchema.parse(request.body);
    const payload = PlaceDemoBetResponseSchema.parse(
      await demoBetService.placeBet(request.auth!.userId, input)
    );
    response.status(201).json(payload);
  })
);

demoBetsRouter.post(
  "/settle",
  requireAuth,
  asyncHandler(async (request, response) => {
    const payload = DemoBetSettleResponseSchema.parse(
      await demoBetService.settlePendingBets(request.auth!.userId)
    );
    response.json(payload);
  })
);

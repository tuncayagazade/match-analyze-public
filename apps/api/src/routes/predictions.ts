import { Router } from "express";
import { PredictionRepository } from "@match-analyze/db";
import { asyncHandler } from "../lib/async-handler.js";
import { requireRouteParam } from "../lib/request.js";

const predictions = new PredictionRepository();
export const predictionsRouter = Router();

predictionsRouter.get(
  "/:matchId",
  asyncHandler(async (request, response) => {
    const matchId = requireRouteParam(request.params.matchId, "matchId");
    const prediction = await predictions.latestByMatch(matchId);
    response.json({ prediction });
  })
);

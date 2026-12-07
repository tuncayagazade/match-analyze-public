import { Router } from "express";
import { MatchRepository } from "@match-analyze/db";
import { asyncHandler } from "../lib/async-handler.js";
import { requireRouteParam } from "../lib/request.js";

const matches = new MatchRepository();
export const historicalRouter = Router();

historicalRouter.get(
  "/similar/:matchId",
  asyncHandler(async (request, response) => {
    const matchId = requireRouteParam(request.params.matchId, "matchId");
    const items = await matches.findSimilarMatches(matchId, 15);
    response.json({ items });
  })
);

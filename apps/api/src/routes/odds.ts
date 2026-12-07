import { Router } from "express";
import { OddsRepository } from "@match-analyze/db";
import { asyncHandler } from "../lib/async-handler.js";
import { requireRouteParam } from "../lib/request.js";

const oddsRepository = new OddsRepository();
export const oddsRouter = Router();

oddsRouter.get(
  "/:matchId",
  asyncHandler(async (request, response) => {
    const matchId = requireRouteParam(request.params.matchId, "matchId");
    const items = await oddsRepository.latestByMatch(matchId);
    response.json({ items });
  })
);

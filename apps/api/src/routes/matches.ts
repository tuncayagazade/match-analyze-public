import { Router } from "express";
import {
  MatchSearchQuerySchema,
  MatchSearchResponseSchema,
  ProviderBudgetResponseSchema
} from "@match-analyze/contracts";
import { asyncHandler } from "../lib/async-handler.js";
import { requireRouteParam } from "../lib/request.js";
import { MatchSyncService } from "../services/match-sync-service.js";
import { getFootballDataRateLimitSnapshot } from "../services/providers/football-data-client.js";

const matches = new MatchSyncService();
export const matchesRouter = Router();

matchesRouter.get(
  "/search",
  asyncHandler(async (request, response) => {
    const query = MatchSearchQuerySchema.parse(request.query);
    const payload = MatchSearchResponseSchema.parse(await matches.search(query));
    response.json(payload);
  })
);

matchesRouter.get(
  "/provider-budget",
  asyncHandler(async (_request, response) => {
    const payload = ProviderBudgetResponseSchema.parse({
      budget: getFootballDataRateLimitSnapshot()
    });
    response.json(payload);
  })
);

matchesRouter.get(
  "/:matchId",
  asyncHandler(async (request, response) => {
    const matchId = requireRouteParam(request.params.matchId, "matchId");
    const match = await matches.getMatch(matchId);
    response.json({ match });
  })
);

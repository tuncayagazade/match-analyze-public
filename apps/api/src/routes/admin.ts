import { Router } from "express";
import { AdminClosingLineValueReportResponseSchema, ScrapeTargetUpsertSchema } from "@match-analyze/contracts";
import { AdminRepository, ClosingLineValueRepository, prisma } from "@match-analyze/db";
import { asyncHandler } from "../lib/async-handler.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { SystemStatusService } from "../services/system-status-service.js";

const admin = new AdminRepository();
const closingLineValue = new ClosingLineValueRepository();
const systemStatus = new SystemStatusService();
export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

adminRouter.get(
  "/scrape-targets",
  asyncHandler(async (_request, response) => {
    const items = await admin.listScrapeTargets();
    response.json({ items });
  })
);

adminRouter.put(
  "/scrape-targets",
  asyncHandler(async (request, response) => {
    const input = ScrapeTargetUpsertSchema.parse(request.body);
    const item = await admin.upsertScrapeTarget(input);
    response.json({ item });
  })
);

adminRouter.get(
  "/source-health",
  asyncHandler(async (_request, response) => {
    const items = await admin.latestSourceHealth();
    response.json({ items });
  })
);

adminRouter.get(
  "/model-metrics",
  asyncHandler(async (_request, response) => {
    const [predictionCount, recentJobCount] = await Promise.all([
      prisma.prediction.count(),
      prisma.analysisJob.count({
        where: {
          createdAt: {
            gte: new Date(Date.now() - 24 * 60 * 60 * 1000)
          }
        }
      })
    ]);

    response.json({
      metrics: {
        modelVersion: "JJ-forecast v1.0 preview",
        predictionCount,
        recentJobCount
      }
    });
  })
);

adminRouter.get(
  "/clv-report",
  asyncHandler(async (_request, response) => {
    const report = await closingLineValue.report();
    response.json(AdminClosingLineValueReportResponseSchema.parse({ report }));
  })
);

adminRouter.get(
  "/system-status",
  asyncHandler(async (_request, response) => {
    const status = await systemStatus.getStatus();
    response.json({ systemStatus: status });
  })
);

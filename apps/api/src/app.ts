import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { loadEnv } from "@match-analyze/config";
import { adminRouter } from "./routes/admin.js";
import { analysisRouter } from "./routes/analysis.js";
import { authRouter } from "./routes/auth.js";
import { demoBetsRouter } from "./routes/demo-bets.js";
import { historicalRouter } from "./routes/historical.js";
import { matchesRouter } from "./routes/matches.js";
import { oddsRouter } from "./routes/odds.js";
import { predictionsRouter } from "./routes/predictions.js";
import { errorHandler } from "./middleware/error-handler.js";

const env = loadEnv();

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: env.APP_ORIGIN,
      credentials: true
    })
  );
  app.use(express.json());
  app.use(cookieParser());

  app.get("/health", (_request, response) => {
    response.json({ ok: true });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/matches", matchesRouter);
  app.use("/api/analysis", analysisRouter);
  app.use("/api/demo-bets", demoBetsRouter);
  app.use("/api/odds", oddsRouter);
  app.use("/api/historical", historicalRouter);
  app.use("/api/predictions", predictionsRouter);
  app.use("/api/admin", adminRouter);

  app.use(errorHandler);

  return app;
}

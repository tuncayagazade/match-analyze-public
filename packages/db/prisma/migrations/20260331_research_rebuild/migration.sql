ALTER TABLE "MatchStat"
ADD COLUMN "homeXg" DOUBLE PRECISION,
ADD COLUMN "awayXg" DOUBLE PRECISION,
ADD COLUMN "xgSource" TEXT;

ALTER TABLE "TeamForm"
ADD COLUMN "xgFor" DOUBLE PRECISION,
ADD COLUMN "xgAgainst" DOUBLE PRECISION,
ADD COLUMN "xgDiff" DOUBLE PRECISION,
ADD COLUMN "xgSampleSize" INTEGER,
ADD COLUMN "xgSource" TEXT;

ALTER TABLE "OddsSnapshot"
ADD COLUMN "bookmaker" TEXT,
ADD COLUMN "phase" TEXT,
ADD COLUMN "lineValue" DOUBLE PRECISION,
ADD COLUMN "fairProbability" DOUBLE PRECISION;

ALTER TABLE "Prediction"
ADD COLUMN "dataQualityScore" DOUBLE PRECISION,
ADD COLUMN "calibrationVersion" TEXT,
ADD COLUMN "confidenceComponents" JSONB;

CREATE INDEX "OddsSnapshot_matchId_market_phase_capturedAt_idx"
ON "OddsSnapshot"("matchId", "market", "phase", "capturedAt");

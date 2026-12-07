-- CreateTable
CREATE TABLE "TeamSeasonMetric" (
    "id" TEXT NOT NULL,
    "teamId" TEXT,
    "teamName" TEXT NOT NULL,
    "season" INTEGER,
    "competition" TEXT,
    "competitionCode" TEXT,
    "xgFor" DOUBLE PRECISION NOT NULL,
    "xgAgainst" DOUBLE PRECISION NOT NULL,
    "sampleSize" INTEGER,
    "source" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3),
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamSeasonMetric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamLineupAppearance" (
    "id" TEXT NOT NULL,
    "teamId" TEXT,
    "teamName" TEXT NOT NULL,
    "matchId" TEXT,
    "matchDate" TIMESTAMP(3) NOT NULL,
    "playerName" TEXT NOT NULL,
    "position" TEXT,
    "started" BOOLEAN NOT NULL,
    "minutesPlayed" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "syncedAt" TIMESTAMP(3),
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamLineupAppearance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TeamSeasonMetric_teamId_season_competitionCode_syncedAt_idx" ON "TeamSeasonMetric"("teamId", "season", "competitionCode", "syncedAt");

-- CreateIndex
CREATE INDEX "TeamSeasonMetric_teamName_season_competitionCode_syncedAt_idx" ON "TeamSeasonMetric"("teamName", "season", "competitionCode", "syncedAt");

-- CreateIndex
CREATE INDEX "TeamLineupAppearance_teamId_matchDate_idx" ON "TeamLineupAppearance"("teamId", "matchDate");

-- CreateIndex
CREATE INDEX "TeamLineupAppearance_teamName_matchDate_idx" ON "TeamLineupAppearance"("teamName", "matchDate");

-- CreateIndex
CREATE INDEX "TeamLineupAppearance_teamId_playerName_matchDate_idx" ON "TeamLineupAppearance"("teamId", "playerName", "matchDate");

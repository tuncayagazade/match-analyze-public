-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('user', 'admin');

-- CreateEnum
CREATE TYPE "AnalysisJobStatus" AS ENUM ('queued', 'running', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "AnalysisStage" AS ENUM ('base_data', 'intelligence', 'form', 'odds', 'historical', 'prediction', 'explanation', 'compile');

-- CreateEnum
CREATE TYPE "AnalysisEventState" AS ENUM ('queued', 'running', 'warning', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "SourceHealthStatus" AS ENUM ('healthy', 'degraded', 'down');

-- CreateEnum
CREATE TYPE "HomeAwayFlag" AS ENUM ('home', 'away');

-- CreateEnum
CREATE TYPE "DataState" AS ENUM ('fresh', 'stale', 'partial');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'user',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalysisJob" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "status" "AnalysisJobStatus" NOT NULL DEFAULT 'queued',
    "currentStage" "AnalysisStage",
    "progress" INTEGER NOT NULL DEFAULT 0,
    "warnings" JSONB,
    "result" JSONB,
    "errorMessage" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedById" TEXT,

    CONSTRAINT "AnalysisJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalysisStageEvent" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "stage" "AnalysisStage" NOT NULL,
    "state" "AnalysisEventState" NOT NULL,
    "progress" INTEGER NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalysisStageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Match" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "league" TEXT NOT NULL,
    "leagueId" TEXT,
    "country" TEXT,
    "season" INTEGER,
    "homeTeam" TEXT NOT NULL,
    "homeTeamId" TEXT,
    "awayTeam" TEXT NOT NULL,
    "awayTeamId" TEXT,
    "venue" TEXT,
    "venueCity" TEXT,
    "venueCountry" TEXT,
    "venueLatitude" DOUBLE PRECISION,
    "venueLongitude" DOUBLE PRECISION,
    "referee" TEXT,
    "weather" TEXT,
    "weatherDetails" JSONB,
    "weatherUpdatedAt" TIMESTAMP(3),
    "kickoffTimezone" TEXT,
    "status" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Match_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchStat" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "homeGoals" INTEGER,
    "awayGoals" INTEGER,
    "homeCorners" INTEGER,
    "awayCorners" INTEGER,
    "homeCards" INTEGER,
    "awayCards" INTEGER,
    "homeShots" INTEGER,
    "awayShots" INTEGER,
    "possessionHome" DOUBLE PRECISION,

    CONSTRAINT "MatchStat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamForm" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "teamName" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "last5Results" JSONB NOT NULL,
    "avgGoalsScored" DOUBLE PRECISION NOT NULL,
    "avgGoalsConceded" DOUBLE PRECISION NOT NULL,
    "homeAwayFlag" "HomeAwayFlag" NOT NULL,
    "strengthRating" DOUBLE PRECISION,
    "provider" TEXT,
    "dataState" "DataState" NOT NULL DEFAULT 'stale',
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchSource" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalMatchId" TEXT,
    "dataState" "DataState" NOT NULL DEFAULT 'stale',
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "lastSyncedAt" TIMESTAMP(3),
    "weatherSyncedAt" TIMESTAMP(3),
    "formSyncedAt" TIMESTAMP(3),
    "sourcePayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MatchSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OddsSnapshot" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "selection" TEXT NOT NULL,
    "oddsValue" DOUBLE PRECISION NOT NULL,
    "impliedProbability" DOUBLE PRECISION,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OddsSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Prediction" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "predictedWinner" TEXT,
    "predictedGoalsOu" JSONB,
    "predictedCorners" DOUBLE PRECISION,
    "predictedCards" DOUBLE PRECISION,
    "confidenceScore" DOUBLE PRECISION NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "rationale" TEXT,
    "markets" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Prediction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PredictionResult" (
    "id" TEXT NOT NULL,
    "predictionId" TEXT NOT NULL,
    "actualOutcome" JSONB NOT NULL,
    "wasCorrect" BOOLEAN NOT NULL,
    "trackedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PredictionResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScrapeTarget" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScrapeTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceHealthLog" (
    "id" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "status" "SourceHealthStatus" NOT NULL,
    "responseTimeMs" INTEGER,
    "errorMessage" TEXT,
    "metadata" JSONB,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceHealthLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_expiresAt_idx" ON "RefreshToken"("expiresAt");

-- CreateIndex
CREATE INDEX "AnalysisJob_matchId_status_idx" ON "AnalysisJob"("matchId", "status");

-- CreateIndex
CREATE INDEX "AnalysisJob_createdAt_idx" ON "AnalysisJob"("createdAt");

-- CreateIndex
CREATE INDEX "AnalysisStageEvent_jobId_createdAt_idx" ON "AnalysisStageEvent"("jobId", "createdAt");

-- CreateIndex
CREATE INDEX "Match_date_league_idx" ON "Match"("date", "league");

-- CreateIndex
CREATE UNIQUE INDEX "MatchStat_matchId_key" ON "MatchStat"("matchId");

-- CreateIndex
CREATE INDEX "TeamForm_teamId_createdAt_idx" ON "TeamForm"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TeamForm_teamId_matchId_homeAwayFlag_key" ON "TeamForm"("teamId", "matchId", "homeAwayFlag");

-- CreateIndex
CREATE INDEX "MatchSource_matchId_isPrimary_idx" ON "MatchSource"("matchId", "isPrimary");

-- CreateIndex
CREATE UNIQUE INDEX "MatchSource_matchId_provider_key" ON "MatchSource"("matchId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "MatchSource_provider_externalMatchId_key" ON "MatchSource"("provider", "externalMatchId");

-- CreateIndex
CREATE INDEX "OddsSnapshot_matchId_market_capturedAt_idx" ON "OddsSnapshot"("matchId", "market", "capturedAt");

-- CreateIndex
CREATE INDEX "Prediction_matchId_createdAt_idx" ON "Prediction"("matchId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ScrapeTarget_key_key" ON "ScrapeTarget"("key");

-- CreateIndex
CREATE INDEX "SourceHealthLog_sourceKey_capturedAt_idx" ON "SourceHealthLog"("sourceKey", "capturedAt");

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalysisJob" ADD CONSTRAINT "AnalysisJob_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalysisStageEvent" ADD CONSTRAINT "AnalysisStageEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AnalysisJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchStat" ADD CONSTRAINT "MatchStat_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamForm" ADD CONSTRAINT "TeamForm_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchSource" ADD CONSTRAINT "MatchSource_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OddsSnapshot" ADD CONSTRAINT "OddsSnapshot_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prediction" ADD CONSTRAINT "Prediction_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PredictionResult" ADD CONSTRAINT "PredictionResult_predictionId_fkey" FOREIGN KEY ("predictionId") REFERENCES "Prediction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

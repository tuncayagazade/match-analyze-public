-- Add demo betting bankroll and bet ledger tables.
CREATE TABLE "DemoBetAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "startingBalance" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "balance" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "totalStaked" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalReturned" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DemoBetAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DemoBet" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "recommendationKey" TEXT NOT NULL,
    "market" TEXT NOT NULL,
    "selection" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "lineValue" DOUBLE PRECISION,
    "oddsValue" DOUBLE PRECISION NOT NULL,
    "stake" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "placedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "payout" DOUBLE PRECISION,
    "profitLoss" DOUBLE PRECISION,
    "settlementReason" TEXT,
    "recommendation" JSONB NOT NULL,
    "resultSnapshot" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DemoBet_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DemoBetAccount_userId_key" ON "DemoBetAccount"("userId");
CREATE UNIQUE INDEX "DemoBet_userId_jobId_recommendationKey_key" ON "DemoBet"("userId", "jobId", "recommendationKey");
CREATE INDEX "DemoBet_userId_placedAt_idx" ON "DemoBet"("userId", "placedAt");
CREATE INDEX "DemoBet_status_matchId_idx" ON "DemoBet"("status", "matchId");
CREATE INDEX "DemoBet_matchId_idx" ON "DemoBet"("matchId");

ALTER TABLE "DemoBetAccount" ADD CONSTRAINT "DemoBetAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DemoBet" ADD CONSTRAINT "DemoBet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DemoBet" ADD CONSTRAINT "DemoBet_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "DemoBetAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DemoBet" ADD CONSTRAINT "DemoBet_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AnalysisJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DemoBet" ADD CONSTRAINT "DemoBet_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

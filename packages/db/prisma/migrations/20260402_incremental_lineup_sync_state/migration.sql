CREATE TABLE "TeamLineupSyncState" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "teamKey" TEXT NOT NULL,
    "teamId" TEXT,
    "teamName" TEXT NOT NULL,
    "competitionCode" TEXT,
    "season" INTEGER,
    "lastAttemptAt" TIMESTAMP(3) NOT NULL,
    "lastSuccessAt" TIMESTAMP(3),
    "lastRowCount" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamLineupSyncState_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TeamLineupSyncState_source_teamKey_key" ON "TeamLineupSyncState"("source", "teamKey");
CREATE INDEX "TeamLineupSyncState_source_lastAttemptAt_idx" ON "TeamLineupSyncState"("source", "lastAttemptAt");
CREATE INDEX "TeamLineupSyncState_teamId_source_idx" ON "TeamLineupSyncState"("teamId", "source");
CREATE INDEX "TeamLineupSyncState_teamName_source_idx" ON "TeamLineupSyncState"("teamName", "source");

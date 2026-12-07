CREATE TABLE "Referee" (
    "id" TEXT NOT NULL,
    "canonicalName" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "providerIds" JSONB,
    "country" TEXT,
    "nationality" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Referee_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RefereeSeasonProfile" (
    "id" TEXT NOT NULL,
    "refereeId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "competition" TEXT NOT NULL,
    "season" INTEGER NOT NULL,
    "sampleSize" INTEGER NOT NULL DEFAULT 0,
    "foulsPerMatch" DOUBLE PRECISION,
    "cardsPerMatch" DOUBLE PRECISION,
    "yellowCardsPerMatch" DOUBLE PRECISION,
    "redCardsPerMatch" DOUBLE PRECISION,
    "penaltiesPerMatch" DOUBLE PRECISION,
    "varMomentsPerMatch" DOUBLE PRECISION,
    "homePenaltyShare" DOUBLE PRECISION,
    "homeFoulDifferential" DOUBLE PRECISION,
    "homeCardDifferential" DOUBLE PRECISION,
    "sourcePayload" JSONB,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefereeSeasonProfile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Referee_normalizedName_key" ON "Referee"("normalizedName");
CREATE INDEX "Referee_canonicalName_idx" ON "Referee"("canonicalName");
CREATE UNIQUE INDEX "RefereeSeasonProfile_refereeId_provider_competition_season_key" ON "RefereeSeasonProfile"("refereeId", "provider", "competition", "season");
CREATE INDEX "RefereeSeasonProfile_provider_competition_season_idx" ON "RefereeSeasonProfile"("provider", "competition", "season");
CREATE INDEX "RefereeSeasonProfile_refereeId_computedAt_idx" ON "RefereeSeasonProfile"("refereeId", "computedAt");

ALTER TABLE "RefereeSeasonProfile"
ADD CONSTRAINT "RefereeSeasonProfile_refereeId_fkey"
FOREIGN KEY ("refereeId") REFERENCES "Referee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

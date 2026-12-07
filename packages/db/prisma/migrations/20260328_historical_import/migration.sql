ALTER TABLE "Match"
ADD COLUMN "isHistorical" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "MatchStat"
ADD COLUMN "halfTimeHomeGoals" INTEGER,
ADD COLUMN "halfTimeAwayGoals" INTEGER,
ADD COLUMN "homeShotsOnTarget" INTEGER,
ADD COLUMN "awayShotsOnTarget" INTEGER,
ADD COLUMN "homeFouls" INTEGER,
ADD COLUMN "awayFouls" INTEGER,
ADD COLUMN "homeYellowCards" INTEGER,
ADD COLUMN "awayYellowCards" INTEGER,
ADD COLUMN "homeRedCards" INTEGER,
ADD COLUMN "awayRedCards" INTEGER,
ADD COLUMN "attendance" INTEGER,
ADD COLUMN "extraStats" JSONB;

ALTER TABLE "OddsSnapshot"
ADD COLUMN "metadata" JSONB;

CREATE INDEX "Match_isHistorical_date_league_idx" ON "Match"("isHistorical", "date", "league");
CREATE INDEX "OddsSnapshot_matchId_source_idx" ON "OddsSnapshot"("matchId", "source");

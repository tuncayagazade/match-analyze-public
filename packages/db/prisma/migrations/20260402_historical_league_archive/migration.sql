CREATE TABLE "HistoricalLeagueArchive" (
  "leagueGroup" TEXT NOT NULL,
  "matchId" TEXT NOT NULL,
  "externalMatchId" TEXT NOT NULL,
  league TEXT NOT NULL,
  "leagueId" TEXT NOT NULL,
  country TEXT NOT NULL,
  season INTEGER NOT NULL,
  "kickoffAt" TIMESTAMP(3) NOT NULL,
  "homeTeam" TEXT NOT NULL,
  "homeTeamId" TEXT NOT NULL,
  "awayTeam" TEXT NOT NULL,
  "awayTeamId" TEXT NOT NULL,
  referee TEXT,
  status TEXT NOT NULL,
  result TEXT,
  stats JSONB NOT NULL,
  odds JSONB NOT NULL,
  forms JSONB NOT NULL,
  "sourcePayload" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HistoricalLeagueArchive_pkey" PRIMARY KEY ("leagueGroup", "matchId"),
  CONSTRAINT "HistoricalLeagueArchive_leagueGroup_externalMatchId_key" UNIQUE ("leagueGroup", "externalMatchId")
) PARTITION BY LIST ("leagueGroup");

CREATE TABLE "HistoricalLeagueArchivePremierLeague"
  PARTITION OF "HistoricalLeagueArchive"
  FOR VALUES IN ('premier-league');

CREATE TABLE "HistoricalLeagueArchiveBundesliga"
  PARTITION OF "HistoricalLeagueArchive"
  FOR VALUES IN ('bundesliga');

CREATE TABLE "HistoricalLeagueArchiveLaLiga"
  PARTITION OF "HistoricalLeagueArchive"
  FOR VALUES IN ('la-liga');

CREATE TABLE "HistoricalLeagueArchiveLigue1"
  PARTITION OF "HistoricalLeagueArchive"
  FOR VALUES IN ('ligue-1');

CREATE TABLE "HistoricalLeagueArchiveSerieA"
  PARTITION OF "HistoricalLeagueArchive"
  FOR VALUES IN ('serie-a');

CREATE TABLE "HistoricalLeagueArchiveTurkishLeague"
  PARTITION OF "HistoricalLeagueArchive"
  FOR VALUES IN ('turkish-league');

CREATE TABLE "HistoricalLeagueArchiveOther"
  PARTITION OF "HistoricalLeagueArchive"
  DEFAULT;

CREATE INDEX "HistoricalLeagueArchive_kickoffAt_idx"
  ON "HistoricalLeagueArchive" ("kickoffAt" DESC);

CREATE INDEX "HistoricalLeagueArchive_league_season_idx"
  ON "HistoricalLeagueArchive" (league, season DESC);

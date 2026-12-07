import { access, readFile, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../src/client.js";
import {
  assignHistoricalMatchIds,
  iterateHistoricalTeamForms,
  parseHistoricalCsv,
  resolveHistoricalOdds,
  type HistoricalImportMatch,
  type HistoricalImportSeed
} from "../src/historical-import.js";

async function main() {
  const args = process.argv.slice(2);
  const formsOnly = args.includes("--forms-only");
  const directory = await resolveImportDirectory(readDirectoryFlag(args) ?? "data/historical");
  const skippedLeagueGroups = new Set(readMultiValueFlag(args, "--skip-league-group"));
  const fileEntries = (await collectCsvFiles(directory)).sort((left, right) =>
    left.fileName.localeCompare(right.fileName, undefined, { numeric: true })
  );

  if (fileEntries.length === 0) {
    throw new Error(`No CSV files were found in ${directory}.`);
  }

  console.log(`Importing historical CSVs from ${directory}`);
  if (formsOnly) {
    console.log("Refreshing historical team forms only; existing matches, stats, and odds will not be rewritten.");
  }
  if (skippedLeagueGroups.size > 0) {
    console.log(`Skipping league groups: ${[...skippedLeagueGroups].sort().join(", ")}`);
  }

  const seeds = [];
  for (const fileEntry of fileEntries) {
    const content = await readFile(fileEntry.fullPath, "utf8");
    seeds.push(
      ...parseHistoricalCsv(fileEntry.fileName, content, { deferOdds: true }).filter(
        (entry) => !skippedLeagueGroups.has(entry.leagueGroup)
      )
    );
  }

  const entries = assignHistoricalMatchIds(seeds).sort((left, right) => {
    const timeDifference = left.kickoffAt.getTime() - right.kickoffAt.getTime();
    if (timeDifference !== 0) {
      return timeDifference;
    }

    const fileDifference = left.fileName.localeCompare(right.fileName, undefined, { numeric: true });
    if (fileDifference !== 0) {
      return fileDifference;
    }

    return left.rowNumber - right.rowNumber;
  });
  seeds.length = 0;

  if (formsOnly) {
    const refreshed = await refreshHistoricalForms(entries);
    console.log(`Historical form refresh complete. Refreshed ${refreshed} matches from ${fileEntries.length} files.`);
    return;
  }

  let imported = 0;
  for (const entry of iterateHistoricalTeamForms(entries)) {
    await importMatch(entry);
    imported += 1;
    if (imported % 250 === 0) {
      console.log(`Imported ${imported}/${entries.length} matches...`);
    }
  }

  console.log(`Historical import complete. Imported ${imported} matches from ${fileEntries.length} files.`);
}

async function refreshHistoricalForms(
  entries: Array<HistoricalImportSeed & { matchId: string; externalMatchId: string }>
) {
  const batch: HistoricalImportMatch[] = [];
  let refreshed = 0;

  for (const entry of iterateHistoricalTeamForms(entries)) {
    batch.push(entry);
    if (batch.length < 500) {
      continue;
    }

    await refreshHistoricalFormBatch(batch);
    refreshed += batch.length;
    batch.length = 0;
    console.log(`Refreshed ${refreshed}/${entries.length} historical match forms...`);
  }

  if (batch.length > 0) {
    await refreshHistoricalFormBatch(batch);
    refreshed += batch.length;
  }

  return refreshed;
}

async function refreshHistoricalFormBatch(entries: HistoricalImportMatch[]) {
  const matchIdsByProvider = new Map<string, string[]>();
  for (const entry of entries) {
    const matchIds = matchIdsByProvider.get(entry.sourceProvider) ?? [];
    matchIds.push(entry.matchId);
    matchIdsByProvider.set(entry.sourceProvider, matchIds);
  }

  await prisma.$transaction(async (transaction) => {
    for (const [provider, matchIds] of matchIdsByProvider) {
      await transaction.teamForm.deleteMany({
        where: {
          matchId: { in: matchIds },
          provider
        }
      });
    }

    await transaction.teamForm.createMany({
      data: entries.flatMap(toTeamFormCreateData)
    });
  });
}

async function collectCsvFiles(
  directory: string,
  relativePrefix = ""
): Promise<Array<{ fullPath: string; relativePath: string; fileName: string }>> {
  const entries = await readdir(directory, { withFileTypes: true });
  const found: Array<{ fullPath: string; relativePath: string; fileName: string }> = [];

  for (const entry of entries) {
    const fullPath = resolve(directory, entry.name);
    const relativePath = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      found.push(...(await collectCsvFiles(fullPath, relativePath)));
      continue;
    }

    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".csv")) {
      continue;
    }

    found.push({
      fullPath,
      relativePath,
      fileName: basename(relativePath)
    });
  }

  return found;
}

async function importMatch(entry: HistoricalImportMatch) {
  const odds = resolveHistoricalOdds(entry);
  await prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`
      INSERT INTO "HistoricalLeagueArchive" (
        "leagueGroup",
        "matchId",
        "externalMatchId",
        "league",
        "leagueId",
        "country",
        "season",
        "kickoffAt",
        "homeTeam",
        "homeTeamId",
        "awayTeam",
        "awayTeamId",
        referee,
        status,
        result,
        stats,
        odds,
        forms,
        "sourcePayload"
      )
      VALUES (
        ${entry.leagueGroup},
        ${entry.matchId},
        ${entry.externalMatchId},
        ${entry.league},
        ${entry.leagueId},
        ${entry.country},
        ${entry.season},
        ${entry.kickoffAt},
        ${entry.homeTeam},
        ${entry.homeTeamId},
        ${entry.awayTeam},
        ${entry.awayTeamId},
        ${entry.referee},
        ${entry.status},
        ${entry.result === null ? null : entry.result},
        ${JSON.stringify(entry.stats)}::jsonb,
        ${JSON.stringify(odds)}::jsonb,
        ${JSON.stringify(entry.forms)}::jsonb,
        ${JSON.stringify(entry.sourcePayload)}::jsonb
      )
      ON CONFLICT ("leagueGroup", "matchId")
      DO UPDATE SET
        "externalMatchId" = EXCLUDED."externalMatchId",
        league = EXCLUDED.league,
        "leagueId" = EXCLUDED."leagueId",
        country = EXCLUDED.country,
        season = EXCLUDED.season,
        "kickoffAt" = EXCLUDED."kickoffAt",
        "homeTeam" = EXCLUDED."homeTeam",
        "homeTeamId" = EXCLUDED."homeTeamId",
        "awayTeam" = EXCLUDED."awayTeam",
        "awayTeamId" = EXCLUDED."awayTeamId",
        referee = EXCLUDED.referee,
        status = EXCLUDED.status,
        result = EXCLUDED.result,
        stats = EXCLUDED.stats,
        odds = EXCLUDED.odds,
        forms = EXCLUDED.forms,
        "sourcePayload" = EXCLUDED."sourcePayload",
        "updatedAt" = NOW()
    `;

    await transaction.match.upsert({
      where: { id: entry.matchId },
      update: {
        date: entry.kickoffAt,
        isHistorical: true,
        league: entry.league,
        leagueId: entry.leagueId,
        country: entry.country,
        season: entry.season,
        homeTeam: entry.homeTeam,
        homeTeamId: entry.homeTeamId,
        awayTeam: entry.awayTeam,
        awayTeamId: entry.awayTeamId,
        venue: entry.venue,
        venueCity: entry.venueCity,
        venueCountry: entry.venueCountry,
        referee: entry.referee,
        weather: null,
        weatherDetails: Prisma.JsonNull,
        weatherUpdatedAt: null,
        kickoffTimezone: entry.kickoffTimezone,
        status: entry.status
      },
      create: {
        id: entry.matchId,
        date: entry.kickoffAt,
        isHistorical: true,
        league: entry.league,
        leagueId: entry.leagueId,
        country: entry.country,
        season: entry.season,
        homeTeam: entry.homeTeam,
        homeTeamId: entry.homeTeamId,
        awayTeam: entry.awayTeam,
        awayTeamId: entry.awayTeamId,
        venue: entry.venue,
        venueCity: entry.venueCity,
        venueCountry: entry.venueCountry,
        referee: entry.referee,
        weather: null,
        weatherDetails: Prisma.JsonNull,
        weatherUpdatedAt: null,
        kickoffTimezone: entry.kickoffTimezone,
        status: entry.status
      }
    });

    await transaction.matchSource.upsert({
      where: {
        matchId_provider: {
          matchId: entry.matchId,
          provider: entry.sourceProvider
        }
      },
      update: {
        externalMatchId: entry.externalMatchId,
        dataState: "fresh",
        isPrimary: true,
        lastSyncedAt: entry.kickoffAt,
        weatherSyncedAt: null,
        formSyncedAt: entry.kickoffAt,
        sourcePayload: toJson(entry.sourcePayload)
      },
      create: {
        matchId: entry.matchId,
        provider: entry.sourceProvider,
        externalMatchId: entry.externalMatchId,
        dataState: "fresh",
        isPrimary: true,
        lastSyncedAt: entry.kickoffAt,
        weatherSyncedAt: null,
        formSyncedAt: entry.kickoffAt,
        sourcePayload: toJson(entry.sourcePayload)
      }
    });

    await transaction.matchStat.upsert({
      where: { matchId: entry.matchId },
      update: {
        homeGoals: entry.stats.homeGoals,
        awayGoals: entry.stats.awayGoals,
        homeXg: entry.stats.homeXg,
        awayXg: entry.stats.awayXg,
        xgSource: entry.stats.xgSource,
        halfTimeHomeGoals: entry.stats.halfTimeHomeGoals,
        halfTimeAwayGoals: entry.stats.halfTimeAwayGoals,
        homeCorners: entry.stats.homeCorners,
        awayCorners: entry.stats.awayCorners,
        homeCards: entry.stats.homeCards,
        awayCards: entry.stats.awayCards,
        homeShots: entry.stats.homeShots,
        awayShots: entry.stats.awayShots,
        homeShotsOnTarget: entry.stats.homeShotsOnTarget,
        awayShotsOnTarget: entry.stats.awayShotsOnTarget,
        homeFouls: entry.stats.homeFouls,
        awayFouls: entry.stats.awayFouls,
        homeYellowCards: entry.stats.homeYellowCards,
        awayYellowCards: entry.stats.awayYellowCards,
        homeRedCards: entry.stats.homeRedCards,
        awayRedCards: entry.stats.awayRedCards,
        attendance: entry.stats.attendance,
        possessionHome: null,
        extraStats: toNullableJson(entry.stats.extraStats)
      },
      create: {
        matchId: entry.matchId,
        homeGoals: entry.stats.homeGoals,
        awayGoals: entry.stats.awayGoals,
        homeXg: entry.stats.homeXg,
        awayXg: entry.stats.awayXg,
        xgSource: entry.stats.xgSource,
        halfTimeHomeGoals: entry.stats.halfTimeHomeGoals,
        halfTimeAwayGoals: entry.stats.halfTimeAwayGoals,
        homeCorners: entry.stats.homeCorners,
        awayCorners: entry.stats.awayCorners,
        homeCards: entry.stats.homeCards,
        awayCards: entry.stats.awayCards,
        homeShots: entry.stats.homeShots,
        awayShots: entry.stats.awayShots,
        homeShotsOnTarget: entry.stats.homeShotsOnTarget,
        awayShotsOnTarget: entry.stats.awayShotsOnTarget,
        homeFouls: entry.stats.homeFouls,
        awayFouls: entry.stats.awayFouls,
        homeYellowCards: entry.stats.homeYellowCards,
        awayYellowCards: entry.stats.awayYellowCards,
        homeRedCards: entry.stats.homeRedCards,
        awayRedCards: entry.stats.awayRedCards,
        attendance: entry.stats.attendance,
        possessionHome: null,
        extraStats: toNullableJson(entry.stats.extraStats)
      }
    });

    await transaction.teamForm.deleteMany({
      where: {
        matchId: entry.matchId,
        provider: entry.sourceProvider
      }
    });

    await transaction.teamForm.createMany({
      data: toTeamFormCreateData(entry)
    });

    await transaction.oddsSnapshot.deleteMany({
      where: {
        matchId: entry.matchId,
        source: {
          startsWith: `${entry.sourceProvider}:`
        }
      }
    });

    if (odds.length > 0) {
      await transaction.oddsSnapshot.createMany({
        data: odds.map((snapshot) => ({
          matchId: entry.matchId,
          source: snapshot.source,
          bookmaker: snapshot.bookmaker,
          market: snapshot.market,
          selection: snapshot.selection,
          phase: snapshot.phase,
          lineValue: snapshot.lineValue,
          oddsValue: snapshot.oddsValue,
          impliedProbability: snapshot.impliedProbability,
          fairProbability: snapshot.fairProbability,
          metadata: toNullableJson(snapshot.metadata),
          capturedAt: snapshot.capturedAt
        }))
      });
    }
  });
}

function toTeamFormCreateData(entry: HistoricalImportMatch) {
  return entry.forms.map((form) => ({
    teamId: form.teamId,
    teamName: form.teamName,
    matchId: entry.matchId,
    last5Results: toJson(form.last5Results),
    avgGoalsScored: form.avgGoalsScored,
    avgGoalsConceded: form.avgGoalsConceded,
    xgFor: form.xgFor,
    xgAgainst: form.xgAgainst,
    xgDiff: form.xgDiff,
    xgSampleSize: form.xgSampleSize,
    xgSource: form.xgSource,
    homeAwayFlag: form.homeAwayFlag,
    strengthRating: form.strengthRating,
    provider: form.provider,
    dataState: form.dataState,
    syncedAt: form.syncedAt
  }));
}

async function resolveImportDirectory(value: string) {
  const direct = resolve(process.cwd(), value);
  const repoRootRelative = resolve(process.cwd(), "..", "..", value);
  if (await pathExists(direct)) {
    return direct;
  }

  if (await pathExists(repoRootRelative)) {
    return repoRootRelative;
  }

  throw new Error(`Historical import directory was not found: ${value}`);
}

async function pathExists(candidate: string) {
  try {
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}

function readDirectoryFlag(args: string[]) {
  const index = args.findIndex((arg) => arg === "--dir");
  if (index === -1) {
    return null;
  }

  return args[index + 1] ?? null;
}

function readMultiValueFlag(args: string[], flag: string) {
  const values: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== flag) {
      continue;
    }

    const value = args[index + 1]?.trim();
    if (value) {
      values.push(value);
      index += 1;
    }
  }

  return values;
}

function toJson(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function toNullableJson(value: unknown) {
  if (value === null || value === undefined) {
    return Prisma.JsonNull;
  }

  return toJson(value);
}

main()
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

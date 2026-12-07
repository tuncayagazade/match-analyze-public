import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import type { Prisma } from "@prisma/client";
import {
  LS_COMPETITIONS,
  buildLsOddsSnapshots,
  lsSnapshotIdentity,
  matchLsOddsRow,
  parseLsOddsCsv,
  summarizeOffset,
  type LsMatchCandidate,
  type LsOddsRow,
  type LsOddsSnapshot
} from "../src/ls-odds-import.js";

type ParsedArgs = {
  apply: boolean;
  directory: string;
  reportPath: string;
  auditPath: string;
  databaseUrl: string | null;
};

type DatabaseSnapshot = {
  id: string;
  matchId: string;
  source: string;
  bookmaker: string | null;
  market: string;
  selection: string;
  phase: string | null;
  lineValue: number | null;
  oddsValue: number;
  impliedProbability: number | null;
  fairProbability: number | null;
  capturedAt: Date;
  metadata: unknown;
};

const PAIRS = [
  { label: "btts", columns: ["BTTSY", "BTTSN"] },
  { label: "totals-0.5", columns: ["O05", "U05"] },
  { label: "totals-1.5", columns: ["O15", "U15"] },
  { label: "totals-2.5", columns: ["O25", "U25"] },
  { label: "totals-3.5", columns: ["O35", "U35"] },
  { label: "totals-4.5", columns: ["O45", "U45"] }
] as const;

async function main() {
  const startedAt = new Date();
  const args = parseArgs(process.argv.slice(2));
  if (args.databaseUrl) {
    process.env.DATABASE_URL = args.databaseUrl;
  }
  const { prisma } = await import("../src/client.js");

  try {
    const fileEntries = await collectCsvFiles(args.directory);
    if (fileEntries.length === 0) {
      throw new Error(`No CSV files found in ${args.directory}`);
    }

    const datasets = [] as Array<{
      fileName: string;
      fullPath: string;
      sha256: string;
      rows: LsOddsRow[];
    }>;
    for (const fileEntry of fileEntries) {
      const content = await readFile(fileEntry.fullPath, "utf8");
      datasets.push({
        ...fileEntry,
        sha256: createHash("sha256").update(content).digest("hex"),
        rows: parseLsOddsCsv(fileEntry.fileName, content)
      });
    }

    validateDatasetSet(datasets);
    const allRows = datasets.flatMap((dataset) => dataset.rows);
    const minDate = new Date(Math.min(...allRows.map((row) => row.matchDate.getTime())) - 2 * 86_400_000);
    const maxDate = new Date(Math.max(...allRows.map((row) => row.matchDate.getTime())) + 2 * 86_400_000);
    const databaseLeagues = [...new Set(LS_COMPETITIONS.map((competition) => competition.databaseLeague))];

    const rawMatches = await prisma.match.findMany({
      where: {
        league: { in: databaseLeagues },
        date: { gte: minDate, lte: maxDate }
      },
      select: {
        id: true,
        date: true,
        season: true,
        league: true,
        country: true,
        homeTeam: true,
        awayTeam: true,
        sources: { select: { provider: true } }
      }
    });
    const matchCandidates: LsMatchCandidate[] = rawMatches.map((match) => ({
      id: match.id,
      date: match.date,
      season: match.season,
      league: match.league,
      country: match.country,
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      providers: match.sources.map((source) => source.provider)
    }));

    const desiredSnapshots: LsOddsSnapshot[] = [];
    const audits = [] as Array<Record<string, unknown>>;
    const fileReports = [] as Array<Record<string, unknown>>;
    let ambiguousRows = 0;

    for (const dataset of datasets) {
      const rowAudits = [] as Array<Record<string, unknown>>;
      const offsets: number[] = [];
      const matchCounts = { exact: 0, alias: 0, unmatched: 0, ambiguous: 0 };
      const pairProfile = profilePairs(dataset.rows);

      for (const row of dataset.rows) {
        const matchResult = matchLsOddsRow(row, matchCandidates);
        if (matchResult.status !== "matched") {
          matchCounts[matchResult.status] += 1;
          if (matchResult.status === "ambiguous") {
            ambiguousRows += 1;
          }
          const audit = {
            fileName: row.fileName,
            rowNumber: row.rowNumber,
            sourceRowId: row.sourceRowId,
            competition: row.competition.databaseLeague,
            sourceDate: row.matchDateText,
            sourceSeason: row.seasonLabel,
            homeTeam: row.homeTeam,
            awayTeam: row.awayTeam,
            status: matchResult.status,
            reason: matchResult.reason,
            candidates: matchResult.candidates.map((candidate) => ({
              id: candidate.id,
              date: candidate.date.toISOString(),
              homeTeam: candidate.homeTeam,
              awayTeam: candidate.awayTeam,
              providers: candidate.providers
            }))
          };
          rowAudits.push(audit);
          audits.push(audit);
          continue;
        }

        matchCounts[matchResult.method] += 1;
        offsets.push(matchResult.sourceMinusDatabaseMinutes);
        const built = buildLsOddsSnapshots(row, matchResult);
        desiredSnapshots.push(...built.snapshots);
        const audit = {
          fileName: row.fileName,
          rowNumber: row.rowNumber,
          sourceRowId: row.sourceRowId,
          competition: row.competition.databaseLeague,
          sourceDate: row.matchDateText,
          databaseDate: matchResult.match.date.toISOString(),
          sourceSeason: row.seasonLabel,
          databaseSeason: matchResult.match.season,
          homeTeam: row.homeTeam,
          awayTeam: row.awayTeam,
          databaseHomeTeam: matchResult.match.homeTeam,
          databaseAwayTeam: matchResult.match.awayTeam,
          status: "matched",
          method: matchResult.method,
          matchId: matchResult.match.id,
          providers: matchResult.match.providers,
          sourceMinusDatabaseMinutes: matchResult.sourceMinusDatabaseMinutes,
          snapshotCount: built.snapshots.length,
          skippedPairs: built.issues
        };
        rowAudits.push(audit);
        audits.push(audit);
      }

      const matchedAudits = rowAudits.filter((audit) => audit.status === "matched");
      fileReports.push({
        fileName: dataset.fileName,
        sha256: dataset.sha256,
        country: dataset.rows[0]?.country,
        sourceLeague: dataset.rows[0]?.sourceLeague,
        databaseLeague: dataset.rows[0]?.competition.databaseLeague,
        source: dataset.rows[0]?.competition.source,
        rows: dataset.rows.length,
        seasons: [...new Set(dataset.rows.map((row) => row.seasonLabel))].sort(),
        duplicateSourceIds: duplicateCount(dataset.rows.map((row) => row.sourceRowId)),
        duplicateFixtureKeys: duplicateCount(
          dataset.rows.map((row) => [row.seasonLabel, row.matchDateText, row.homeTeam, row.awayTeam].join("|"))
        ),
        pairs: pairProfile,
        matches: matchCounts,
        coverage: dataset.rows.length > 0 ? (matchCounts.exact + matchCounts.alias) / dataset.rows.length : 0,
        dominantSourceMinusDatabaseOffset: summarizeOffset(offsets),
        samples: pickSamples(matchedAudits, 3).map((audit) => buildSample(audit, dataset.rows, desiredSnapshots))
      });
    }

    if (ambiguousRows > 0) {
      await writeReports(args, buildReport({
        startedAt,
        args,
        fileReports,
        databaseMatchCandidates: matchCandidates.length,
        desiredSnapshots,
        beforeCounts: null,
        afterCounts: null,
        mutation: null,
        status: "blocked_ambiguous_matches"
      }), audits);
      throw new Error(`${ambiguousRows} source rows have equally ranked database matches; no data was written.`);
    }

    assertUniqueDesiredSnapshots(desiredSnapshots);
    const beforeCounts = await tableCounts(prisma);
    let mutation: Record<string, number> | null = null;

    if (args.apply) {
      mutation = await applySnapshots(prisma, desiredSnapshots);
    }

    const afterCounts = await tableCounts(prisma);
    assertProtectedCountsUnchanged(beforeCounts, afterCounts);
    const report = buildReport({
      startedAt,
      args,
      fileReports,
      databaseMatchCandidates: matchCandidates.length,
      desiredSnapshots,
      beforeCounts,
      afterCounts,
      mutation,
      status: args.apply ? "applied" : "dry_run"
    });
    await writeReports(args, report, audits);

    console.log(JSON.stringify(report.summary, null, 2));
    console.log(`Report: ${args.reportPath}`);
    console.log(`Audit: ${args.auditPath}`);
  } finally {
    await prisma.$disconnect();
  }
}

function parseArgs(values: string[]): ParsedArgs {
  const directory = resolve(readFlag(values, "--dir") ?? "data/btts");
  const reportPath = resolve(readFlag(values, "--report") ?? "data/reports/ls-odds-import-report.json");
  const auditPath = resolve(
    readFlag(values, "--audit") ?? "data/reports/ls-odds-import-audit.json"
  );
  return {
    apply: values.includes("--apply"),
    directory,
    reportPath,
    auditPath,
    databaseUrl: readFlag(values, "--database-url")
  };
}

function readFlag(values: string[], name: string) {
  const index = values.indexOf(name);
  if (index < 0) return null;
  const value = values[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Expected a value after ${name}`);
  }
  return value;
}

async function collectCsvFiles(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".csv"))
    .map((entry) => ({ fileName: basename(entry.name), fullPath: resolve(directory, entry.name) }))
    .sort((left, right) => left.fileName.localeCompare(right.fileName));
}

function validateDatasetSet(datasets: Array<{ fileName: string; rows: LsOddsRow[] }>) {
  const seenSources = new Map<string, string>();
  for (const dataset of datasets) {
    if (dataset.rows.length === 0) {
      throw new Error(`${dataset.fileName}: empty dataset`);
    }
    const source = dataset.rows[0]!.competition.source;
    const existing = seenSources.get(source);
    if (existing) {
      throw new Error(`Multiple files map to ${source}: ${existing}, ${dataset.fileName}`);
    }
    seenSources.set(source, dataset.fileName);
  }
  const missing = LS_COMPETITIONS.filter((competition) => !seenSources.has(competition.source));
  if (missing.length > 0) {
    throw new Error(`Missing required competition files: ${missing.map((item) => item.source).join(", ")}`);
  }
}

function profilePairs(rows: LsOddsRow[]) {
  return Object.fromEntries(
    PAIRS.map((pair) => {
      let complete = 0;
      let missing = 0;
      let invalid = 0;
      for (const row of rows) {
        const values = pair.columns.map((column) => row.values[column]?.trim() ?? "");
        if (values.some((value) => value.length === 0)) {
          missing += 1;
        } else if (values.some((value) => !Number.isFinite(Number(value)) || Number(value) <= 1)) {
          invalid += 1;
        } else {
          complete += 1;
        }
      }
      return [pair.label, { complete, missing, invalid }];
    })
  );
}

function duplicateCount(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.values()].filter((count) => count > 1).length;
}

function pickSamples<T>(values: T[], count: number) {
  if (values.length <= count) return values;
  return [...new Set([0, Math.floor((values.length - 1) / 2), values.length - 1])]
    .slice(0, count)
    .map((index) => values[index]!);
}

function buildSample(audit: Record<string, unknown>, rows: LsOddsRow[], snapshots: LsOddsSnapshot[]) {
  const row = rows.find((candidate) => candidate.sourceRowId === audit.sourceRowId);
  const matchId = String(audit.matchId);
  return {
    sourceRowId: audit.sourceRowId,
    sourceFixture: row
      ? { date: row.matchDateText, homeTeam: row.homeTeam, awayTeam: row.awayTeam }
      : null,
    matchId,
    databaseFixture: {
      date: audit.databaseDate,
      homeTeam: audit.databaseHomeTeam,
      awayTeam: audit.databaseAwayTeam
    },
    values: snapshots
      .filter((snapshot) => snapshot.matchId === matchId)
      .map((snapshot) => ({
        market: snapshot.market,
        lineValue: snapshot.lineValue,
        selection: snapshot.selection,
        oddsValue: snapshot.oddsValue,
        fairProbability: snapshot.fairProbability,
        sourceColumn: snapshot.metadata.sourceColumn
      }))
  };
}

function assertUniqueDesiredSnapshots(snapshots: LsOddsSnapshot[]) {
  const seen = new Set<string>();
  for (const snapshot of snapshots) {
    const key = lsSnapshotIdentity(snapshot);
    if (seen.has(key)) {
      throw new Error(`Duplicate desired snapshot identity: ${key}`);
    }
    seen.add(key);
  }
}

async function tableCounts(prisma: Awaited<ReturnType<typeof importPrismaClient>>) {
  const [match, matchStat, teamForm, matchSource, historicalArchiveRows, oddsSnapshot] = await Promise.all([
    prisma.match.count(),
    prisma.matchStat.count(),
    prisma.teamForm.count(),
    prisma.matchSource.count(),
    prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*)::bigint AS count FROM "HistoricalLeagueArchive"`,
    prisma.oddsSnapshot.count()
  ]);
  const historicalArchive = Number(historicalArchiveRows[0]?.count ?? 0n);
  return { match, matchStat, teamForm, matchSource, historicalArchive, oddsSnapshot };
}

async function importPrismaClient() {
  const { prisma } = await import("../src/client.js");
  return prisma;
}

function assertProtectedCountsUnchanged(before: Record<string, number>, after: Record<string, number>) {
  for (const table of ["match", "matchStat", "teamForm", "matchSource", "historicalArchive"] as const) {
    if (before[table] !== after[table]) {
      throw new Error(`Protected table count changed for ${table}: ${before[table]} -> ${after[table]}`);
    }
  }
}

async function applySnapshots(prisma: Awaited<ReturnType<typeof importPrismaClient>>, desired: LsOddsSnapshot[]) {
  const sources = LS_COMPETITIONS.map((competition) => competition.source);
  const existing = (await prisma.oddsSnapshot.findMany({
    where: { source: { in: sources } },
    select: {
      id: true,
      matchId: true,
      source: true,
      bookmaker: true,
      market: true,
      selection: true,
      phase: true,
      lineValue: true,
      oddsValue: true,
      impliedProbability: true,
      fairProbability: true,
      capturedAt: true,
      metadata: true
    }
  })) as DatabaseSnapshot[];

  const desiredByKey = new Map(desired.map((snapshot) => [lsSnapshotIdentity(snapshot), snapshot]));
  const existingByKey = new Map<string, DatabaseSnapshot[]>();
  for (const snapshot of existing) {
    const key = lsSnapshotIdentity({ ...snapshot, phase: snapshot.phase ?? "" });
    const group = existingByKey.get(key) ?? [];
    group.push(snapshot);
    existingByKey.set(key, group);
  }

  const deleteIds: string[] = [];
  const inserts: LsOddsSnapshot[] = [];
  let unchanged = 0;
  let corrected = 0;
  for (const [key, snapshot] of desiredByKey) {
    const current = existingByKey.get(key) ?? [];
    if (current.length === 1 && snapshotsEquivalent(current[0]!, snapshot)) {
      unchanged += 1;
      existingByKey.delete(key);
      continue;
    }
    if (current.length > 0) {
      corrected += 1;
      deleteIds.push(...current.map((item) => item.id));
    }
    inserts.push(snapshot);
    existingByKey.delete(key);
  }
  for (const stale of existingByKey.values()) {
    deleteIds.push(...stale.map((item) => item.id));
  }

  await prisma.$transaction(
    async (transaction) => {
      for (const ids of chunks(deleteIds, 5_000)) {
        await transaction.oddsSnapshot.deleteMany({ where: { id: { in: ids } } });
      }
      for (const batch of chunks(inserts, 2_500)) {
        await transaction.oddsSnapshot.createMany({
          data: batch.map((snapshot) => ({
            matchId: snapshot.matchId,
            source: snapshot.source,
            bookmaker: snapshot.bookmaker,
            market: snapshot.market,
            selection: snapshot.selection,
            phase: snapshot.phase,
            lineValue: snapshot.lineValue,
            oddsValue: snapshot.oddsValue,
            impliedProbability: snapshot.impliedProbability,
            fairProbability: snapshot.fairProbability,
            capturedAt: snapshot.capturedAt,
            metadata: snapshot.metadata as Prisma.InputJsonValue
          }))
        });
      }
    },
    { timeout: 300_000 }
  );

  return {
    desired: desired.length,
    existing: existing.length,
    inserted: inserts.length,
    deleted: deleteIds.length,
    corrected,
    unchanged,
    staleDeleted: [...existingByKey.values()].reduce((sum, group) => sum + group.length, 0)
  };
}

function snapshotsEquivalent(existing: DatabaseSnapshot, desired: LsOddsSnapshot) {
  return (
    existing.bookmaker === desired.bookmaker &&
    existing.market === desired.market &&
    existing.selection === desired.selection &&
    existing.phase === desired.phase &&
    existing.lineValue === desired.lineValue &&
    nearlyEqual(existing.oddsValue, desired.oddsValue) &&
    nearlyEqual(existing.impliedProbability, desired.impliedProbability) &&
    nearlyEqual(existing.fairProbability, desired.fairProbability) &&
    existing.capturedAt.getTime() === desired.capturedAt.getTime() &&
    stableJson(existing.metadata) === stableJson(desired.metadata)
  );
}

function nearlyEqual(left: number | null, right: number) {
  return left !== null && Math.abs(left - right) <= 1e-12;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function chunks<T>(values: T[], size: number) {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function buildReport(input: {
  startedAt: Date;
  args: ParsedArgs;
  fileReports: Array<Record<string, unknown>>;
  databaseMatchCandidates: number;
  desiredSnapshots: LsOddsSnapshot[];
  beforeCounts: Record<string, number> | null;
  afterCounts: Record<string, number> | null;
  mutation: Record<string, number> | null;
  status: string;
}) {
  const groupedSnapshots = Object.values(
    input.desiredSnapshots.reduce<Record<string, { competition: string; market: string; lineValue: number | null; selection: string; count: number }>>(
      (groups, snapshot) => {
        const key = [snapshot.source, snapshot.market, snapshot.lineValue ?? "", snapshot.selection].join("|");
        groups[key] ??= {
          competition: snapshot.source,
          market: snapshot.market,
          lineValue: snapshot.lineValue,
          selection: snapshot.selection,
          count: 0
        };
        groups[key]!.count += 1;
        return groups;
      },
      {}
    )
  ).sort((left, right) =>
    left.competition.localeCompare(right.competition) ||
    left.market.localeCompare(right.market) ||
    (left.lineValue ?? -1) - (right.lineValue ?? -1) ||
    left.selection.localeCompare(right.selection)
  );

  const matchedRows = input.fileReports.reduce(
    (sum, report) => sum + Number((report.matches as Record<string, number>).exact) + Number((report.matches as Record<string, number>).alias),
    0
  );
  const unmatchedRows = input.fileReports.reduce(
    (sum, report) => sum + Number((report.matches as Record<string, number>).unmatched),
    0
  );
  const ambiguousRows = input.fileReports.reduce(
    (sum, report) => sum + Number((report.matches as Record<string, number>).ambiguous),
    0
  );
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: input.args.apply ? "apply" : "dry-run",
    status: input.status,
    sourceDirectory: input.args.directory,
    phase: "historical_unknown",
    bookmaker: null,
    summary: {
      files: input.fileReports.length,
      sourceRows: input.fileReports.reduce((sum, report) => sum + Number(report.rows), 0),
      matchedRows,
      unmatchedRows,
      ambiguousRows,
      desiredSnapshots: input.desiredSnapshots.length,
      databaseMatchCandidates: input.databaseMatchCandidates,
      mutation: input.mutation,
      durationSeconds: (Date.now() - input.startedAt.getTime()) / 1000
    },
    protectedTableCounts: { before: input.beforeCounts, after: input.afterCounts },
    files: input.fileReports,
    snapshotsByCompetitionMarketLineSelection: groupedSnapshots,
    caveats: [
      "The source files do not identify a bookmaker or odds capture phase.",
      "capturedAt uses the matched fixture kickoff as a deterministic storage placeholder and is marked synthetic in metadata.",
      "Unmatched rows are not imported; ambiguous rows block all writes."
    ]
  };
}

async function writeReports(args: ParsedArgs, report: unknown, audits: unknown[]) {
  await mkdir(dirname(args.reportPath), { recursive: true });
  await mkdir(dirname(args.auditPath), { recursive: true });
  await writeFile(args.reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(args.auditPath, `${JSON.stringify({ schemaVersion: 1, rows: audits }, null, 2)}\n`, "utf8");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});

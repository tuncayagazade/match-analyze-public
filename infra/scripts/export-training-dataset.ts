import { mkdir, readFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { dirname, resolve } from "node:path";

import { parseDotEnv } from "../../packages/db/src/backtest-refresh.js";

type Args = {
  envPath: string;
  databaseUrl: string | null;
  outPath: string;
};

type DbModule = typeof import("@match-analyze/db");

class OperationalError extends Error {}

const rootDir = resolve(process.cwd());
const defaultOutPath = "apps/ml-service/ml_app/artifacts/training/dataset.csv";

// Odds pivot configuration. Source keys mirror packages/db/src/historical-import.ts
// bookmaker slugs. "cons" is a consensus average across real books, excluding the
// aggregate pseudo-books so they are not double counted.
const AGGREGATE_SOURCES = ["market-avg", "market-max", "betbrain-avg", "betbrain-max"];

const ONE_X_TWO_SOURCES: Array<[string, string]> = [
  ["b365", "bet365"],
  ["pinn", "pinnacle"],
  ["mavg", "market-avg"],
  ["mmax", "market-max"],
  ["bbav", "betbrain-avg"],
  ["bbmx", "betbrain-max"],
  ["bfe", "betfair-exchange"]
];

const TOTALS_SOURCES = ONE_X_TWO_SOURCES;

const BTTS_SOURCES: Array<[string, string]> = [
  ["b365", "bet365"],
  ["pinn", "pinnacle"],
  ["mavg", "market-avg"],
  ["mmax", "market-max"],
  ["bfe", "betfair-exchange"]
];

const AH_SOURCES: Array<[string, string]> = [
  ["b365", "bet365"],
  ["pinn", "pinnacle"],
  ["mavg", "market-avg"],
  ["mmax", "market-max"],
  ["bbav", "betbrain-avg"],
  ["bbmx", "betbrain-max"]
];

const PHASES: Array<[string, string]> = [
  ["opening", "opening"],
  ["movement", "movement"],
  ["pre", "preclose"],
  ["close", "closing"]
];

const PINNACLE_STALE_CUTOFF = "2025-07-23T00:00:00Z";

type PivotColumn = { name: string; expression: string };

function sqlQuote(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

function numericMetadata(keys: string[]) {
  const candidates = keys.map(
    (key) =>
      `CASE WHEN metadata ->> ${sqlQuote(key)} ~ '^[0-9]+([.][0-9]+)?$' THEN (metadata ->> ${sqlQuote(key)})::double precision END`
  );
  return `COALESCE(${candidates.join(", ")})`;
}

function sourceQualityExpression() {
  return `CASE
    WHEN source LIKE 'football-data-co-uk:%'
      AND bookmaker = 'pinnacle'
      AND "capturedAt" >= TIMESTAMPTZ ${sqlQuote(PINNACLE_STALE_CUTOFF)}
      THEN 'excluded_stale_pinnacle'
    WHEN source LIKE 'football-data-co-uk:%' AND phase = 'preclose'
      THEN 'reconstructed_weekly_preclose'
    WHEN source LIKE 'football-data-co-uk:%'
      THEN 'historical_published'
    WHEN source LIKE 'the-odds-api:%'
      THEN 'timestamped_capture'
    ELSE 'unknown'
  END`;
}

function buildOddsPivotColumns(): PivotColumn[] {
  const columns: PivotColumn[] = [];
  // OddsSnapshot.source is "{provider}:{bookmaker}"; the raw slug lives in
  // the bookmaker column (see buildOddsSource in packages/db/src/historical-import.ts).
  const consensusExclusion = `COALESCE("bookmaker", '') NOT IN ('', ${AGGREGATE_SOURCES.map(sqlQuote).join(", ")})
    AND NOT (
      source LIKE 'football-data-co-uk:%'
      AND bookmaker = 'pinnacle'
      AND "capturedAt" >= TIMESTAMPTZ ${sqlQuote(PINNACLE_STALE_CUTOFF)}
    )`;

  const pushMetadataColumns = (
    marketPredicate: string,
    sources: Array<[string, string]>,
    prefix: string,
    phaseKey: string,
    phaseValue: string,
    includeConsensus: boolean
  ) => {
    const base = `${marketPredicate} AND phase = ${sqlQuote(phaseValue)}`;
    const commission = numericMetadata(["commission", "exchangeCommission"]);
    const liquidity = numericMetadata(["liquidity", "betLimit"]);
    if (includeConsensus) {
      columns.push(
        {
          name: `${phaseKey}_${prefix}_observed_at_cons`,
          expression: `MAX(CASE WHEN ${base} AND ${consensusExclusion} THEN "capturedAt" END)`
        },
        {
          name: `${phaseKey}_${prefix}_provider_cons`,
          expression: `CASE WHEN COUNT(*) FILTER (WHERE ${base} AND ${consensusExclusion}) > 0 THEN 'derived:real-book-consensus' END`
        },
        {
          name: `${phaseKey}_${prefix}_source_quality_cons`,
          expression: `CASE WHEN COUNT(*) FILTER (WHERE ${base} AND ${consensusExclusion}) > 0 THEN 'derived_real_book_consensus' END`
        },
        {
          name: `${phaseKey}_${prefix}_is_executable_cons`,
          expression: `CASE WHEN COUNT(*) FILTER (WHERE ${base} AND ${consensusExclusion}) > 0 THEN FALSE END`
        }
      );
    }
    for (const [sourceKey, sourceValue] of sources) {
      const sourceBase = `${base} AND bookmaker = ${sqlQuote(sourceValue)}`;
      columns.push(
        {
          name: `${phaseKey}_${prefix}_observed_at_${sourceKey}`,
          expression: `MAX(CASE WHEN ${sourceBase} THEN "capturedAt" END)`
        },
        {
          name: `${phaseKey}_${prefix}_provider_${sourceKey}`,
          expression: `MAX(CASE WHEN ${sourceBase} THEN source END)`
        },
        {
          name: `${phaseKey}_${prefix}_source_quality_${sourceKey}`,
          expression: `MAX(CASE WHEN ${sourceBase} THEN ${sourceQualityExpression()} END)`
        },
        {
          name: `${phaseKey}_${prefix}_commission_${sourceKey}`,
          expression: `MAX(CASE WHEN ${sourceBase} THEN ${commission} END)`
        },
        {
          name: `${phaseKey}_${prefix}_liquidity_${sourceKey}`,
          expression: `MAX(CASE WHEN ${sourceBase} THEN ${liquidity} END)`
        },
        {
          name: `${phaseKey}_${prefix}_is_executable_${sourceKey}`,
          expression: `BOOL_OR(CASE WHEN ${sourceBase} THEN metadata ->> 'isExecutable' = 'true' ELSE FALSE END)`
        }
      );
    }
  };

  const pushValueColumns = (
    marketPredicate: string,
    selections: Array<[string, string]>,
    sources: Array<[string, string]>,
    prefix: string,
    phaseKey: string,
    phaseValue: string,
    includeConsensus: boolean
  ) => {
    for (const [selectionKey, valueColumn] of selections) {
      const base = `${marketPredicate} AND phase = ${sqlQuote(phaseValue)}`;
      if (includeConsensus) {
        columns.push({
          name: `${phaseKey}_${prefix}_${selectionKey}_cons`,
          expression: `AVG(CASE WHEN ${base} AND ${consensusExclusion} THEN ${valueColumn} END)`
        });
      }
      for (const [sourceKey, sourceValue] of sources) {
        columns.push({
          name: `${phaseKey}_${prefix}_${selectionKey}_${sourceKey}`,
          expression: `MAX(CASE WHEN ${base} AND "bookmaker" = ${sqlQuote(sourceValue)} THEN ${valueColumn} END)`
        });
      }
    }
    pushMetadataColumns(
      marketPredicate,
      sources,
      prefix,
      phaseKey,
      phaseValue,
      includeConsensus
    );
  };

  for (const [phaseKey, phaseValue] of PHASES) {
    pushValueColumns(
      `market = '1x2'`,
      [
        ["home", "home_odds"],
        ["draw", "draw_odds"],
        ["away", "away_odds"]
      ],
      ONE_X_TWO_SOURCES,
      "1x2",
      phaseKey,
      phaseValue,
      true
    );
    pushValueColumns(
      `market IN ('ou_2_5', 'totals') AND COALESCE("lineValue", 2.5) = 2.5`,
      [
        ["over", "over_odds"],
        ["under", "under_odds"]
      ],
      TOTALS_SOURCES,
      "ou25",
      phaseKey,
      phaseValue,
      true
    );
    pushValueColumns(
      `market = 'btts'`,
      [
        ["yes", "yes_odds"],
        ["no", "no_odds"]
      ],
      BTTS_SOURCES,
      "btts",
      phaseKey,
      phaseValue,
      true
    );
    for (const [sourceKey, sourceValue] of AH_SOURCES) {
      const base = `market = 'asian_handicap' AND phase = ${sqlQuote(phaseValue)} AND "bookmaker" = ${sqlQuote(sourceValue)}`;
      columns.push({
        name: `${phaseKey}_ah_line_${sourceKey}`,
        expression: `MAX(CASE WHEN ${base} THEN "lineValue" END)`
      });
      columns.push({
        name: `${phaseKey}_ah_home_${sourceKey}`,
        expression: `MAX(CASE WHEN ${base} THEN home_odds END)`
      });
      columns.push({
        name: `${phaseKey}_ah_away_${sourceKey}`,
        expression: `MAX(CASE WHEN ${base} THEN away_odds END)`
      });
    }
    pushMetadataColumns(
      `market = 'asian_handicap'`,
      AH_SOURCES,
      "ah",
      phaseKey,
      phaseValue,
      false
    );
  }

  return columns;
}

const BASE_COLUMNS = [
  "match_id",
  "date",
  "kickoff_at",
  "season",
  "league",
  "home_team",
  "away_team",
  "home_team_id",
  "away_team_id",
  "referee",
  "home_goals",
  "away_goals",
  "ht_home_goals",
  "ht_away_goals",
  "home_shots",
  "away_shots",
  "home_sot",
  "away_sot",
  "home_corners",
  "away_corners",
  "home_fouls",
  "away_fouls",
  "home_yellows",
  "away_yellows",
  "home_reds",
  "away_reds",
  "home_cards",
  "away_cards",
  "form_sample_size",
  "home_strength",
  "away_strength",
  "home_xg_for",
  "home_xg_against",
  "away_xg_for",
  "away_xg_against",
  "home_xg_source",
  "away_xg_source",
  "home_form_provider",
  "away_form_provider",
  "home_form_data_state",
  "away_form_data_state",
  "home_form_recorded_at",
  "away_form_recorded_at",
  "home_form_available_at",
  "away_form_available_at",
  "form_availability_quality",
  "home_gs_avg",
  "home_gc_avg",
  "away_gs_avg",
  "away_gc_avg"
] as const;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await loadEnvFile(resolve(rootDir, args.envPath));
  if (args.databaseUrl) {
    process.env.DATABASE_URL = args.databaseUrl;
  }
  if (!process.env.DATABASE_URL) {
    throw new OperationalError(
      "DATABASE_URL is not set. Run from the repo root with a populated .env or pass --database-url."
    );
  }

  const db = (await import("@match-analyze/db")) as DbModule;
  try {
    const baseRows = await loadBaseRows(db.prisma);
    console.log(`Loaded ${baseRows.length} historical match rows.`);
    const outPath = resolve(rootDir, args.outPath);
    await writeCsv(outPath, baseRows, db.prisma);
    console.log(`Training dataset written to ${outPath}`);
  } finally {
    await db.prisma.$disconnect();
  }
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    envPath: ".env",
    databaseUrl: null,
    outPath: defaultOutPath
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--env") {
      args.envPath = requiredValue(argv, ++index, "--env");
      continue;
    }
    if (token === "--database-url") {
      args.databaseUrl = requiredValue(argv, ++index, "--database-url");
      continue;
    }
    if (token === "--out") {
      args.outPath = requiredValue(argv, ++index, "--out");
      continue;
    }
    throw new OperationalError(`Unknown argument: ${token}`);
  }
  return args;
}

function requiredValue(argv: string[], index: number, flag: string) {
  const value = argv[index];
  if (!value) {
    throw new OperationalError(`Expected a value after ${flag}.`);
  }
  return value;
}

async function loadEnvFile(path: string) {
  try {
    const content = await readFile(path, "utf8");
    const values = parseDotEnv(content);
    for (const [key, value] of Object.entries(values)) {
      if (process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

type BaseRow = Record<string, unknown>;

async function loadBaseRows(prisma: DbModule["prisma"]): Promise<BaseRow[]> {
  return prisma.$queryRaw<BaseRow[]>`
    WITH team_events AS (
      SELECT
        id AS match_id,
        date,
        'home'::text AS side,
        COALESCE("homeTeamId", league || ':' || "homeTeam") AS team_key
      FROM "Match"
      UNION ALL
      SELECT
        id AS match_id,
        date,
        'away'::text AS side,
        COALESCE("awayTeamId", league || ':' || "awayTeam") AS team_key
      FROM "Match"
    ),
    team_timeline AS (
      SELECT
        match_id,
        side,
        LAG(date) OVER (PARTITION BY team_key ORDER BY date ASC, match_id ASC) AS previous_match_at
      FROM team_events
    ),
    candidate_forms AS (
      SELECT
        "matchId",
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "strengthRating" END) AS home_strength,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "strengthRating" END) AS away_strength,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "avgGoalsScored" END) AS home_gs_avg,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "avgGoalsScored" END) AS away_gs_avg,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "avgGoalsConceded" END) AS home_gc_avg,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "avgGoalsConceded" END) AS away_gc_avg,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgFor" END) AS home_xg_for,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgAgainst" END) AS home_xg_against,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgFor" END) AS away_xg_for,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgAgainst" END) AS away_xg_against,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgSource" END) AS home_xg_source,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgSource" END) AS away_xg_source,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN provider END) AS home_form_provider,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN provider END) AS away_form_provider,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "dataState"::text END) AS home_form_data_state,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "dataState"::text END) AS away_form_data_state,
        MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "syncedAt" END) AS home_form_recorded_at,
        MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "syncedAt" END) AS away_form_recorded_at,
        LEAST(
          COALESCE(MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgSampleSize" END), 0),
          COALESCE(MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgSampleSize" END), 0)
        ) AS form_sample_size
      FROM "TeamForm"
      GROUP BY "matchId"
    )
    SELECT
      m.id AS match_id,
      m.date AS date,
      m.date AS kickoff_at,
      m.season AS season,
      m.league AS league,
      m."homeTeam" AS home_team,
      m."awayTeam" AS away_team,
      m."homeTeamId" AS home_team_id,
      m."awayTeamId" AS away_team_id,
      m.referee AS referee,
      ms."homeGoals" AS home_goals,
      ms."awayGoals" AS away_goals,
      ms."halfTimeHomeGoals" AS ht_home_goals,
      ms."halfTimeAwayGoals" AS ht_away_goals,
      ms."homeShots" AS home_shots,
      ms."awayShots" AS away_shots,
      ms."homeShotsOnTarget" AS home_sot,
      ms."awayShotsOnTarget" AS away_sot,
      ms."homeCorners" AS home_corners,
      ms."awayCorners" AS away_corners,
      ms."homeFouls" AS home_fouls,
      ms."awayFouls" AS away_fouls,
      ms."homeYellowCards" AS home_yellows,
      ms."awayYellowCards" AS away_yellows,
      ms."homeRedCards" AS home_reds,
      ms."awayRedCards" AS away_reds,
      ms."homeCards" AS home_cards,
      ms."awayCards" AS away_cards,
      candidate_forms.form_sample_size AS form_sample_size,
      candidate_forms.home_strength AS home_strength,
      candidate_forms.away_strength AS away_strength,
      candidate_forms.home_xg_for AS home_xg_for,
      candidate_forms.home_xg_against AS home_xg_against,
      candidate_forms.away_xg_for AS away_xg_for,
      candidate_forms.away_xg_against AS away_xg_against,
      candidate_forms.home_xg_source AS home_xg_source,
      candidate_forms.away_xg_source AS away_xg_source,
      candidate_forms.home_form_provider AS home_form_provider,
      candidate_forms.away_form_provider AS away_form_provider,
      candidate_forms.home_form_data_state AS home_form_data_state,
      candidate_forms.away_form_data_state AS away_form_data_state,
      candidate_forms.home_form_recorded_at AS home_form_recorded_at,
      candidate_forms.away_form_recorded_at AS away_form_recorded_at,
      home_timeline.previous_match_at AS home_form_available_at,
      away_timeline.previous_match_at AS away_form_available_at,
      'derived_last_prior_match'::text AS form_availability_quality,
      candidate_forms.home_gs_avg AS home_gs_avg,
      candidate_forms.home_gc_avg AS home_gc_avg,
      candidate_forms.away_gs_avg AS away_gs_avg,
      candidate_forms.away_gc_avg AS away_gc_avg
    FROM "Match" m
    LEFT JOIN "MatchStat" ms ON ms."matchId" = m.id
    LEFT JOIN candidate_forms ON candidate_forms."matchId" = m.id
    LEFT JOIN team_timeline home_timeline
      ON home_timeline.match_id = m.id AND home_timeline.side = 'home'
    LEFT JOIN team_timeline away_timeline
      ON away_timeline.match_id = m.id AND away_timeline.side = 'away'
    WHERE m."isHistorical" = true
    ORDER BY m.date ASC, m.id ASC
  `;
}

type OddsPivotValue = string | number | boolean | Date | null;

async function loadOddsPivot(
  prisma: DbModule["prisma"],
  matchIds: string[]
): Promise<Map<string, Record<string, OddsPivotValue>>> {
  const columns = buildOddsPivotColumns();
  const pivot = new Map<string, Record<string, OddsPivotValue>>();
  // The market-specific provenance contract is intentionally wide. Smaller
  // odds batches keep Prisma's native string conversion and Node heap bounded.
  const batchSize = 500;
  for (let offset = 0; offset < matchIds.length; offset += batchSize) {
    const batch = matchIds.slice(offset, offset + batchSize);
    const matchFilter = batch.map(sqlQuote).join(", ");
    const sql = `
    WITH capture_groups AS (
      SELECT
        o."matchId",
        o.source,
        o.bookmaker,
        o.market,
        o.phase,
        o."lineValue",
        o."capturedAt",
        MAX(CASE WHEN o.selection = 'home' THEN o."oddsValue" END) AS home_odds,
        MAX(CASE WHEN o.selection = 'draw' THEN o."oddsValue" END) AS draw_odds,
        MAX(CASE WHEN o.selection = 'away' THEN o."oddsValue" END) AS away_odds,
        MAX(CASE WHEN o.selection = 'over' THEN o."oddsValue" END) AS over_odds,
        MAX(CASE WHEN o.selection = 'under' THEN o."oddsValue" END) AS under_odds,
        MAX(CASE WHEN o.selection IN ('yes', 'btts_yes') THEN o."oddsValue" END) AS yes_odds,
        MAX(CASE WHEN o.selection IN ('no', 'btts_no') THEN o."oddsValue" END) AS no_odds,
        (ARRAY_AGG(o.metadata) FILTER (WHERE o.metadata IS NOT NULL))[1] AS metadata
      FROM "OddsSnapshot" o
      INNER JOIN "Match" m ON m.id = o."matchId"
      WHERE o.market IN ('1x2', 'ou_2_5', 'totals', 'btts', 'asian_handicap')
        AND o.phase IN ('opening', 'movement', 'preclose', 'closing')
        AND o."oddsValue" > 1
        AND o."capturedAt" < m.date
        AND o."matchId" IN (${matchFilter})
      GROUP BY
        o."matchId",
        o.source,
        o.bookmaker,
        o.market,
        o.phase,
        o."lineValue",
        o."capturedAt"
    ),
    complete_captures AS (
      SELECT *
      FROM capture_groups
      WHERE
        (market = '1x2' AND home_odds IS NOT NULL AND draw_odds IS NOT NULL AND away_odds IS NOT NULL)
        OR (market IN ('ou_2_5', 'totals') AND over_odds IS NOT NULL AND under_odds IS NOT NULL)
        OR (market = 'btts' AND yes_odds IS NOT NULL AND no_odds IS NOT NULL)
        OR (market = 'asian_handicap' AND home_odds IS NOT NULL AND away_odds IS NOT NULL)
    ),
    ranked_captures AS (
      SELECT
        *,
        ROW_NUMBER() OVER (
          PARTITION BY "matchId", phase, market, bookmaker, COALESCE("lineValue", -9999)
          ORDER BY "capturedAt" DESC, source ASC
        ) AS capture_rank
      FROM complete_captures
    ),
    latest_odds AS (
      SELECT * FROM ranked_captures WHERE capture_rank = 1
    )
    SELECT
      "matchId",
      ${columns.map((column) => `${column.expression} AS "${column.name}"`).join(",\n      ")}
    FROM latest_odds
    GROUP BY "matchId"
  `;
    const rows = await prisma.$queryRawUnsafe<Array<Record<string, unknown>>>(sql);
    for (const row of rows) {
      const matchId = String(row.matchId);
      const values: Record<string, OddsPivotValue> = {};
      for (const column of columns) {
        const value = row[column.name];
        if (typeof value === "number") {
          values[column.name] = Number.isFinite(value) ? value : null;
        } else if (
          typeof value === "string" ||
          typeof value === "boolean" ||
          value instanceof Date
        ) {
          values[column.name] = value;
        } else {
          values[column.name] = null;
        }
      }
      pivot.set(matchId, values);
    }
  }
  return pivot;
}

function csvEscape(value: string) {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  return csvEscape(String(value));
}

async function writeCsv(
  outPath: string,
  baseRows: BaseRow[],
  prisma: DbModule["prisma"]
) {
  await mkdir(dirname(outPath), { recursive: true });
  const oddsColumns = buildOddsPivotColumns().map((column) => column.name);
  const header = [...BASE_COLUMNS, ...oddsColumns];
  const stream = createWriteStream(outPath, { encoding: "utf8" });
  const write = (chunk: string) =>
    new Promise<void>((resolvePromise, rejectPromise) => {
      stream.write(chunk, (error) => (error ? rejectPromise(error) : resolvePromise()));
    });

  await write(`${header.join(",")}\n`);
  let buffer: string[] = [];
  let written = 0;
  const batchSize = 2000;
  for (let offset = 0; offset < baseRows.length; offset += batchSize) {
    const batch = baseRows.slice(offset, offset + batchSize);
    const oddsPivot = await loadOddsPivot(
      prisma,
      batch.map((row) => String(row.match_id))
    );
    for (const row of batch) {
      const matchId = String(row.match_id);
      const odds = oddsPivot.get(matchId);
      const cells: string[] = [];
      for (const column of BASE_COLUMNS) {
        cells.push(formatCell(row[column]));
      }
      for (const column of oddsColumns) {
        const value = odds ? odds[column] : null;
        cells.push(formatCell(value));
      }
      buffer.push(cells.join(","));
    }
    if (buffer.length > 0) {
      await write(`${buffer.join("\n")}\n`);
      written += buffer.length;
      buffer = [];
    }
    if (written === baseRows.length || written % 10000 === 0) {
      console.log(`  Export progress: ${written}/${baseRows.length} matches.`);
    }
  }
  await new Promise<void>((resolvePromise, rejectPromise) => {
    stream.end((error?: Error | null) => (error ? rejectPromise(error) : resolvePromise()));
  });
  console.log(`Wrote ${written} rows and ${header.length} columns.`);
}

main().catch((error) => {
  if (error instanceof OperationalError) {
    console.error(error.message);
    process.exit(1);
  }
  console.error(error);
  process.exit(1);
});

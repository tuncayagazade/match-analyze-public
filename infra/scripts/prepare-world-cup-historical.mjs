import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";

const WORLD_CUP_YEARS = new Set([2002, 2006, 2010, 2014, 2018, 2022]);
const SOURCE_PROVIDER = "oddsportal-oddsharvester";
const FOOTBALL_DATA_PROVIDER = "football-data-co-uk";
const FOOTBALL_DATA_WORLD_CUP_URL = "https://www.football-data.co.uk/WorldCup2026.xlsx";
const FOOTBALL_DATA_MAIN_TOURNAMENT_YEARS = new Set([2014, 2018, 2022]);
const FOOTBALL_DATA_TEAM_NAMES = [
  "Argentina",
  "Algeria",
  "Australia",
  "Belgium",
  "Bosnia & Herzegovina",
  "Brazil",
  "Cameroon",
  "Canada",
  "Chile",
  "Colombia",
  "Costa Rica",
  "Croatia",
  "Denmark",
  "Ecuador",
  "Egypt",
  "England",
  "France",
  "Germany",
  "Ghana",
  "Greece",
  "Honduras",
  "Iceland",
  "Iran",
  "Italy",
  "Ivory Coast",
  "Japan",
  "Mexico",
  "Morocco",
  "Netherlands",
  "Nigeria",
  "Panama",
  "Peru",
  "Poland",
  "Portugal",
  "Qatar",
  "Russia",
  "Saudi Arabia",
  "Senegal",
  "Serbia",
  "South Korea",
  "Spain",
  "Sweden",
  "Switzerland",
  "Tunisia",
  "Uruguay",
  "USA",
  "Wales"
].sort((left, right) => right.length - left.length);
const OUTPUT_HEADER = [
  "Div",
  "Season",
  "Date",
  "Time",
  "Stage",
  "HomeTeam",
  "AwayTeam",
  "FTHG",
  "FTAG",
  "FTR",
  "HTHG",
  "HTAG",
  "HTR",
  "Venue",
  "City",
  "VenueCountry",
  "ResultBasis",
  "SourceMatchUrl",
  "SourceProvider",
  "AvgH",
  "AvgD",
  "AvgA",
  "AvgCH",
  "AvgCD",
  "AvgCA",
  "Avg>2.5",
  "Avg<2.5",
  "AvgC>2.5",
  "AvgC<2.5",
  "AvgBTTSY",
  "AvgBTTSN",
  "AvgCBTTSY",
  "AvgCBTTSN",
  "AHh",
  "AvgAHH",
  "AvgAHA",
  "AHCh",
  "AvgCAHH",
  "AvgCAHA"
];

const args = parseArgs(process.argv.slice(2));
const rawDir = resolve(process.cwd(), args["raw-dir"] ?? args.raw ?? join("data", "raw", "world-cup"));
const outDir = resolve(process.cwd(), args["out-dir"] ?? args.out ?? join("data", "historical", "World Cup"));
const allowUnverified = Boolean(args["allow-unverified-result-basis"]);

const rowsBySeason = new Map();
for (const filePath of await collectInputFiles(rawDir)) {
  const rawRows = await readInputFile(filePath);
  for (const rawRow of rawRows) {
    const row = normalizeWorldCupRow(rawRow, filePath);
    if (!row) {
      continue;
    }

    if (!allowUnverified && row.ResultBasis !== "full_time_90") {
      continue;
    }

    const rows = rowsBySeason.get(row.Season) ?? [];
    rows.push(row);
    rowsBySeason.set(row.Season, rows);
  }
}

await mkdir(outDir, { recursive: true });
let written = 0;
for (const [season, rows] of [...rowsBySeason.entries()].sort(([left], [right]) => left - right)) {
  const sortedRows = dedupeRows(rows).sort((left, right) => {
    const dateDiff = sortableDate(left.Date, left.Time).localeCompare(sortableDate(right.Date, right.Time));
    if (dateDiff !== 0) {
      return dateDiff;
    }
    return `${left.HomeTeam} ${left.AwayTeam}`.localeCompare(`${right.HomeTeam} ${right.AwayTeam}`);
  });
  const output = [
    OUTPUT_HEADER.join(","),
    ...sortedRows.map((row) => OUTPUT_HEADER.map((key) => csvCell(row[key] ?? "")).join(","))
  ].join("\n");
  await writeFile(join(outDir, `WC-${season}.csv`), `${output}\n`, "utf8");
  written += sortedRows.length;
}

console.log(`Prepared ${written} FIFA World Cup historical rows in ${outDir}.`);
console.log("Expected full verified coverage is 384 rows: 64 matches for each of 2002, 2006, 2010, 2014, 2018, and 2022.");

async function collectInputFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectInputFiles(fullPath)));
      continue;
    }
    if (entry.isFile() && [".json", ".csv", ".md", ".txt", ".xlsx"].includes(extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }
  return files;
}

async function readInputFile(filePath) {
  const content = await readFile(filePath, "utf8");
  if (filePath.toLowerCase().endsWith(".json")) {
    return collectMatchObjects(JSON.parse(content));
  }
  if (isFootballDataWorkbookMarkdown(content)) {
    return parseFootballDataWorkbookMarkdown(content);
  }
  if (filePath.toLowerCase().endsWith(".csv")) {
    return parseCsv(content);
  }
  return [];
}

function normalizeWorldCupRow(rawRow, filePath) {
  const homeTeam = firstText(rawRow, ["homeTeam", "home_team", "home", "team1", "HomeTeam"]);
  const awayTeam = firstText(rawRow, ["awayTeam", "away_team", "away", "team2", "AwayTeam"]);
  const dateText = firstText(rawRow, ["date", "matchDate", "kickoffDate", "Date"]);
  const score = parseScore(firstText(rawRow, ["score", "result", "finalScore", "Score"]));
  const homeGoals = firstInteger(rawRow, ["homeGoals", "home_score", "FTHG"]) ?? score?.home ?? null;
  const awayGoals = firstInteger(rawRow, ["awayGoals", "away_score", "FTAG"]) ?? score?.away ?? null;
  if (!homeTeam || !awayTeam || !dateText || homeGoals === null || awayGoals === null) {
    return null;
  }

  const parsedDate = parseDateParts(dateText);
  if (!parsedDate) {
    return null;
  }

  const season =
    firstInteger(rawRow, ["season", "tournamentYear", "year", "Season"]) ??
    seasonFromPath(filePath) ??
    parsedDate.year;
  if (!WORLD_CUP_YEARS.has(season)) {
    return null;
  }

  const resultBasis = normalizeResultBasis(firstText(rawRow, ["resultBasis", "settlementBasis", "ResultBasis"]));
  const odds = collectOdds(rawRow);
  const stage = firstText(rawRow, ["stage", "round", "Round", "Stage"]);
  const sourceMatchUrl = firstText(rawRow, ["url", "matchUrl", "sourceMatchUrl", "SourceMatchUrl"]);

  return {
    Div: "WC",
    Season: String(season),
    Date: `${String(parsedDate.day).padStart(2, "0")}/${String(parsedDate.month).padStart(2, "0")}/${parsedDate.year}`,
    Time: firstText(rawRow, ["time", "kickoffTime", "Time"]) ?? parsedDate.time ?? "",
    Stage: stage ?? "",
    HomeTeam: homeTeam,
    AwayTeam: awayTeam,
    FTHG: String(homeGoals),
    FTAG: String(awayGoals),
    FTR: homeGoals > awayGoals ? "H" : homeGoals < awayGoals ? "A" : "D",
    HTHG: valueOrEmpty(firstInteger(rawRow, ["halfTimeHomeGoals", "HTHG"])),
    HTAG: valueOrEmpty(firstInteger(rawRow, ["halfTimeAwayGoals", "HTAG"])),
    HTR: firstText(rawRow, ["halfTimeResult", "HTR"]) ?? "",
    Venue: firstText(rawRow, ["venue", "Venue"]) ?? "",
    City: firstText(rawRow, ["city", "venueCity", "City"]) ?? "",
    VenueCountry: firstText(rawRow, ["venueCountry", "hostCountry", "country", "VenueCountry"]) ?? "",
    ResultBasis: resultBasis,
    SourceMatchUrl: sourceMatchUrl ?? "",
    SourceProvider: firstText(rawRow, ["sourceProvider", "provider", "SourceProvider"]) ?? SOURCE_PROVIDER,
    AvgH: valueOrEmpty(odds.preHome),
    AvgD: valueOrEmpty(odds.preDraw),
    AvgA: valueOrEmpty(odds.preAway),
    AvgCH: valueOrEmpty(odds.closingHome ?? odds.preHome),
    AvgCD: valueOrEmpty(odds.closingDraw ?? odds.preDraw),
    AvgCA: valueOrEmpty(odds.closingAway ?? odds.preAway),
    "Avg>2.5": valueOrEmpty(odds.preOver25),
    "Avg<2.5": valueOrEmpty(odds.preUnder25),
    "AvgC>2.5": valueOrEmpty(odds.closingOver25 ?? odds.preOver25),
    "AvgC<2.5": valueOrEmpty(odds.closingUnder25 ?? odds.preUnder25),
    AvgBTTSY: valueOrEmpty(odds.preBttsYes),
    AvgBTTSN: valueOrEmpty(odds.preBttsNo),
    AvgCBTTSY: valueOrEmpty(odds.closingBttsYes ?? odds.preBttsYes),
    AvgCBTTSN: valueOrEmpty(odds.closingBttsNo ?? odds.preBttsNo),
    AHh: valueOrEmpty(odds.preAsianHandicapLine),
    AvgAHH: valueOrEmpty(odds.preAsianHandicapHome),
    AvgAHA: valueOrEmpty(odds.preAsianHandicapAway),
    AHCh: valueOrEmpty(odds.closingAsianHandicapLine ?? odds.preAsianHandicapLine),
    AvgCAHH: valueOrEmpty(odds.closingAsianHandicapHome ?? odds.preAsianHandicapHome),
    AvgCAHA: valueOrEmpty(odds.closingAsianHandicapAway ?? odds.preAsianHandicapAway)
  };
}

function collectMatchObjects(value) {
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectMatchObjects(item));
  }
  if (!value || typeof value !== "object") {
    return [];
  }

  const record = value;
  const hasMatchShape =
    firstText(record, ["homeTeam", "home_team", "home", "team1", "HomeTeam"]) &&
    firstText(record, ["awayTeam", "away_team", "away", "team2", "AwayTeam"]);
  const nested = Object.values(record).flatMap((item) => collectMatchObjects(item));
  return hasMatchShape ? [record, ...nested] : nested;
}

function collectOdds(rawRow) {
  const flat = {
    preHome: firstNumber(rawRow, ["homeOdds", "openingHomeOdds", "AvgH", "B365H"]),
    preDraw: firstNumber(rawRow, ["drawOdds", "openingDrawOdds", "AvgD", "B365D"]),
    preAway: firstNumber(rawRow, ["awayOdds", "openingAwayOdds", "AvgA", "B365A"]),
    closingHome: firstNumber(rawRow, ["closingHomeOdds", "AvgCH", "B365CH"]),
    closingDraw: firstNumber(rawRow, ["closingDrawOdds", "AvgCD", "B365CD"]),
    closingAway: firstNumber(rawRow, ["closingAwayOdds", "AvgCA", "B365CA"]),
    preOver25: firstNumber(rawRow, ["over25Odds", "openingOver25Odds", "Avg>2.5", "B365>2.5"]),
    preUnder25: firstNumber(rawRow, ["under25Odds", "openingUnder25Odds", "Avg<2.5", "B365<2.5"]),
    closingOver25: firstNumber(rawRow, ["closingOver25Odds", "AvgC>2.5", "B365C>2.5"]),
    closingUnder25: firstNumber(rawRow, ["closingUnder25Odds", "AvgC<2.5", "B365C<2.5"]),
    preBttsYes: firstNumber(rawRow, ["bttsYesOdds", "openingBttsYesOdds", "AvgBTTSY", "B365BTTSY"]),
    preBttsNo: firstNumber(rawRow, ["bttsNoOdds", "openingBttsNoOdds", "AvgBTTSN", "B365BTTSN"]),
    closingBttsYes: firstNumber(rawRow, ["closingBttsYesOdds", "AvgCBTTSY", "B365CBTTSY"]),
    closingBttsNo: firstNumber(rawRow, ["closingBttsNoOdds", "AvgCBTTSN", "B365CBTTSN"]),
    preAsianHandicapLine: firstNumber(rawRow, ["asianHandicapLine", "AHh"]),
    preAsianHandicapHome: firstNumber(rawRow, ["asianHandicapHomeOdds", "AvgAHH", "B365AHH"]),
    preAsianHandicapAway: firstNumber(rawRow, ["asianHandicapAwayOdds", "AvgAHA", "B365AHA"]),
    closingAsianHandicapLine: firstNumber(rawRow, ["closingAsianHandicapLine", "AHCh"]),
    closingAsianHandicapHome: firstNumber(rawRow, ["closingAsianHandicapHomeOdds", "AvgCAHH", "B365CAHH"]),
    closingAsianHandicapAway: firstNumber(rawRow, ["closingAsianHandicapAwayOdds", "AvgCAHA", "B365CAHA"])
  };

  return Object.values(flat).some((value) => value !== null) ? flat : collectNestedOdds(rawRow);
}

function collectNestedOdds(rawRow) {
  const markets = Array.isArray(rawRow.odds) ? rawRow.odds : Array.isArray(rawRow.markets) ? rawRow.markets : [];
  const output = {};
  for (const market of markets) {
    const name = String(market.market ?? market.name ?? "").toLowerCase();
    const phase = String(market.phase ?? market.timing ?? "closing").toLowerCase().includes("open") ? "pre" : "closing";
    const selections = market.selections ?? market.outcomes ?? market.odds ?? {};
    setMarketOdds(output, phase, name, selections);
  }
  return output;
}

function isFootballDataWorkbookMarkdown(content) {
  return content.includes("WorldCup2026.xlsx") && content.includes("# [Sheet") && content.includes("World Cup 2022");
}

function parseFootballDataWorkbookMarkdown(content) {
  const rows = [];
  let currentSeason = null;
  for (const line of content.split(/\r?\n/)) {
    const sheetMatch = line.match(/^# \[Sheet \d+: _WorldCup(\d{4})_/);
    if (sheetMatch) {
      const season = Number(sheetMatch[1]);
      currentSeason = FOOTBALL_DATA_MAIN_TOURNAMENT_YEARS.has(season) ? season : null;
      continue;
    }

    if (!currentSeason || !line.startsWith(`World Cup ${currentSeason} `)) {
      continue;
    }

    const row = parseFootballDataWorldCupLine(line, currentSeason);
    if (row) {
      rows.push(row);
    }
  }
  return rows;
}

function parseFootballDataWorldCupLine(line, season) {
  const match = line.match(/^World Cup (\d{4}) (.+?) (\d{1,2}\/\d{1,2}\/\d{4}) (\d{1,2}:\d{2}) (.+)$/);
  if (!match) {
    return null;
  }

  const [, competitionSeason, teamsText, date, time, trailingText] = match;
  if (Number(competitionSeason) !== season) {
    return null;
  }

  const teams = splitFootballDataTeams(teamsText);
  if (!teams) {
    return null;
  }

  const fields = trailingText.trim().split(/\s+/);
  const homeGoals = toNumber(fields[0]);
  const awayGoals = toNumber(fields[1]);
  const halfTimeHomeGoals = toNumber(fields[2]);
  const halfTimeAwayGoals = toNumber(fields[3]);
  if ([homeGoals, awayGoals, halfTimeHomeGoals, halfTimeAwayGoals].some((value) => value === null)) {
    return null;
  }

  const odds = extractFootballDataOddsTail(fields, season);
  if (!odds) {
    return null;
  }

  const finished = trailingText.match(/\b(90 minutes|Extra time|Penalties)\b/i)?.[1] ?? "";

  return {
    season,
    tournamentYear: season,
    Date: footballDataDateToDmy(date),
    Time: time,
    homeTeam: teams.homeTeam,
    awayTeam: teams.awayTeam,
    FTHG: homeGoals,
    FTAG: awayGoals,
    HTHG: halfTimeHomeGoals,
    HTAG: halfTimeAwayGoals,
    HTR: halfTimeHomeGoals > halfTimeAwayGoals ? "H" : halfTimeHomeGoals < halfTimeAwayGoals ? "A" : "D",
    Stage: finished ? `Final tournament - ${finished}` : "Final tournament",
    ResultBasis: "full_time_90",
    SourceMatchUrl: FOOTBALL_DATA_WORLD_CUP_URL,
    SourceProvider: FOOTBALL_DATA_PROVIDER,
    AvgH: odds.avgHome,
    AvgD: odds.avgDraw,
    AvgA: odds.avgAway,
    AvgCH: odds.avgHome,
    AvgCD: odds.avgDraw,
    AvgCA: odds.avgAway,
    MaxH: odds.maxHome,
    MaxD: odds.maxDraw,
    MaxA: odds.maxAway
  };
}

function footballDataDateToDmy(value) {
  const match = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) {
    return value;
  }
  return `${match[2].padStart(2, "0")}/${match[1].padStart(2, "0")}/${match[3]}`;
}

function splitFootballDataTeams(value) {
  const trimmed = value.trim();
  for (const homeTeam of FOOTBALL_DATA_TEAM_NAMES) {
    const prefix = `${homeTeam} `;
    if (!trimmed.startsWith(prefix)) {
      continue;
    }
    const awayTeam = trimmed.slice(prefix.length);
    if (FOOTBALL_DATA_TEAM_NAMES.includes(awayTeam)) {
      return { homeTeam, awayTeam };
    }
  }
  return null;
}

function extractFootballDataOddsTail(fields, season) {
  const tailCount = season === 2018 ? 9 : 12;
  if (fields.length < tailCount + 6) {
    return null;
  }
  const oddsTail = fields.slice(-tailCount).map(toNumber);
  if (oddsTail.some((value) => value === null)) {
    return null;
  }

  return {
    maxHome: oddsTail[tailCount - 6],
    maxDraw: oddsTail[tailCount - 5],
    maxAway: oddsTail[tailCount - 4],
    avgHome: oddsTail[tailCount - 3],
    avgDraw: oddsTail[tailCount - 2],
    avgAway: oddsTail[tailCount - 1]
  };
}

function toNumber(value) {
  if (value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function setMarketOdds(output, phase, marketName, selections) {
  const get = (...keys) => firstNumber(selections, keys);
  const prefix = phase === "pre" ? "pre" : "closing";
  if (marketName.includes("1x2") || marketName.includes("match winner")) {
    output[`${prefix}Home`] = get("home", "1", "H");
    output[`${prefix}Draw`] = get("draw", "x", "D");
    output[`${prefix}Away`] = get("away", "2", "A");
  }
  if (marketName.includes("over") || marketName.includes("total")) {
    output[`${prefix}Over25`] = get("over", "over_2_5", "Over 2.5");
    output[`${prefix}Under25`] = get("under", "under_2_5", "Under 2.5");
  }
  if (marketName.includes("btts") || marketName.includes("both teams")) {
    output[`${prefix}BttsYes`] = get("yes", "Y");
    output[`${prefix}BttsNo`] = get("no", "N");
  }
  if (marketName.includes("asian")) {
    output[`${prefix}AsianHandicapLine`] = firstNumber(selections, ["line", "handicap"]);
    output[`${prefix}AsianHandicapHome`] = get("home", "1", "H");
    output[`${prefix}AsianHandicapAway`] = get("away", "2", "A");
  }
}

function parseCsv(content) {
  const lines = content.trim().split(/\r?\n/);
  if (lines.length === 0) {
    return [];
  }
  const headers = splitCsvLine(lines[0]).map((item) => item.trim().replace(/^\uFEFF/, ""));
  return lines.slice(1).filter(Boolean).map((line) => {
    const values = splitCsvLine(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""]));
  });
}

function splitCsvLine(line) {
  const values = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === "\"") {
      if (quoted && line[index + 1] === "\"") {
        current += "\"";
        index += 1;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (char === "," && !quoted) {
      values.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  values.push(current);
  return values;
}

function parseDateParts(value) {
  const trimmed = String(value).trim();
  const dmy = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}:\d{2}))?/);
  if (dmy) {
    return {
      day: Number(dmy[1]),
      month: Number(dmy[2]),
      year: normalizeYear(Number(dmy[3])),
      time: dmy[4] ?? null
    };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return {
    day: parsed.getUTCDate(),
    month: parsed.getUTCMonth() + 1,
    year: parsed.getUTCFullYear(),
    time: /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? null : parsed.toISOString().slice(11, 16)
  };
}

function normalizeYear(value) {
  return value < 100 ? (value <= 49 ? 2000 + value : 1900 + value) : value;
}

function parseScore(value) {
  const match = value?.match(/(\d+)\s*[-:]\s*(\d+)/);
  if (!match) {
    return null;
  }
  return { home: Number(match[1]), away: Number(match[2]) };
}

function normalizeResultBasis(value) {
  const normalized = value?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return normalized === "full_time_90" || normalized === "90" || normalized === "90_minute" ? "full_time_90" : "unverified_90_minute";
}

function seasonFromPath(filePath) {
  const match = basename(filePath).match(/(2002|2006|2010|2014|2018|2022)/);
  return match ? Number(match[1]) : null;
}

function firstText(record, keys) {
  for (const key of keys) {
    const value = valueAt(record, key);
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return null;
}

function firstInteger(record, keys) {
  const value = firstNumber(record, keys);
  return value === null ? null : Math.trunc(value);
}

function firstNumber(record, keys) {
  for (const key of keys) {
    const value = valueAt(record, key);
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === "string" && value.trim()) {
      const parsed = Number(value.replace(/[^\d.-]/g, ""));
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

function valueAt(record, key) {
  if (!record || typeof record !== "object") {
    return undefined;
  }
  if (Object.prototype.hasOwnProperty.call(record, key)) {
    return record[key];
  }
  const normalizedKey = normalizeKey(key);
  const foundKey = Object.keys(record).find((candidate) => normalizeKey(candidate) === normalizedKey);
  return foundKey ? record[foundKey] : undefined;
}

function normalizeKey(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function dedupeRows(rows) {
  const seen = new Map();
  for (const row of rows) {
    const key = [row.Season, row.Date, row.HomeTeam.toLowerCase(), row.AwayTeam.toLowerCase()].join("|");
    seen.set(key, row);
  }
  return [...seen.values()];
}

function sortableDate(date, time) {
  const [day, month, year] = date.split("/");
  return `${year}-${month}-${day}T${time || "12:00"}`;
}

function valueOrEmpty(value) {
  return value === null || value === undefined ? "" : String(value);
}

function csvCell(value) {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
}

function parseArgs(values) {
  const parsed = {};
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value.startsWith("--")) {
      continue;
    }
    const key = value.slice(2);
    const next = values[index + 1];
    if (!next || next.startsWith("--")) {
      parsed[key] = true;
      continue;
    }
    parsed[key] = next;
    index += 1;
  }
  return parsed;
}

import { parseCsv } from "./historical-import.js";

export const LS_ODDS_PHASE = "historical_unknown";
export const LS_ODDS_BOOKMAKER = null;

export type LsCompetitionConfig = {
  country: string;
  sourceLeague: string;
  databaseLeague: string;
  source: string;
  slug: string;
};

export const LS_COMPETITIONS: readonly LsCompetitionConfig[] = [
  {
    country: "England",
    sourceLeague: "Premier League",
    databaseLeague: "Premier League",
    source: "ls-csv:epl",
    slug: "epl"
  },
  {
    country: "Europe",
    sourceLeague: "Champions League",
    databaseLeague: "UEFA Champions League",
    source: "ls-csv:ucl",
    slug: "ucl"
  },
  {
    country: "Europe",
    sourceLeague: "Europa League",
    databaseLeague: "UEFA Europa League",
    source: "ls-csv:uel",
    slug: "uel"
  },
  {
    country: "France",
    sourceLeague: "Ligue 1",
    databaseLeague: "Ligue 1",
    source: "ls-csv:ligue-1",
    slug: "ligue-1"
  },
  {
    country: "Germany",
    sourceLeague: "Bundesliga",
    databaseLeague: "Bundesliga",
    source: "ls-csv:bundesliga",
    slug: "bundesliga"
  },
  {
    country: "Italy",
    sourceLeague: "Serie A",
    databaseLeague: "Serie A",
    source: "ls-csv:serie-a",
    slug: "serie-a"
  },
  {
    country: "Spain",
    sourceLeague: "LaLiga",
    databaseLeague: "La Liga",
    source: "ls-csv:laliga",
    slug: "laliga"
  }
] as const;

const REQUIRED_HEADERS = [
  "id",
  "matchDate",
  "Country",
  "League",
  "Season",
  "homeTeam",
  "awayTeam",
  "O05",
  "U05",
  "O15",
  "U15",
  "O25",
  "U25",
  "O35",
  "U35",
  "O45",
  "U45",
  "BTTSY",
  "BTTSN"
] as const;

const MARKET_PAIRS = [
  { label: "btts", market: "btts", lineValue: null, firstColumn: "BTTSY", firstSelection: "yes", secondColumn: "BTTSN", secondSelection: "no" },
  { label: "totals-0.5", market: "totals", lineValue: 0.5, firstColumn: "O05", firstSelection: "over", secondColumn: "U05", secondSelection: "under" },
  { label: "totals-1.5", market: "totals", lineValue: 1.5, firstColumn: "O15", firstSelection: "over", secondColumn: "U15", secondSelection: "under" },
  { label: "totals-2.5", market: "totals", lineValue: 2.5, firstColumn: "O25", firstSelection: "over", secondColumn: "U25", secondSelection: "under" },
  { label: "totals-3.5", market: "totals", lineValue: 3.5, firstColumn: "O35", firstSelection: "over", secondColumn: "U35", secondSelection: "under" },
  { label: "totals-4.5", market: "totals", lineValue: 4.5, firstColumn: "O45", firstSelection: "over", secondColumn: "U45", secondSelection: "under" }
] as const;

type CsvRecord = Record<string, string>;

export type LsOddsRow = {
  fileName: string;
  rowNumber: number;
  sourceRowId: string;
  matchDateText: string;
  matchDate: Date;
  country: string;
  sourceLeague: string;
  seasonLabel: string;
  seasonEndYear: number;
  homeTeam: string;
  awayTeam: string;
  values: CsvRecord;
  competition: LsCompetitionConfig;
};

export type LsMatchCandidate = {
  id: string;
  date: Date;
  season: number | null;
  league: string;
  country: string | null;
  homeTeam: string;
  awayTeam: string;
  providers: string[];
};

export type LsMatchResult =
  | {
      status: "matched";
      match: LsMatchCandidate;
      method: "exact" | "alias";
      confidence: "high";
      timeDifferenceMinutes: number;
      sourceMinusDatabaseMinutes: number;
    }
  | {
      status: "unmatched" | "ambiguous";
      reason: string;
      candidates: LsMatchCandidate[];
    };

export type LsOddsSnapshot = {
  matchId: string;
  source: string;
  bookmaker: null;
  market: string;
  selection: string;
  phase: string;
  lineValue: number | null;
  oddsValue: number;
  impliedProbability: number;
  fairProbability: number;
  capturedAt: Date;
  metadata: Record<string, unknown>;
};

export type LsPairIssue = {
  pair: string;
  reason: "missing_side" | "invalid_decimal_odds";
  columns: string[];
  values: Array<string | null>;
};

const TEAM_ALIASES = new Map<string, string>([
  ["man city", "manchester city"],
  ["manchester city", "manchester city"],
  ["man united", "manchester united"],
  ["manchester utd", "manchester united"],
  ["manchester united", "manchester united"],
  ["nottingham", "nottingham forest"],
  ["nott m forest", "nottingham forest"],
  ["nottingham forest", "nottingham forest"],
  ["sheffield utd", "sheffield united"],
  ["wolverhampton wanderers", "wolves"],
  ["paris sg", "paris saint germain"],
  ["psg", "paris saint germain"],
  ["paris saint germain", "paris saint germain"],
  ["atl madrid", "atletico madrid"],
  ["ath madrid", "atletico madrid"],
  ["club atletico de madrid", "atletico madrid"],
  ["ath bilbao", "athletic bilbao"],
  ["athletic club", "athletic bilbao"],
  ["b monchengladbach", "borussia monchengladbach"],
  ["m gladbach", "borussia monchengladbach"],
  ["borussia monchengladbach", "borussia monchengladbach"],
  ["leverkusen", "bayer leverkusen"],
  ["bayer 04 leverkusen", "bayer leverkusen"],
  ["fc bayern munchen", "bayern munich"],
  ["borussia dortmund", "dortmund"],
  ["ein frankfurt", "eintracht frankfurt"],
  ["1 fsv mainz 05", "mainz"],
  ["hertha", "hertha berlin"],
  ["schalke 04", "schalke"],
  ["hamburg", "hamburger sv"],
  ["bielefeld", "arminia bielefeld"],
  ["fortuna dusseldorf", "dusseldorf"],
  ["sc freiburg", "freiburg"],
  ["1 fc union berlin", "union berlin"],
  ["vfb stuttgart", "stuttgart"],
  ["vfl wolfsburg", "wolfsburg"],
  ["sv werder bremen", "werder bremen"],
  ["1 fc heidenheim 1846", "heidenheim"],
  ["fc st pauli 1910", "st pauli"],
  ["st pauli", "st pauli"],
  ["deportivo alaves", "alaves"],
  ["dep a coruna", "deportivo la coruna"],
  ["dep la coruna", "deportivo la coruna"],
  ["la coruna", "deportivo la coruna"],
  ["gijon", "sporting gijon"],
  ["sp gijon", "sporting gijon"],
  ["rayo vallecano de madrid", "rayo vallecano"],
  ["vallecano", "rayo vallecano"],
  ["celta", "celta vigo"],
  ["rc celta de vigo", "celta vigo"],
  ["espanol", "espanyol"],
  ["rcd espanyol de barcelona", "espanyol"],
  ["rcd mallorca", "mallorca"],
  ["ca osasuna", "osasuna"],
  ["real betis balompie", "betis"],
  ["sociedad", "real sociedad"],
  ["real sociedad de futbol", "real sociedad"],
  ["ac ajaccio", "ajaccio"],
  ["ajaccio gfco", "gfc ajaccio"],
  ["gfc ajaccio", "gfc ajaccio"],
  ["aj auxerre", "auxerre"],
  ["angers sco", "angers"],
  ["as monaco", "monaco"],
  ["fc lorient", "lorient"],
  ["fc metz", "metz"],
  ["fc nantes", "nantes"],
  ["lille osc", "lille"],
  ["olympique lyonnais", "lyon"],
  ["olympique de marseille", "marseille"],
  ["racing club de lens", "lens"],
  ["rc strasbourg alsace", "strasbourg"],
  ["stade brestois 29", "brest"],
  ["stade rennais 1901", "rennes"],
  ["acf fiorentina", "fiorentina"],
  ["atalanta bc", "atalanta"],
  ["cagliari calcio", "cagliari"],
  ["fc internazionale milano", "inter"],
  ["genoa cfc", "genoa"],
  ["hellas verona", "verona"],
  ["juventus", "juventus"],
  ["milan", "ac milan"],
  ["roma", "as roma"],
  ["parma calcio 1913", "parma"],
  ["ss lazio", "lazio"],
  ["ssc napoli", "napoli"],
  ["din zagreb", "dinamo zagreb"],
  ["d zagreb", "dinamo zagreb"],
  ["dyn kyiv", "dynamo kyiv"],
  ["sk slavia praha", "slavia prague"],
  ["sporting clube de portugal", "sporting cp"],
  ["feyenoord rotterdam", "feyenoord"],
  ["fk bodo glimt", "bodo glimt"],
  ["bodo glimt", "bodo glimt"]
]);

export function parseLsOddsCsv(fileName: string, content: string): LsOddsRow[] {
  const records = parseCsv(content);
  if (records.length === 0) {
    return [];
  }

  const headers = new Set(Object.keys(records[0]!));
  const missingHeaders = REQUIRED_HEADERS.filter((header) => !headers.has(header));
  if (missingHeaders.length > 0) {
    throw new Error(`${fileName}: missing required columns: ${missingHeaders.join(", ")}`);
  }

  const competition = resolveLsCompetition(records[0]!.Country ?? "", records[0]!.League ?? "");
  if (!competition) {
    throw new Error(`${fileName}: unsupported competition ${records[0]!.Country} / ${records[0]!.League}`);
  }

  return records.map((record, index) => {
    const rowNumber = index + 2;
    const matchDateText = record.matchDate ?? "";
    const seasonLabel = record.Season ?? "";
    const sourceRowId = (record.id ?? "").trim();
    const homeTeam = (record.homeTeam ?? "").trim();
    const awayTeam = (record.awayTeam ?? "").trim();
    if (record.Country !== competition.country || record.League !== competition.sourceLeague) {
      throw new Error(
        `${fileName}:${rowNumber}: mixed or unexpected competition ${record.Country} / ${record.League}`
      );
    }

    const matchDate = parseLsMatchDate(matchDateText);
    const seasonEndYear = parseSeasonEndYear(seasonLabel);
    if (!sourceRowId || !homeTeam || !awayTeam) {
      throw new Error(`${fileName}:${rowNumber}: id, homeTeam, and awayTeam are required`);
    }

    return {
      fileName,
      rowNumber,
      sourceRowId,
      matchDateText,
      matchDate,
      country: record.Country,
      sourceLeague: record.League,
      seasonLabel,
      seasonEndYear,
      homeTeam,
      awayTeam,
      values: record,
      competition
    };
  });
}

export function resolveLsCompetition(country: string, league: string) {
  return LS_COMPETITIONS.find(
    (competition) => competition.country === country.trim() && competition.sourceLeague === league.trim()
  );
}

export function parseLsMatchDate(value: string) {
  const normalized = value.trim();
  const match = normalized.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})\s+(\d{1,2}):(\d{2})$/);
  if (!match) {
    throw new Error(`Unsupported LS matchDate: ${value}`);
  }

  const [, dayText, monthText, yearText, hourText, minuteText] = match;
  const rawYear = Number(yearText);
  const year = yearText!.length === 2 ? (rawYear >= 70 ? 1900 + rawYear : 2000 + rawYear) : rawYear;
  const day = Number(dayText);
  const month = Number(monthText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const timestamp = Date.UTC(year, month - 1, day, hour, minute);
  const date = new Date(timestamp);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute
  ) {
    throw new Error(`Invalid LS matchDate: ${value}`);
  }
  return date;
}

export function parseSeasonEndYear(value: string) {
  const match = value.trim().match(/^(\d{4})\s*[/-]\s*(\d{4})$/);
  if (!match) {
    throw new Error(`Unsupported LS season: ${value}`);
  }
  return Number(match[2]);
}

export function baseTeamKey(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .replace(/\s+\([A-Za-z]{3}\)\s*$/g, "")
    .replace(/&/g, " and ")
    .replace(/[’']/g, " ")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token && !["fc", "cf", "afc"].includes(token))
    .map((token) => (token === "utd" ? "united" : token))
    .join(" ")
    .trim();
}

export function canonicalTeamKey(value: string) {
  const base = baseTeamKey(value);
  return TEAM_ALIASES.get(base) ?? base;
}

export function matchLsOddsRow(row: LsOddsRow, candidates: LsMatchCandidate[]): LsMatchResult {
  const sourceHomeKey = canonicalTeamKey(row.homeTeam);
  const sourceAwayKey = canonicalTeamKey(row.awayTeam);
  const eligible = candidates
    .filter((candidate) => candidate.league === row.competition.databaseLeague)
    .filter((candidate) => Math.abs(candidate.date.getTime() - row.matchDate.getTime()) <= 36 * 60 * 60 * 1000)
    .filter(
      (candidate) =>
        canonicalTeamKey(candidate.homeTeam) === sourceHomeKey &&
        canonicalTeamKey(candidate.awayTeam) === sourceAwayKey
    )
    .map((candidate) => ({
      candidate,
      preferredProvider:
        candidate.providers.includes("football-data-co-uk") || candidate.id.startsWith("football-data-co-uk:")
          ? 1
          : 0,
      exactTeamCount:
        Number(baseTeamKey(candidate.homeTeam) === baseTeamKey(row.homeTeam)) +
        Number(baseTeamKey(candidate.awayTeam) === baseTeamKey(row.awayTeam)),
      seasonMatch: Number(candidate.season === row.seasonEndYear),
      timeDifferenceMinutes: Math.round(
        Math.abs(candidate.date.getTime() - row.matchDate.getTime()) / 60_000
      )
    }))
    .sort((left, right) =>
      right.preferredProvider - left.preferredProvider ||
      right.exactTeamCount - left.exactTeamCount ||
      right.seasonMatch - left.seasonMatch ||
      left.timeDifferenceMinutes - right.timeDifferenceMinutes ||
      left.candidate.id.localeCompare(right.candidate.id)
    );

  if (eligible.length === 0) {
    return { status: "unmatched", reason: "no candidate with the same competition, teams, and 36-hour date window", candidates: [] };
  }

  const best = eligible[0]!;
  const second = eligible[1];
  if (
    second &&
    second.preferredProvider === best.preferredProvider &&
    second.exactTeamCount === best.exactTeamCount &&
    second.seasonMatch === best.seasonMatch &&
    second.timeDifferenceMinutes === best.timeDifferenceMinutes
  ) {
    return {
      status: "ambiguous",
      reason: "multiple equally ranked existing matches",
      candidates: eligible.slice(0, 5).map((entry) => entry.candidate)
    };
  }

  const sourceMinusDatabaseMinutes = Math.round(
    (row.matchDate.getTime() - best.candidate.date.getTime()) / 60_000
  );
  return {
    status: "matched",
    match: best.candidate,
    method: best.exactTeamCount === 2 ? "exact" : "alias",
    confidence: "high",
    timeDifferenceMinutes: best.timeDifferenceMinutes,
    sourceMinusDatabaseMinutes
  };
}

export function buildLsOddsSnapshots(row: LsOddsRow, result: Extract<LsMatchResult, { status: "matched" }>) {
  const snapshots: LsOddsSnapshot[] = [];
  const issues: LsPairIssue[] = [];

  for (const pair of MARKET_PAIRS) {
    const firstRaw = nullableText(row.values[pair.firstColumn]);
    const secondRaw = nullableText(row.values[pair.secondColumn]);
    if (!firstRaw || !secondRaw) {
      issues.push({
        pair: pair.label,
        reason: "missing_side",
        columns: [pair.firstColumn, pair.secondColumn],
        values: [firstRaw, secondRaw]
      });
      continue;
    }

    const firstOdds = parseDecimalOdds(firstRaw);
    const secondOdds = parseDecimalOdds(secondRaw);
    if (firstOdds === null || secondOdds === null) {
      issues.push({
        pair: pair.label,
        reason: "invalid_decimal_odds",
        columns: [pair.firstColumn, pair.secondColumn],
        values: [firstRaw, secondRaw]
      });
      continue;
    }

    const firstImplied = 1 / firstOdds;
    const secondImplied = 1 / secondOdds;
    const totalImplied = firstImplied + secondImplied;
    const commonMetadata = {
      provider: "ls-csv",
      sourceFile: row.fileName,
      sourceRowId: row.sourceRowId,
      sourceRowNumber: row.rowNumber,
      originalMatchDate: row.matchDateText,
      sourceCountry: row.country,
      sourceLeague: row.sourceLeague,
      sourceSeason: row.seasonLabel,
      matchingMethod: result.method,
      matchingConfidence: result.confidence,
      sourceMinusDatabaseMinutes: result.sourceMinusDatabaseMinutes,
      capturedAtIsSynthetic: true,
      timestampMeaning: "fixture_kickoff_not_odds_capture",
      oddsPhaseProvided: false
    };

    snapshots.push(
      {
        matchId: result.match.id,
        source: row.competition.source,
        bookmaker: LS_ODDS_BOOKMAKER,
        market: pair.market,
        selection: pair.firstSelection,
        phase: LS_ODDS_PHASE,
        lineValue: pair.lineValue,
        oddsValue: firstOdds,
        impliedProbability: firstImplied,
        fairProbability: firstImplied / totalImplied,
        capturedAt: result.match.date,
        metadata: { ...commonMetadata, sourceColumn: pair.firstColumn }
      },
      {
        matchId: result.match.id,
        source: row.competition.source,
        bookmaker: LS_ODDS_BOOKMAKER,
        market: pair.market,
        selection: pair.secondSelection,
        phase: LS_ODDS_PHASE,
        lineValue: pair.lineValue,
        oddsValue: secondOdds,
        impliedProbability: secondImplied,
        fairProbability: secondImplied / totalImplied,
        capturedAt: result.match.date,
        metadata: { ...commonMetadata, sourceColumn: pair.secondColumn }
      }
    );
  }

  return { snapshots, issues };
}

export function lsSnapshotIdentity(snapshot: Pick<LsOddsSnapshot, "matchId" | "source" | "market" | "selection" | "phase" | "lineValue">) {
  return [
    snapshot.matchId,
    snapshot.source,
    snapshot.market,
    snapshot.selection,
    snapshot.phase,
    snapshot.lineValue ?? ""
  ].join("|");
}

export function summarizeOffset(values: number[]) {
  if (values.length === 0) {
    return null;
  }
  const counts = new Map<number, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const [minutes, count] = [...counts.entries()].sort(
    (left, right) => right[1] - left[1] || Math.abs(left[0]) - Math.abs(right[0])
  )[0]!;
  return { minutes, count, share: count / values.length };
}

function parseDecimalOdds(value: string) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 1 ? parsed : null;
}

function nullableText(value: string | undefined) {
  const normalized = value?.trim() ?? "";
  return normalized.length > 0 ? normalized : null;
}

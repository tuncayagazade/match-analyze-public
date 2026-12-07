const HISTORICAL_PROVIDER = "football-data-co-uk";
const ODDS_PORTAL_HARVESTER_PROVIDER = "oddsportal-oddsharvester";
const UCL_LEAGUE_ID = "CL";
const UEL_LEAGUE_ID = "EL";
const WORLD_CUP_LEAGUE_ID = "WC";
const UCL_ODDS_SOURCE = "ucl-csv";
const UEL_ODDS_SOURCE = "uel-csv";

const DIVISION_METADATA = {
  E0: { league: "Premier League", country: "England", leagueGroup: "premier-league" },
  E1: { league: "Championship", country: "England", leagueGroup: "premier-league" },
  E2: { league: "League One", country: "England", leagueGroup: "premier-league" },
  E3: { league: "League Two", country: "England", leagueGroup: "premier-league" },
  EC: { league: "League Cup", country: "England", leagueGroup: "premier-league" },
  SC0: { league: "Scottish Premiership", country: "Scotland", leagueGroup: "scotland" },
  SC1: { league: "Scottish Championship", country: "Scotland", leagueGroup: "scotland" },
  SC2: { league: "Scottish League One", country: "Scotland", leagueGroup: "scotland" },
  SC3: { league: "Scottish League Two", country: "Scotland", leagueGroup: "scotland" },
  D1: { league: "Bundesliga", country: "Germany", leagueGroup: "bundesliga" },
  D2: { league: "2. Bundesliga", country: "Germany", leagueGroup: "bundesliga" },
  I1: { league: "Serie A", country: "Italy", leagueGroup: "serie-a" },
  I2: { league: "Serie B", country: "Italy", leagueGroup: "serie-a" },
  SP1: { league: "La Liga", country: "Spain", leagueGroup: "la-liga" },
  SP2: { league: "Segunda Division", country: "Spain", leagueGroup: "la-liga" },
  F1: { league: "Ligue 1", country: "France", leagueGroup: "ligue-1" },
  F2: { league: "Ligue 2", country: "France", leagueGroup: "ligue-1" },
  N1: { league: "Eredivisie", country: "Netherlands", leagueGroup: "netherlands" },
  B1: { league: "Belgian Pro League", country: "Belgium", leagueGroup: "belgium" },
  P1: { league: "Primeira Liga", country: "Portugal", leagueGroup: "portugal" },
  T1: { league: "Super Lig", country: "Turkey", leagueGroup: "turkish-league" },
  G1: { league: "Super League Greece", country: "Greece", leagueGroup: "greece" },
  WC: { league: "FIFA World Cup", country: "World", leagueGroup: "world-cup" }
} as const;

const UCL_DIVISION_METADATA = {
  division: UCL_LEAGUE_ID,
  league: "UEFA Champions League",
  country: "Europe",
  leagueGroup: "champions-league"
} as const;

const UEL_DIVISION_METADATA = {
  division: UEL_LEAGUE_ID,
  league: "UEFA Europa League",
  country: "Europe",
  leagueGroup: "europa-league"
} as const;

const UEFA_COMPETITIONS = {
  "europe/champions-league": {
    ...UCL_DIVISION_METADATA,
    oddsSource: UCL_ODDS_SOURCE
  },
  "europe/europa-league": {
    ...UEL_DIVISION_METADATA,
    oddsSource: UEL_ODDS_SOURCE
  }
} as const;

const UCL_HEADER_ALIASES = {
  saison: "seasonLabel",
  championat: "competitionSlug",
  date: "dateLabel",
  heure: "time",
  "equipe domicile": "homeTeam",
  "score domicile": "homeGoals",
  "score exterieur": "awayGoals",
  "equipe exterieur": "awayTeam",
  "cote 1": "homeOdds",
  "cote x": "drawOdds",
  "cote 2": "awayOdds",
  gangnant: "winner"
} as const;

const ONE_X_TWO_PRE_COLUMNS = [
  ["1XB", "1xbet"],
  ["B365", "bet365"],
  ["BF", "betfair"],
  ["BFD", "betfred"],
  ["BMGM", "betmgm"],
  ["BV", "betvictor"],
  ["BS", "blue-square"],
  ["BW", "betandwin"],
  ["CL", "coral"],
  ["GB", "gamebookers"],
  ["IW", "interwetten"],
  ["LB", "ladbrokes"],
  ["PS", "pinnacle"],
  ["P", "pinnacle"],
  ["SO", "sporting-odds"],
  ["SB", "sportingbet"],
  ["SJ", "stan-james"],
  ["SY", "stanleybet"],
  ["VC", "vc-bet"],
  ["WH", "william-hill"],
  ["BFE", "betfair-exchange"],
  ["Max", "market-max"],
  ["Avg", "market-avg"],
  ["BbMx", "betbrain-max"],
  ["BbAv", "betbrain-avg"]
] as const;

const ONE_X_TWO_CLOSING_COLUMNS = [
  ["B365C", "bet365"],
  ["BFDC", "betfred"],
  ["BMGMC", "betmgm"],
  ["BVC", "betvictor"],
  ["BWC", "betandwin"],
  ["CLC", "coral"],
  ["LBC", "ladbrokes"],
  ["PSC", "pinnacle"],
  ["MaxC", "market-max"],
  ["AvgC", "market-avg"],
  ["BFEC", "betfair-exchange"]
] as const;

const TOTALS_PRE_COLUMNS = [
  ["GB", "gamebookers"],
  ["B365", "bet365"],
  ["P", "pinnacle"],
  ["Max", "market-max"],
  ["Avg", "market-avg"],
  ["BFE", "betfair-exchange"],
  ["BbMx", "betbrain-max"],
  ["BbAv", "betbrain-avg"]
] as const;

const TOTALS_CLOSING_COLUMNS = [
  ["B365C", "bet365"],
  ["PC", "pinnacle"],
  ["MaxC", "market-max"],
  ["AvgC", "market-avg"],
  ["BFEC", "betfair-exchange"]
] as const;

const ASIAN_HANDICAP_PRE_COLUMNS = [
  ["GBAH", "GBAHH", "GBAHA", "gamebookers"],
  ["LBAH", "LBAHH", "LBAHA", "ladbrokes"],
  ["B365AH", "B365AHH", "B365AHA", "bet365"],
  ["PAH", "PAHH", "PAHA", "pinnacle"],
  ["AHh", "MaxAHH", "MaxAHA", "market-max"],
  ["AHh", "AvgAHH", "AvgAHA", "market-avg"],
  ["AHh", "BFEAHH", "BFEAHA", "betfair-exchange"],
  ["BbAHh", "BbMxAHH", "BbMxAHA", "betbrain-max"],
  ["BbAHh", "BbAvAHH", "BbAvAHA", "betbrain-avg"]
] as const;

const ASIAN_HANDICAP_CLOSING_COLUMNS = [
  ["AHCh", "B365CAHH", "B365CAHA", "bet365"],
  ["AHCh", "PCAHH", "PCAHA", "pinnacle"],
  ["AHCh", "MaxCAHH", "MaxCAHA", "market-max"],
  ["AHCh", "AvgCAHH", "AvgCAHA", "market-avg"],
  ["AHCh", "BFECAHH", "BFECAHA", "betfair-exchange"]
] as const;

const BTTS_PRE_COLUMNS = [
  ["B365BTTS", "bet365"],
  ["PBTTS", "pinnacle"],
  ["MaxBTTS", "market-max"],
  ["AvgBTTS", "market-avg"],
  ["BFEBTTS", "betfair-exchange"]
] as const;

const BTTS_CLOSING_COLUMNS = [
  ["B365CBTTS", "bet365"],
  ["PCBTTS", "pinnacle"],
  ["MaxCBTTS", "market-max"],
  ["AvgCBTTS", "market-avg"],
  ["BFECBTTS", "betfair-exchange"]
] as const;

type CsvRecord = Record<string, string>;
type TeamResult = "W" | "D" | "L";
type HistoricalCsvSchema = "football-data-co-uk" | "uefa-competition";
type HistoricalXgSource = "proxy-shots" | "derived-goals";
type UefaCompetitionCsvRecord = Record<(typeof UCL_HEADER_ALIASES)[keyof typeof UCL_HEADER_ALIASES], string>;

export type HistoricalOddsInput = {
  source: string;
  bookmaker: string;
  market: string;
  selection: string;
  phase: "preclose" | "closing";
  lineValue: number | null;
  oddsValue: number;
  impliedProbability: number | null;
  fairProbability: number | null;
  metadata: Record<string, string | number | null>;
  capturedAt: Date;
};

export type HistoricalTeamFormInput = {
  teamId: string;
  teamName: string;
  homeAwayFlag: "home" | "away";
  last5Results: TeamResult[];
  avgGoalsScored: number;
  avgGoalsConceded: number;
  xgFor: number;
  xgAgainst: number;
  xgDiff: number;
  xgSampleSize: number;
  xgSource: HistoricalXgSource;
  strengthRating: number;
  provider: string;
  dataState: "fresh" | "stale";
  syncedAt: Date;
};

export type HistoricalMatchStatInput = {
  homeGoals: number | null;
  awayGoals: number | null;
  homeXg: number | null;
  awayXg: number | null;
  xgSource: string | null;
  halfTimeHomeGoals: number | null;
  halfTimeAwayGoals: number | null;
  homeCorners: number | null;
  awayCorners: number | null;
  homeCards: number | null;
  awayCards: number | null;
  homeShots: number | null;
  awayShots: number | null;
  homeShotsOnTarget: number | null;
  awayShotsOnTarget: number | null;
  homeFouls: number | null;
  awayFouls: number | null;
  homeYellowCards: number | null;
  awayYellowCards: number | null;
  homeRedCards: number | null;
  awayRedCards: number | null;
  attendance: number | null;
  extraStats: Record<string, number | string | null> | null;
};

export type HistoricalImportSeed = {
  sourceProvider: string;
  fileName: string;
  fileStem: string;
  rowNumber: number;
  division: string;
  league: string;
  leagueId: string;
  leagueGroup: string;
  country: string;
  season: number;
  kickoffAt: Date;
  rawDate: string;
  rawTime: string | null;
  baseExternalMatchId: string;
  homeTeam: string;
  homeTeamId: string;
  awayTeam: string;
  awayTeamId: string;
  venue: string | null;
  venueCity: string | null;
  venueCountry: string | null;
  kickoffTimezone: string | null;
  referee: string | null;
  status: string;
  result: TeamResult | null;
  stats: HistoricalMatchStatInput;
  odds: HistoricalOddsInput[];
  deferredOdds?: () => HistoricalOddsInput[];
  sourcePayload: Record<string, unknown>;
};

export type HistoricalImportMatch = HistoricalImportSeed & {
  matchId: string;
  externalMatchId: string;
  forms: [HistoricalTeamFormInput, HistoricalTeamFormInput];
};

type TeamHistoryRecord = {
  kickoffAt: Date;
  goalsFor: number;
  goalsAgainst: number;
  xgFor: number;
  xgAgainst: number;
  result: TeamResult;
  xgSource: HistoricalXgSource;
};

// Matches older than this are no longer "form". Long-cycle competitions such as the
// World Cup otherwise present a 4-year-old tournament window as fresh last-5 form.
const FORM_MAX_AGE_DAYS = 420;

function recentFormRecords(records: TeamHistoryRecord[], kickoffAt: Date): TeamHistoryRecord[] {
  const cutoffMs = kickoffAt.getTime() - FORM_MAX_AGE_DAYS * 86_400_000;
  return records.filter((record) => record.kickoffAt.getTime() >= cutoffMs);
}

export function parseHistoricalCsv(fileName: string, content: string, options: { deferOdds?: boolean } = {}) {
  const records = parseCsv(content);
  const fileStem = slugify(fileName.replace(/\.csv$/i, ""));
  if (records.length === 0) {
    return [];
  }

  const schema = detectHistoricalCsvSchema(records[0]!);
  if (schema === "football-data-co-uk") {
    return parseFootballDataCoUkHistoricalCsv(fileName, fileStem, records, options.deferOdds ?? false);
  }
  if (schema === "uefa-competition") {
    return parseUefaCompetitionHistoricalCsv(fileName, fileStem, records, options.deferOdds ?? false);
  }

  throw new Error(`Unsupported historical CSV schema for ${fileName}.`);
}

export function resolveHistoricalOdds(entry: Pick<HistoricalImportSeed, "odds" | "deferredOdds">) {
  return entry.deferredOdds?.() ?? entry.odds;
}

export function assignHistoricalMatchIds(seeds: HistoricalImportSeed[]) {
  const seen = new Map<string, number>();

  return seeds.map((seed) => {
    const occurrence = (seen.get(seed.baseExternalMatchId) ?? 0) + 1;
    seen.set(seed.baseExternalMatchId, occurrence);

    const externalMatchId =
      occurrence === 1
        ? seed.baseExternalMatchId
        : `${seed.baseExternalMatchId}:${seed.fileStem}:${seed.rowNumber}`;

    return {
      ...seed,
      externalMatchId,
      matchId: `${seed.sourceProvider}:${externalMatchId}`
    };
  });
}

export function buildHistoricalTeamForms(entries: Array<HistoricalImportSeed & { matchId: string; externalMatchId: string }>) {
  return Array.from(iterateHistoricalTeamForms(entries));
}

export function* iterateHistoricalTeamForms(
  entries: Iterable<HistoricalImportSeed & { matchId: string; externalMatchId: string }>
): Generator<HistoricalImportMatch> {
  const history = new Map<
    string,
    {
      overall: TeamHistoryRecord[];
      home: TeamHistoryRecord[];
      away: TeamHistoryRecord[];
    }
  >();

  for (const entry of entries) {
    // Historical team ids are already provider-qualified. Keep one history per
    // team across competitions so promotion, relegation, and UEFA fixtures do
    // not reset otherwise valid pre-match form.
    const homeKey = entry.homeTeamId;
    const awayKey = entry.awayTeamId;
    const homeHistory = history.get(homeKey) ?? { overall: [], home: [], away: [] };
    const awayHistory = history.get(awayKey) ?? { overall: [], home: [], away: [] };

    const homePool = homeHistory.home.length >= 5 ? homeHistory.home : homeHistory.overall;
    const awayPool = awayHistory.away.length >= 5 ? awayHistory.away : awayHistory.overall;
    const homeRecent = recentFormRecords(homePool, entry.kickoffAt);
    const awayRecent = recentFormRecords(awayPool, entry.kickoffAt);
    // When every prior match is older than the form window (e.g. a team's first match
    // of a World Cup), keep the old sample for level estimates but mark it stale so the
    // model shrinks it toward league averages instead of trusting it as recent form.
    const homeStale = homeRecent.length === 0 && homePool.length > 0;
    const awayStale = awayRecent.length === 0 && awayPool.length > 0;
    const homeSample = (homeStale ? homePool : homeRecent).slice(-5);
    const awaySample = (awayStale ? awayPool : awayRecent).slice(-5);
    const defaultXgSource = defaultHistoricalFormXgSource(entry.division);

    const forms: [HistoricalTeamFormInput, HistoricalTeamFormInput] = [
      buildTeamForm(entry.homeTeamId, entry.homeTeam, "home", homeSample, entry.kickoffAt, defaultXgSource, entry.sourceProvider, homeStale),
      buildTeamForm(entry.awayTeamId, entry.awayTeam, "away", awaySample, entry.kickoffAt, defaultXgSource, entry.sourceProvider, awayStale)
    ];

    const homeResult = buildTeamHistoryRecord(entry, "home");
    const awayResult = buildTeamHistoryRecord(entry, "away");

    history.set(homeKey, {
      overall: appendFormHistory(homeHistory.overall, homeResult),
      home: appendFormHistory(homeHistory.home, homeResult),
      away: homeHistory.away
    });

    history.set(awayKey, {
      overall: appendFormHistory(awayHistory.overall, awayResult),
      home: awayHistory.home,
      away: appendFormHistory(awayHistory.away, awayResult)
    });

    yield {
      ...entry,
      forms
    };
  }
}

function appendFormHistory(history: TeamHistoryRecord[], record: TeamHistoryRecord): TeamHistoryRecord[] {
  return [...history.slice(-4), record];
}

function buildHistoricalOddsFields(deferOdds: boolean, load: () => HistoricalOddsInput[]) {
  return deferOdds ? { odds: [], deferredOdds: load } : { odds: load() };
}

export function parseCsv(content: string): CsvRecord[] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];

    if (char === undefined) {
      continue;
    }

    if (inQuotes) {
      if (char === "\"") {
        if (content[index + 1] === "\"") {
          currentField += "\"";
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += char;
      }
      continue;
    }

    if (char === "\"") {
      inQuotes = true;
      continue;
    }

    if (char === ",") {
      currentRow.push(currentField);
      currentField = "";
      continue;
    }

    if (char === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      continue;
    }

    if (char !== "\r") {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  const [headerRow, ...dataRows] = rows;
  if (!headerRow) {
    return [];
  }

  const headers = headerRow.map((value, index) => (index === 0 ? value.replace(/^\uFEFF/, "") : value).trim());
  return dataRows
    .filter((row) => row.some((value) => value.trim().length > 0))
    .map((row) =>
      Object.fromEntries(headers.map((header, index) => [header, row[index]?.trim() ?? ""]))
    );
}

function parseFootballDataCoUkHistoricalCsv(
  fileName: string,
  fileStem: string,
  records: CsvRecord[],
  deferOdds: boolean
) {
  return records.flatMap((record, index) => {
    if (!record.Date || !record.HomeTeam || !record.AwayTeam || !record.Div) {
      return [];
    }

    const kickoffAt = parseDateTime(record.Date, record.Time);
    const division = record.Div.trim();
    const divisionMetadata = DIVISION_METADATA[division as keyof typeof DIVISION_METADATA];
    const league = divisionMetadata?.league ?? division;
    const sourceProvider = resolveHistoricalSourceProvider(record, division);
    const season = resolveHistoricalSeason(record, division, kickoffAt);
    const homeTeam = normalizeWhitespace(record.HomeTeam);
    const awayTeam = normalizeWhitespace(record.AwayTeam);
    const rowNumber = index + 2;
    const stats = buildHistoricalStats(record, division);

    return [
      {
        sourceProvider,
        fileName,
        fileStem,
        rowNumber,
        division,
        league,
        leagueId: division,
        leagueGroup: divisionMetadata?.leagueGroup ?? slugify(league),
        country: divisionMetadata?.country ?? "Unknown",
        season,
        kickoffAt,
        rawDate: record.Date,
        rawTime: record.Time?.trim() || null,
        baseExternalMatchId: buildBaseExternalMatchId({
          division,
          season,
          kickoffAt,
          homeTeam,
          awayTeam
        }),
        homeTeam,
        homeTeamId: `${sourceProvider}:team:${slugify(homeTeam)}`,
        awayTeam,
        awayTeamId: `${sourceProvider}:team:${slugify(awayTeam)}`,
        venue: normalizeNullableText(record.Venue),
        venueCity: normalizeNullableText(record.City),
        venueCountry: normalizeNullableText(record.VenueCountry) ?? normalizeNullableText(record.HostCountry),
        kickoffTimezone: normalizeNullableText(record.KickoffTimezone) ?? normalizeNullableText(record.Timezone),
        referee: normalizeNullableText(record.Referee),
        status: "FT",
        result: toFullTimeResult(record),
        stats,
        ...buildHistoricalOddsFields(deferOdds, () =>
          extractHistoricalOdds(record, {
            fileName,
            division,
            provider: sourceProvider,
            kickoffAt
          })
        ),
        sourcePayload: {
          provider: sourceProvider,
          fileName,
          rowNumber,
          division,
          rawDate: record.Date,
          rawTime: record.Time?.trim() || null,
          rawRow: record,
          normalized: {
            league,
            leagueId: division,
            leagueGroup: divisionMetadata?.leagueGroup ?? slugify(league),
            country: divisionMetadata?.country ?? "Unknown",
            season,
            homeTeam,
            awayTeam,
            venue: normalizeNullableText(record.Venue),
            venueCity: normalizeNullableText(record.City),
            venueCountry: normalizeNullableText(record.VenueCountry) ?? normalizeNullableText(record.HostCountry),
            stage: normalizeNullableText(record.Stage) ?? normalizeNullableText(record.Round),
            sourceMatchUrl: normalizeNullableText(record.SourceMatchUrl) ?? normalizeNullableText(record.MatchUrl),
            resultBasis: normalizeNullableText(record.ResultBasis),
            referee: normalizeNullableText(record.Referee),
            result: record.FTR ?? null
          }
        }
      }
    ];
  });
}

function parseUefaCompetitionHistoricalCsv(
  fileName: string,
  fileStem: string,
  records: CsvRecord[],
  deferOdds: boolean
) {
  return records.flatMap((record, index) => {
    const normalizedRecord = toUefaCompetitionCsvRecord(record);
    if (!normalizedRecord.dateLabel || !normalizedRecord.homeTeam || !normalizedRecord.awayTeam) {
      return [];
    }

    const rowNumber = index + 2;
    const parsedDate = splitStageFromHistoricalLabel(normalizedRecord.dateLabel);
    const kickoffAt = parseTextDateTime(parsedDate.dateText, normalizedRecord.time);
    const competitionMetadata = resolveUefaCompetitionMetadata(normalizedRecord.competitionSlug, fileName);
    if (!competitionMetadata) {
      return [];
    }
    const season = parseUclSeasonEndYear(normalizedRecord.seasonLabel, kickoffAt);
    const homeTeam = normalizeWhitespace(normalizedRecord.homeTeam);
    const awayTeam = normalizeWhitespace(normalizedRecord.awayTeam);
    const homeGoals = parseInteger(normalizedRecord.homeGoals);
    const awayGoals = parseInteger(normalizedRecord.awayGoals);
    const result = toUclFullTimeResult(normalizedRecord.winner);

    if (homeGoals === null || awayGoals === null || result === null) {
      return [];
    }

    return [
      {
        sourceProvider: HISTORICAL_PROVIDER,
        fileName,
        fileStem,
        rowNumber,
        division: competitionMetadata.division,
        league: competitionMetadata.league,
        leagueId: competitionMetadata.division,
        leagueGroup: competitionMetadata.leagueGroup,
        country: competitionMetadata.country,
        season,
        kickoffAt,
        rawDate: normalizedRecord.dateLabel,
        rawTime: normalizedRecord.time?.trim() || null,
        baseExternalMatchId: buildBaseExternalMatchId({
          division: competitionMetadata.division,
          season,
          kickoffAt,
          homeTeam,
          awayTeam
        }),
        homeTeam,
        homeTeamId: `${HISTORICAL_PROVIDER}:team:${slugify(homeTeam)}`,
        awayTeam,
        awayTeamId: `${HISTORICAL_PROVIDER}:team:${slugify(awayTeam)}`,
        venue: null,
        venueCity: null,
        venueCountry: null,
        kickoffTimezone: null,
        referee: null,
        status: "FT",
        result,
        stats: buildUclHistoricalStats(homeGoals, awayGoals),
        ...buildHistoricalOddsFields(deferOdds, () =>
          extractUefaCompetitionHistoricalOdds(normalizedRecord, {
            fileName,
            division: competitionMetadata.division,
            kickoffAt,
            stage: parsedDate.stage,
            competitionSlug: normalizedRecord.competitionSlug,
            oddsSource: competitionMetadata.oddsSource
          })
        ),
        sourcePayload: {
          provider: HISTORICAL_PROVIDER,
          fileName,
          rowNumber,
          division: competitionMetadata.division,
          rawDate: normalizedRecord.dateLabel,
          rawTime: normalizedRecord.time?.trim() || null,
          rawRow: record,
          normalized: {
            league: competitionMetadata.league,
            leagueId: competitionMetadata.division,
            leagueGroup: competitionMetadata.leagueGroup,
            country: competitionMetadata.country,
            season,
            homeTeam,
            awayTeam,
            competitionSlug: normalizedRecord.competitionSlug || null,
            stage: parsedDate.stage,
            resultCode: normalizeNullableText(normalizedRecord.winner),
            parsedDate: parsedDate.dateText
          }
        }
      }
    ];
  });
}

function detectHistoricalCsvSchema(record: CsvRecord): HistoricalCsvSchema {
  const headers = new Set(Object.keys(record).map(normalizeCsvHeader));
  if (headers.has("div") && headers.has("hometeam") && headers.has("awayteam")) {
    return "football-data-co-uk";
  }

  const requiredUclHeaders = Object.keys(UCL_HEADER_ALIASES);
  if (requiredUclHeaders.every((header) => headers.has(header))) {
    return "uefa-competition";
  }

  throw new Error(`Unsupported historical CSV headers: ${Object.keys(record).join(", ")}`);
}

function extractHistoricalOdds(
  row: CsvRecord,
  context: {
    fileName: string;
    division: string;
    provider: string;
    kickoffAt: Date;
  }
) {
  const entries: HistoricalOddsInput[] = [];

  for (const [prefix, source] of ONE_X_TWO_PRE_COLUMNS) {
    pushThreeWayOdds(entries, row, {
      prefix,
      source,
      phase: "preclose",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  for (const [prefix, source] of ONE_X_TWO_CLOSING_COLUMNS) {
    pushThreeWayOdds(entries, row, {
      prefix,
      source,
      phase: "closing",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  for (const [prefix, source] of TOTALS_PRE_COLUMNS) {
    pushTotalsOdds(entries, row, {
      prefix,
      source,
      phase: "preclose",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  for (const [prefix, source] of TOTALS_CLOSING_COLUMNS) {
    pushTotalsOdds(entries, row, {
      prefix,
      source,
      phase: "closing",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  for (const [prefix, source] of BTTS_PRE_COLUMNS) {
    pushBttsOdds(entries, row, {
      prefix,
      source,
      phase: "preclose",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  for (const [prefix, source] of BTTS_CLOSING_COLUMNS) {
    pushBttsOdds(entries, row, {
      prefix,
      source,
      phase: "closing",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  for (const [lineColumn, homeColumn, awayColumn, source] of ASIAN_HANDICAP_PRE_COLUMNS) {
    pushAsianHandicapOdds(entries, row, {
      lineColumn,
      homeColumn,
      awayColumn,
      source,
      phase: "preclose",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  for (const [lineColumn, homeColumn, awayColumn, source] of ASIAN_HANDICAP_CLOSING_COLUMNS) {
    pushAsianHandicapOdds(entries, row, {
      lineColumn,
      homeColumn,
      awayColumn,
      source,
      phase: "closing",
      fileName: context.fileName,
      division: context.division,
      provider: context.provider,
      capturedAt: context.kickoffAt
    });
  }

  return attachFairProbabilities(dedupeOdds(entries));
}

function extractUefaCompetitionHistoricalOdds(
  row: UefaCompetitionCsvRecord,
  context: {
    fileName: string;
    division: string;
    kickoffAt: Date;
    stage: string | null;
    competitionSlug: string;
    oddsSource: string;
  }
) {
  const entries: HistoricalOddsInput[] = [];

  for (const [column, selection] of [
    ["homeOdds", "home"],
    ["drawOdds", "draw"],
    ["awayOdds", "away"]
  ] as const) {
    const value = parseNumber(row[column]);
    if (!isValidDecimalOdds(value)) {
      continue;
    }

    entries.push({
      source: buildOddsSource(context.oddsSource),
      bookmaker: context.oddsSource,
      market: "1x2",
      selection,
      phase: "closing",
      lineValue: null,
      oddsValue: value,
      impliedProbability: toImpliedProbability(value),
      fairProbability: null,
      metadata: {
        ...historicalOddsProvenance(
          context.oddsSource,
          "closing",
          HISTORICAL_PROVIDER,
          context.kickoffAt
        ),
        phase: "closing",
        line: null,
        bookmakerColumn: column,
        fileName: context.fileName,
        division: context.division,
        stage: context.stage,
        competitionSlug: context.competitionSlug || null
      },
      capturedAt: historicalCapturedAt(context.kickoffAt, "closing")
    });
  }

  return attachFairProbabilities(dedupeOdds(entries));
}

function pushThreeWayOdds(
  entries: HistoricalOddsInput[],
  row: CsvRecord,
  input: {
    prefix: string;
    source: string;
    phase: "preclose" | "closing";
    fileName: string;
    division: string;
    provider: string;
    capturedAt: Date;
  }
) {
  for (const [suffix, selection] of [
    ["H", "home"],
    ["D", "draw"],
    ["A", "away"]
  ] as const) {
    const column = `${input.prefix}${suffix}`;
    const value = parseNumber(row[column]);
    if (!isValidDecimalOdds(value)) {
      continue;
    }

    entries.push({
      source: buildOddsSource(input.source, input.provider),
      bookmaker: input.source,
      market: "1x2",
      selection,
      phase: input.phase,
      lineValue: null,
      oddsValue: value,
      impliedProbability: toImpliedProbability(value),
      fairProbability: null,
      metadata: {
        ...historicalOddsProvenance(
          input.source,
          input.phase,
          input.provider,
          input.capturedAt
        ),
        phase: input.phase,
        line: null,
        bookmakerColumn: column,
        fileName: input.fileName,
        division: input.division
      },
      capturedAt: historicalCapturedAt(input.capturedAt, input.phase)
    });
  }
}

function pushTotalsOdds(
  entries: HistoricalOddsInput[],
  row: CsvRecord,
  input: {
    prefix: string;
    source: string;
    phase: "preclose" | "closing";
    fileName: string;
    division: string;
    provider: string;
    capturedAt: Date;
  }
) {
  for (const [suffix, selection] of [
    [">2.5", "over"],
    ["<2.5", "under"]
  ] as const) {
    const column = `${input.prefix}${suffix}`;
    const value = parseNumber(row[column]);
    if (!isValidDecimalOdds(value)) {
      continue;
    }

    entries.push({
      source: buildOddsSource(input.source, input.provider),
      bookmaker: input.source,
      market: "ou_2_5",
      selection,
      phase: input.phase,
      lineValue: 2.5,
      oddsValue: value,
      impliedProbability: toImpliedProbability(value),
      fairProbability: null,
      metadata: {
        ...historicalOddsProvenance(
          input.source,
          input.phase,
          input.provider,
          input.capturedAt
        ),
        phase: input.phase,
        line: 2.5,
        bookmakerColumn: column,
        fileName: input.fileName,
        division: input.division
      },
      capturedAt: historicalCapturedAt(input.capturedAt, input.phase)
    });
  }
}

function pushBttsOdds(
  entries: HistoricalOddsInput[],
  row: CsvRecord,
  input: {
    prefix: string;
    source: string;
    phase: "preclose" | "closing";
    fileName: string;
    division: string;
    provider: string;
    capturedAt: Date;
  }
) {
  for (const [suffix, selection] of [
    ["Y", "yes"],
    ["N", "no"]
  ] as const) {
    const column = `${input.prefix}${suffix}`;
    const value = parseNumber(row[column]);
    if (!isValidDecimalOdds(value)) {
      continue;
    }

    entries.push({
      source: buildOddsSource(input.source, input.provider),
      bookmaker: input.source,
      market: "btts",
      selection,
      phase: input.phase,
      lineValue: null,
      oddsValue: value,
      impliedProbability: toImpliedProbability(value),
      fairProbability: null,
      metadata: {
        ...historicalOddsProvenance(
          input.source,
          input.phase,
          input.provider,
          input.capturedAt
        ),
        phase: input.phase,
        line: null,
        bookmakerColumn: column,
        fileName: input.fileName,
        division: input.division
      },
      capturedAt: historicalCapturedAt(input.capturedAt, input.phase)
    });
  }
}

function pushAsianHandicapOdds(
  entries: HistoricalOddsInput[],
  row: CsvRecord,
  input: {
    lineColumn: string;
    homeColumn: string;
    awayColumn: string;
    source: string;
    phase: "preclose" | "closing";
    fileName: string;
    division: string;
    provider: string;
    capturedAt: Date;
  }
) {
  const line = parseNumber(row[input.lineColumn]);
  const homeOdds = parseNumber(row[input.homeColumn]);
  const awayOdds = parseNumber(row[input.awayColumn]);

  if (isValidDecimalOdds(homeOdds)) {
    entries.push({
      source: buildOddsSource(input.source, input.provider),
      bookmaker: input.source,
      market: "asian_handicap",
      selection: "home",
      phase: input.phase,
      lineValue: line,
      oddsValue: homeOdds,
      impliedProbability: toImpliedProbability(homeOdds),
      fairProbability: null,
      metadata: {
        ...historicalOddsProvenance(
          input.source,
          input.phase,
          input.provider,
          input.capturedAt
        ),
        phase: input.phase,
        line,
        bookmakerColumn: input.homeColumn,
        fileName: input.fileName,
        division: input.division
      },
      capturedAt: historicalCapturedAt(input.capturedAt, input.phase)
    });
  }

  if (isValidDecimalOdds(awayOdds)) {
    entries.push({
      source: buildOddsSource(input.source, input.provider),
      bookmaker: input.source,
      market: "asian_handicap",
      selection: "away",
      phase: input.phase,
      lineValue: line,
      oddsValue: awayOdds,
      impliedProbability: toImpliedProbability(awayOdds),
      fairProbability: null,
      metadata: {
        ...historicalOddsProvenance(
          input.source,
          input.phase,
          input.provider,
          input.capturedAt
        ),
        phase: input.phase,
        line,
        bookmakerColumn: input.awayColumn,
        fileName: input.fileName,
        division: input.division
      },
      capturedAt: historicalCapturedAt(input.capturedAt, input.phase)
    });
  }
}

function buildHistoricalStats(row: CsvRecord, division: string): HistoricalMatchStatInput {
  const homeYellowCards = parseInteger(row.HY);
  const awayYellowCards = parseInteger(row.AY);
  const homeRedCards = parseInteger(row.HR);
  const awayRedCards = parseInteger(row.AR);
  const homeShots = parseInteger(row.HS);
  const awayShots = parseInteger(row.AS);
  const homeShotsOnTarget = parseInteger(row.HST);
  const awayShotsOnTarget = parseInteger(row.AST);
  const xgSource =
    division === WORLD_CUP_LEAGUE_ID && homeShots === null && awayShots === null
      ? "derived-goals"
      : "proxy-shots";

  const optionalStats = {
    fullTimeResult: row.FTR || null,
    halfTimeResult: row.HTR || null,
    stage: normalizeNullableText(row.Stage) ?? normalizeNullableText(row.Round),
    resultBasis: normalizeNullableText(row.ResultBasis),
    sourceMatchUrl: normalizeNullableText(row.SourceMatchUrl) ?? normalizeNullableText(row.MatchUrl),
    venue: normalizeNullableText(row.Venue),
    venueCity: normalizeNullableText(row.City),
    venueCountry: normalizeNullableText(row.VenueCountry) ?? normalizeNullableText(row.HostCountry),
    homeHitWoodwork: parseInteger(row.HHW),
    awayHitWoodwork: parseInteger(row.AHW),
    homeFreeKicksConceded: parseInteger(row.HFKC),
    awayFreeKicksConceded: parseInteger(row.AFKC),
    homeOffsides: parseInteger(row.HO),
    awayOffsides: parseInteger(row.AO),
    homeBookingPoints: parseInteger(row.HBP),
    awayBookingPoints: parseInteger(row.ABP)
  };

  return {
    homeGoals: parseInteger(row.FTHG),
    awayGoals: parseInteger(row.FTAG),
    homeXg: estimateXgFromBoxScore(homeShots, homeShotsOnTarget, parseInteger(row.FTHG)),
    awayXg: estimateXgFromBoxScore(awayShots, awayShotsOnTarget, parseInteger(row.FTAG)),
    xgSource,
    halfTimeHomeGoals: parseInteger(row.HTHG),
    halfTimeAwayGoals: parseInteger(row.HTAG),
    homeCorners: parseInteger(row.HC),
    awayCorners: parseInteger(row.AC),
    homeCards: combineCards(homeYellowCards, homeRedCards),
    awayCards: combineCards(awayYellowCards, awayRedCards),
    homeShots,
    awayShots,
    homeShotsOnTarget,
    awayShotsOnTarget,
    homeFouls: parseInteger(row.HF),
    awayFouls: parseInteger(row.AF),
    homeYellowCards,
    awayYellowCards,
    homeRedCards,
    awayRedCards,
    attendance: parseInteger(row.Attendance),
    extraStats: Object.keys(optionalStats).some((key) => optionalStats[key as keyof typeof optionalStats] !== null)
      ? optionalStats
      : null
  };
}

function buildUclHistoricalStats(homeGoals: number, awayGoals: number): HistoricalMatchStatInput {
  return {
    homeGoals,
    awayGoals,
    homeXg: null,
    awayXg: null,
    xgSource: null,
    halfTimeHomeGoals: null,
    halfTimeAwayGoals: null,
    homeCorners: null,
    awayCorners: null,
    homeCards: null,
    awayCards: null,
    homeShots: null,
    awayShots: null,
    homeShotsOnTarget: null,
    awayShotsOnTarget: null,
    homeFouls: null,
    awayFouls: null,
    homeYellowCards: null,
    awayYellowCards: null,
    homeRedCards: null,
    awayRedCards: null,
    attendance: null,
    extraStats: null
  };
}

function buildTeamForm(
  teamId: string,
  teamName: string,
  homeAwayFlag: "home" | "away",
  history: TeamHistoryRecord[],
  syncedAt: Date,
  defaultXgSource: HistoricalXgSource,
  provider: string,
  stale = false
): HistoricalTeamFormInput {
  const sample = history.slice(-5);
  const matches = sample.length || 1;
  const points = sample.reduce((sum, item) => sum + pointsForResult(item.result), 0);
  const goalsScored = sample.reduce((sum, item) => sum + item.goalsFor, 0);
  const goalsConceded = sample.reduce((sum, item) => sum + item.goalsAgainst, 0);
  const xgFor = sample.reduce((sum, item) => sum + item.xgFor, 0);
  const xgAgainst = sample.reduce((sum, item) => sum + item.xgAgainst, 0);
  const xgSource = sample.some((item) => item.xgSource === "proxy-shots")
    ? "proxy-shots"
    : defaultXgSource;

  return {
    teamId,
    teamName,
    homeAwayFlag,
    last5Results: sample.map((item) => item.result),
    avgGoalsScored: roundNumber(goalsScored / matches),
    avgGoalsConceded: roundNumber(goalsConceded / matches),
    xgFor: roundNumber(xgFor / matches),
    xgAgainst: roundNumber(xgAgainst / matches),
    xgDiff: roundNumber((xgFor - xgAgainst) / matches),
    xgSampleSize: stale ? Math.min(sample.length, 1) : sample.length,
    xgSource,
    strengthRating: roundNumber(points / matches / 3),
    provider,
    dataState: stale ? "stale" : "fresh",
    syncedAt
  };
}

function buildTeamHistoryRecord(entry: HistoricalImportSeed & { matchId: string }, side: "home" | "away"): TeamHistoryRecord {
  const homeGoals = entry.stats.homeGoals ?? 0;
  const awayGoals = entry.stats.awayGoals ?? 0;
  const teamGoals = side === "home" ? homeGoals : awayGoals;
  const opponentGoals = side === "home" ? awayGoals : homeGoals;

  return {
    kickoffAt: entry.kickoffAt,
    goalsFor: teamGoals,
    goalsAgainst: opponentGoals,
    xgFor: side === "home" ? entry.stats.homeXg ?? teamGoals : entry.stats.awayXg ?? teamGoals,
    xgAgainst: side === "home" ? entry.stats.awayXg ?? opponentGoals : entry.stats.homeXg ?? opponentGoals,
    result: resultForGoals(teamGoals, opponentGoals),
    xgSource:
      (side === "home" ? entry.stats.homeXg : entry.stats.awayXg) !== null &&
      (side === "home" ? entry.stats.awayXg : entry.stats.homeXg) !== null &&
      entry.stats.xgSource === "proxy-shots"
        ? "proxy-shots"
        : "derived-goals"
  };
}

function buildBaseExternalMatchId(input: {
  division: string;
  season: number;
  kickoffAt: Date;
  homeTeam: string;
  awayTeam: string;
}) {
  return [
    input.division.toLowerCase(),
    String(input.season),
    formatDateKey(input.kickoffAt),
    slugify(input.homeTeam),
    slugify(input.awayTeam)
  ].join(":");
}

function parseDateTime(rawDate: string, rawTime: string | undefined) {
  const match = rawDate.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!match) {
    throw new Error(`Unsupported historical date format: ${rawDate}`);
  }

  const day = Number.parseInt(match[1] ?? "0", 10);
  const month = Number.parseInt(match[2] ?? "0", 10);
  const yearValue = Number.parseInt(match[3] ?? "0", 10);
  const year = yearValue < 100 ? (yearValue <= 49 ? 2000 + yearValue : 1900 + yearValue) : yearValue;

  const timeMatch = rawTime?.trim().match(/^(\d{1,2}):(\d{2})$/);
  const hours = Number.parseInt(timeMatch?.[1] ?? "12", 10);
  const minutes = Number.parseInt(timeMatch?.[2] ?? "0", 10);
  return new Date(Date.UTC(year, month - 1, day, hours, minutes));
}

function deriveSeasonEndYear(kickoffAt: Date) {
  const year = kickoffAt.getUTCFullYear();
  const month = kickoffAt.getUTCMonth();
  return month >= 6 ? year + 1 : year;
}

function resolveHistoricalSeason(row: CsvRecord, division: string, kickoffAt: Date) {
  const explicitSeason = parseInteger(row.Season) ?? parseInteger(row.TournamentYear);
  if (explicitSeason !== null) {
    return explicitSeason;
  }

  if (division === WORLD_CUP_LEAGUE_ID) {
    return kickoffAt.getUTCFullYear();
  }

  return deriveSeasonEndYear(kickoffAt);
}

function resolveHistoricalSourceProvider(row: CsvRecord, division: string) {
  const explicitProvider =
    normalizeNullableText(row.SourceProvider) ??
    normalizeNullableText(row.Provider) ??
    normalizeNullableText(row.Source);
  if (explicitProvider) {
    return slugify(explicitProvider);
  }

  return division === WORLD_CUP_LEAGUE_ID ? ODDS_PORTAL_HARVESTER_PROVIDER : HISTORICAL_PROVIDER;
}

function parseUclSeasonEndYear(rawSeason: string | undefined, kickoffAt: Date) {
  const match = rawSeason?.trim().match(/^(\d{4})-(\d{4})$/);
  if (!match) {
    return deriveSeasonEndYear(kickoffAt);
  }

  return Number.parseInt(match[2] ?? "0", 10);
}

function toFullTimeResult(row: CsvRecord): TeamResult | null {
  const result = row.FTR?.trim();
  if (result === "H") {
    return "W";
  }
  if (result === "D") {
    return "D";
  }
  if (result === "A") {
    return "L";
  }
  return null;
}

function toUclFullTimeResult(value: string | undefined) {
  const normalized = normalizeNullableText(value);
  if (normalized === "1") {
    return "W" as const;
  }
  if (normalized === "0") {
    return "D" as const;
  }
  if (normalized === "2") {
    return "L" as const;
  }
  return null;
}

function resultForGoals(goalsFor: number, goalsAgainst: number): TeamResult {
  if (goalsFor > goalsAgainst) {
    return "W";
  }
  if (goalsFor < goalsAgainst) {
    return "L";
  }
  return "D";
}

function pointsForResult(result: TeamResult) {
  switch (result) {
    case "W":
      return 3;
    case "D":
      return 1;
    case "L":
      return 0;
  }
}

function parseNumber(value: string | undefined) {
  if (!value) {
    return null;
  }

  const numeric = Number.parseFloat(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function parseInteger(value: string | undefined) {
  if (!value) {
    return null;
  }

  const normalized = value.replace(/,/g, "");
  const numeric = Number.parseInt(normalized, 10);
  return Number.isFinite(numeric) ? numeric : null;
}

function parseTextDateTime(rawDate: string, rawTime: string | undefined) {
  const parsed = new Date(`${rawDate.trim()} ${normalizeNullableText(rawTime) ?? "12:00"} UTC`);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Unsupported historical text date format: ${rawDate}`);
  }

  return parsed;
}

function combineCards(yellowCards: number | null, redCards: number | null) {
  if (yellowCards === null && redCards === null) {
    return null;
  }

  return (yellowCards ?? 0) + (redCards ?? 0);
}

function buildOddsSource(source: string, provider = HISTORICAL_PROVIDER) {
  return `${provider}:${source}`;
}

function historicalOddsProvenance(
  bookmaker: string,
  phase: "preclose" | "closing",
  provider: string,
  kickoffAt: Date
) {
  const isAggregate = ["market-avg", "market-max", "betbrain-avg", "betbrain-max"].includes(
    bookmaker
  );
  const isStalePinnacle =
    provider === HISTORICAL_PROVIDER &&
    bookmaker === "pinnacle" &&
    kickoffAt.getTime() >= Date.parse("2025-07-23T00:00:00Z");
  return {
    informationHorizon:
      provider === HISTORICAL_PROVIDER && phase === "preclose" ? "weekly_preclose" : phase,
    observedAtQuality: "reconstructed_from_kickoff",
    sourceQuality: isStalePinnacle
      ? "excluded_stale_pinnacle"
      : provider === HISTORICAL_PROVIDER
        ? "historical_published"
        : "historical_unverified",
    isAggregate: isAggregate ? "true" : "false",
    isExecutable: "false",
    executionStatus: isAggregate ? "aggregate_reference" : "historical_quote_unverified"
  };
}

function toImpliedProbability(oddsValue: number) {
  if (!isValidDecimalOdds(oddsValue)) {
    return null;
  }

  return clampProbability(1 / oddsValue);
}

function dedupeOdds(entries: HistoricalOddsInput[]) {
  const map = new Map<string, HistoricalOddsInput>();

  for (const entry of entries) {
    const key = [
      entry.source,
      entry.market,
      entry.selection,
      entry.metadata.phase,
      entry.metadata.line ?? "",
      entry.metadata.bookmakerColumn ?? ""
    ].join("|");
    map.set(key, entry);
  }

  return [...map.values()];
}

function attachFairProbabilities(entries: HistoricalOddsInput[]) {
  const grouped = new Map<string, HistoricalOddsInput[]>();
  for (const entry of entries) {
    const key = [entry.source, entry.market, entry.phase, entry.lineValue ?? ""].join("|");
    const current = grouped.get(key) ?? [];
    current.push(entry);
    grouped.set(key, current);
  }

  return entries.map((entry) => {
    const group = grouped.get([entry.source, entry.market, entry.phase, entry.lineValue ?? ""].join("|")) ?? [];
    const fairProbability = clampProbability(fairProbabilityForEntry(entry, group));
    return {
      ...entry,
      fairProbability,
    };
  });
}

function fairProbabilityForEntry(entry: HistoricalOddsInput, group: HistoricalOddsInput[]) {
  if (!isValidDecimalOdds(entry.oddsValue)) {
    return null;
  }

  const validGroup = group.filter((item) => isValidDecimalOdds(item.oddsValue));
  if (validGroup.length < 2) {
    return entry.impliedProbability;
  }

  if (entry.market === "1x2") {
    const ordered = ["home", "draw", "away"].map((selection) =>
      validGroup.find((item) => item.selection === selection)
    );
    if (ordered.every((item) => item && isValidDecimalOdds(item.oddsValue))) {
      const fair = shinFairProbabilities(ordered.map((item) => item!.oddsValue));
      const index = ["home", "draw", "away"].indexOf(entry.selection);
      return index >= 0 ? fair[index] ?? entry.impliedProbability : entry.impliedProbability;
    }
  }

  const inverse = validGroup.map((item) => 1 / item.oddsValue).filter((value) => value > 0);
  const totalInverse = inverse.reduce((sum, value) => sum + value, 0);
  if (totalInverse <= 0) {
    return entry.impliedProbability;
  }

  return roundNumber((1 / entry.oddsValue) / totalInverse);
}

function isValidDecimalOdds(oddsValue: number | null | undefined): oddsValue is number {
  return typeof oddsValue === "number" && Number.isFinite(oddsValue) && oddsValue > 1;
}

function clampProbability(probability: number | null | undefined) {
  if (typeof probability !== "number" || !Number.isFinite(probability)) {
    return null;
  }

  return roundNumber(Math.min(1, Math.max(0, probability)));
}

function shinFairProbabilities(odds: number[]) {
  const inverseOdds = odds.map((price) => 1 / price);
  const overround = inverseOdds.reduce((sum, value) => sum + value, 0);
  if (overround <= 1) {
    return normalizeProbabilities(inverseOdds);
  }

  let zLow = 0;
  let zHigh = 0.999;
  let best = normalizeProbabilities(inverseOdds);
  for (let index = 0; index < 60; index += 1) {
    const zMid = (zLow + zHigh) / 2;
    const probabilities = inverseOdds.map((implied) =>
      Math.max(
        0,
        (Math.sqrt(zMid * zMid + (4 * (1 - zMid) * implied * implied) / overround) - zMid) /
          (2 * (1 - zMid))
      )
    );
    const total = probabilities.reduce((sum, value) => sum + value, 0);
    if (total <= 0) {
      break;
    }
    best = normalizeProbabilities(probabilities);
    if (Math.abs(total - 1) < 1e-7) {
      break;
    }
    if (total > 1) {
      zLow = zMid;
    } else {
      zHigh = zMid;
    }
  }
  return best;
}

function normalizeProbabilities(values: number[]) {
  const total = values.reduce((sum, value) => sum + Math.max(value, 0), 0);
  if (total <= 0) {
    return values.map(() => null);
  }
  return values.map((value) => roundNumber(Math.max(value, 0) / total));
}

function historicalCapturedAt(kickoffAt: Date, phase: "preclose" | "closing") {
  const offsetMs = phase === "closing" ? 5 * 60 * 1000 : 24 * 60 * 60 * 1000;
  return new Date(kickoffAt.getTime() - offsetMs);
}

function toUefaCompetitionCsvRecord(record: CsvRecord): UefaCompetitionCsvRecord {
  return Object.entries(record).reduce((mapped, [header, value]) => {
    const canonicalKey = UCL_HEADER_ALIASES[normalizeCsvHeader(header) as keyof typeof UCL_HEADER_ALIASES];
    if (canonicalKey) {
      mapped[canonicalKey] = value;
    }
    return mapped;
  }, {
    seasonLabel: "",
    competitionSlug: "",
    dateLabel: "",
    time: "",
    homeTeam: "",
    homeGoals: "",
    awayGoals: "",
    awayTeam: "",
    homeOdds: "",
    drawOdds: "",
    awayOdds: "",
    winner: ""
  } satisfies UefaCompetitionCsvRecord);
}

function splitStageFromHistoricalLabel(value: string) {
  const parts = value.split(/\s+-\s+/);
  if (parts.length < 2) {
    return {
      dateText: normalizeWhitespace(value),
      stage: null
    };
  }

  return {
    dateText: normalizeWhitespace(parts[0]),
    stage: normalizeNullableText(parts.slice(1).join(" - "))
  };
}

function estimateXgFromBoxScore(
  shots: number | null,
  shotsOnTarget: number | null,
  goals: number | null
) {
  if (shots === null && shotsOnTarget === null && goals === null) {
    return null;
  }
  const shotCount = shots ?? 0;
  const onTargetCount = shotsOnTarget ?? 0;
  const goalCount = goals ?? 0;
  return roundNumber(Math.max(0.15, shotCount * 0.09 + onTargetCount * 0.18 + goalCount * 0.3));
}

function formatDateKey(kickoffAt: Date) {
  const year = kickoffAt.getUTCFullYear();
  const month = String(kickoffAt.getUTCMonth() + 1).padStart(2, "0");
  const day = String(kickoffAt.getUTCDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function normalizeNullableText(value: string | undefined) {
  const normalized = normalizeWhitespace(value);
  return normalized.length > 0 ? normalized : null;
}

function normalizeWhitespace(value: string | undefined) {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function normalizeCsvHeader(value: string) {
  return value
    .replace(/^\uFEFF/, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function slugify(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[_\s-]+/g, "-");
}

function roundNumber(value: number) {
  return Number(value.toFixed(4));
}

function defaultHistoricalFormXgSource(division: string): HistoricalXgSource {
  return division === UCL_LEAGUE_ID || division === UEL_LEAGUE_ID || division === WORLD_CUP_LEAGUE_ID
    ? "derived-goals"
    : "proxy-shots";
}

function resolveUefaCompetitionMetadata(competitionSlug: string | undefined, fileName: string) {
  const normalizedSlug = normalizeNullableText(competitionSlug)?.toLowerCase();
  if (normalizedSlug && normalizedSlug in UEFA_COMPETITIONS) {
    return UEFA_COMPETITIONS[normalizedSlug as keyof typeof UEFA_COMPETITIONS];
  }

  const normalizedFileName = fileName.toLowerCase();
  if (normalizedFileName.includes("europa")) {
    return UEFA_COMPETITIONS["europe/europa-league"];
  }
  if (normalizedFileName.includes("champions") || normalizedFileName.includes("ucl")) {
    return UEFA_COMPETITIONS["europe/champions-league"];
  }

  return null;
}

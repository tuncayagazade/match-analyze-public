import { describe, expect, it } from "vitest";
import {
  buildLsOddsSnapshots,
  canonicalTeamKey,
  matchLsOddsRow,
  parseLsMatchDate,
  parseLsOddsCsv,
  parseSeasonEndYear
} from "./ls-odds-import.js";

const HEADER = "id,matchDate,Country,League,Season,homeTeam,awayTeam,H,D,A,O05,U05,O15,U15,O25,U25,O35,U35,O45,U45,BTTSY,BTTSN";

describe("LS historical odds import", () => {
  it("parses both day-first date formats and season end years", () => {
    expect(parseLsMatchDate("24-05-26 17:00").toISOString()).toBe("2026-05-24T17:00:00.000Z");
    expect(parseLsMatchDate("8/8/2015 13:45").toISOString()).toBe("2015-08-08T13:45:00.000Z");
    expect(parseSeasonEndYear("2025/2026")).toBe(2026);
  });

  it("maps all seven whitelisted competitions", () => {
    const rows = [
      ["England", "Premier League"],
      ["Europe", "Champions League"],
      ["Europe", "Europa League"],
      ["France", "Ligue 1"],
      ["Germany", "Bundesliga"],
      ["Italy", "Serie A"],
      ["Spain", "LaLiga"]
    ].map(([country, league], index) =>
      parseLsOddsCsv(
        `file-${index}.csv`,
        `${HEADER}\n${index},01-01-26 20:00,${country},${league},2025/2026,Home,Away,2,3,4,1.1,9,1.2,6,1.8,2,2.5,1.5,4,1.1,1.9,1.9`
      )[0]
    );
    expect(rows.map((row) => row?.competition.source)).toEqual([
      "ls-csv:epl",
      "ls-csv:ucl",
      "ls-csv:uel",
      "ls-csv:ligue-1",
      "ls-csv:bundesliga",
      "ls-csv:serie-a",
      "ls-csv:laliga"
    ]);
  });

  it("rejects mixed competitions in one file", () => {
    const content = [
      HEADER,
      "1,01-01-26 20:00,England,Premier League,2025/2026,Arsenal,Chelsea,2,3,4,1.1,9,1.2,6,1.8,2,2.5,1.5,4,1.1,1.9,1.9",
      "2,02-01-26 20:00,Spain,LaLiga,2025/2026,Betis,Sevilla,2,3,4,1.1,9,1.2,6,1.8,2,2.5,1.5,4,1.1,1.9,1.9"
    ].join("\n");
    expect(() => parseLsOddsCsv("mixed.csv", content)).toThrow(/mixed or unexpected competition/);
  });

  it("normalizes explicit provider aliases", () => {
    expect(canonicalTeamKey("Manchester Utd")).toBe(canonicalTeamKey("Man United"));
    expect(canonicalTeamKey("PSG")).toBe(canonicalTeamKey("Paris Saint-Germain FC"));
    expect(canonicalTeamKey("B. Monchengladbach")).toBe(canonicalTeamKey("Borussia Mönchengladbach"));
    expect(canonicalTeamKey("Atl. Madrid")).toBe(canonicalTeamKey("Club Atlético de Madrid"));
    expect(canonicalTeamKey("Nottingham")).toBe(canonicalTeamKey("Nott'm Forest"));
  });

  it("prefers the historical provider over a duplicate live fixture", () => {
    const row = parseLsOddsCsv(
      "epl.csv",
      `${HEADER}\n1,22-03-26 15:15,England,Premier League,2025/2026,Aston Villa,West Ham,1.8,3.8,4.5,1.1,9,1.2,6,1.8,2,2.5,1.5,4,1.1,1.65,2.24`
    )[0]!;
    const result = matchLsOddsRow(row, [
      {
        id: "api-football:1",
        date: new Date("2026-03-22T15:15:00Z"),
        season: 2026,
        league: "Premier League",
        country: "England",
        homeTeam: "Aston Villa FC",
        awayTeam: "West Ham United FC",
        providers: ["api-football"]
      },
      {
        id: "football-data-co-uk:e0:2026:aston-villa:west-ham",
        date: new Date("2026-03-22T14:15:00Z"),
        season: 2026,
        league: "Premier League",
        country: "England",
        homeTeam: "Aston Villa",
        awayTeam: "West Ham",
        providers: ["football-data-co-uk"]
      }
    ]);
    expect(result.status).toBe("matched");
    if (result.status === "matched") {
      expect(result.match.id).toContain("football-data-co-uk");
      expect(result.sourceMinusDatabaseMinutes).toBe(60);
    }
  });

  it("rejects equally ranked duplicate matches", () => {
    const row = parseLsOddsCsv(
      "epl.csv",
      `${HEADER}\n1,22-03-26 15:15,England,Premier League,2025/2026,Arsenal,Chelsea,2,3,4,1.1,9,1.2,6,1.8,2,2.5,1.5,4,1.1,1.9,1.9`
    )[0]!;
    const candidate = {
      date: new Date("2026-03-22T14:15:00Z"),
      season: 2026,
      league: "Premier League",
      country: "England",
      homeTeam: "Arsenal",
      awayTeam: "Chelsea",
      providers: ["football-data-co-uk"]
    };
    expect(
      matchLsOddsRow(row, [
        { ...candidate, id: "football-data-co-uk:1" },
        { ...candidate, id: "football-data-co-uk:2" }
      ]).status
    ).toBe("ambiguous");
  });

  it("builds paired BTTS and all totals lines with de-vigged probabilities", () => {
    const row = parseLsOddsCsv(
      "epl.csv",
      `${HEADER}\n1,22-03-26 15:15,England,Premier League,2025/2026,Aston Villa,West Ham,1.8,3.8,4.5,1.05,12,1.25,4.2,1.73,2.21,2.5,1.55,4.5,1.2,1.65,2.24`
    )[0]!;
    const result = matchLsOddsRow(row, [
      {
        id: "football-data-co-uk:1",
        date: new Date("2026-03-22T14:15:00Z"),
        season: 2026,
        league: "Premier League",
        country: "England",
        homeTeam: "Aston Villa",
        awayTeam: "West Ham",
        providers: ["football-data-co-uk"]
      }
    ]);
    expect(result.status).toBe("matched");
    if (result.status !== "matched") return;
    const built = buildLsOddsSnapshots(row, result);
    expect(built.issues).toEqual([]);
    expect(built.snapshots).toHaveLength(12);
    expect(built.snapshots.filter((snapshot) => snapshot.market === "totals").map((snapshot) => snapshot.lineValue)).toEqual([
      0.5, 0.5, 1.5, 1.5, 2.5, 2.5, 3.5, 3.5, 4.5, 4.5
    ]);
    const btts = built.snapshots.filter((snapshot) => snapshot.market === "btts");
    expect(btts[0]?.oddsValue).toBe(1.65);
    expect(btts[1]?.oddsValue).toBe(2.24);
    expect((btts[0]?.fairProbability ?? 0) + (btts[1]?.fairProbability ?? 0)).toBeCloseTo(1, 12);
    expect(btts[0]?.phase).toBe("historical_unknown");
    expect(btts[0]?.metadata).toMatchObject({ capturedAtIsSynthetic: true });
  });

  it("skips an entire pair when one side is missing or invalid", () => {
    const row = parseLsOddsCsv(
      "serie-a.csv",
      `${HEADER}\n10869,06-02-16 18:00,Italy,Serie A,2015/2016,Bologna,Fiorentina,2,3,4,,12,1.25,4.2,1.73,2.21,2.5,1.55,4.5,1.2,0.00,2.24`
    )[0]!;
    const result = matchLsOddsRow(row, [
      {
        id: "football-data-co-uk:1",
        date: new Date("2016-02-06T17:00:00Z"),
        season: 2016,
        league: "Serie A",
        country: "Italy",
        homeTeam: "Bologna",
        awayTeam: "Fiorentina",
        providers: ["football-data-co-uk"]
      }
    ]);
    expect(result.status).toBe("matched");
    if (result.status !== "matched") return;
    const built = buildLsOddsSnapshots(row, result);
    expect(built.snapshots).toHaveLength(8);
    expect(built.snapshots.some((snapshot) => snapshot.market === "btts")).toBe(false);
    expect(built.snapshots.some((snapshot) => snapshot.lineValue === 0.5)).toBe(false);
    expect(built.issues.map((issue) => issue.reason).sort()).toEqual([
      "invalid_decimal_odds",
      "missing_side"
    ]);
  });
});

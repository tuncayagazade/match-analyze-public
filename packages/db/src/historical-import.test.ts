import { describe, expect, it } from "vitest";
import {
  assignHistoricalMatchIds,
  buildHistoricalTeamForms,
  parseHistoricalCsv,
  resolveHistoricalOdds
} from "./historical-import.js";

describe("historical import helpers", () => {
  it("parses recent rows with kickoff times and rich odds metadata", () => {
    const content = [
      "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR,Referee,HS,AS,HST,AST,HF,AF,HC,AC,HY,AY,HR,AR,B365H,B365D,B365A,MaxH,MaxD,MaxA,B365>2.5,B365<2.5,AHh,B365AHH,B365AHA,B365CH,B365CD,B365CA,B365C>2.5,B365C<2.5,AHCh,B365CAHH,B365CAHA",
      "E0,15/08/2025,20:00,Liverpool,Bournemouth,4,2,H,1,0,H,A Taylor,19,10,10,3,7,10,6,7,1,2,0,0,1.3,6,8.5,1.34,6.5,9.5,1.34,3.2,-1.5,1.83,2.03,1.29,6.25,9,1.32,3.05,-1.75,2.03,1.78"
    ].join("\n");

    const seeds = parseHistoricalCsv("E0 (1).csv", content);
    expect(seeds).toHaveLength(1);
    expect(seeds[0]?.league).toBe("Premier League");
    expect(seeds[0]?.leagueGroup).toBe("premier-league");
    expect(seeds[0]?.country).toBe("England");
    expect(seeds[0]?.season).toBe(2026);
    expect(seeds[0]?.kickoffAt.toISOString()).toBe("2025-08-15T20:00:00.000Z");
    expect(seeds[0]?.odds.some((item) => item.market === "1x2" && item.selection === "home")).toBe(true);
    expect(
      seeds[0]?.odds.some(
        (item) => item.market === "asian_handicap" && item.metadata.phase === "closing" && item.metadata.line === -1.75
      )
    ).toBe(true);
  });

  it("defers historical odds expansion until a match is imported", () => {
    const content = [
      "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,B365H,B365D,B365A",
      "E0,15/08/2025,20:00,Liverpool,Bournemouth,4,2,H,1.3,6,8.5"
    ].join("\n");

    const seeds = parseHistoricalCsv("E0 (1).csv", content, { deferOdds: true });

    expect(seeds[0]?.odds).toEqual([]);
    expect(resolveHistoricalOdds(seeds[0]!)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ market: "1x2", selection: "home", oddsValue: 1.3 })
      ])
    );
  });

  it("parses legacy rows without time and falls back to noon UTC", () => {
    const content = [
      "Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR,Referee,HS,AS,HST,AST,HF,AF,HC,AC,HY,AY,HR,AR,B365H,B365D,B365A,BbMxH,BbMxD,BbMxA,BbAvH,BbAvD,BbAvA",
      "E1,16/08/14,Blackburn,Cardiff,1,1,D,0,1,A,T Atkinson,10,12,4,5,11,9,6,4,2,3,0,0,2.4,3.3,2.9,2.52,3.4,3.2,2.31,3.22,2.95"
    ].join("\n");

    const seeds = parseHistoricalCsv("E1 (10).csv", content);
    expect(seeds).toHaveLength(1);
    expect(seeds[0]?.league).toBe("Championship");
    expect(seeds[0]?.season).toBe(2015);
    expect(seeds[0]?.kickoffAt.toISOString()).toBe("2014-08-16T12:00:00.000Z");
    expect(seeds[0]?.stats.homeShotsOnTarget).toBe(4);
  });

  it("maps non-English divisions to the correct league group and country", () => {
    const content = [
      "Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR",
      "D1,16/08/14,Bayern Munich,Wolfsburg,2,1,H,1,0,H"
    ].join("\n");

    const seeds = parseHistoricalCsv("D1 (1).csv", content);
    expect(seeds).toHaveLength(1);
    expect(seeds[0]?.league).toBe("Bundesliga");
    expect(seeds[0]?.leagueGroup).toBe("bundesliga");
    expect(seeds[0]?.country).toBe("Germany");
  });

  it("parses normalized World Cup rows with OddsHarvester provenance and direct BTTS odds", () => {
    const content = [
      "Div,Season,Date,Time,Stage,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR,Venue,City,VenueCountry,ResultBasis,SourceMatchUrl,SourceProvider,B365H,B365D,B365A,B365CH,B365CD,B365CA,B365CBTTSY,B365CBTTSN,B365C>2.5,B365C<2.5,AHCh,B365CAHH,B365CAHA",
      "WC,2002,30/06/2002,12:00,Final,Germany,Brazil,0,2,A,0,0,D,International Stadium,Yokohama,Japan,full_time_90,https://www.oddsportal.com/football/world/world-cup-2002/germany-brazil,oddsportal-oddsharvester,3.40,3.10,2.20,3.55,3.05,2.24,1.80,2.00,1.72,2.15,0.25,1.91,1.95"
    ].join("\n");

    const seeds = parseHistoricalCsv("World Cup/WC-2002.csv", content);
    const entries = buildHistoricalTeamForms(assignHistoricalMatchIds(seeds));
    const bttsYes = seeds[0]?.odds.find(
      (item) => item.market === "btts" && item.selection === "yes" && item.phase === "closing"
    );
    const bttsNo = seeds[0]?.odds.find(
      (item) => item.market === "btts" && item.selection === "no" && item.phase === "closing"
    );

    expect(seeds).toHaveLength(1);
    expect(seeds[0]).toMatchObject({
      sourceProvider: "oddsportal-oddsharvester",
      division: "WC",
      league: "FIFA World Cup",
      leagueId: "WC",
      leagueGroup: "world-cup",
      country: "World",
      season: 2002,
      venue: "International Stadium",
      venueCity: "Yokohama",
      venueCountry: "Japan",
      result: "L"
    });
    expect(seeds[0]?.stats.xgSource).toBe("derived-goals");
    expect(seeds[0]?.sourcePayload).toMatchObject({
      provider: "oddsportal-oddsharvester",
      normalized: {
        stage: "Final",
        resultBasis: "full_time_90",
        sourceMatchUrl: "https://www.oddsportal.com/football/world/world-cup-2002/germany-brazil"
      }
    });
    expect(entries[0]?.matchId).toBe("oddsportal-oddsharvester:wc:2002:20020630:germany:brazil");
    expect(entries[0]?.forms[0].provider).toBe("oddsportal-oddsharvester");
    expect(entries[0]?.forms[0].xgSource).toBe("derived-goals");
    expect(bttsYes?.source).toBe("oddsportal-oddsharvester:bet365");
    expect(bttsNo?.source).toBe("oddsportal-oddsharvester:bet365");
    expect(bttsYes?.fairProbability).toBeCloseTo(0.5263, 4);
    expect(bttsNo?.fairProbability).toBeCloseTo(0.4737, 4);
  });

  it("assigns stable ids and builds team form from prior matches only", () => {
    const content = [
      "Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR",
      "E0,01/08/25,Arsenal,Chelsea,2,0,H,1,0,H",
      "E0,08/08/25,Arsenal,Liverpool,1,1,D,1,0,H",
      "E0,15/08/25,Arsenal,Man City,0,1,A,0,0,D"
    ].join("\n");

    const entries = buildHistoricalTeamForms(assignHistoricalMatchIds(parseHistoricalCsv("E0 (1).csv", content)));
    expect(entries[0]?.matchId).toContain("football-data-co-uk:e0:2026:20250801:arsenal:chelsea");
    expect(entries[1]?.forms[0].last5Results).toEqual(["W"]);
    expect(entries[2]?.forms[0].last5Results).toEqual(["W", "D"]);
    expect(entries[2]?.forms[0].avgGoalsScored).toBe(1.5);
    expect(entries[2]?.forms[0].strengthRating).toBeCloseTo(0.6667, 4);
  });

  it("carries prior team form across domestic and UEFA competition boundaries", () => {
    const domestic = [
      "Div,Date,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR",
      "E0,01/09/24,Arsenal,Chelsea,2,0,H,1,0,H"
    ].join("\n");
    const championsLeague = [
      "Saison,Championat,Date,Heure,\u00C9quipe Domicile,Score Domicile,Score Ext\u00E9rieur,\u00C9quipe Ext\u00E9rieur,Cote 1,Cote X,Cote 2,Gangnant",
      "2024-2025,europe/champions-league,17 Sep 2024  - League phase,20:00,Arsenal,1,0,PSG,1.80,3.80,4.50,1"
    ].join("\n");

    const entries = buildHistoricalTeamForms(
      assignHistoricalMatchIds([
        ...parseHistoricalCsv("E0.csv", domestic),
        ...parseHistoricalCsv("ucl_matches_data.csv", championsLeague)
      ])
    );

    expect(entries[0]?.division).toBe("E0");
    expect(entries[1]?.division).toBe("CL");
    expect(entries[1]?.forms[0]).toMatchObject({
      teamName: "Arsenal",
      last5Results: ["W"],
      avgGoalsScored: 2,
      avgGoalsConceded: 0,
      xgSampleSize: 1
    });
  });

  it("skips invalid decimal odds at or below 1 during historical import", () => {
    const content = [
      "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR,Referee,HS,AS,HST,AST,HF,AF,HC,AC,HY,AY,HR,AR,B365H,B365D,B365A,B365>2.5,B365<2.5,AHh,B365AHH,B365AHA,B365CH,B365CD,B365CA,B365C>2.5,B365C<2.5,AHCh,B365CAHH,B365CAHA",
      "E0,15/08/2025,20:00,Liverpool,Bournemouth,4,2,H,1,0,H,A Taylor,19,10,10,3,7,10,6,7,1,2,0,0,1.3,6,8.5,1.34,0.95,-1.5,1.83,2.03,1.29,6.25,9,1.00,3.05,-1.75,2.03,1.78"
    ].join("\n");

    const seeds = parseHistoricalCsv("E0 (1).csv", content);
    const openingUnder = seeds[0]?.odds.find(
      (item) =>
        item.market === "ou_2_5" &&
        item.selection === "under" &&
        item.metadata.phase === "preclose" &&
        item.bookmaker === "bet365"
    );
    const closingOver = seeds[0]?.odds.find(
      (item) =>
        item.market === "ou_2_5" &&
        item.selection === "over" &&
        item.metadata.phase === "closing" &&
        item.bookmaker === "bet365"
    );

    expect(openingUnder).toBeUndefined();
    expect(closingOver).toBeUndefined();
  });

  it("normalizes fair probabilities for two-way totals markets", () => {
    const content = [
      "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HTR,Referee,HS,AS,HST,AST,HF,AF,HC,AC,HY,AY,HR,AR,B365H,B365D,B365A,B365>2.5,B365<2.5,AHh,B365AHH,B365AHA",
      "E0,15/08/2025,20:00,Liverpool,Bournemouth,4,2,H,1,0,H,A Taylor,19,10,10,3,7,10,6,7,1,2,0,0,1.3,6,8.5,1.80,2.00,-1.5,1.83,2.03"
    ].join("\n");

    const seeds = parseHistoricalCsv("E0 (1).csv", content);
    const over = seeds[0]?.odds.find(
      (item) =>
        item.market === "ou_2_5" &&
        item.selection === "over" &&
        item.metadata.phase === "preclose" &&
        item.bookmaker === "bet365"
    );
    const under = seeds[0]?.odds.find(
      (item) =>
        item.market === "ou_2_5" &&
        item.selection === "under" &&
        item.metadata.phase === "preclose" &&
        item.bookmaker === "bet365"
    );

    expect(over?.impliedProbability).toBeCloseTo(0.5556, 4);
    expect(under?.impliedProbability).toBeCloseTo(0.5, 4);
    expect(over?.fairProbability).toBeCloseTo(0.5263, 4);
    expect(under?.fairProbability).toBeCloseTo(0.4737, 4);
    expect((over?.fairProbability ?? 0) + (under?.fairProbability ?? 0)).toBeCloseTo(1, 4);
    expect(over?.fairProbability).toBeLessThanOrEqual(1);
    expect(under?.fairProbability).toBeLessThanOrEqual(1);
  });

  it("detects the UCL CSV schema, extracts stage metadata, and emits closing 1x2 odds only", () => {
    const content = [
      "Saison,Championat,Date,Heure,\u00C9quipe Domicile,Score Domicile,Score Ext\u00E9rieur,\u00C9quipe Ext\u00E9rieur,Cote 1,Cote X,Cote 2,Gangnant",
      "2024-2025,europe/champions-league,23 Oct 2024  - League phase,20:00,RB Leipzig,0,1,Liverpool,3.62,3.81,2.02,2"
    ].join("\n");

    const seeds = parseHistoricalCsv("ucl_matches_data.csv", content);

    expect(seeds).toHaveLength(1);
    expect(seeds[0]).toMatchObject({
      division: "CL",
      league: "UEFA Champions League",
      leagueId: "CL",
      leagueGroup: "champions-league",
      country: "Europe",
      season: 2025,
      result: "L"
    });
    expect(seeds[0]?.kickoffAt.toISOString()).toBe("2024-10-23T20:00:00.000Z");
    expect(seeds[0]?.stats).toMatchObject({
      homeGoals: 0,
      awayGoals: 1,
      homeShots: null,
      awayShots: null,
      homeCorners: null,
      awayCorners: null,
      xgSource: null
    });
    expect(seeds[0]?.odds).toHaveLength(3);
    expect(seeds[0]?.odds.every((item) => item.market === "1x2")).toBe(true);
    expect(seeds[0]?.odds.every((item) => item.phase === "closing")).toBe(true);
    expect(seeds[0]?.odds.every((item) => item.source === "football-data-co-uk:ucl-csv")).toBe(true);
    expect(seeds[0]?.odds.every((item) => item.bookmaker === "ucl-csv")).toBe(true);
    expect(seeds[0]?.sourcePayload).toMatchObject({
      normalized: {
        stage: "League phase",
        competitionSlug: "europe/champions-league",
        parsedDate: "23 Oct 2024"
      }
    });
  });

  it("maps UCL winner codes into home-draw-away results and derived-goals team form labels", () => {
    const content = [
      "Saison,Championat,Date,Heure,\u00C9quipe Domicile,Score Domicile,Score Ext\u00E9rieur,\u00C9quipe Ext\u00E9rieur,Cote 1,Cote X,Cote 2,Gangnant",
      "2024-2025,europe/champions-league,17 Sep 2024  - League phase,20:00,Real Madrid,3,1,Stuttgart,1.40,5.10,7.20,1",
      "2024-2025,europe/champions-league,01 Oct 2024  - League phase,20:00,Arsenal,2,2,PSG,2.10,3.55,3.30,0",
      "2024-2025,europe/champions-league,22 Oct 2024  - League phase,20:00,RB Leipzig,0,1,Liverpool,3.62,3.81,2.02,2"
    ].join("\n");

    const entries = buildHistoricalTeamForms(assignHistoricalMatchIds(parseHistoricalCsv("ucl_matches_data.csv", content)));

    expect(entries[0]?.result).toBe("W");
    expect(entries[1]?.result).toBe("D");
    expect(entries[2]?.result).toBe("L");
    expect(entries[2]?.forms[0].xgSource).toBe("derived-goals");
    expect(entries[2]?.forms[1].xgSource).toBe("derived-goals");
  });

  it("detects the UEL CSV schema and tags Europa League rows with UEL metadata", () => {
    const content = [
      "Saison,Championat,Date,Heure,\u00C9quipe Domicile,Score Domicile,Score Ext\u00E9rieur,\u00C9quipe Ext\u00E9rieur,Cote 1,Cote X,Cote 2,Gangnant",
      "2010-2011,europe/europa-league,18 May 2011  - Play Offs,19:45,FC Porto,1,0,Braga,1.5,4.06,6.83,1"
    ].join("\n");

    const seeds = parseHistoricalCsv("uel_matches.csv", content);
    const entries = buildHistoricalTeamForms(assignHistoricalMatchIds(seeds));

    expect(seeds).toHaveLength(1);
    expect(seeds[0]).toMatchObject({
      division: "EL",
      league: "UEFA Europa League",
      leagueId: "EL",
      leagueGroup: "europa-league",
      country: "Europe",
      result: "W"
    });
    expect(seeds[0]?.odds.every((item) => item.source === "football-data-co-uk:uel-csv")).toBe(true);
    expect(seeds[0]?.odds.every((item) => item.bookmaker === "uel-csv")).toBe(true);
    expect(entries[0]?.forms[0].xgSource).toBe("derived-goals");
    expect(entries[0]?.forms[1].xgSource).toBe("derived-goals");
    expect(seeds[0]?.sourcePayload).toMatchObject({
      normalized: {
        stage: "Play Offs",
        competitionSlug: "europe/europa-league",
        parsedDate: "18 May 2011"
      }
    });
  });

  it("skips incomplete UCL rows with missing scores or winner codes", () => {
    const content = [
      "Saison,Championat,Date,Heure,\u00C9quipe Domicile,Score Domicile,Score Ext\u00E9rieur,\u00C9quipe Ext\u00E9rieur,Cote 1,Cote X,Cote 2,Gangnant",
      "2004-2005,europe/champions-league,12 Apr 2005  - Play Offs,19:45,Inter,N/A,N/A,AC Milan,2.65,2.97,2.79,",
      "2024-2025,europe/champions-league,22 Oct 2024  - League phase,20:00,Arsenal,1,0,Shakhtar Donetsk,1.13,9.5,22.53,1"
    ].join("\n");

    const seeds = parseHistoricalCsv("ucl_matches_data.csv", content);

    expect(seeds).toHaveLength(1);
    expect(seeds[0]?.homeTeam).toBe("Arsenal");
  });
});

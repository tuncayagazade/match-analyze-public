import { describe, expect, it } from "vitest";
import {
  AdminScrapeTargetsResponseSchema,
  AdminSystemStatusResponseSchema,
  AnalysisResultSchema,
  AuthRegisterSchema,
  BetRecommendationSchema,
  ClosingLineValueReportSchema,
  ClosingLineValueStatsSchema,
  ExplanationPanelSchema,
  JointMarketReportSchema,
  PredictionPanelSchema,
  ExternalPredictionContextSchema,
  GoalkeeperContextSchema,
  H2HContextSchema,
  HandicapReportSchema,
  MatchContextSchema,
  MatchSearchQuerySchema,
  MatchSearchResponseSchema,
  MatchWeatherContextSchema,
  PlaceDemoBetSchema,
  PredictionFeatureSummarySchema,
  ProbabilityModelSchema,
  ScrapeProviderContextSchema,
  TeamIntelligenceSnapshotSchema,
  TravelLoadSchema
} from "./index.js";

describe("analysis result contract", () => {
  it("retains the corrected score distribution and its model provenance", () => {
    const parsed = ProbabilityModelSchema.parse({
      kind: "dixon_coles", homeLambda: 1.5, awayLambda: 1.2, rho: -0.06,
      matrixMass: 1, effectiveSampleSize: 20,
      scoreShapeVersion: "astra-score-shape-v1",
      scoreMatrix: [[0.1, 0.2], [0.3, 0.4]]
    });
    expect(parsed.scoreShapeVersion).toBe("astra-score-shape-v1");
    expect(parsed.scoreMatrix).toEqual([[0.1, 0.2], [0.3, 0.4]]);
    expect(() => ProbabilityModelSchema.parse({ ...parsed, scoreMatrix: [[-0.1]] })).toThrow();
  });
  it("accepts optional Asian handicap report and recommendation markets", () => {
    const report = HandicapReportSchema.parse({
      lineValue: -0.5,
      marketAvailable: true,
      selections: [
        {
          selection: "home",
          label: "Arsenal -0.5",
          lineValue: -0.5,
          modelProbability: 0.58,
          averageOdds: 1.92,
          marketFairProbability: 0.51,
          edge: 0.07,
          expectedValue: 0.1136
        }
      ]
    });
    const recommendation = BetRecommendationSchema.parse({
      id: "asian_handicap_home_-0.50",
      status: "no_play",
      market: "asian_handicap",
      selection: "home",
      label: "No bet",
      lineValue: -0.5,
      averageOdds: 1.92,
      modelProbability: 0.58,
      marketFairProbability: 0.51,
      edge: 0.07,
      expectedValue: 0.1136,
      confidence: 0.44,
      rationale: [],
      riskNotes: ["probability_base_not_ready_for_handicap"]
    });
    const clvReport = ClosingLineValueReportSchema.parse({
      generatedAt: "2026-05-29T12:00:00.000Z",
      sampleSize: 0,
      global: emptyClvStats(),
      markets: [{ market: "asian_handicap", ...emptyClvStats() }]
    });

    expect(report.selections[0]?.selection).toBe("home");
    expect(recommendation.market).toBe("asian_handicap");
    expect(clvReport.markets[0]?.market).toBe("asian_handicap");
  });

  it("accepts optional low-impact crowd and logistics context fields", () => {
    const weather = MatchWeatherContextSchema.parse({
      summary: "clear",
      venueCapacity: 60000,
      attendance: 54000,
      occupancyPct: 0.9,
      crowdRestriction: "limited capacity",
      isBehindClosedDoors: false,
      isSameStadiumDerby: false
    });
    const travel = TravelLoadSchema.parse({
      distanceKm: 1200,
      awayStreak: 1,
      matchesLast7Days: 2,
      matchesLast14Days: 4,
      midweekLoad: 0.3,
      continentalLoad: 0,
      travelStressIndex: 0.24,
      congestionIndex: 0.4,
      timeZonesCrossed: 2.2,
      eastwardHours: 2.2
    });
    const match = MatchContextSchema.parse({
      matchId: "api-football:1",
      kickoffAt: "2026-03-27T16:00:00.000Z",
      kickoffTimezone: "Europe/Istanbul",
      kickoffLocalHour: 19,
      league: "Premier League",
      leagueId: "39",
      country: "England",
      season: 2025,
      status: "NS",
      venue: "Anfield",
      venueCity: "Liverpool",
      venueCountry: "England",
      referee: "Jane Doe",
      weather,
      homeTeam: { id: "1", name: "Liverpool" },
      awayTeam: { id: "2", name: "Arsenal" },
      source: {
        provider: "api-football",
        externalMatchId: "1",
        lastSyncedAt: null,
        dataState: "fresh"
      },
      coverage: { baseData: "fresh", form: "partial" },
      form: []
    });

    expect(weather.occupancyPct).toBe(0.9);
    expect(travel.eastwardHours).toBe(2.2);
    expect(match.kickoffLocalHour).toBe(19);
  });

  it("accepts API-Football enrichment metadata in scrape provider context", () => {
    const context = ScrapeProviderContextSchema.parse({
      sources: [
        {
          provider: "api-football",
          externalMatchId: "1540873",
          dataState: "fresh",
          externalPrediction: {
            provider: "api-football",
            comparisonOnly: true,
            winnerName: "Aston Villa"
          }
        }
      ],
      teamSeasonMetrics: [
        {
          teamSide: "home",
          teamId: "66",
          teamName: "Aston Villa",
          xgFor: 1.7,
          xgAgainst: 1.1,
          sampleSize: 20,
          source: "api-football-team-statistics",
          topPlayers: [
            {
              playerName: "Ollie Watkins",
              teamName: "Aston Villa",
              position: "Attacker",
              kind: "scorer",
              rank: 1,
              score: 0.82,
              goals: 14
            }
          ],
          teamProfile: {
            attackRating: 0.7,
            defenseRating: 0.6,
            tempoRating: 0.55,
            aggressionRating: 0.4,
            setPieceRating: 0.45
          }
        }
      ],
      lineupHistory: {
        home: [
          {
            teamSide: "home",
            playerName: "Ollie Watkins",
            position: "F",
            started: true,
            minutesPlayed: 88,
            matchDate: "2026-05-01T19:00:00.000Z",
            matchId: "api-football:1",
            source: "api-football",
            metadata: {
              fixturePlayerStats: {
                rating: 8.1,
                goals: 1
              }
            }
          }
        ],
        away: []
      }
    });

    expect(context.teamSeasonMetrics[0]?.topPlayers[0]?.playerName).toBe("Ollie Watkins");
    expect(context.sources[0]?.externalPrediction?.winnerName).toBe("Aston Villa");
  });

  it("accepts normalized API-Football prediction advisory context", () => {
    const prediction = ExternalPredictionContextSchema.parse({
      provider: "api-football",
      fixtureId: "1540873",
      probabilities: {
        home: 0.54,
        draw: 0.25,
        away: 0.21
      },
      comparison: {
        attackHome: 0.63,
        attackAway: 0.37,
        defenseHome: 0.58,
        defenseAway: 0.42,
        formHome: 0.61,
        formAway: 0.39,
        totalHome: 0.59,
        totalAway: 0.41
      },
      impactMode: "advisory"
    });

    expect(prediction.provider).toBe("api-football");
    expect(prediction.comparison?.attackHome).toBe(0.63);
  });

  it("accepts the dashboard-ready result payload", () => {
    const parsed = AnalysisResultSchema.parse({
      jobId: "job-123",
      matchId: "api-football:1",
      summary: "Home side holds a moderate edge.",
      confidenceScore: 0.64,
      winnerPrediction: {
        home: 0.51,
        draw: 0.24,
        away: 0.25
      },
      markets: {
        over_2_5: 0.58
      },
      match: {
        matchId: "api-football:1",
        kickoffAt: "2026-03-27T16:00:00.000Z",
        kickoffTimezone: "UTC",
        league: "Premier League",
        leagueId: "39",
        country: "England",
        season: 2025,
        status: "NS",
        venue: "Anfield",
        venueCity: "Liverpool",
        venueCountry: "England",
        referee: "Jane Doe",
        homeTeam: {
          id: "1",
          name: "Liverpool"
        },
        awayTeam: {
          id: "2",
          name: "Chelsea"
        },
        source: {
          provider: "api-football",
          externalMatchId: "1",
          lastSyncedAt: "2026-03-27T14:00:00.000Z",
          dataState: "fresh"
        },
        coverage: {
          baseData: "fresh",
          form: "fresh"
        },
        form: [
          {
            teamId: "1",
            teamName: "Liverpool",
            homeAwayFlag: "home",
            last5Results: ["W", "W", "D", "W", "L"],
            avgGoalsScored: 1.8,
            avgGoalsConceded: 0.9,
            strengthRating: 0.72,
            xgFor: 1.74,
            xgAgainst: 0.92,
            xgDiff: 0.82,
            xgSource: "proxy-shots",
            syncedAt: "2026-03-27T13:00:00.000Z",
            provider: "api-football",
            dataState: "fresh"
          },
          {
            teamId: "2",
            teamName: "Chelsea",
            homeAwayFlag: "away",
            last5Results: ["W", "D", "L", "W", "W"],
            avgGoalsScored: 1.4,
            avgGoalsConceded: 1.1,
            strengthRating: 0.61,
            xgFor: 1.39,
            xgAgainst: 1.14,
            xgDiff: 0.25,
            xgSource: "proxy-shots",
            syncedAt: "2026-03-27T13:00:00.000Z",
            provider: "api-football",
            dataState: "fresh"
          }
        ]
      },
      intelligence: {
        injuries: ["Liverpool: Starting left-back doubtful"],
        suspensions: [],
        lineups: ["Liverpool expected 4-3-3"],
        formNotes: ["Liverpool creating higher-quality chances in the last five"],
        home: {
          teamId: "1",
          teamName: "Liverpool",
          absences: [],
          rotationRisk: 0.12,
          restDays: 6,
          motivation: 1.2,
          lineupConfidence: 0.82,
          tacticalNotes: ["Strong home pressing."],
          teamProfile: {
            attackRating: 0.82,
            defenseRating: 0.76,
            tempoRating: 0.74,
            aggressionRating: 0.48,
            setPieceRating: 0.68,
            crossingReliance: 0.56,
            aerialReliance: 0.51,
            shortPassingReliance: 0.72
          },
          availabilityPenalty: 0
        },
        away: {
          teamId: "2",
          teamName: "Chelsea",
          absences: [
            {
              playerName: "Key Center Back",
              position: "CB",
              status: "doubtful",
              impactScore: 0.34,
              sourceImpactScore: 0.28,
              playerImportanceScore: 0.67,
              keyPlayerTier: "important",
              seasonAppearances: 22,
              seasonMinutesPlayed: 1980,
              marketValueEur: 28000000,
              note: "Late fitness test."
            }
          ],
          rotationRisk: 0.22,
          restDays: 4,
          motivation: 0.8,
          lineupConfidence: 0.73,
          tacticalNotes: ["Likely more conservative away setup."],
          teamProfile: {
            attackRating: 0.66,
            defenseRating: 0.64,
            tempoRating: 0.65,
            aggressionRating: 0.46,
            setPieceRating: 0.58,
            crossingReliance: 0.52,
            aerialReliance: 0.49,
            shortPassingReliance: 0.63
          },
          availabilityPenalty: -0.187
        },
        provider: "scraper-service",
        dataState: "fresh",
        collectedAt: "2026-03-27T14:10:00.000Z",
        warnings: [],
        sourceHealth: [
          {
            provider: "api-football",
            endpoint: "injuries",
            status: "degraded",
            message: "Team news endpoint returned a partial response.",
            capturedAt: "2026-03-27T14:10:00.000Z"
          }
        ]
      },
      odds: {
        snapshots: [
          {
            source: "bet365",
            market: "1x2",
            selection: "home",
            oddsValue: 1.8,
            impliedProbability: 0.56,
            fairProbability: 0.5217
          }
        ],
        provider: "scraper-service",
        dataState: "partial",
        collectedAt: "2026-03-27T14:11:00.000Z",
        warnings: ["One bookmaker adapter timed out."],
        sourceHealth: [
          {
            provider: "the-odds-api",
            endpoint: "event-markets",
            status: "down",
            message: "Event-market discovery failed; using core markets only.",
            capturedAt: "2026-03-27T14:11:00.000Z"
          }
        ]
      },
      historical: {
        items: [
          {
            id: "historic-1",
            league: "Premier League",
            homeTeam: "Liverpool",
            awayTeam: "Arsenal",
            similarity: 0.62,
            result: "home",
            homeGoals: 2,
            awayGoals: 1,
            totalGoals: 3,
            totalCorners: 10,
            totalCards: 4,
            homeOdds: 1.82,
            drawOdds: 3.45,
            awayOdds: 4.2,
            oddsDistance: 0.06
          }
        ]
      },
      prediction: {
        confidenceScore: 0.64,
        dataQualityScore: 0.78,
        winnerPrediction: {
          home: 0.51,
          draw: 0.24,
          away: 0.25
        },
        markets: {
          over_2_5: 0.58
        },
        modelVersion: "JJ-forecast v1.0 preview",
        calibrationVersion: "default-v1",
        confidenceComponents: {
          calibratedReliability: 0.78,
          sharpness: 0.74,
          localBrierSkill: 0.64,
          forecastBrierSkill: 0.64,
          marketEdgeSkill: 0.07,
          expectedResolution: 0.18,
          reliabilityConfidence: 0.86,
          calibrationError: 0.03,
          dataQuality: 0.81,
          historicalCoverage: 0.62
        },
        featureSummary: {
          historicalMatchCount: 1,
          missingBlocks: [],
          derivedBlocks: [],
          agreementSignals: ["form:home", "historical:home", "odds:home"],
          sourceState: "fresh",
          oddsBasis: "live",
          similarityBasis: "live_odds",
          homeFormScore: 0.88,
          awayFormScore: 0.51,
          homeAvailabilityPenalty: 0,
          awayAvailabilityPenalty: -0.187,
          homeRotationRisk: 0.12,
          awayRotationRisk: 0.22,
          restEdge: 0.04,
          motivationEdge: 0.024,
          historicalEdge: 0.18,
          oddsEdge: 0,
          avgHomeImpliedProbability: 0.56,
          avgDrawImpliedProbability: 0.28,
          avgAwayImpliedProbability: 0.25
        },
        expectedGoals: {
          home: 1.62,
          away: 1.01,
          total: 2.63
        },
        marketConfidence: {
          winner: 0.64,
          goals: 0.58,
          btts: 0.57,
          corners: 0.5,
          cards: 0.5
        },
        probabilityModel: {
          kind: "dixon_coles",
          homeLambda: 1.62,
          awayLambda: 1.01,
          rho: -0.06,
          matrixMass: 0.9995,
          effectiveSampleSize: 1
        },
        historicalSummary: {
          sampleSize: 1,
          homeWinRate: 1,
          drawRate: 0,
          awayWinRate: 0,
          avgTotalGoals: 3,
          avgTotalCorners: 10,
          avgTotalCards: 4
        },
        breakdown: {
          homePower: 1.16,
          awayPower: 0.72,
          drawScore: 0.29,
          powerDiff: 0.44,
          contributions: [
            {
              key: "home_form",
              label: "Home form score",
              side: "home",
              value: 0.88,
              effect: 0.88,
              note: null
            }
          ]
        },
        scorelinePrediction: {
          homeGoals: 2,
          awayGoals: 1,
          probability: 0.1024
        },
        marketReport: {
          over25: 0.58,
          btts: 0.57,
          totalGoals: 2.63,
          totalCorners: 9.8,
          totalCards: 4.2
        },
        calibrationDiagnostics: {
          winner: {
            market: "winner",
            rawProbability: 0.51,
            calibratedProbability: 0.52,
            reliabilityProbability: 0.54,
            calibrationError: 0.02,
            expectedCalibrationError: 0.065,
            temperature: 0.94,
            forecastBrierSkill: 0.34,
            marketEdgeSkill: 0.07,
            sampleSize: 68,
            effectiveSampleSize: 31,
            shrinkageWeight: 0.62
          },
          over25: {
            market: "over25",
            rawProbability: 0.57,
            calibratedProbability: 0.58,
            reliabilityProbability: 0.59,
            calibrationError: 0.01,
            expectedCalibrationError: 0.07,
            temperature: 0.96,
            forecastBrierSkill: 0.31,
            marketEdgeSkill: 0.05
          },
          btts: {
            market: "btts",
            rawProbability: 0.56,
            calibratedProbability: 0.57,
            reliabilityProbability: 0.58,
            calibrationError: 0.01,
            expectedCalibrationError: 0.075,
            temperature: 0.98,
            forecastBrierSkill: 0.27,
            marketEdgeSkill: 0.04
          }
        },
        rankedHistoricalMatches: [
          {
            id: "historic-1",
            league: "Premier League",
            homeTeam: "Liverpool",
            awayTeam: "Arsenal",
            similarity: 0.62,
            result: "home",
            homeGoals: 2,
            awayGoals: 1,
            totalGoals: 3,
            totalCorners: 10,
            totalCards: 4,
            homeOdds: 1.82,
            drawOdds: 3.45,
            awayOdds: 4.2,
            oddsDistance: 0.06
          }
        ]
      },
      explanation: {
        summary: "Liverpool have the stronger home form profile.",
        reasons: ["Home form is stronger than the away profile.", "Odds still lean to the home side."]
      },
      sourceCoverage: {
        baseData: "fresh",
        form: "fresh",
        intelligence: "fresh",
        odds: "partial"
      },
      dataFreshness: {
        provider: "api-football",
        lastSyncedAt: "2026-03-27T14:00:00.000Z",
        formSyncedAt: "2026-03-27T13:00:00.000Z",
        intelligenceCollectedAt: "2026-03-27T14:10:00.000Z",
        oddsCollectedAt: "2026-03-27T14:11:00.000Z"
      },
      warnings: ["One bookmaker adapter timed out."],
      generatedAt: "2026-03-27T14:12:00.000Z"
    });

    expect(parsed.prediction.modelVersion).toBe("JJ-forecast v1.0 preview");
    expect(parsed.historical.items).toHaveLength(1);
    expect(parsed.explanation.detailedAnalysis).toBeNull();
    expect(parsed.explanation.betRecommendation).toBeNull();
    expect(parsed.explanation.betRecommendations).toEqual([]);
  });

  it("accepts final explanation analysis and bet recommendation fields", () => {
    const explanation = ExplanationPanelSchema.parse({
      summary: "Home pressure is meaningful, but the price is still the gate.",
      reasons: ["Home xG and market shape agree.", "Odds freshness is confirmed."],
      detailedAnalysis: {
        verdict: "The model leans home, with enough odds support to keep the read live.",
        keySignals: ["Home attack rate is stronger.", "Market movement is stable."],
        marketRead: ["Home 1X2 carries the cleanest edge."],
        uncertaintyNotes: ["Lineup certainty is not perfect."]
      },
      betRecommendation: {
        id: "1x2_home",
        status: "play",
        market: "1x2",
        selection: "home",
        label: "Liverpool",
        lineValue: null,
        averageOdds: 2.1,
        modelProbability: 0.52,
        marketFairProbability: 0.46,
        edge: 0.06,
        expectedValue: 0.092,
        confidence: 0.64,
        rationale: ["The candidate clears edge and EV thresholds."],
        riskNotes: ["Recheck odds before acting."]
      },
      betRecommendations: [
        {
          id: "1x2_home",
          status: "play",
          market: "1x2",
          selection: "home",
          label: "Liverpool",
          lineValue: null,
          averageOdds: 2.1,
          modelProbability: 0.52,
          marketFairProbability: 0.46,
          edge: 0.06,
          expectedValue: 0.092,
          confidence: 0.64,
          rationale: ["The candidate clears edge and EV thresholds."],
          riskNotes: ["Recheck odds before acting."]
        },
        {
          id: "goals_total_over_2_5",
          status: "play",
          market: "goals_total",
          selection: "over",
          label: "Over 2.5 goals",
          lineValue: 2.5,
          averageOdds: 1.95,
          modelProbability: 0.56,
          marketFairProbability: 0.5,
          edge: 0.06,
          expectedValue: 0.092,
          confidence: 0.61,
          rationale: ["The candidate clears edge and EV thresholds."],
          riskNotes: ["Recheck odds before acting."]
        }
      ]
    });

    expect(explanation.betRecommendation?.status).toBe("play");
    expect(explanation.betRecommendations).toHaveLength(2);
    expect(explanation.detailedAnalysis?.marketRead).toContain("Home 1X2 carries the cleanest edge.");
  });
});

function emptyClvStats() {
  return {
    sampleSize: 0,
    clvMean: null,
    clvHitRate: null,
    averageEntryOdds: null,
    averageClosingOdds: null,
    averageEntryEdge: null,
    averageClosingEdge: null,
    edgeRetentionRate: null,
    roi: null,
    winRate: null
  };
}

describe("match search contracts", () => {
  it("coerces safe pagination defaults and caps the page size", () => {
    expect(MatchSearchQuerySchema.parse({ league: "Premier League" })).toMatchObject({
      league: "Premier League",
      limit: 25,
      offset: 0
    });
    expect(MatchSearchQuerySchema.parse({ limit: "50", offset: "10" })).toMatchObject({
      limit: 50,
      offset: 10
    });
    expect(() => MatchSearchQuerySchema.parse({ limit: "51" })).toThrow();
  });

  it("accepts optional search pagination in responses", () => {
    const response = MatchSearchResponseSchema.parse({
      items: [],
      pagination: {
        limit: 25,
        offset: 0,
        hasMore: false
      }
    });

    expect(response.pagination?.hasMore).toBe(false);
  });
});

describe("demo bet contracts", () => {
  it("accepts explicit no-play manual override placement input", () => {
    const input = PlaceDemoBetSchema.parse({
      jobId: "job-1",
      recommendationId: "1x2_away",
      stake: 2,
      allowNoPlay: true
    });

    expect(input.allowNoPlay).toBe(true);
  });
});

describe("medium-gap optional contracts", () => {
  it("accepts competition state on provider and intelligence payloads", () => {
    const competitionState = {
      tablePosition: 1,
      points: 76,
      matchesPlayed: 34,
      gamesRemaining: 4,
      pointsToTitle: 0,
      pointsToEurope: 0,
      pointsToSafety: 0,
      pressureType: "title",
      mustWinIndex: 0.92,
      deadRubber: false,
      rotationIncentive: 0.01
    };

    const providerContext = ScrapeProviderContextSchema.parse({
      sources: [],
      teamSeasonMetrics: [],
      teamContext: {
        home: {
          teamSide: "home",
          teamName: "Arsenal",
          competitionState,
          motivation: 1.3
        },
        away: null
      },
      lineupHistory: { home: [], away: [] }
    });

    expect(providerContext.teamContext.home?.competitionState?.pressureType).toBe("title");

    const teamSnapshot = TeamIntelligenceSnapshotSchema.parse({
      teamId: "arsenal",
      teamName: "Arsenal",
      absences: [],
      rotationRisk: 0.08,
      restDays: 5,
      motivation: 1.3,
      lineupConfidence: 0.8,
      tacticalNotes: [],
      teamProfile: {
        attackRating: 0.78,
        defenseRating: 0.74,
        tempoRating: 0.68,
        aggressionRating: 0.48,
        setPieceRating: 0.62
      },
      availabilityPenalty: 0,
      competitionState
    });

    expect(teamSnapshot.competitionState?.mustWinIndex).toBe(0.92);
  });

  it("accepts medium-gap feature summary fields while keeping old fields required", () => {
    const summary = PredictionFeatureSummarySchema.parse({
      historicalMatchCount: 0,
      missingBlocks: [],
      derivedBlocks: [],
      agreementSignals: [],
      sourceState: "fresh",
      oddsBasis: "derived",
      similarityBasis: "derived_odds",
      homeFormScore: 0,
      awayFormScore: 0,
      homeAvailabilityPenalty: 0,
      awayAvailabilityPenalty: 0,
      homeRotationRisk: 0,
      awayRotationRisk: 0,
      restEdge: 0,
      motivationEdge: 0,
      competitionStateEdge: 0.018,
      competitionGoalsAdjustment: 0.02,
      historicalEdge: 0,
      oddsEdge: 0,
      avgHomeImpliedProbability: 0,
      avgDrawImpliedProbability: 0,
      avgAwayImpliedProbability: 0,
      venueHomeEdge: 0.012,
      venueCardsAdjustment: 0.01,
      setPieceGoalAdjustment: 0.02,
      setPieceCornerAdjustment: 0.03,
      penaltyGoalAdjustment: 0.01,
      marketResidualGate: 1,
      xgResultsReversionEdge: -0.012,
      xgResultsGoalsAdjustment: -0.006,
      xgResultsConfidence: 0.74,
      refereeCrowdBiasAdjustment: 0,
      varPenaltyAdjustment: 0.004,
      refereePenaltyConfidence: 0.62
    });

    expect(summary.marketResidualGate).toBe(1);
    expect(summary.setPieceCornerAdjustment).toBe(0.03);
    expect(summary.xgResultsConfidence).toBe(0.74);
    expect(summary.refereePenaltyConfidence).toBe(0.62);
  });

  it("accepts missing referee per-match rates from partial provider coverage", () => {
    const summary = PredictionFeatureSummarySchema.parse({
      historicalMatchCount: 0,
      missingBlocks: [],
      derivedBlocks: [],
      agreementSignals: [],
      sourceState: "fresh",
      oddsBasis: "derived",
      similarityBasis: "derived_odds",
      homeFormScore: 0,
      awayFormScore: 0,
      homeAvailabilityPenalty: 0,
      awayAvailabilityPenalty: 0,
      homeRotationRisk: 0,
      awayRotationRisk: 0,
      restEdge: 0,
      motivationEdge: 0,
      historicalEdge: 0,
      oddsEdge: 0,
      avgHomeImpliedProbability: 0,
      avgDrawImpliedProbability: 0,
      avgAwayImpliedProbability: 0,
      refereeFoulsPerMatch: null,
      refereePenaltiesPerMatch: null,
      refereeHomeBiasAdjustment: 0
    });

    expect(summary.refereeFoulsPerMatch).toBeNull();
    expect(summary.refereePenaltiesPerMatch).toBeNull();
  });

  it("accepts travel load, tactical matchup, and regime state on intelligence snapshot", () => {
    const snapshot = TeamIntelligenceSnapshotSchema.parse({
      teamId: "liverpool",
      teamName: "Liverpool",
      absences: [],
      rotationRisk: 0.08,
      restDays: 5,
      motivation: 1.2,
      lineupConfidence: 0.8,
      tacticalNotes: [],
      teamProfile: {
        attackRating: 0.78,
        defenseRating: 0.74,
        tempoRating: 0.68,
        aggressionRating: 0.48,
        setPieceRating: 0.62
      },
      availabilityPenalty: 0,
      travelLoad: {
        distanceKm: 480.5,
        awayStreak: 2,
        matchesLast7Days: 3,
        matchesLast14Days: 5,
        midweekLoad: 0.7,
        continentalLoad: 0.0,
        travelStressIndex: 0.28,
        congestionIndex: 0.6
      },
      tacticalMatchup: {
        tempoMismatch: 0.45,
        crossingAerialEdge: 0.12,
        aggressionEdge: -0.35,
        shortPassingTempoFit: -0.08,
        setPieceAerialEdge: 0.18,
        matchupConfidence: 0.72
      },
      regimeState: {
        lineupContinuity: 0.82,
        rotationShift: 0.15,
        xgResultsReversion: 0.08,
        regimeInstabilityIndex: 0.25,
        decayWeight: 0.9
      }
    });

    expect(snapshot.travelLoad?.distanceKm).toBe(480.5);
    expect(snapshot.tacticalMatchup?.aggressionEdge).toBe(-0.35);
    expect(snapshot.tacticalMatchup?.matchupConfidence).toBe(0.72);
    expect(snapshot.regimeState?.regimeInstabilityIndex).toBe(0.25);
  });

  it("old intelligence payloads without phase-2 fields still pass", () => {
    const snapshot = TeamIntelligenceSnapshotSchema.parse({
      teamId: "arsenal",
      teamName: "Arsenal",
      absences: [],
      rotationRisk: 0.1,
      restDays: 6,
      motivation: 1.0,
      lineupConfidence: 0.75,
      tacticalNotes: [],
      teamProfile: {
        attackRating: 0.7,
        defenseRating: 0.7,
        tempoRating: 0.6,
        aggressionRating: 0.5,
        setPieceRating: 0.6
      },
      availabilityPenalty: 0
    });

    expect(snapshot.travelLoad).toBeUndefined();
    expect(snapshot.tacticalMatchup).toBeUndefined();
    expect(snapshot.regimeState).toBeUndefined();
  });

  it("accepts goalkeeper context on intelligence snapshots", () => {
    const goalkeeper = GoalkeeperContextSchema.parse({
      expectedStarterName: "Alisson",
      confirmedStarterName: "Alisson",
      starterConfidence: 0.92,
      qualityProxy: 0.72,
      replacementQualityProxy: 0.54,
      sampleSize: 4,
      dataConfidence: 0.81,
      source: "lineup-history",
      warnings: ["Goalkeeper proxy: expected Alisson."]
    });

    const snapshot = TeamIntelligenceSnapshotSchema.parse({
      teamId: "liverpool",
      teamName: "Liverpool",
      absences: [],
      rotationRisk: 0.08,
      restDays: 5,
      motivation: 1.2,
      lineupConfidence: 0.8,
      tacticalNotes: [],
      teamProfile: {
        attackRating: 0.78,
        defenseRating: 0.74,
        tempoRating: 0.68,
        aggressionRating: 0.48,
        setPieceRating: 0.62
      },
      availabilityPenalty: 0,
      goalkeeperContext: goalkeeper
    });

    expect(snapshot.goalkeeperContext?.qualityProxy).toBe(0.72);
    expect(snapshot.goalkeeperContext?.sampleSize).toBe(4);
  });

  it("accepts phase-2 feature summary optional fields", () => {
    const summary = PredictionFeatureSummarySchema.parse({
      historicalMatchCount: 10,
      missingBlocks: [],
      derivedBlocks: [],
      agreementSignals: [],
      sourceState: "fresh",
      oddsBasis: "live",
      similarityBasis: "live_odds",
      homeFormScore: 0.7,
      awayFormScore: 0.5,
      homeAvailabilityPenalty: 0,
      awayAvailabilityPenalty: -0.1,
      homeRotationRisk: 0.1,
      awayRotationRisk: 0.2,
      restEdge: 0,
      motivationEdge: 0,
      historicalEdge: 0,
      oddsEdge: 0,
      avgHomeImpliedProbability: 0.45,
      avgDrawImpliedProbability: 0.27,
      avgAwayImpliedProbability: 0.28,
      travelStressEdge: -0.03,
      travelGoalsAdjustment: -0.01,
      travelCardsAdjustment: 0.02,
      congestionLoadAdjustment: 0.35,
      tacticalMatchupEdge: 0.015,
      tacticalGoalsAdjustment: 0.02,
      tacticalCornerAdjustment: 0.03,
      tacticalCardsAdjustment: 0.01,
      regimeInstabilityIndex: 0.15,
      regimeGoalsAdjustment: 0.01,
      regimeRotationAdjustment: 0.02
    });

    expect(summary.travelStressEdge).toBe(-0.03);
    expect(summary.tacticalMatchupEdge).toBe(0.015);
    expect(summary.regimeInstabilityIndex).toBe(0.15);
  });

  it("accepts goalkeeper proxy audit fields on prediction summaries", () => {
    const summary = PredictionFeatureSummarySchema.parse({
      historicalMatchCount: 5,
      missingBlocks: [],
      derivedBlocks: [],
      agreementSignals: [],
      sourceState: "fresh",
      oddsBasis: "live",
      similarityBasis: "live_odds",
      homeFormScore: 0.7,
      awayFormScore: 0.5,
      homeAvailabilityPenalty: 0,
      awayAvailabilityPenalty: -0.1,
      homeRotationRisk: 0.1,
      awayRotationRisk: 0.2,
      restEdge: 0,
      motivationEdge: 0,
      historicalEdge: 0,
      oddsEdge: 0,
      avgHomeImpliedProbability: 0.45,
      avgDrawImpliedProbability: 0.27,
      avgAwayImpliedProbability: 0.28,
      homeGoalkeeperQualityProxy: 0.72,
      awayGoalkeeperQualityProxy: 0.48,
      homeGoalkeeperConfidence: 0.81,
      awayGoalkeeperConfidence: 0.58,
      homeGoalkeeperLambdaAdjustment: 0.002,
      awayGoalkeeperLambdaAdjustment: -0.018
    });

    expect(summary.homeGoalkeeperQualityProxy).toBe(0.72);
    expect(summary.awayGoalkeeperLambdaAdjustment).toBe(-0.018);
  });

  it("accepts phase-3a feature summary fields while old payloads still pass", () => {
    const summary = PredictionFeatureSummarySchema.parse({
      historicalMatchCount: 5,
      missingBlocks: [],
      derivedBlocks: [],
      agreementSignals: [],
      sourceState: "fresh",
      oddsBasis: "live",
      similarityBasis: "live_odds",
      homeFormScore: 0.7,
      awayFormScore: 0.5,
      homeAvailabilityPenalty: 0,
      awayAvailabilityPenalty: -0.1,
      homeRotationRisk: 0.1,
      awayRotationRisk: 0.2,
      restEdge: 0,
      motivationEdge: 0,
      historicalEdge: 0,
      oddsEdge: 0,
      avgHomeImpliedProbability: 0.45,
      avgDrawImpliedProbability: 0.27,
      avgAwayImpliedProbability: 0.28,
      h2hContinuityConfidence: 0.52,
      h2hGoalAdjustment: 0.012,
      h2hCornerAdjustment: 0.018,
      h2hCardAdjustment: -0.006,
      h2hWinnerEdge: 0.005,
      openPlayGoalAdjustment: 0.004,
      setPieceProxyGoalAdjustment: 0.008,
      setPieceProxyCornerAdjustment: 0.012,
      setPieceProxyConfidence: 0.42,
      openPlaySetPieceSplitConfidence: 0.38,
      attendance: 54000,
      occupancyPct: 0.9,
      crowdHomeEdgeMultiplier: 1.04,
      crowdNeutralized: false,
      kickoffLocalHour: 12.5,
      kickoffGoalsAdjustment: -0.009,
      kickoffHomeAdjustment: 0,
      timeZonesCrossed: 2.1,
      eastwardHours: 2.1,
      eastwardCardAdjustment: 0.017,
      phase3SkippedSignals: ["venue_capacity_missing", "venue_surface_missing", "timezone_travel_missing"]
    });

    expect(summary.h2hContinuityConfidence).toBe(0.52);
    expect(summary.h2hGoalAdjustment).toBe(0.012);
    expect(summary.setPieceProxyConfidence).toBe(0.42);
    expect(summary.occupancyPct).toBe(0.9);
    expect(summary.kickoffGoalsAdjustment).toBe(-0.009);
    expect(summary.eastwardCardAdjustment).toBe(0.017);
    expect(summary.phase3SkippedSignals).toEqual([
      "venue_capacity_missing",
      "venue_surface_missing",
      "timezone_travel_missing"
    ]);
  });

  it("accepts winner-base and ratings-prior fields emitted by the ml-service", () => {
    // Regression guard: the ml-service adds these keys to featureSummary, and
    // the worker parses the raw response with this strict schema. If they are
    // dropped from the schema, the worker's InternalPredictResponseSchema.parse
    // throws on every real prediction.
    const summary = PredictionFeatureSummarySchema.parse({
      historicalMatchCount: 5,
      missingBlocks: [],
      derivedBlocks: [],
      agreementSignals: [],
      sourceState: "fresh",
      oddsBasis: "live",
      similarityBasis: "live_odds",
      homeFormScore: 0.7,
      awayFormScore: 0.5,
      homeAvailabilityPenalty: 0,
      awayAvailabilityPenalty: -0.1,
      homeRotationRisk: 0.1,
      awayRotationRisk: 0.2,
      restEdge: 0,
      motivationEdge: 0,
      historicalEdge: 0,
      oddsEdge: 0,
      avgHomeImpliedProbability: 0.45,
      avgDrawImpliedProbability: 0.27,
      avgAwayImpliedProbability: 0.28,
      winnerBaseSource: "contextual_dc",
      noOddsWinnerBase: "contextual_dc",
      ratingsPriorApplied: true,
      ratingsPriorWeight: 0.75,
      ratingsPriorHomeLambda: 2.03,
      ratingsPriorAwayLambda: 0.93,
      ratingsPriorSupportMatches: 895,
      ratingsPriorStalenessDays: 11.8,
      ratingsSnapshotVersion: "2026-07-05T09:15:18.069585+00:00"
    });

    expect(summary.winnerBaseSource).toBe("contextual_dc");
    expect(summary.ratingsPriorApplied).toBe(true);
    expect(summary.ratingsPriorSupportMatches).toBe(895);

    const marketDirect = PredictionFeatureSummarySchema.parse({
      historicalMatchCount: 5,
      missingBlocks: [],
      derivedBlocks: [],
      agreementSignals: [],
      sourceState: "fresh",
      oddsBasis: "live",
      similarityBasis: "live_odds",
      homeFormScore: 0.7,
      awayFormScore: 0.5,
      homeAvailabilityPenalty: 0,
      awayAvailabilityPenalty: -0.1,
      homeRotationRisk: 0.1,
      awayRotationRisk: 0.2,
      restEdge: 0,
      motivationEdge: 0,
      historicalEdge: 0,
      oddsEdge: 0,
      avgHomeImpliedProbability: 0.45,
      avgDrawImpliedProbability: 0.27,
      avgAwayImpliedProbability: 0.28,
      winnerBaseSource: "market_direct",
      noOddsWinnerBase: null,
      winnerCalibrationMethod: "rolling_market_multinomial_v1",
      winnerCalibrationTrainedBefore: "2026-01-01T00:00:00+00:00",
      ratingsPriorApplied: false
    });

    expect(marketDirect.winnerBaseSource).toBe("market_direct");
    expect(marketDirect.noOddsWinnerBase).toBeNull();
    expect(marketDirect.winnerCalibrationMethod).toBe("rolling_market_multinomial_v1");
    expect(marketDirect.winnerCalibrationTrainedBefore).toBe("2026-01-01T00:00:00+00:00");
  });

  it("accepts H2H context schema with valid data", () => {
    const context = H2HContextSchema.parse({
      sampleSize: 8,
      recencyDays: 180.5,
      sameCompetitionSupport: 0.75,
      teamIdentityConfidence: 0.85,
      squadRegimeContinuityConfidence: 0.6,
      homeWins: 3,
      awayWins: 2,
      draws: 3,
      avgHomeGoals: 1.8,
      avgAwayGoals: 1.2,
      avgTotalCorners: 9.5,
      avgTotalCards: 4.2,
      homeH2hGoalShare: 0.6,
      recencyWeight: 0.72,
      overallConfidence: 0.64
    });

    expect(context.sampleSize).toBe(8);
    expect(context.overallConfidence).toBe(0.64);
  });

  it("rejects H2H context with invalid confidence values", () => {
    expect(() =>
      H2HContextSchema.parse({
        sampleSize: 8,
        recencyDays: null,
        sameCompetitionSupport: 0.75,
        teamIdentityConfidence: 1.5,
        squadRegimeContinuityConfidence: 0.6,
        homeWins: 3,
        awayWins: 2,
        draws: 3,
        avgHomeGoals: null,
        avgAwayGoals: null,
        avgTotalCorners: null,
        avgTotalCards: null,
        homeH2hGoalShare: null,
        recencyWeight: 0.72,
        overallConfidence: 0.64
      })
    ).toThrow();
  });
});

describe("auth contract", () => {
  it("rejects public role escalation during registration", () => {
    expect(() =>
      AuthRegisterSchema.parse({
        email: "admin@example.com",
        password: "Password123!",
        role: "admin"
      })
    ).toThrow();
  });
});

describe("admin contracts", () => {
  it("accepts admin response payloads", () => {
    const targets = AdminScrapeTargetsResponseSchema.parse({
      items: [
        {
          id: "target-1",
          key: "bet365",
          name: "Bet365",
          baseUrl: "https://bet365.com",
          enabled: true,
          createdAt: "2026-03-28T00:00:00.000Z",
          updatedAt: "2026-03-28T00:00:00.000Z"
        }
      ]
    });

    const systemStatus = AdminSystemStatusResponseSchema.parse({
      systemStatus: {
        checkedAt: "2026-03-28T00:00:00.000Z",
        dependencies: [
          {
            key: "database",
            label: "PostgreSQL",
            status: "healthy",
            responseTimeMs: 12,
            detail: null
          },
          {
            key: "analysis-queue",
            label: "Analysis Queue",
            status: "degraded",
            responseTimeMs: 8,
            detail: "1 failed job detected.",
            stats: {
              waiting: 0,
              active: 0,
              completed: 5,
              failed: 1,
              delayed: 0
            }
          }
        ]
      }
    });

    expect(targets.items).toHaveLength(1);
    expect(systemStatus.systemStatus.dependencies[1]?.status).toBe("degraded");
  });
});

describe("joint-market (copula) contract", () => {
  // Regression guard: the worker strict-parses ml-service responses. The
  // jointMarketReport field must stay optional (old ml-service omits it) and
  // nullable (new ml-service sends null when the joint artifact gate failed).
  it("parses a populated joint market report", () => {
    const report = JointMarketReportSchema.parse({
      artifactVersion: "joint_market_v1",
      gateStatus: "passed",
      pairs: [
        {
          pair: "over25_btts",
          legA: "over_2_5",
          legB: "btts_yes",
          matrixJointProbability: 0.4211,
          matrixMarginalProduct: 0.2789,
          matrixDelta: 0.1422,
          adjustedDelta: 0.1497,
          jointProbability: 0.4305,
          independenceJointProbability: 0.2808,
          fairParlayOdds: 2.3229,
          independenceParlayOdds: 3.5613,
          mispricingRatio: 1.5331,
          frechetClamped: false
        }
      ]
    });
    expect(report.pairs[0]?.pair).toBe("over25_btts");
    expect(report.pairs[0]?.mispricingRatio).toBeCloseTo(1.5331);
  });

  it("tolerates absent and null jointMarketReport on the prediction panel", () => {
    const field = PredictionPanelSchema.shape.jointMarketReport;
    expect(field.parse(undefined)).toBeUndefined();
    expect(field.parse(null)).toBeNull();
  });

  it("accepts joint as a bet recommendation market", () => {
    const recommendation = BetRecommendationSchema.parse({
      status: "play",
      market: "joint",
      selection: "over25_btts_yes",
      label: "Over 2.5 & BTTS",
      averageOdds: 3.4,
      modelProbability: 0.43,
      marketFairProbability: 0.29,
      edge: 0.14,
      expectedValue: 0.462,
      confidence: 0.6
    });
    expect(recommendation.market).toBe("joint");
  });

  it("keeps clv stats backward compatible while adding fair-basis fields", () => {
    const legacy = ClosingLineValueStatsSchema.parse({
      sampleSize: 10,
      clvMean: 0.011,
      clvHitRate: 0.6,
      averageEntryOdds: 2.1,
      averageClosingOdds: 2.0,
      averageEntryEdge: 0.03,
      averageClosingEdge: 0.01,
      edgeRetentionRate: 0.5,
      roi: 0.02,
      winRate: 0.5
    });
    expect(legacy.rawClvMean).toBeNull();
    expect(legacy.fairBasisShare).toBeNull();

    const fairBasis = ClosingLineValueStatsSchema.parse({
      sampleSize: 10,
      clvMean: 0.021,
      rawClvMean: -0.006,
      fairBasisShare: 0.9,
      clvHitRate: 0.6,
      expectedClvMean: 0.018,
      averageEntryOdds: 2.1,
      averageClosingOdds: 2.0,
      averageEntryEdge: 0.03,
      averageClosingEdge: 0.01,
      edgeRetentionRate: 0.5,
      roi: 0.02,
      winRate: 0.5
    });
    expect(fairBasis.fairBasisShare).toBe(0.9);
  });
});

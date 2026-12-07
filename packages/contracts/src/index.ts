import { z } from "zod";

export const RoleSchema = z.enum(["user", "admin"]);
export type Role = z.infer<typeof RoleSchema>;

export const DataStateSchema = z.enum(["fresh", "stale", "partial"]);
export type DataState = z.infer<typeof DataStateSchema>;

export const HealthStatusSchema = z.enum(["healthy", "degraded", "down"]);
export type HealthStatus = z.infer<typeof HealthStatusSchema>;

export const TeamSideSchema = z.enum(["home", "away"]);
export type TeamSide = z.infer<typeof TeamSideSchema>;

export const ContributionSideSchema = z.enum(["home", "away", "draw", "shared"]);
export type ContributionSide = z.infer<typeof ContributionSideSchema>;

export const AvailabilityStatusSchema = z.enum(["out", "doubtful", "suspended"]);
export const KeyPlayerTierSchema = z.enum(["core", "important", "rotation", "depth"]);
export type AvailabilityStatus = z.infer<typeof AvailabilityStatusSchema>;
export type KeyPlayerTier = z.infer<typeof KeyPlayerTierSchema>;

export const SimilarMatchOutcomeSchema = z.enum(["home", "draw", "away"]);
export type SimilarMatchOutcome = z.infer<typeof SimilarMatchOutcomeSchema>;

export const ApiErrorIssuesSchema = z
  .object({
    formErrors: z.array(z.string()).default([]),
    fieldErrors: z.record(z.array(z.string())).default({})
  })
  .strict();
export type ApiErrorIssues = z.infer<typeof ApiErrorIssuesSchema>;

export const ApiErrorResponseSchema = z
  .object({
    message: z.string(),
    code: z.string().optional(),
    issues: ApiErrorIssuesSchema.optional()
  })
  .strict();
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export const AuthUserSchema = z
  .object({
    id: z.string(),
    email: z.string().email(),
    role: RoleSchema
  })
  .strict();
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthRegisterSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8)
  })
  .strict();

export const AuthLoginSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8)
  })
  .strict();

export const MatchSearchQuerySchema = z
  .object({
    q: z.string().optional(),
    league: z.string().optional(),
    date: z.string().optional(),
    limit: z.coerce.number().int().positive().max(50).default(25),
    offset: z.coerce.number().int().nonnegative().default(0)
  })
  .strict();

export const MatchSourceMetadataSchema = z
  .object({
    provider: z.string(),
    externalMatchId: z.string().nullable(),
    lastSyncedAt: z.string().nullable(),
    dataState: DataStateSchema
  })
  .strict();

export const MatchCoverageSchema = z
  .object({
    baseData: DataStateSchema,
    form: DataStateSchema
  })
  .strict();

export const OddsCaptureStatusSchema = z
  .object({
    isPrecaptured: z.boolean(),
    phases: z.array(z.string()),
    lastPhase: z.string().nullable(),
    lastCapturedAt: z.string().nullable(),
    snapshotCount: z.number().int().nonnegative()
  })
  .strict();

export const MatchWeatherContextSchema = z
  .object({
    summary: z.string().nullable(),
    temperatureC: z.number().nullable().optional(),
    windSpeedMps: z.number().nullable().optional(),
    humidityPct: z.number().nullable().optional(),
    precipitationMm: z.number().nullable().optional(),
    venueLatitude: z.number().nullable().optional(),
    venueLongitude: z.number().nullable().optional(),
    venueCapacity: z.number().int().nonnegative().nullable().optional(),
    venueSurface: z.string().nullable().optional(),
    attendance: z.number().int().nonnegative().nullable().optional(),
    occupancyPct: z.number().min(0).max(1).nullable().optional(),
    crowdRestriction: z.string().nullable().optional(),
    isBehindClosedDoors: z.boolean().nullable().optional(),
    isSameStadiumDerby: z.boolean().nullable().optional(),
    venueAltitudeM: z.number().nullable().optional(),
    venueGeoSource: z.string().nullable().optional(),
    venueAltitudeSource: z.string().nullable().optional(),
    venueSourceUrls: z.array(z.string().url()).default([]).optional(),
    capturedAt: z.string().nullable().optional()
  })
  .strict();

export const RefereeProfileSchema = z
  .object({
    referee: z.string(),
    sampleSize: z.number().int().nonnegative(),
    foulsPerMatch: z.number().nonnegative().nullable().optional(),
    cardsPerMatch: z.number().nonnegative().nullable().optional(),
    yellowCardsPerMatch: z.number().nonnegative().nullable().optional(),
    redCardsPerMatch: z.number().nonnegative().nullable().optional(),
    penaltiesPerMatch: z.number().nonnegative().nullable().optional(),
    varMomentsPerMatch: z.number().nonnegative().nullable().optional(),
    homePenaltyShare: z.number().min(0).max(1).nullable().optional(),
    homeFoulDifferential: z.number().nullable().optional(),
    homeCardDifferential: z.number().nullable().optional(),
    shrinkageWeight: z.number().min(0).max(1),
    source: z.string(),
    computedAt: z.string(),
    sourceUrls: z.array(z.string().url()).optional(),
    warnings: z.array(z.string()).optional()
  })
  .strict();

export const TeamReferenceSchema = z
  .object({
    id: z.string(),
    name: z.string()
  })
  .strict();

export const TeamFormSnapshotSchema = z
  .object({
    teamId: z.string(),
    teamName: z.string(),
    homeAwayFlag: TeamSideSchema,
    last5Results: z.array(z.string()),
    avgGoalsScored: z.number(),
    avgGoalsConceded: z.number(),
    strengthRating: z.number().nullable(),
    xgFor: z.number().nullable().optional(),
    xgAgainst: z.number().nullable().optional(),
    xgDiff: z.number().nullable().optional(),
    xgSampleSize: z.number().int().nonnegative().nullable().optional(),
    xgSource: z.enum(["provider", "proxy-shots", "derived-goals"]).nullable().optional(),
    syncedAt: z.string().nullable(),
    provider: z.string().nullable(),
    dataState: DataStateSchema
  })
  .strict();

export const MatchContextSchema = z
  .object({
    matchId: z.string(),
    kickoffAt: z.string(),
    kickoffTimezone: z.string().nullable(),
    kickoffLocalHour: z.number().min(0).max(24).nullable().optional(),
    league: z.string(),
    leagueId: z.string().nullable(),
    country: z.string().nullable(),
    season: z.number().int().nullable(),
    status: z.string().nullable(),
    venue: z.string().nullable(),
    venueCity: z.string().nullable(),
    venueCountry: z.string().nullable(),
    referee: z.string().nullable(),
    weather: MatchWeatherContextSchema.nullable().optional(),
    homeTeam: TeamReferenceSchema,
    awayTeam: TeamReferenceSchema,
    source: MatchSourceMetadataSchema,
    coverage: MatchCoverageSchema,
    oddsCapture: OddsCaptureStatusSchema.optional(),
    form: z.array(TeamFormSnapshotSchema)
  })
  .strict();

export const ProviderEndpointCoverageSchema = z
  .object({
    events: z.boolean().optional(),
    lineups: z.boolean().optional(),
    statistics: z.boolean().optional(),
    players: z.boolean().optional(),
    predictions: z.boolean().optional(),
    odds: z.boolean().optional(),
    injuries: z.boolean().optional()
  })
  .strict();

export const ScrapeSourceContextSchema = z
  .object({
    provider: z.string(),
    externalMatchId: z.string().nullable(),
    lastSyncedAt: z.string().nullable().optional(),
    dataState: DataStateSchema,
    coverage: ProviderEndpointCoverageSchema.optional(),
    externalPrediction: z.record(z.unknown()).nullable().optional()
  })
  .strict();

export const ExternalPredictionContextSchema = z
  .object({
    provider: z.string(),
    fixtureId: z.string().nullable().optional(),
    probabilities: z
      .object({
        home: z.number().min(0).max(1),
        draw: z.number().min(0).max(1),
        away: z.number().min(0).max(1)
      })
      .strict(),
    advice: z.string().nullable().optional(),
    winnerName: z.string().nullable().optional(),
    comparison: z
      .object({
        formHome: z.number().min(0).max(1).nullable().optional(),
        formAway: z.number().min(0).max(1).nullable().optional(),
        attackHome: z.number().min(0).max(1).nullable().optional(),
        attackAway: z.number().min(0).max(1).nullable().optional(),
        defenseHome: z.number().min(0).max(1).nullable().optional(),
        defenseAway: z.number().min(0).max(1).nullable().optional(),
        h2hHome: z.number().min(0).max(1).nullable().optional(),
        h2hAway: z.number().min(0).max(1).nullable().optional(),
        goalsHome: z.number().min(0).max(1).nullable().optional(),
        goalsAway: z.number().min(0).max(1).nullable().optional(),
        totalHome: z.number().min(0).max(1).nullable().optional(),
        totalAway: z.number().min(0).max(1).nullable().optional(),
        poissonHome: z.number().min(0).max(1).nullable().optional(),
        poissonAway: z.number().min(0).max(1).nullable().optional()
      })
      .strict()
      .nullable()
      .optional(),
    impactMode: z.enum(["advisory"]).default("advisory"),
    collectedAt: z.string().nullable().optional()
  })
  .strict();

export const ScrapeTopPlayerSignalSchema = z
  .object({
    playerName: z.string(),
    teamName: z.string().nullable().optional(),
    position: z.string().nullable().optional(),
    kind: z.enum(["scorer", "assist", "yellow_card", "red_card"]),
    rank: z.number().int().positive().nullable().optional(),
    score: z.number().min(0).max(1).nullable().optional(),
    goals: z.number().int().nonnegative().nullable().optional(),
    assists: z.number().int().nonnegative().nullable().optional(),
    yellowCards: z.number().int().nonnegative().nullable().optional(),
    redCards: z.number().int().nonnegative().nullable().optional()
  })
  .strict();

export const ScrapeTeamSeasonMetricSchema = z
  .object({
    teamSide: TeamSideSchema,
    teamId: z.string().nullable().optional(),
    teamName: z.string(),
    xgFor: z.number().nonnegative(),
    xgAgainst: z.number().nonnegative(),
    sampleSize: z.number().int().nonnegative().nullable().optional(),
    source: z.string(),
    syncedAt: z.string().nullable().optional(),
    topPlayers: z.array(ScrapeTopPlayerSignalSchema).default([]),
    teamProfile: z
      .object({
        attackRating: z.number().min(0).max(1),
        defenseRating: z.number().min(0).max(1),
        tempoRating: z.number().min(0).max(1),
        aggressionRating: z.number().min(0).max(1),
        setPieceRating: z.number().min(0).max(1),
        crossingReliance: z.number().min(0).max(1).optional(),
        aerialReliance: z.number().min(0).max(1).optional(),
        shortPassingReliance: z.number().min(0).max(1).optional()
      })
      .strict()
      .nullable()
      .optional()
  })
  .strict();

export const CompetitionPressureTypeSchema = z.enum([
  "title",
  "europe",
  "safety",
  "dead_rubber",
  "mid_table",
  "unknown"
]);

export const CompetitionStateSnapshotSchema = z
  .object({
    tablePosition: z.number().int().positive().nullable().optional(),
    points: z.number().int().nonnegative().nullable().optional(),
    matchesPlayed: z.number().int().nonnegative().nullable().optional(),
    gamesRemaining: z.number().int().nonnegative().nullable().optional(),
    pointsToTitle: z.number().int().nonnegative().nullable().optional(),
    pointsToEurope: z.number().int().nonnegative().nullable().optional(),
    pointsToSafety: z.number().int().nonnegative().nullable().optional(),
    pressureType: CompetitionPressureTypeSchema.nullable().optional(),
    mustWinIndex: z.number().min(0).max(1).nullable().optional(),
    deadRubber: z.boolean().nullable().optional(),
    rotationIncentive: z.number().min(0).max(1).nullable().optional()
  })
  .strict();

export const ScrapeTeamContextSchema = z
  .object({
    teamSide: TeamSideSchema,
    teamId: z.string().nullable().optional(),
    teamName: z.string(),
    lastMatchAt: z.string().nullable().optional(),
    restDays: z.number().int().nonnegative().nullable().optional(),
    tablePosition: z.number().int().positive().nullable().optional(),
    points: z.number().int().nonnegative().nullable().optional(),
    goalDifference: z.number().int().nullable().optional(),
    matchesPlayed: z.number().int().nonnegative().nullable().optional(),
    competitionState: CompetitionStateSnapshotSchema.nullable().optional(),
    motivation: z.number().min(-2).max(2).nullable().optional()
  })
  .strict();

export const ScrapeLineupAppearanceSchema = z
  .object({
    teamSide: TeamSideSchema,
    playerName: z.string(),
    position: z.string().nullable().optional(),
    started: z.boolean(),
    minutesPlayed: z.number().int().nonnegative(),
    matchDate: z.string(),
    matchId: z.string().nullable().optional(),
    source: z.string(),
    metadata: z.record(z.unknown()).nullable().optional()
  })
  .strict();

export const ScrapeProviderContextSchema = z
  .object({
    sources: z.array(ScrapeSourceContextSchema).default([]),
    teamSeasonMetrics: z.array(ScrapeTeamSeasonMetricSchema).default([]),
    teamContext: z
      .object({
        home: ScrapeTeamContextSchema.nullable().optional(),
        away: ScrapeTeamContextSchema.nullable().optional()
      })
      .strict()
      .default({ home: null, away: null }),
    lineupHistory: z
      .object({
        home: z.array(ScrapeLineupAppearanceSchema).default([]),
        away: z.array(ScrapeLineupAppearanceSchema).default([])
      })
      .strict()
      .default({ home: [], away: [] })
  })
  .strict();

export const MatchSearchNoticeSchema = z
  .object({
    title: z.string(),
    body: z.string(),
    details: z.array(z.string()).default([])
  })
  .strict();

export const ManualOneXTwoOddsSchema = z
  .object({
    home: z.number().positive().gt(1),
    draw: z.number().positive().gt(1),
    away: z.number().positive().gt(1)
  })
  .strict();

export const ManualTotalsOddsSchema = z
  .object({
    over: z.number().positive().gt(1),
    under: z.number().positive().gt(1)
  })
  .strict();

export const ManualBttsOddsSchema = z
  .object({
    yes: z.number().positive().gt(1),
    no: z.number().positive().gt(1)
  })
  .strict();

export const ManualMarketOddsSchema = z
  .object({
    oneXTwo: ManualOneXTwoOddsSchema,
    totals25: ManualTotalsOddsSchema,
    btts: ManualBttsOddsSchema
  })
  .strict();

export const ManualPlayerAvailabilitySchema = z
  .object({
    playerName: z.string().min(1),
    position: z.string().min(1).optional(),
    status: AvailabilityStatusSchema.optional(),
    impactScore: z.number().min(0).max(1).optional(),
    keyPlayerTier: KeyPlayerTierSchema.nullable().optional(),
    note: z.string().nullable().optional()
  })
  .strict();

export const ManualTeamIntelligenceInputSchema = z
  .object({
    absences: z.array(ManualPlayerAvailabilitySchema).optional(),
    restDays: z.number().int().nonnegative().nullable().optional(),
    tacticalNotes: z.array(z.string().min(1)).optional(),
    xgFor: z.number().nonnegative().nullable().optional(),
    xgAgainst: z.number().nonnegative().nullable().optional()
  })
  .strict();

export const ManualIntelligenceInputSchema = z
  .object({
    injuries: z.array(z.string().min(1)).optional(),
    suspensions: z.array(z.string().min(1)).optional(),
    lineups: z.array(z.string().min(1)).optional(),
    formNotes: z.array(z.string().min(1)).optional(),
    home: ManualTeamIntelligenceInputSchema.optional(),
    away: ManualTeamIntelligenceInputSchema.optional()
  })
  .strict();

export const StartAnalysisSchema = z
  .object({
    matchId: z.string().min(1),
    sourceJobId: z.string().min(1).optional(),
    manualOdds: ManualMarketOddsSchema.optional(),
    manualIntelligence: ManualIntelligenceInputSchema.optional()
  })
  .strict();

export const AnalysisStageSchema = z.enum([
  "base_data",
  "intelligence",
  "form",
  "odds",
  "historical",
  "prediction",
  "explanation",
  "compile"
]);

export const AnalysisStateSchema = z.enum(["queued", "running", "warning", "completed", "failed"]);

export const AnalysisStatusEventSchema = z
  .object({
    jobId: z.string(),
    stage: AnalysisStageSchema,
    state: AnalysisStateSchema,
    progress: z.number().int().min(0).max(100),
    message: z.string(),
    updatedAt: z.string(),
    warnings: z.array(z.string()).optional()
  })
  .strict();

export const AnalysisStartResponseSchema = z
  .object({
    jobId: z.string(),
    reused: z.boolean()
  })
  .strict();

export const TravelLoadSchema = z
  .object({
    distanceKm: z.number().nonnegative(),
    awayStreak: z.number().int().nonnegative(),
    matchesLast7Days: z.number().int().nonnegative(),
    matchesLast14Days: z.number().int().nonnegative(),
    midweekLoad: z.number().min(0).max(1),
    continentalLoad: z.number().min(0).max(1),
    travelStressIndex: z.number().min(0),
    congestionIndex: z.number().min(0),
    timeZonesCrossed: z.number().min(0).nullable().optional(),
    eastwardHours: z.number().min(0).nullable().optional()
  })
  .strict();

export const TacticalMatchupSchema = z
  .object({
    tempoMismatch: z.number().min(0).max(1),
    crossingAerialEdge: z.number(),
    aggressionEdge: z.number().min(-1).max(1),
    shortPassingTempoFit: z.number(),
    setPieceAerialEdge: z.number(),
    matchupConfidence: z.number().min(0).max(1)
  })
  .strict();

export const RegimeStateSchema = z
  .object({
    lineupContinuity: z.number().min(0).max(1),
    rotationShift: z.number().min(0).max(1),
    xgResultsReversion: z.number(),
    regimeInstabilityIndex: z.number().min(0).max(1),
    decayWeight: z.number().min(0).max(1)
  })
  .strict();

export const TeamProfileSchema = z
  .object({
    attackRating: z.number().min(0).max(1),
    defenseRating: z.number().min(0).max(1),
    tempoRating: z.number().min(0).max(1),
    aggressionRating: z.number().min(0).max(1),
    setPieceRating: z.number().min(0).max(1),
    crossingReliance: z.number().min(0).max(1).optional(),
    aerialReliance: z.number().min(0).max(1).optional(),
    shortPassingReliance: z.number().min(0).max(1).optional()
  })
  .strict();

export const PlayerAvailabilitySchema = z
  .object({
    playerName: z.string(),
    position: z.string(),
    status: AvailabilityStatusSchema,
    impactScore: z.number().min(0).max(1),
    sourceImpactScore: z.number().min(0).max(1).nullable().optional(),
    playerImportanceScore: z.number().min(0).max(1).nullable().optional(),
    keyPlayerTier: KeyPlayerTierSchema.nullable().optional(),
    seasonAppearances: z.number().int().nonnegative().nullable().optional(),
    seasonMinutesPlayed: z.number().int().nonnegative().nullable().optional(),
    marketValueEur: z.number().int().nonnegative().nullable().optional(),
    minutesShare: z.number().min(0).max(1).nullable().optional(),
    attackImpact: z.number().min(0).max(1).nullable().optional(),
    defenseImpact: z.number().min(0).max(1).nullable().optional(),
    replacementQuality: z.number().min(0).max(1).nullable().optional(),
    starterProbability: z.number().min(0).max(1).nullable().optional(),
    note: z.string().nullable()
  })
  .strict();

export const GoalkeeperContextSchema = z
  .object({
    expectedStarterName: z.string().nullable().optional(),
    confirmedStarterName: z.string().nullable().optional(),
    starterConfidence: z.number().min(0).max(1).default(0),
    qualityProxy: z.number().min(0).max(1).default(0.5),
    replacementQualityProxy: z.number().min(0).max(1).default(0.5),
    sampleSize: z.number().int().nonnegative().default(0),
    dataConfidence: z.number().min(0).max(1).default(0),
    source: z.string().nullable().optional(),
    warnings: z.array(z.string()).default([])
  })
  .strict();

export const TeamIntelligenceSnapshotSchema = z
  .object({
    teamId: z.string(),
    teamName: z.string(),
    absences: z.array(PlayerAvailabilitySchema),
    rotationRisk: z.number().min(0).max(1),
    restDays: z.number().int().nonnegative().nullable(),
    motivation: z.number().min(-2).max(2),
    lineupConfidence: z.number().min(0).max(1),
    tacticalNotes: z.array(z.string()),
    teamProfile: TeamProfileSchema,
    availabilityPenalty: z.number().min(-1).max(0),
    attackAvailabilityPenalty: z.number().min(-1).max(0).optional(),
    defenseAvailabilityPenalty: z.number().min(-1).max(0).optional(),
    squadStability: z.number().min(0).max(1).optional(),
    xgFor: z.number().nonnegative().nullable().optional(),
    xgAgainst: z.number().nonnegative().nullable().optional(),
    xgDiff: z.number().nullable().optional(),
    xgSource: z.string().nullable().optional(),
    competitionState: CompetitionStateSnapshotSchema.nullable().optional(),
    travelLoad: TravelLoadSchema.nullable().optional(),
    tacticalMatchup: TacticalMatchupSchema.nullable().optional(),
    regimeState: RegimeStateSchema.nullable().optional(),
    goalkeeperContext: GoalkeeperContextSchema.nullable().optional()
  })
  .strict();

export const SourceEvidenceSchema = z
  .object({
    signal: z.enum(["xg", "lineups", "team-news", "venue"]),
    provider: z.string(),
    sourceUrl: z.string().url(),
    teamSide: TeamSideSchema.nullable().optional(),
    note: z.string().nullable().optional()
  })
  .strict();

export const ProviderSourceHealthSchema = z
  .object({
    provider: z.string(),
    endpoint: z.string(),
    status: HealthStatusSchema,
    message: z.string(),
    capturedAt: z.string()
  })
  .strict();

export const IntelligencePayloadSchema = z
  .object({
    injuries: z.array(z.string()),
    suspensions: z.array(z.string()),
    lineups: z.array(z.string()),
    formNotes: z.array(z.string()),
    home: TeamIntelligenceSnapshotSchema,
    away: TeamIntelligenceSnapshotSchema,
    provider: z.string(),
    dataState: DataStateSchema,
    collectedAt: z.string().nullable(),
    warnings: z.array(z.string()),
    venueContext: MatchWeatherContextSchema.nullable().optional(),
    sourceEvidence: z.array(SourceEvidenceSchema).default([]).optional(),
    sourceHealth: z.array(ProviderSourceHealthSchema).default([]).optional()
  })
  .strict();

export const OddsPayloadSchema = z
  .object({
    snapshots: z.array(
      z
        .object({
          source: z.string(),
          bookmaker: z.string().nullable().optional(),
          market: z.string(),
          selection: z.string(),
          phase: z.string().nullable().optional(),
          lineValue: z.number().nullable().optional(),
          oddsValue: z.number().positive(),
          impliedProbability: z.number().min(0).max(1),
          fairProbability: z.number().min(0).max(1).nullable().optional(),
          capturedAt: z.string().nullable().optional(),
          metadata: z.record(z.unknown()).nullable().optional()
        })
        .strict()
    ),
    provider: z.string(),
    dataState: DataStateSchema,
    collectedAt: z.string().nullable(),
    warnings: z.array(z.string()),
    sourceHealth: z.array(ProviderSourceHealthSchema).default([]).optional()
  })
  .strict();

export const BetRecommendationMarketSchema = z.enum([
  "1x2",
  "totals_2_5",
  "goals_total",
  "btts",
  "asian_handicap",
  "corners_total",
  "cards_total",
  "yellow_cards_total",
  // Same-match conjunction (e.g. Over 2.5 AND BTTS) priced from the DC score
  // matrix; candidates only materialize when a venue's joint price snapshot
  // exists (OddsSnapshot market "joint").
  "joint"
]);

export const BetRecommendationSchema = z
  .object({
    id: z.string().nullable().optional().default(null),
    status: z.enum(["play", "no_play"]),
    market: BetRecommendationMarketSchema.nullable(),
    selection: z.string().nullable(),
    label: z.string(),
    lineValue: z.number().nullable().optional().default(null),
    averageOdds: z.number().positive().nullable(),
    bestOdds: z.number().positive().nullable().optional().default(null),
    bestOddsBookmaker: z.string().nullable().optional().default(null),
    bestPriceExpectedValue: z.number().nullable().optional().default(null),
    expectedClvPercent: z.number().nullable().optional().default(null),
    modelProbability: z.number().min(0).max(1).nullable(),
    marketFairProbability: z.number().min(0).max(1).nullable(),
    edge: z.number().nullable(),
    expectedValue: z.number().nullable(),
    confidence: z.number().min(0).max(1),
    rationale: z.array(z.string()).default([]),
    riskNotes: z.array(z.string()).default([])
  })
  .strict();

export const SimilarMatchSchema = z
  .object({
    id: z.string(),
    date: z.string().nullable().optional(),
    season: z.number().int().nullable().optional(),
    league: z.string(),
    homeTeam: z.string(),
    awayTeam: z.string(),
    similarity: z.number(),
    result: SimilarMatchOutcomeSchema.nullable(),
    homeGoals: z.number().nullable(),
    awayGoals: z.number().nullable(),
    totalGoals: z.number().nullable(),
    totalCorners: z.number().nullable(),
    totalCards: z.number().nullable(),
    homeOdds: z.number().nullable(),
    drawOdds: z.number().nullable(),
    awayOdds: z.number().nullable(),
    featureDistance: z.number().nullable().optional(),
    contextDistance: z.number().nullable().optional(),
    oddsDistance: z.number().nullable(),
    kernelWeight: z.number().min(0).max(1).nullable().optional()
  })
  .strict();

export const HistoricalCandidateSchema = z
  .object({
    id: z.string(),
    date: z.string().nullable().optional(),
    season: z.number().int().nullable().optional(),
    league: z.string(),
    homeTeam: z.string(),
    awayTeam: z.string(),
    result: SimilarMatchOutcomeSchema.nullable(),
    homeGoals: z.number().nullable(),
    awayGoals: z.number().nullable(),
    totalGoals: z.number().nullable(),
    totalCorners: z.number().nullable(),
    totalCards: z.number().nullable(),
    homeOdds: z.number().nullable(),
    drawOdds: z.number().nullable(),
    awayOdds: z.number().nullable(),
    fairHomeProbability: z.number().min(0).max(1).nullable(),
    fairDrawProbability: z.number().min(0).max(1).nullable(),
    fairAwayProbability: z.number().min(0).max(1).nullable(),
    over25Odds: z.number().nullable().optional(),
    under25Odds: z.number().nullable().optional(),
    fairOver25Probability: z.number().min(0).max(1).nullable().optional(),
    fairUnder25Probability: z.number().min(0).max(1).nullable().optional(),
    fairBttsProbability: z.number().min(0).max(1).nullable().optional(),
    asianHandicapLine: z.number().nullable().optional(),
    asianHandicapHomeOdds: z.number().nullable().optional(),
    asianHandicapAwayOdds: z.number().nullable().optional(),
    fairAsianHandicapHomeProbability: z.number().min(0).max(1).nullable().optional(),
    fairAsianHandicapAwayProbability: z.number().min(0).max(1).nullable().optional(),
    homeFormXgDiff: z.number().nullable(),
    awayFormXgDiff: z.number().nullable(),
    homeXgFor: z.number().nullable().optional(),
    homeXgAgainst: z.number().nullable().optional(),
    awayXgFor: z.number().nullable().optional(),
    awayXgAgainst: z.number().nullable().optional(),
    formSampleSize: z.number().int().nullable().optional(),
    homeStrengthRating: z.number().nullable(),
    awayStrengthRating: z.number().nullable(),
    homeAvgGoalsScored: z.number().nullable(),
    awayAvgGoalsScored: z.number().nullable(),
    homeAvgGoalsConceded: z.number().nullable(),
    awayAvgGoalsConceded: z.number().nullable(),
    referee: z.string().nullable(),
    weatherSummary: z.string().nullable(),
    similarity: z.number().optional(),
    oddsDistance: z.number().nullable().optional()
  })
  .strict();

export const TeamEventMatchSchema = z
  .object({
    matchId: z.string(),
    date: z.string().nullable().optional(),
    venueSide: TeamSideSchema,
    goalsFor: z.number().nullable().optional(),
    goalsAgainst: z.number().nullable().optional(),
    totalGoals: z.number().nullable().optional(),
    cornersFor: z.number().nullable().optional(),
    cornersAgainst: z.number().nullable().optional(),
    totalCorners: z.number().nullable().optional(),
    cardsFor: z.number().nullable().optional(),
    cardsAgainst: z.number().nullable().optional(),
    totalCards: z.number().nullable().optional(),
    foulsFor: z.number().nullable().optional(),
    foulsAgainst: z.number().nullable().optional(),
    yellowCardsFor: z.number().nullable().optional(),
    yellowCardsAgainst: z.number().nullable().optional(),
    redCardsFor: z.number().nullable().optional(),
    redCardsAgainst: z.number().nullable().optional(),
    shotsFor: z.number().nullable().optional(),
    shotsAgainst: z.number().nullable().optional(),
    shotsOnTargetFor: z.number().nullable().optional(),
    shotsOnTargetAgainst: z.number().nullable().optional(),
    marketHomeOdds: z.number().nullable().optional(),
    marketDrawOdds: z.number().nullable().optional(),
    marketAwayOdds: z.number().nullable().optional(),
    marketPhase: z.enum(["closing", "preclose"]).nullable().optional(),
    marketSource: z.string().nullable().optional(),
    referee: z.string().nullable().optional()
  })
  .strict();

export const TeamEventHistorySchema = z
  .object({
    home: z.array(TeamEventMatchSchema).default([]),
    away: z.array(TeamEventMatchSchema).default([])
  })
  .strict();

export const HistoricalPanelSchema = z
  .object({
    items: z.array(SimilarMatchSchema)
  })
  .strict();

export const HistoricalSummarySchema = z
  .object({
    sampleSize: z.number().int().nonnegative(),
    homeWinRate: z.number().min(0).max(1),
    drawRate: z.number().min(0).max(1),
    awayWinRate: z.number().min(0).max(1),
    avgTotalGoals: z.number().nonnegative(),
    avgTotalCorners: z.number().nonnegative(),
    avgTotalCards: z.number().nonnegative()
  })
  .strict();

export const ExpectedGoalsSchema = z
  .object({
    home: z.number(),
    away: z.number(),
    total: z.number()
  })
  .strict();

export const MarketConfidenceSchema = z
  .object({
    winner: z.number().min(0).max(1),
    goals: z.number().min(0).max(1),
    btts: z.number().min(0).max(1),
    corners: z.number().min(0).max(1),
    cards: z.number().min(0).max(1),
    handicap: z.number().min(0).max(1).optional()
  })
  .strict();

export const ConfidenceComponentsSchema = z
  .object({
    calibratedReliability: z.number().min(0).max(1),
    sharpness: z.number().min(0).max(1),
    localBrierSkill: z.number().min(0).max(1).optional(),
    forecastBrierSkill: z.number().min(0).max(1).optional(),
    marketEdgeSkill: z.number().min(0).max(1).optional(),
    expectedResolution: z.number().min(0).max(1).optional(),
    reliabilityConfidence: z.number().min(0).max(1).optional(),
    calibrationError: z.number().min(0).max(1).optional(),
    dataQuality: z.number().min(0).max(1),
    historicalCoverage: z.number().min(0).max(1),
    idqs: z.number().min(0).max(1).optional(),
    talmMargin: z.number().min(0).max(1).optional(),
    lineupContext: z.number().min(0).max(1).optional(),
    informationIntegrity: z.number().min(0).max(1).optional()
  })
  .strict();

export const CalibrationDiagnosticSchema = z
  .object({
    market: z.enum(["winner", "over25", "btts"]),
    rawProbability: z.number().min(0).max(1),
    calibratedProbability: z.number().min(0).max(1),
    reliabilityProbability: z.number().min(0).max(1),
    calibrationError: z.number().min(0).max(1),
    expectedCalibrationError: z.number().min(0).max(1),
    temperature: z.number().positive(),
    forecastBrierSkill: z.number().min(0).max(1),
    marketEdgeSkill: z.number().min(0).max(1),
    sampleSize: z.number().int().nonnegative().nullable().optional(),
    effectiveSampleSize: z.number().nonnegative().nullable().optional(),
    shrinkageWeight: z.number().min(0).max(1).nullable().optional(),
    gateStatus: z.string().nullable().optional(),
    marketBaselineProbability: z.number().min(0).max(1).nullable().optional(),
    evidenceCap: z.number().min(0).max(1).nullable().optional(),
    copyMarketReason: z.string().nullable().optional(),
    enabledResidualGroups: z.array(z.string()).optional(),
    disabledResidualGroups: z.array(z.string()).optional(),
    residualGateReasons: z.record(z.string(), z.string()).optional(),
    residualTilt: z.number().optional(),
    residualGroupTilts: z.record(z.string(), z.union([z.number(), z.record(z.string(), z.number())])).optional()
  })
  .strict();

export const ProbabilityModelSchema = z
  .object({
    kind: z.enum(["dixon_coles"]),
    scoreShapeVersion: z.string().nullable().optional(),
    scoreMatrix: z.array(z.array(z.number().min(0).max(1)).min(1).max(32)).min(1).max(32).nullable().optional(),
    homeLambda: z.number().nonnegative(),
    awayLambda: z.number().nonnegative(),
    marketHomeLambda: z.number().nonnegative().nullable().optional(),
    marketAwayLambda: z.number().nonnegative().nullable().optional(),
    rho: z.number(),
    matrixMass: z.number().min(0).max(1),
    effectiveSampleSize: z.number().nonnegative()
  })
  .strict();

export const ProbabilityTripletSchema = z
  .object({
    home: z.number().min(0).max(1),
    draw: z.number().min(0).max(1),
    away: z.number().min(0).max(1)
  })
  .strict();

export const DevigMethodSchema = z.enum(["multiplicative", "power", "shin"]);

export const PredictionProvenanceSchema = z
  .object({
    asOf: z.string().nullable().optional(),
    horizon: z.string(),
    leadMinutes: z.number().nullable().optional(),
    baselineSource: z.string(),
    baselineMethod: DevigMethodSchema.nullable().optional(),
    baselineProbability: z.record(z.string(), z.number().min(0).max(1)).nullable().optional(),
    modelDelta: z.record(z.string(), z.number()).nullable().optional(),
    modelVersion: z.string()
  })
  .strict();

export const MarketProbabilityMethodSchema = z
  .object({
    method: DevigMethodSchema,
    home: z.number().min(0).max(1),
    draw: z.number().min(0).max(1),
    away: z.number().min(0).max(1),
    overround: z.number().nonnegative()
  })
  .strict();

export const KnnProbabilitySupportSchema = z
  .object({
    k: z.number().int().positive(),
    probabilities: ProbabilityTripletSchema
  })
  .strict();

export const HistoricalOddsUncertaintySchema = z
  .object({
    effectiveSampleSize: z.number().nonnegative(),
    kernelSupport: z.number().nonnegative(),
    entropy: z.number().nonnegative(),
    normalizedEntropy: z.number().min(0).max(1),
    dispersion: z.number().nonnegative(),
    meanDistance: z.number().nonnegative(),
    bandwidth: z.number().nonnegative(),
    stability: z.number().min(0).max(1),
    marketFallbackWeight: z.number().min(0).max(1),
    neighborCount: z.number().int().nonnegative(),
    similarityModel: z.enum(["odds_only_current", "hybrid_similarity_v1"]).optional(),
    featureCoverage: z.number().min(0).max(1).optional(),
    featureDistance: z.number().nonnegative().nullable().optional(),
    oddsDistance: z.number().nonnegative().nullable().optional(),
    contextDistance: z.number().nonnegative().nullable().optional(),
    gateStatus: z.string().optional()
  })
  .strict();

export const HistoricalOddsGoalSummarySchema = z
  .object({
    sampleSize: z.number().int().nonnegative(),
    avgHomeGoals: z.number().nonnegative().nullable().optional(),
    avgAwayGoals: z.number().nonnegative().nullable().optional(),
    avgTotalGoals: z.number().nonnegative().nullable().optional(),
    bttsRate: z.number().min(0).max(1).nullable().optional(),
    over25Rate: z.number().min(0).max(1).nullable().optional(),
    weightedAvgHomeGoals: z.number().nonnegative().nullable().optional(),
    weightedAvgAwayGoals: z.number().nonnegative().nullable().optional(),
    weightedAvgTotalGoals: z.number().nonnegative().nullable().optional(),
    weightedBttsRate: z.number().min(0).max(1).nullable().optional(),
    weightedOver25Rate: z.number().min(0).max(1).nullable().optional()
  })
  .strict();

export const HistoricalOddsMarketComparisonSchema = z
  .object({
    homeDelta: z.number(),
    drawDelta: z.number(),
    awayDelta: z.number(),
    l1Distance: z.number().nonnegative()
  })
  .strict();

export const HistoricalOddsBlendSchema = z
  .object({
    contextual: ProbabilityTripletSchema,
    historical: ProbabilityTripletSchema,
    final: ProbabilityTripletSchema,
    contextualWeight: z.number().min(0).max(1),
    historicalWeight: z.number().min(0).max(1)
  })
  .strict();

export const HistoricalOddsEvidenceSchema = z
  .object({
    devigMethod: DevigMethodSchema,
    marketBaseline: ProbabilityTripletSchema,
    marketProbabilityMethods: z.array(MarketProbabilityMethodSchema).default([]),
    empiricalProbabilities: ProbabilityTripletSchema,
    knnSupport: KnnProbabilitySupportSchema,
    kernelWeightedProbabilities: ProbabilityTripletSchema,
    shrunkProbabilities: ProbabilityTripletSchema,
    comparisonVsMarket: HistoricalOddsMarketComparisonSchema,
    uncertainty: HistoricalOddsUncertaintySchema,
    goalSummary: HistoricalOddsGoalSummarySchema,
    blend: HistoricalOddsBlendSchema,
    similarityModel: z.enum(["odds_only_current", "hybrid_similarity_v1"]).optional(),
    featureCoverage: z.number().min(0).max(1).optional(),
    featureDistance: z.number().nonnegative().nullable().optional(),
    oddsDistance: z.number().nonnegative().nullable().optional(),
    contextDistance: z.number().nonnegative().nullable().optional(),
    gateStatus: z.string().optional()
  })
  .strict();

export const PredictionContributionSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    side: ContributionSideSchema,
    value: z.number(),
    effect: z.number(),
    note: z.string().nullable()
  })
  .strict();

export const PredictionBreakdownSchema = z
  .object({
    homePower: z.number(),
    awayPower: z.number(),
    drawScore: z.number(),
    powerDiff: z.number(),
    contributions: z.array(PredictionContributionSchema)
  })
  .strict();

export const H2HContextSchema = z
  .object({
    sampleSize: z.number().int().nonnegative(),
    recencyDays: z.number().nonnegative().nullable(),
    sameCompetitionSupport: z.number().min(0).max(1),
    teamIdentityConfidence: z.number().min(0).max(1),
    squadRegimeContinuityConfidence: z.number().min(0).max(1),
    homeWins: z.number().int().nonnegative(),
    awayWins: z.number().int().nonnegative(),
    draws: z.number().int().nonnegative(),
    avgHomeGoals: z.number().nonnegative().nullable(),
    avgAwayGoals: z.number().nonnegative().nullable(),
    avgTotalCorners: z.number().nonnegative().nullable(),
    avgTotalCards: z.number().nonnegative().nullable(),
    homeH2hGoalShare: z.number().min(0).max(1).nullable(),
    recencyWeight: z.number().min(0).max(1),
    overallConfidence: z.number().min(0).max(1)
  })
  .strict();

export const PredictionFeatureSummarySchema = z
  .object({
    historicalMatchCount: z.number().int().nonnegative(),
    missingBlocks: z.array(z.string()),
    derivedBlocks: z.array(z.string()),
    agreementSignals: z.array(z.string()),
    sourceState: DataStateSchema,
    oddsBasis: z.enum(["live", "derived"]),
    similarityBasis: z.enum(["live_odds", "derived_odds"]),
    homeFormScore: z.number(),
    awayFormScore: z.number(),
    homeAvailabilityPenalty: z.number(),
    awayAvailabilityPenalty: z.number(),
    homeRotationRisk: z.number(),
    awayRotationRisk: z.number(),
    restEdge: z.number(),
    motivationEdge: z.number(),
    competitionStateEdge: z.number().optional(),
    competitionGoalsAdjustment: z.number().optional(),
    historicalEdge: z.number(),
    oddsEdge: z.number(),
    avgHomeImpliedProbability: z.number(),
    avgDrawImpliedProbability: z.number(),
    avgAwayImpliedProbability: z.number(),
    effectiveSampleSize: z.number().nonnegative().optional(),
    homeLambda: z.number().nonnegative().optional(),
    awayLambda: z.number().nonnegative().optional(),
    marketBlendWeight: z.number().min(0).max(1).optional(),
    historicalCorrectionApplied: z.boolean().optional(),
    historicalCorrectionStrength: z.number().min(0).max(1).optional(),
    calibratedReliability: z.number().min(0).max(1).optional(),
    dataQualityScore: z.number().min(0).max(1).optional(),
    historicalEvidenceStrength: z.number().min(0).max(1).optional(),
    historicalFallbackWeight: z.number().min(0).max(1).optional(),
    historicalDevigMethod: DevigMethodSchema.optional(),
    historicalBandwidth: z.number().nonnegative().optional(),
    weatherConfidence: z.number().min(0).max(1).optional(),
    weatherGoalAdjustment: z.number().optional(),
    weatherCornerAdjustment: z.number().optional(),
    weatherCardAdjustment: z.number().optional(),
    venueHomeEdge: z.number().optional(),
    venueCardsAdjustment: z.number().optional(),
    attendance: z.number().int().nonnegative().nullable().optional(),
    occupancyPct: z.number().min(0).max(1).nullable().optional(),
    crowdHomeEdgeMultiplier: z.number().min(0).max(1.15).optional(),
    crowdNeutralized: z.boolean().optional(),
    kickoffLocalHour: z.number().min(0).max(24).nullable().optional(),
    kickoffGoalsAdjustment: z.number().optional(),
    kickoffHomeAdjustment: z.number().optional(),
    setPieceGoalAdjustment: z.number().optional(),
    setPieceCornerAdjustment: z.number().optional(),
    penaltyGoalAdjustment: z.number().optional(),
    marketResidualGate: z.number().min(0).max(1).optional(),
    residualEnabledGroups: z.array(z.string()).optional(),
    residualDisabledGroups: z.array(z.string()).optional(),
    residualGateReasons: z.record(z.string(), z.string()).optional(),
    refereeCardAdjustment: z.number().optional(),
    refereeSampleSize: z.number().int().nonnegative().optional(),
    refereeFoulsPerMatch: z.number().nonnegative().nullable().optional(),
    refereePenaltiesPerMatch: z.number().nonnegative().nullable().optional(),
    refereeHomeBiasAdjustment: z.number().optional(),
    xgResultsReversionEdge: z.number().optional(),
    xgResultsGoalsAdjustment: z.number().optional(),
    xgResultsConfidence: z.number().min(0).max(1).optional(),
    refereeCrowdBiasAdjustment: z.number().optional(),
    varPenaltyAdjustment: z.number().optional(),
    refereePenaltyConfidence: z.number().min(0).max(1).optional(),
    disciplineRedCardHazard: z.number().min(0).max(1).optional(),
    disciplineYellowCardsTotal: z.number().nonnegative().optional(),
    marketMovementStrength: z.number().min(0).max(1).optional(),
    bookmakerDisagreement: z.number().min(0).optional(),
    sharpConsensusHome: z.number().min(0).max(1).nullable().optional(),
    sharpConsensusDraw: z.number().min(0).max(1).nullable().optional(),
    sharpConsensusAway: z.number().min(0).max(1).nullable().optional(),
    retailConsensusHome: z.number().min(0).max(1).nullable().optional(),
    retailConsensusDraw: z.number().min(0).max(1).nullable().optional(),
    retailConsensusAway: z.number().min(0).max(1).nullable().optional(),
    sharpRetailDisagreement: z.number().min(0).optional(),
    exchangeSupport: z.number().min(0).max(1).optional(),
    liquidityProxy: z.number().min(0).max(1).optional(),
    marketMomentumHome: z.number().optional(),
    marketMomentumDraw: z.number().optional(),
    marketMomentumAway: z.number().optional(),
    homeXiStrengthDelta: z.number().optional(),
    awayXiStrengthDelta: z.number().optional(),
    travelStressEdge: z.number().optional(),
    travelGoalsAdjustment: z.number().optional(),
    travelCardsAdjustment: z.number().optional(),
    congestionLoadAdjustment: z.number().optional(),
    timeZonesCrossed: z.number().min(0).nullable().optional(),
    eastwardHours: z.number().min(0).nullable().optional(),
    eastwardCardAdjustment: z.number().optional(),
    tacticalMatchupEdge: z.number().optional(),
    tacticalGoalsAdjustment: z.number().optional(),
    tacticalCornerAdjustment: z.number().optional(),
    tacticalCardsAdjustment: z.number().optional(),
    regimeInstabilityIndex: z.number().optional(),
    regimeGoalsAdjustment: z.number().optional(),
    regimeRotationAdjustment: z.number().optional(),
    h2hContinuityConfidence: z.number().min(0).max(1).optional(),
    h2hGoalAdjustment: z.number().optional(),
    h2hCornerAdjustment: z.number().optional(),
    h2hCardAdjustment: z.number().optional(),
    h2hWinnerEdge: z.number().optional(),
    openPlayGoalAdjustment: z.number().optional(),
    setPieceProxyGoalAdjustment: z.number().optional(),
    setPieceProxyCornerAdjustment: z.number().optional(),
    setPieceProxyConfidence: z.number().min(0).max(1).optional(),
    openPlaySetPieceSplitConfidence: z.number().min(0).max(1).optional(),
    phase3SkippedSignals: z.array(z.string()).optional(),
    venueCapacity: z.number().int().nonnegative().nullable().optional(),
    venueSurface: z.string().nullable().optional(),
    externalPredictionProvider: z.string().nullable().optional(),
    externalPredictionWeight: z.number().min(0).max(0.1).nullable().optional(),
    externalPredictionAgreement: z.number().min(0).max(1).nullable().optional(),
    externalPredictionHome: z.number().min(0).max(1).nullable().optional(),
    externalPredictionDraw: z.number().min(0).max(1).nullable().optional(),
    externalPredictionAway: z.number().min(0).max(1).nullable().optional(),
    externalPredictionAttackEdge: z.number().nullable().optional(),
    externalPredictionDefenseEdge: z.number().nullable().optional(),
    externalPredictionFormEdge: z.number().nullable().optional(),
    externalPredictionStrengthEdge: z.number().nullable().optional(),
    homeGoalkeeperQualityProxy: z.number().min(0).max(1).nullable().optional(),
    awayGoalkeeperQualityProxy: z.number().min(0).max(1).nullable().optional(),
    homeGoalkeeperConfidence: z.number().min(0).max(1).nullable().optional(),
    awayGoalkeeperConfidence: z.number().min(0).max(1).nullable().optional(),
    homeGoalkeeperLambdaAdjustment: z.number().nullable().optional(),
    awayGoalkeeperLambdaAdjustment: z.number().nullable().optional(),
    residualGateStatus: z.record(z.enum(["winner", "over25", "btts"]), z.string()).optional(),
    sanitizedInPlayOddsDropped: z.number().int().nonnegative().nullable().optional(),
    sanitizedFutureCandidatesDropped: z.number().int().nonnegative().nullable().optional(),
    sanitizedFutureTeamHistoryDropped: z.number().int().nonnegative().nullable().optional(),
    winnerBaseSource: z.string().nullable().optional(),
    noOddsWinnerBase: z.string().nullable().optional(),
    winnerCalibrationMethod: z.string().nullable().optional(),
    winnerCalibrationTrainedBefore: z.string().nullable().optional(),
    ratingsPriorApplied: z.boolean().nullable().optional(),
    ratingsPriorWeight: z.number().nullable().optional(),
    ratingsPriorHomeLambda: z.number().nullable().optional(),
    ratingsPriorAwayLambda: z.number().nullable().optional(),
    ratingsPriorSupportMatches: z.number().int().nonnegative().nullable().optional(),
    ratingsPriorStalenessDays: z.number().nullable().optional(),
    ratingsSnapshotVersion: z.string().nullable().optional()
  })
  .strict();

export const ScorelinePredictionSchema = z
  .object({
    homeGoals: z.number().int().nonnegative(),
    awayGoals: z.number().int().nonnegative(),
    probability: z.number().min(0).max(1)
  })
  .strict();

export const MarketReportSchema = z
  .object({
    over25: z.number().min(0).max(1),
    btts: z.number().min(0).max(1),
    totalGoals: z.number().nonnegative(),
    totalCorners: z.number().nonnegative(),
    totalCards: z.number().nonnegative()
  })
  .strict();

export const HandicapSelectionReportSchema = z
  .object({
    selection: z.enum(["home", "away"]),
    label: z.string(),
    lineValue: z.number(),
    modelProbability: z.number().min(0).max(1),
    averageOdds: z.number().positive().nullable(),
    marketFairProbability: z.number().min(0).max(1).nullable(),
    edge: z.number().nullable(),
    expectedValue: z.number().nullable()
  })
  .strict();

export const HandicapReportSchema = z
  .object({
    lineValue: z.number().nullable(),
    marketAvailable: z.boolean(),
    selections: z.array(HandicapSelectionReportSchema).default([]),
    note: z.string().nullable().optional()
  })
  .strict();

// Joint-market (copula) pricing: the closing market pins each marginal but
// not the dependence between same-match markets; the DC score matrix supplies
// the covariance the marginals leave free. jointProbability is the shipped
// marginals' product plus the (league/bucket-corrected) matrix covariance,
// clamped to the Frechet bounds, so it is always consistent with the shipped
// single-market numbers. Report-only until a venue's joint price is captured.
export const JointPairReportSchema = z
  .object({
    pair: z.enum(["over25_btts", "home_over25", "home_btts"]),
    legA: z.string(),
    legB: z.string(),
    matrixJointProbability: z.number().min(0).max(1),
    matrixMarginalProduct: z.number().min(0).max(1),
    matrixDelta: z.number(),
    adjustedDelta: z.number(),
    jointProbability: z.number().min(0).max(1),
    independenceJointProbability: z.number().min(0).max(1),
    fairParlayOdds: z.number().positive().nullable(),
    independenceParlayOdds: z.number().positive().nullable(),
    mispricingRatio: z.number().nullable(),
    frechetClamped: z.boolean()
  })
  .strict();

export const JointMarketReportSchema = z
  .object({
    artifactVersion: z.string(),
    gateStatus: z.string(),
    pairs: z.array(JointPairReportSchema).default([])
  })
  .strict();

export const PredictionPanelSchema = z
  .object({
    confidenceScore: z.number().min(0).max(1),
    dataQualityScore: z.number().min(0).max(1),
    winnerPrediction: z
      .object({
        home: z.number().min(0).max(1),
        draw: z.number().min(0).max(1),
        away: z.number().min(0).max(1)
      })
      .strict(),
    markets: z.record(z.string(), z.unknown()),
    modelVersion: z.string(),
    calibrationVersion: z.string(),
    confidenceComponents: ConfidenceComponentsSchema,
    featureSummary: PredictionFeatureSummarySchema,
    expectedGoals: ExpectedGoalsSchema,
    marketConfidence: MarketConfidenceSchema,
    probabilityModel: ProbabilityModelSchema,
    predictionProvenance: PredictionProvenanceSchema.nullable().optional(),
    historicalSummary: HistoricalSummarySchema,
    historicalEvidence: HistoricalOddsEvidenceSchema.nullable().optional(),
    breakdown: PredictionBreakdownSchema,
    scorelinePrediction: ScorelinePredictionSchema,
    marketReport: MarketReportSchema,
    handicapReport: HandicapReportSchema.nullable().optional(),
    // optional: tolerates an older ml-service that omits the field entirely;
    // nullable: the new ml-service sends null when the joint artifact gate
    // has not passed. Deploy consumers (worker/api/web) before the producer.
    jointMarketReport: JointMarketReportSchema.nullable().optional(),
    calibrationDiagnostics: z
      .record(z.enum(["winner", "over25", "btts"]), CalibrationDiagnosticSchema)
      .optional(),
    rankedHistoricalMatches: z.array(SimilarMatchSchema).default([])
  })
  .strict();

export const ExplanationPanelSchema = z
  .object({
    summary: z.string(),
    reasons: z.array(z.string()),
    detailedAnalysis: z
      .object({
        verdict: z.string(),
        keySignals: z.array(z.string()).default([]),
        marketRead: z.array(z.string()).default([]),
        uncertaintyNotes: z.array(z.string()).default([])
      })
      .strict()
      .nullable()
      .default(null),
    betRecommendation: z
      .lazy(() => BetRecommendationSchema)
      .nullable()
      .default(null),
    betRecommendations: z.array(BetRecommendationSchema).default([])
  })
  .strict();

export const SourceCoverageSchema = z
  .object({
    baseData: DataStateSchema,
    form: DataStateSchema,
    intelligence: DataStateSchema,
    odds: DataStateSchema
  })
  .strict();

export const DataFreshnessSchema = z
  .object({
    provider: z.string(),
    lastSyncedAt: z.string().nullable(),
    formSyncedAt: z.string().nullable(),
    intelligenceCollectedAt: z.string().nullable(),
    oddsCollectedAt: z.string().nullable()
  })
  .strict();

export const ScrapeTargetUpsertSchema = z
  .object({
    key: z.string().min(1),
    name: z.string().min(1),
    baseUrl: z.string().url(),
    enabled: z.boolean()
  })
  .strict();

export const ScrapeTargetSchema = ScrapeTargetUpsertSchema.extend({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string()
}).strict();

export const SourceHealthSchema = z
  .object({
    sourceKey: z.string(),
    status: HealthStatusSchema,
    responseTimeMs: z.number().int().nonnegative().nullable(),
    errorMessage: z.string().nullable(),
    capturedAt: z.string()
  })
  .strict();

export const AdminModelMetricsSchema = z
  .object({
    modelVersion: z.string(),
    predictionCount: z.number().int().nonnegative(),
    recentJobCount: z.number().int().nonnegative()
  })
  .strict();

export const ClosingLineValueMarketSchema = z.enum([
  "1x2",
  "goals_total",
  "btts",
  "asian_handicap",
  "joint"
]);

export const ClosingLineValueStatsSchema = z
  .object({
    sampleSize: z.number().int().nonnegative(),
    // clvMean is measured against the de-vigged FAIR close when closing
    // fairProbability samples exist (research: raw-close CLV is biased by the
    // closing vig); rawClvMean keeps the legacy raw-close basis for
    // continuity, and fairBasisShare reports how many samples used the fair
    // basis.
    clvMean: z.number().nullable(),
    clvStd: z.number().nullable().optional().default(null),
    rawClvMean: z.number().nullable().optional().default(null),
    fairBasisShare: z.number().min(0).max(1).nullable().optional().default(null),
    clvHitRate: z.number().min(0).max(1).nullable(),
    expectedClvMean: z.number().nullable().optional().default(null),
    averageEntryOdds: z.number().positive().nullable(),
    averageClosingOdds: z.number().positive().nullable(),
    averageEntryEdge: z.number().nullable(),
    averageClosingEdge: z.number().nullable(),
    edgeRetentionRate: z.number().min(0).max(1).nullable(),
    roi: z.number().nullable(),
    winRate: z.number().min(0).max(1).nullable()
  })
  .strict();

export const ClosingLineValueMarketReportSchema = ClosingLineValueStatsSchema.extend({
  market: ClosingLineValueMarketSchema
}).strict();

export const ClosingLineValueReportSchema = z
  .object({
    generatedAt: z.string(),
    sampleSize: z.number().int().nonnegative(),
    global: ClosingLineValueStatsSchema,
    markets: z.array(ClosingLineValueMarketReportSchema)
  })
  .strict();

// Kelly staking suggestions (research Theory 5): half-Kelly with
// Baker-McHale shrinkage from CLV-meter uncertainty, same-match breadth
// collapse, and a per-match exposure cap. Deterministic app logic — the LLM
// explanation layer never recommends stakes.
export const DemoBetStakeSuggestionSchema = z
  .object({
    recommendationId: z.string().nullable(),
    market: z.string().nullable(),
    selection: z.string().nullable(),
    kellyFraction: z.number().min(0),
    shrinkage: z.number().min(0).max(1),
    suggestedStake: z.number().min(0),
    kellySuppressed: z.boolean(),
    note: z.string().nullable().optional().default(null)
  })
  .strict();

export const DemoBetStakingResponseSchema = z
  .object({
    jobId: z.string(),
    balance: z.number(),
    perMatchCap: z.number(),
    suggestions: z.array(DemoBetStakeSuggestionSchema)
  })
  .strict();

export const AdminSystemDependencyKeySchema = z.enum([
  "database",
  "redis",
  "scraper-service",
  "ml-service",
  "analysis-queue"
]);

export const AdminSystemDependencySchema = z
  .object({
    key: AdminSystemDependencyKeySchema,
    label: z.string(),
    status: HealthStatusSchema,
    responseTimeMs: z.number().int().nonnegative().nullable(),
    detail: z.string().nullable(),
    stats: z.record(z.number().int().nonnegative()).optional()
  })
  .strict();

export const AdminSystemStatusSchema = z
  .object({
    checkedAt: z.string(),
    dependencies: z.array(AdminSystemDependencySchema)
  })
  .strict();

export const InternalScrapeRequestSchema = z
  .object({
    jobId: z.string(),
    matchId: z.string(),
    targets: z.array(z.string()).default([]),
    match: MatchContextSchema,
    providerContext: ScrapeProviderContextSchema.optional()
  })
  .strict();

export const InternalRefereeProfileRequestSchema = z
  .object({
    jobId: z.string(),
    matchId: z.string(),
    match: MatchContextSchema
  })
  .strict();

export const InternalRefereeProfileResponseSchema = z
  .object({
    profile: RefereeProfileSchema.nullable(),
    provider: z.string(),
    dataState: DataStateSchema,
    collectedAt: z.string().nullable(),
    warnings: z.array(z.string()).default([])
  })
  .strict();

export const InternalPredictRequestSchema = z
  .object({
    jobId: z.string(),
    matchId: z.string(),
    match: MatchContextSchema,
    historicalCandidates: z.array(HistoricalCandidateSchema).default([]),
    teamHistories: TeamEventHistorySchema.default({ home: [], away: [] }),
    refereeProfile: RefereeProfileSchema.nullable().optional(),
    h2hContext: H2HContextSchema.nullable().optional(),
    externalPrediction: ExternalPredictionContextSchema.nullable().optional(),
    intelligence: IntelligencePayloadSchema,
    odds: OddsPayloadSchema
  })
  .strict();

export const InternalPredictResponseSchema = PredictionPanelSchema;

export const InternalExplainRequestSchema = z
  .object({
    jobId: z.string(),
    matchId: z.string(),
    match: MatchContextSchema,
    prediction: InternalPredictResponseSchema,
    intelligence: IntelligencePayloadSchema,
    odds: OddsPayloadSchema
  })
  .strict();

export const InternalExplainResponseSchema = z
  .object({
    summary: z.string(),
    reasons: z.array(z.string()).default([]),
    detailedAnalysis: ExplanationPanelSchema.shape.detailedAnalysis,
    betRecommendation: ExplanationPanelSchema.shape.betRecommendation,
    betRecommendations: ExplanationPanelSchema.shape.betRecommendations
  })
  .strict();

export const AnalysisResultSchema = z
  .object({
    jobId: z.string(),
    matchId: z.string(),
    summary: z.string(),
    confidenceScore: z.number().min(0).max(1),
    winnerPrediction: z
      .object({
        home: z.number().min(0).max(1),
        draw: z.number().min(0).max(1),
        away: z.number().min(0).max(1)
      })
      .strict(),
    markets: z.record(z.string(), z.unknown()),
    match: MatchContextSchema,
    intelligence: IntelligencePayloadSchema,
    odds: OddsPayloadSchema,
    historical: HistoricalPanelSchema,
    prediction: PredictionPanelSchema,
    explanation: ExplanationPanelSchema,
    sourceCoverage: SourceCoverageSchema,
    dataFreshness: DataFreshnessSchema,
    warnings: z.array(z.string()),
    generatedAt: z.string()
  })
  .strict();

export const CompletedAnalysisItemSchema = z
  .object({
    jobId: z.string(),
    completedAt: z.string().nullable(),
    generatedAt: z.string(),
    summary: z.string(),
    confidenceScore: z.number().min(0).max(1),
    winnerPrediction: z
      .object({
        home: z.number().min(0).max(1),
        draw: z.number().min(0).max(1),
        away: z.number().min(0).max(1)
      })
      .strict(),
    scorelinePrediction: ScorelinePredictionSchema,
    marketReport: MarketReportSchema,
    betRecommendation: ExplanationPanelSchema.shape.betRecommendation,
    betRecommendations: ExplanationPanelSchema.shape.betRecommendations,
    warnings: z.array(z.string()),
    match: MatchContextSchema
  })
  .strict();

export const DemoBetStatusSchema = z.enum(["pending", "won", "lost", "void"]);

export const DemoBetSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    jobId: z.string(),
    matchId: z.string(),
    recommendationId: z.string(),
    recommendationKey: z.string(),
    market: BetRecommendationMarketSchema,
    selection: z.string(),
    label: z.string(),
    lineValue: z.number().nullable(),
    oddsValue: z.number().positive(),
    stake: z.number().positive(),
    status: DemoBetStatusSchema,
    placedAt: z.string(),
    settledAt: z.string().nullable(),
    payout: z.number().nullable(),
    profitLoss: z.number().nullable(),
    settlementReason: z.string().nullable(),
    recommendation: BetRecommendationSchema,
    resultSnapshot: z.record(z.string(), z.unknown()).nullable()
  })
  .strict();

export const DemoBetAccountSchema = z
  .object({
    id: z.string(),
    userId: z.string(),
    startingBalance: z.number(),
    balance: z.number(),
    totalStaked: z.number(),
    totalReturned: z.number(),
    defaultStake: z.number(),
    createdAt: z.string(),
    updatedAt: z.string()
  })
  .strict();

export const PlaceDemoBetSchema = z
  .object({
    jobId: z.string().min(1),
    recommendationId: z.string().min(1),
    stake: z.number().positive(),
    allowNoPlay: z.boolean().optional()
  })
  .strict();

export const DemoBetAccountResponseSchema = z
  .object({
    account: DemoBetAccountSchema,
    pendingBets: z.array(DemoBetSchema),
    recentBets: z.array(DemoBetSchema)
  })
  .strict();

export const PlaceDemoBetResponseSchema = z
  .object({
    account: DemoBetAccountSchema,
    bet: DemoBetSchema
  })
  .strict();

export const DemoBetSettleResponseSchema = z
  .object({
    account: DemoBetAccountSchema,
    settledBets: z.array(DemoBetSchema)
  })
  .strict();

export const AuthResponseSchema = z
  .object({
    user: AuthUserSchema,
    accessToken: z.string()
  })
  .strict();

export const MatchSearchResponseSchema = z
  .object({
    items: z.array(MatchContextSchema),
    notice: MatchSearchNoticeSchema.optional(),
    pagination: z
      .object({
        limit: z.number().int().positive().max(50),
        offset: z.number().int().nonnegative(),
        hasMore: z.boolean()
      })
      .strict()
      .optional()
  })
  .strict();

export const MatchDetailResponseSchema = z
  .object({
    match: MatchContextSchema
  })
  .strict();

export const ProviderBudgetSchema = z
  .object({
    provider: z.string(),
    configured: z.boolean(),
    windowSeconds: z.number().int().positive(),
    maxRequests: z.number().int().positive(),
    usedRequests: z.number().int().nonnegative(),
    remainingRequests: z.number().int().nonnegative(),
    resetsInSeconds: z.number().int().nonnegative(),
    withinLimit: z.boolean()
  })
  .strict();

export const ProviderBudgetResponseSchema = z
  .object({
    budget: ProviderBudgetSchema
  })
  .strict();

export const AnalysisResultResponseSchema = z
  .object({
    result: AnalysisResultSchema
  })
  .strict();

export const CompletedAnalysesResponseSchema = z
  .object({
    items: z.array(CompletedAnalysisItemSchema)
  })
  .strict();

export const AdminScrapeTargetsResponseSchema = z
  .object({
    items: z.array(ScrapeTargetSchema)
  })
  .strict();

export const AdminSourceHealthResponseSchema = z
  .object({
    items: z.array(SourceHealthSchema)
  })
  .strict();

export const AdminModelMetricsResponseSchema = z
  .object({
    metrics: AdminModelMetricsSchema
  })
  .strict();

export const AdminClosingLineValueReportResponseSchema = z
  .object({
    report: ClosingLineValueReportSchema
  })
  .strict();

export const AdminSystemStatusResponseSchema = z
  .object({
    systemStatus: AdminSystemStatusSchema
  })
  .strict();

export type AuthRegisterInput = z.infer<typeof AuthRegisterSchema>;
export type AuthLoginInput = z.infer<typeof AuthLoginSchema>;
export type MatchSearchQuery = z.input<typeof MatchSearchQuerySchema>;
export type MatchSourceMetadata = z.infer<typeof MatchSourceMetadataSchema>;
export type ClosingLineValueReport = z.infer<typeof ClosingLineValueReportSchema>;
export type ClosingLineValueMarketReport = z.infer<typeof ClosingLineValueMarketReportSchema>;
export type MatchCoverage = z.infer<typeof MatchCoverageSchema>;
export type MatchWeatherContext = z.infer<typeof MatchWeatherContextSchema>;
export type RefereeProfile = z.infer<typeof RefereeProfileSchema>;
export type TeamReference = z.infer<typeof TeamReferenceSchema>;
export type TeamFormSnapshot = z.infer<typeof TeamFormSnapshotSchema>;
export type MatchContext = z.infer<typeof MatchContextSchema>;
export type OddsCaptureStatus = z.infer<typeof OddsCaptureStatusSchema>;
export type ProviderEndpointCoverage = z.infer<typeof ProviderEndpointCoverageSchema>;
export type ScrapeSourceContext = z.infer<typeof ScrapeSourceContextSchema>;
export type ExternalPredictionContext = z.infer<typeof ExternalPredictionContextSchema>;
export type ScrapeTopPlayerSignal = z.infer<typeof ScrapeTopPlayerSignalSchema>;
export type ScrapeTeamSeasonMetric = z.infer<typeof ScrapeTeamSeasonMetricSchema>;
export type CompetitionPressureType = z.infer<typeof CompetitionPressureTypeSchema>;
export type CompetitionStateSnapshot = z.infer<typeof CompetitionStateSnapshotSchema>;
export type TravelLoad = z.infer<typeof TravelLoadSchema>;
export type TacticalMatchup = z.infer<typeof TacticalMatchupSchema>;
export type RegimeState = z.infer<typeof RegimeStateSchema>;
export type ScrapeTeamContext = z.infer<typeof ScrapeTeamContextSchema>;
export type ScrapeLineupAppearance = z.infer<typeof ScrapeLineupAppearanceSchema>;
export type ScrapeProviderContext = z.infer<typeof ScrapeProviderContextSchema>;
export type MatchSearchNotice = z.infer<typeof MatchSearchNoticeSchema>;
export type ManualOneXTwoOdds = z.infer<typeof ManualOneXTwoOddsSchema>;
export type ManualTotalsOdds = z.infer<typeof ManualTotalsOddsSchema>;
export type ManualBttsOdds = z.infer<typeof ManualBttsOddsSchema>;
export type ManualMarketOdds = z.infer<typeof ManualMarketOddsSchema>;
export type ManualPlayerAvailability = z.infer<typeof ManualPlayerAvailabilitySchema>;
export type ManualTeamIntelligenceInput = z.infer<typeof ManualTeamIntelligenceInputSchema>;
export type ManualIntelligenceInput = z.infer<typeof ManualIntelligenceInputSchema>;
export type StartAnalysisInput = z.infer<typeof StartAnalysisSchema>;
export type AnalysisStatusEvent = z.infer<typeof AnalysisStatusEventSchema>;
export type TeamProfile = z.infer<typeof TeamProfileSchema>;
export type PlayerAvailability = z.infer<typeof PlayerAvailabilitySchema>;
export type TeamIntelligenceSnapshot = z.infer<typeof TeamIntelligenceSnapshotSchema>;
export type SourceEvidence = z.infer<typeof SourceEvidenceSchema>;
export type IntelligencePayload = z.infer<typeof IntelligencePayloadSchema>;
export type OddsPayload = z.infer<typeof OddsPayloadSchema>;
export type OddsSnapshot = z.infer<typeof OddsPayloadSchema.shape.snapshots.element>;
export type BetRecommendationMarket = z.infer<typeof BetRecommendationMarketSchema>;
export type BetRecommendation = z.infer<typeof BetRecommendationSchema>;
export type SimilarMatch = z.infer<typeof SimilarMatchSchema>;
export type HistoricalCandidate = z.infer<typeof HistoricalCandidateSchema>;
export type TeamEventMatch = z.infer<typeof TeamEventMatchSchema>;
export type TeamEventHistory = z.infer<typeof TeamEventHistorySchema>;
export type HistoricalPanel = z.infer<typeof HistoricalPanelSchema>;
export type HistoricalSummary = z.infer<typeof HistoricalSummarySchema>;
export type ExpectedGoals = z.infer<typeof ExpectedGoalsSchema>;
export type MarketConfidence = z.infer<typeof MarketConfidenceSchema>;
export type ConfidenceComponents = z.infer<typeof ConfidenceComponentsSchema>;
export type CalibrationDiagnostic = z.infer<typeof CalibrationDiagnosticSchema>;
export type ProbabilityModel = z.infer<typeof ProbabilityModelSchema>;
export type ProbabilityTriplet = z.infer<typeof ProbabilityTripletSchema>;
export type DevigMethod = z.infer<typeof DevigMethodSchema>;
export type PredictionProvenance = z.infer<typeof PredictionProvenanceSchema>;
export type MarketProbabilityMethod = z.infer<typeof MarketProbabilityMethodSchema>;
export type KnnProbabilitySupport = z.infer<typeof KnnProbabilitySupportSchema>;
export type HistoricalOddsUncertainty = z.infer<typeof HistoricalOddsUncertaintySchema>;
export type HistoricalOddsGoalSummary = z.infer<typeof HistoricalOddsGoalSummarySchema>;
export type HistoricalOddsMarketComparison = z.infer<typeof HistoricalOddsMarketComparisonSchema>;
export type HistoricalOddsBlend = z.infer<typeof HistoricalOddsBlendSchema>;
export type HistoricalOddsEvidence = z.infer<typeof HistoricalOddsEvidenceSchema>;
export type PredictionContribution = z.infer<typeof PredictionContributionSchema>;
export type PredictionBreakdown = z.infer<typeof PredictionBreakdownSchema>;
export type H2HContext = z.infer<typeof H2HContextSchema>;
export type PredictionFeatureSummary = z.infer<typeof PredictionFeatureSummarySchema>;
export type ScorelinePrediction = z.infer<typeof ScorelinePredictionSchema>;
export type MarketReport = z.infer<typeof MarketReportSchema>;
export type HandicapSelectionReport = z.infer<typeof HandicapSelectionReportSchema>;
export type HandicapReport = z.infer<typeof HandicapReportSchema>;
export type PredictionPanel = z.infer<typeof PredictionPanelSchema>;
export type ExplanationPanel = z.infer<typeof ExplanationPanelSchema>;
export type SourceCoverage = z.infer<typeof SourceCoverageSchema>;
export type DataFreshness = z.infer<typeof DataFreshnessSchema>;
export type AnalysisResult = z.infer<typeof AnalysisResultSchema>;
export type CompletedAnalysisItem = z.infer<typeof CompletedAnalysisItemSchema>;
export type DemoBetStatus = z.infer<typeof DemoBetStatusSchema>;
export type DemoBet = z.infer<typeof DemoBetSchema>;
export type DemoBetAccount = z.infer<typeof DemoBetAccountSchema>;
export type PlaceDemoBetInput = z.infer<typeof PlaceDemoBetSchema>;
export type DemoBetAccountResponse = z.infer<typeof DemoBetAccountResponseSchema>;
export type PlaceDemoBetResponse = z.infer<typeof PlaceDemoBetResponseSchema>;
export type DemoBetSettleResponse = z.infer<typeof DemoBetSettleResponseSchema>;
export type DemoBetStakeSuggestion = z.infer<typeof DemoBetStakeSuggestionSchema>;
export type DemoBetStakingResponse = z.infer<typeof DemoBetStakingResponseSchema>;
export type AuthResponse = z.infer<typeof AuthResponseSchema>;
export type MatchSearchResponse = z.infer<typeof MatchSearchResponseSchema>;
export type MatchDetailResponse = z.infer<typeof MatchDetailResponseSchema>;
export type ProviderBudget = z.infer<typeof ProviderBudgetSchema>;
export type ProviderBudgetResponse = z.infer<typeof ProviderBudgetResponseSchema>;
export type AnalysisResultResponse = z.infer<typeof AnalysisResultResponseSchema>;
export type CompletedAnalysesResponse = z.infer<typeof CompletedAnalysesResponseSchema>;
export type ScrapeTargetUpsertInput = z.infer<typeof ScrapeTargetUpsertSchema>;
export type ScrapeTarget = z.infer<typeof ScrapeTargetSchema>;
export type SourceHealth = z.infer<typeof SourceHealthSchema>;
export type AdminModelMetrics = z.infer<typeof AdminModelMetricsSchema>;
export type AdminSystemDependencyKey = z.infer<typeof AdminSystemDependencyKeySchema>;
export type AdminSystemDependency = z.infer<typeof AdminSystemDependencySchema>;
export type AdminSystemStatus = z.infer<typeof AdminSystemStatusSchema>;
export type InternalScrapeRequest = z.infer<typeof InternalScrapeRequestSchema>;
export type InternalRefereeProfileRequest = z.infer<typeof InternalRefereeProfileRequestSchema>;
export type InternalRefereeProfileResponse = z.infer<typeof InternalRefereeProfileResponseSchema>;
export type InternalPredictRequest = z.infer<typeof InternalPredictRequestSchema>;
export type InternalPredictResponse = z.infer<typeof InternalPredictResponseSchema>;
export type InternalExplainRequest = z.infer<typeof InternalExplainRequestSchema>;
export type InternalExplainResponse = z.infer<typeof InternalExplainResponseSchema>;
export type AdminScrapeTargetsResponse = z.infer<typeof AdminScrapeTargetsResponseSchema>;
export type AdminSourceHealthResponse = z.infer<typeof AdminSourceHealthResponseSchema>;
export type AdminModelMetricsResponse = z.infer<typeof AdminModelMetricsResponseSchema>;
export type AdminSystemStatusResponse = z.infer<typeof AdminSystemStatusResponseSchema>;

from typing import Literal

from pydantic import BaseModel, Field

DataState = Literal["fresh", "stale", "partial"]
AvailabilityStatus = Literal["out", "doubtful", "suspended"]
KeyPlayerTier = Literal["core", "important", "rotation", "depth"]
TeamSide = Literal["home", "away"]
ContributionSide = Literal["home", "away", "draw", "shared"]
SimilarMatchOutcome = Literal["home", "draw", "away"]
DevigMethod = Literal["multiplicative", "power", "shin"]
CompetitionPressureType = Literal[
    "title",
    "europe",
    "safety",
    "dead_rubber",
    "mid_table",
    "unknown",
]


class MatchSourceMetadata(BaseModel):
    provider: str
    externalMatchId: str | None = None
    lastSyncedAt: str | None = None
    dataState: DataState


class MatchCoverage(BaseModel):
    baseData: DataState
    form: DataState


class MatchWeatherContext(BaseModel):
    summary: str | None = None
    temperatureC: float | None = None
    windSpeedMps: float | None = None
    humidityPct: float | None = None
    precipitationMm: float | None = None
    venueLatitude: float | None = None
    venueLongitude: float | None = None
    venueCapacity: int | None = None
    venueSurface: str | None = None
    attendance: int | None = None
    occupancyPct: float | None = None
    crowdRestriction: str | None = None
    isBehindClosedDoors: bool | None = None
    isSameStadiumDerby: bool | None = None
    venueAltitudeM: float | None = None
    venueGeoSource: str | None = None
    venueAltitudeSource: str | None = None
    venueSourceUrls: list[str] = Field(default_factory=list)
    capturedAt: str | None = None


class RefereeProfile(BaseModel):
    referee: str
    sampleSize: int
    foulsPerMatch: float | None = None
    cardsPerMatch: float | None = None
    yellowCardsPerMatch: float | None = None
    redCardsPerMatch: float | None = None
    penaltiesPerMatch: float | None = None
    varMomentsPerMatch: float | None = None
    homePenaltyShare: float | None = None
    homeFoulDifferential: float | None = None
    homeCardDifferential: float | None = None
    shrinkageWeight: float
    source: str
    computedAt: str
    sourceUrls: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class ExternalPredictionProbabilities(BaseModel):
    home: float
    draw: float
    away: float


class ExternalPredictionComparison(BaseModel):
    formHome: float | None = None
    formAway: float | None = None
    attackHome: float | None = None
    attackAway: float | None = None
    defenseHome: float | None = None
    defenseAway: float | None = None
    h2hHome: float | None = None
    h2hAway: float | None = None
    goalsHome: float | None = None
    goalsAway: float | None = None
    totalHome: float | None = None
    totalAway: float | None = None
    poissonHome: float | None = None
    poissonAway: float | None = None


class ExternalPredictionContext(BaseModel):
    provider: str
    fixtureId: str | None = None
    probabilities: ExternalPredictionProbabilities
    advice: str | None = None
    winnerName: str | None = None
    comparison: ExternalPredictionComparison | None = None
    impactMode: Literal["advisory"] = "advisory"
    collectedAt: str | None = None


class H2HContext(BaseModel):
    sampleSize: int
    recencyDays: float | None = None
    sameCompetitionSupport: float
    teamIdentityConfidence: float
    squadRegimeContinuityConfidence: float
    homeWins: int
    awayWins: int
    draws: int
    avgHomeGoals: float | None = None
    avgAwayGoals: float | None = None
    avgTotalCorners: float | None = None
    avgTotalCards: float | None = None
    homeH2hGoalShare: float | None = None
    recencyWeight: float
    overallConfidence: float


class TeamReference(BaseModel):
    id: str
    name: str


class TeamFormSnapshot(BaseModel):
    teamId: str
    teamName: str
    homeAwayFlag: TeamSide
    last5Results: list[str] = Field(default_factory=list)
    avgGoalsScored: float
    avgGoalsConceded: float
    strengthRating: float | None = None
    xgFor: float | None = None
    xgAgainst: float | None = None
    xgDiff: float | None = None
    xgSampleSize: int | None = None
    xgSource: Literal["provider", "proxy-shots", "derived-goals"] | None = None
    syncedAt: str | None = None
    provider: str | None = None
    dataState: DataState


class MatchContext(BaseModel):
    matchId: str
    kickoffAt: str
    kickoffTimezone: str | None = None
    kickoffLocalHour: float | None = None
    league: str
    leagueId: str | None = None
    country: str | None = None
    season: int | None = None
    status: str | None = None
    venue: str | None = None
    venueCity: str | None = None
    venueCountry: str | None = None
    referee: str | None = None
    weather: MatchWeatherContext | None = None
    homeTeam: TeamReference
    awayTeam: TeamReference
    source: MatchSourceMetadata
    coverage: MatchCoverage
    form: list[TeamFormSnapshot] = Field(default_factory=list)


class TeamProfile(BaseModel):
    attackRating: float
    defenseRating: float
    tempoRating: float
    aggressionRating: float
    setPieceRating: float
    crossingReliance: float = 0.5
    aerialReliance: float = 0.5
    shortPassingReliance: float = 0.5


class PlayerAvailability(BaseModel):
    playerName: str
    position: str
    status: AvailabilityStatus
    impactScore: float
    sourceImpactScore: float | None = None
    playerImportanceScore: float | None = None
    keyPlayerTier: KeyPlayerTier | None = None
    seasonAppearances: int | None = None
    seasonMinutesPlayed: int | None = None
    marketValueEur: int | None = None
    minutesShare: float | None = None
    attackImpact: float | None = None
    defenseImpact: float | None = None
    replacementQuality: float | None = None
    starterProbability: float | None = None
    note: str | None = None


class CompetitionStateSnapshot(BaseModel):
    tablePosition: int | None = None
    points: int | None = None
    matchesPlayed: int | None = None
    gamesRemaining: int | None = None
    pointsToTitle: int | None = None
    pointsToEurope: int | None = None
    pointsToSafety: int | None = None
    pressureType: CompetitionPressureType | None = None
    mustWinIndex: float | None = None
    deadRubber: bool | None = None
    rotationIncentive: float | None = None


class TravelLoad(BaseModel):
    distanceKm: float = 0.0
    awayStreak: int = 0
    matchesLast7Days: int = 0
    matchesLast14Days: int = 0
    midweekLoad: float = 0.0
    continentalLoad: float = 0.0
    travelStressIndex: float = 0.0
    congestionIndex: float = 0.0
    timeZonesCrossed: float | None = None
    eastwardHours: float | None = None


class TacticalMatchup(BaseModel):
    tempoMismatch: float = 0.0
    crossingAerialEdge: float = 0.0
    aggressionEdge: float = 0.0
    shortPassingTempoFit: float = 0.0
    setPieceAerialEdge: float = 0.0
    matchupConfidence: float = 0.0


class RegimeState(BaseModel):
    lineupContinuity: float = 1.0
    rotationShift: float = 0.0
    xgResultsReversion: float = 0.0
    regimeInstabilityIndex: float = 0.0
    decayWeight: float = 1.0


class GoalkeeperContext(BaseModel):
    expectedStarterName: str | None = None
    confirmedStarterName: str | None = None
    starterConfidence: float = 0.0
    qualityProxy: float = 0.5
    replacementQualityProxy: float = 0.5
    sampleSize: int = 0
    dataConfidence: float = 0.0
    source: str | None = None
    warnings: list[str] = Field(default_factory=list)


class TeamIntelligenceSnapshot(BaseModel):
    teamId: str
    teamName: str
    absences: list[PlayerAvailability] = Field(default_factory=list)
    rotationRisk: float
    restDays: int | None = None
    motivation: float
    lineupConfidence: float
    tacticalNotes: list[str] = Field(default_factory=list)
    teamProfile: TeamProfile
    availabilityPenalty: float
    attackAvailabilityPenalty: float = 0.0
    defenseAvailabilityPenalty: float = 0.0
    squadStability: float = 1.0
    xgFor: float | None = None
    xgAgainst: float | None = None
    xgDiff: float | None = None
    xgSource: str | None = None
    competitionState: CompetitionStateSnapshot | None = None
    travelLoad: TravelLoad | None = None
    tacticalMatchup: TacticalMatchup | None = None
    regimeState: RegimeState | None = None
    goalkeeperContext: GoalkeeperContext | None = None


class SourceEvidence(BaseModel):
    signal: Literal["xg", "lineups", "team-news", "venue"]
    provider: str
    sourceUrl: str
    teamSide: TeamSide | None = None
    note: str | None = None


class IntelligencePayload(BaseModel):
    injuries: list[str] = Field(default_factory=list)
    suspensions: list[str] = Field(default_factory=list)
    lineups: list[str] = Field(default_factory=list)
    formNotes: list[str] = Field(default_factory=list)
    home: TeamIntelligenceSnapshot
    away: TeamIntelligenceSnapshot
    provider: str
    dataState: DataState
    collectedAt: str | None = None
    warnings: list[str] = Field(default_factory=list)
    venueContext: MatchWeatherContext | None = None
    sourceEvidence: list[SourceEvidence] = Field(default_factory=list)


class OddsSnapshot(BaseModel):
    source: str
    bookmaker: str | None = None
    market: str
    selection: str
    phase: str | None = None
    lineValue: float | None = None
    oddsValue: float
    impliedProbability: float
    fairProbability: float | None = None
    capturedAt: str | None = None
    metadata: dict[str, object] | None = None


class OddsPayload(BaseModel):
    snapshots: list[OddsSnapshot] = Field(default_factory=list)
    provider: str
    dataState: DataState
    collectedAt: str | None = None
    warnings: list[str] = Field(default_factory=list)


class SimilarMatch(BaseModel):
    id: str
    date: str | None = None
    season: int | None = None
    league: str
    homeTeam: str
    awayTeam: str
    similarity: float
    result: SimilarMatchOutcome | None = None
    homeGoals: float | None = None
    awayGoals: float | None = None
    totalGoals: float | None = None
    totalCorners: float | None = None
    totalCards: float | None = None
    homeOdds: float | None = None
    drawOdds: float | None = None
    awayOdds: float | None = None
    featureDistance: float | None = None
    contextDistance: float | None = None
    oddsDistance: float | None = None
    kernelWeight: float | None = None


class HistoricalCandidate(BaseModel):
    id: str
    date: str | None = None
    season: int | None = None
    league: str
    homeTeam: str
    awayTeam: str
    result: SimilarMatchOutcome | None = None
    homeGoals: float | None = None
    awayGoals: float | None = None
    totalGoals: float | None = None
    totalCorners: float | None = None
    totalCards: float | None = None
    homeOdds: float | None = None
    drawOdds: float | None = None
    awayOdds: float | None = None
    fairHomeProbability: float | None = None
    fairDrawProbability: float | None = None
    fairAwayProbability: float | None = None
    over25Odds: float | None = None
    under25Odds: float | None = None
    fairOver25Probability: float | None = None
    fairUnder25Probability: float | None = None
    fairBttsProbability: float | None = None
    asianHandicapLine: float | None = None
    asianHandicapHomeOdds: float | None = None
    asianHandicapAwayOdds: float | None = None
    fairAsianHandicapHomeProbability: float | None = None
    fairAsianHandicapAwayProbability: float | None = None
    homeFormXgDiff: float | None = None
    awayFormXgDiff: float | None = None
    homeXgFor: float | None = None
    homeXgAgainst: float | None = None
    awayXgFor: float | None = None
    awayXgAgainst: float | None = None
    formSampleSize: int | None = None
    homeStrengthRating: float | None = None
    awayStrengthRating: float | None = None
    homeAvgGoalsScored: float | None = None
    awayAvgGoalsScored: float | None = None
    homeAvgGoalsConceded: float | None = None
    awayAvgGoalsConceded: float | None = None
    referee: str | None = None
    weatherSummary: str | None = None
    similarity: float | None = None
    oddsDistance: float | None = None


class TeamEventMatch(BaseModel):
    matchId: str
    date: str | None = None
    venueSide: TeamSide
    goalsFor: float | None = None
    goalsAgainst: float | None = None
    totalGoals: float | None = None
    cornersFor: float | None = None
    cornersAgainst: float | None = None
    totalCorners: float | None = None
    cardsFor: float | None = None
    cardsAgainst: float | None = None
    totalCards: float | None = None
    foulsFor: float | None = None
    foulsAgainst: float | None = None
    yellowCardsFor: float | None = None
    yellowCardsAgainst: float | None = None
    redCardsFor: float | None = None
    redCardsAgainst: float | None = None
    shotsFor: float | None = None
    shotsAgainst: float | None = None
    shotsOnTargetFor: float | None = None
    shotsOnTargetAgainst: float | None = None
    marketHomeOdds: float | None = None
    marketDrawOdds: float | None = None
    marketAwayOdds: float | None = None
    marketPhase: Literal["closing", "preclose"] | None = None
    marketSource: str | None = None
    referee: str | None = None


class TeamEventHistory(BaseModel):
    home: list[TeamEventMatch] = Field(default_factory=list)
    away: list[TeamEventMatch] = Field(default_factory=list)


class HistoricalSummary(BaseModel):
    sampleSize: int
    homeWinRate: float
    drawRate: float
    awayWinRate: float
    avgTotalGoals: float
    avgTotalCorners: float
    avgTotalCards: float


class ExpectedGoals(BaseModel):
    home: float
    away: float
    total: float


class MarketConfidence(BaseModel):
    winner: float
    goals: float
    btts: float
    corners: float
    cards: float
    handicap: float = 0.0


class ConfidenceComponents(BaseModel):
    calibratedReliability: float
    sharpness: float
    localBrierSkill: float | None = None
    forecastBrierSkill: float | None = None
    marketEdgeSkill: float | None = None
    expectedResolution: float | None = None
    reliabilityConfidence: float | None = None
    calibrationError: float | None = None
    dataQuality: float
    historicalCoverage: float
    idqs: float | None = None
    talmMargin: float | None = None
    lineupContext: float | None = None
    informationIntegrity: float | None = None


class CalibrationDiagnostic(BaseModel):
    market: Literal["winner", "over25", "btts"]
    rawProbability: float
    calibratedProbability: float
    reliabilityProbability: float
    calibrationError: float
    expectedCalibrationError: float
    temperature: float
    forecastBrierSkill: float
    marketEdgeSkill: float
    sampleSize: int | None = None
    effectiveSampleSize: float | None = None
    shrinkageWeight: float | None = None
    gateStatus: str | None = None
    marketBaselineProbability: float | None = None
    evidenceCap: float | None = None
    copyMarketReason: str | None = None
    enabledResidualGroups: list[str] | None = None
    disabledResidualGroups: list[str] | None = None
    residualGateReasons: dict[str, str] | None = None
    residualTilt: float | None = None
    residualGroupTilts: dict[str, float | dict[str, float]] | None = None


class ProbabilityModel(BaseModel):
    kind: Literal["dixon_coles"]
    scoreShapeVersion: str | None = None
    scoreMatrix: list[list[float]] | None = None
    homeLambda: float
    awayLambda: float
    marketHomeLambda: float | None = None
    marketAwayLambda: float | None = None
    rho: float
    matrixMass: float
    effectiveSampleSize: float


class PredictionProvenance(BaseModel):
    asOf: str | None = None
    horizon: str
    leadMinutes: float | None = None
    baselineSource: str
    baselineMethod: DevigMethod | None = None
    baselineProbability: dict[str, float] | None = None
    modelDelta: dict[str, float] | None = None
    modelVersion: str


class ProbabilityTriplet(BaseModel):
    home: float
    draw: float
    away: float


class MarketProbabilityMethod(BaseModel):
    method: DevigMethod
    home: float
    draw: float
    away: float
    overround: float


class KnnProbabilitySupport(BaseModel):
    k: int
    probabilities: ProbabilityTriplet


class HistoricalOddsUncertainty(BaseModel):
    effectiveSampleSize: float
    kernelSupport: float
    entropy: float
    normalizedEntropy: float
    dispersion: float
    meanDistance: float
    bandwidth: float
    stability: float
    marketFallbackWeight: float
    neighborCount: int
    similarityModel: Literal["odds_only_current", "hybrid_similarity_v1"] | None = None
    featureCoverage: float | None = None
    featureDistance: float | None = None
    oddsDistance: float | None = None
    contextDistance: float | None = None
    gateStatus: str | None = None


class HistoricalOddsGoalSummary(BaseModel):
    sampleSize: int
    avgHomeGoals: float | None = None
    avgAwayGoals: float | None = None
    avgTotalGoals: float | None = None
    bttsRate: float | None = None
    over25Rate: float | None = None
    weightedAvgHomeGoals: float | None = None
    weightedAvgAwayGoals: float | None = None
    weightedAvgTotalGoals: float | None = None
    weightedBttsRate: float | None = None
    weightedOver25Rate: float | None = None


class HistoricalOddsMarketComparison(BaseModel):
    homeDelta: float
    drawDelta: float
    awayDelta: float
    l1Distance: float


class HistoricalOddsBlend(BaseModel):
    contextual: ProbabilityTriplet
    historical: ProbabilityTriplet
    final: ProbabilityTriplet
    contextualWeight: float
    historicalWeight: float


class HistoricalOddsEvidence(BaseModel):
    devigMethod: DevigMethod
    marketBaseline: ProbabilityTriplet
    marketProbabilityMethods: list[MarketProbabilityMethod] = Field(default_factory=list)
    empiricalProbabilities: ProbabilityTriplet
    knnSupport: KnnProbabilitySupport
    kernelWeightedProbabilities: ProbabilityTriplet
    shrunkProbabilities: ProbabilityTriplet
    comparisonVsMarket: HistoricalOddsMarketComparison
    uncertainty: HistoricalOddsUncertainty
    goalSummary: HistoricalOddsGoalSummary
    blend: HistoricalOddsBlend
    similarityModel: Literal["odds_only_current", "hybrid_similarity_v1"] | None = None
    featureCoverage: float | None = None
    featureDistance: float | None = None
    oddsDistance: float | None = None
    contextDistance: float | None = None
    gateStatus: str | None = None


class PredictionContribution(BaseModel):
    key: str
    label: str
    side: ContributionSide
    value: float
    effect: float
    note: str | None = None


class PredictionBreakdown(BaseModel):
    homePower: float
    awayPower: float
    drawScore: float
    powerDiff: float
    contributions: list[PredictionContribution] = Field(default_factory=list)


class PredictionFeatureSummary(BaseModel):
    historicalMatchCount: int
    missingBlocks: list[str] = Field(default_factory=list)
    derivedBlocks: list[str] = Field(default_factory=list)
    agreementSignals: list[str] = Field(default_factory=list)
    sourceState: DataState
    oddsBasis: Literal["live", "derived"]
    similarityBasis: Literal["live_odds", "derived_odds"]
    homeFormScore: float
    awayFormScore: float
    homeAvailabilityPenalty: float
    awayAvailabilityPenalty: float
    homeRotationRisk: float
    awayRotationRisk: float
    restEdge: float
    motivationEdge: float
    competitionStateEdge: float | None = None
    competitionGoalsAdjustment: float | None = None
    historicalEdge: float
    oddsEdge: float
    avgHomeImpliedProbability: float
    avgDrawImpliedProbability: float
    avgAwayImpliedProbability: float
    effectiveSampleSize: float | None = None
    homeLambda: float | None = None
    awayLambda: float | None = None
    marketBlendWeight: float | None = None
    historicalCorrectionApplied: bool | None = None
    historicalCorrectionStrength: float | None = None
    calibratedReliability: float | None = None
    dataQualityScore: float | None = None
    historicalEvidenceStrength: float | None = None
    historicalFallbackWeight: float | None = None
    historicalDevigMethod: DevigMethod | None = None
    historicalBandwidth: float | None = None
    weatherConfidence: float | None = None
    weatherGoalAdjustment: float | None = None
    weatherCornerAdjustment: float | None = None
    weatherCardAdjustment: float | None = None
    venueHomeEdge: float | None = None
    venueCardsAdjustment: float | None = None
    attendance: int | None = None
    occupancyPct: float | None = None
    crowdHomeEdgeMultiplier: float | None = None
    crowdNeutralized: bool | None = None
    kickoffLocalHour: float | None = None
    kickoffGoalsAdjustment: float | None = None
    kickoffHomeAdjustment: float | None = None
    setPieceGoalAdjustment: float | None = None
    setPieceCornerAdjustment: float | None = None
    penaltyGoalAdjustment: float | None = None
    marketResidualGate: float | None = None
    residualEnabledGroups: list[str] | None = None
    residualDisabledGroups: list[str] | None = None
    residualGateReasons: dict[str, str] | None = None
    noOddsWinnerBase: str | None = None
    winnerCalibrationMethod: str | None = None
    winnerCalibrationTrainedBefore: str | None = None
    winnerBaseSource: str | None = None
    ratingsPriorApplied: bool | None = None
    ratingsPriorWeight: float | None = None
    ratingsPriorHomeLambda: float | None = None
    ratingsPriorAwayLambda: float | None = None
    ratingsPriorSupportMatches: int | None = None
    ratingsPriorStalenessDays: float | None = None
    ratingsSnapshotVersion: str | None = None
    refereeCardAdjustment: float | None = None
    refereeSampleSize: int | None = None
    refereeFoulsPerMatch: float | None = None
    refereePenaltiesPerMatch: float | None = None
    refereeHomeBiasAdjustment: float | None = None
    xgResultsReversionEdge: float | None = None
    xgResultsGoalsAdjustment: float | None = None
    xgResultsConfidence: float | None = None
    refereeCrowdBiasAdjustment: float | None = None
    varPenaltyAdjustment: float | None = None
    refereePenaltyConfidence: float | None = None
    disciplineRedCardHazard: float | None = None
    disciplineYellowCardsTotal: float | None = None
    marketMovementStrength: float | None = None
    bookmakerDisagreement: float | None = None
    sharpConsensusHome: float | None = None
    sharpConsensusDraw: float | None = None
    sharpConsensusAway: float | None = None
    retailConsensusHome: float | None = None
    retailConsensusDraw: float | None = None
    retailConsensusAway: float | None = None
    sharpRetailDisagreement: float | None = None
    exchangeSupport: float | None = None
    liquidityProxy: float | None = None
    marketMomentumHome: float | None = None
    marketMomentumDraw: float | None = None
    marketMomentumAway: float | None = None
    homeXiStrengthDelta: float | None = None
    awayXiStrengthDelta: float | None = None
    travelStressEdge: float | None = None
    travelGoalsAdjustment: float | None = None
    travelCardsAdjustment: float | None = None
    congestionLoadAdjustment: float | None = None
    timeZonesCrossed: float | None = None
    eastwardHours: float | None = None
    eastwardCardAdjustment: float | None = None
    tacticalMatchupEdge: float | None = None
    tacticalGoalsAdjustment: float | None = None
    tacticalCornerAdjustment: float | None = None
    tacticalCardsAdjustment: float | None = None
    regimeInstabilityIndex: float | None = None
    regimeGoalsAdjustment: float | None = None
    regimeRotationAdjustment: float | None = None
    h2hContinuityConfidence: float | None = None
    h2hGoalAdjustment: float | None = None
    h2hCornerAdjustment: float | None = None
    h2hCardAdjustment: float | None = None
    h2hWinnerEdge: float | None = None
    openPlayGoalAdjustment: float | None = None
    setPieceProxyGoalAdjustment: float | None = None
    setPieceProxyCornerAdjustment: float | None = None
    setPieceProxyConfidence: float | None = None
    openPlaySetPieceSplitConfidence: float | None = None
    phase3SkippedSignals: list[str] | None = None
    venueCapacity: int | None = None
    venueSurface: str | None = None
    externalPredictionProvider: str | None = None
    externalPredictionWeight: float | None = None
    externalPredictionAgreement: float | None = None
    externalPredictionHome: float | None = None
    externalPredictionDraw: float | None = None
    externalPredictionAway: float | None = None
    externalPredictionAttackEdge: float | None = None
    externalPredictionDefenseEdge: float | None = None
    externalPredictionFormEdge: float | None = None
    externalPredictionStrengthEdge: float | None = None
    homeGoalkeeperQualityProxy: float | None = None
    awayGoalkeeperQualityProxy: float | None = None
    homeGoalkeeperConfidence: float | None = None
    awayGoalkeeperConfidence: float | None = None
    homeGoalkeeperLambdaAdjustment: float | None = None
    awayGoalkeeperLambdaAdjustment: float | None = None
    residualGateStatus: dict[str, str] | None = None
    residualEnabledGroups: list[str] | None = None
    sanitizedInPlayOddsDropped: int | None = None
    sanitizedFutureCandidatesDropped: int | None = None
    sanitizedFutureTeamHistoryDropped: int | None = None


class ScorelinePrediction(BaseModel):
    homeGoals: int
    awayGoals: int
    probability: float


class MarketReport(BaseModel):
    over25: float
    btts: float
    totalGoals: float
    totalCorners: float
    totalCards: float


class HandicapSelectionReport(BaseModel):
    selection: Literal["home", "away"]
    label: str
    lineValue: float
    modelProbability: float
    averageOdds: float | None = None
    marketFairProbability: float | None = None
    edge: float | None = None
    expectedValue: float | None = None


class HandicapReport(BaseModel):
    lineValue: float | None = None
    marketAvailable: bool
    selections: list[HandicapSelectionReport] = Field(default_factory=list)
    note: str | None = None


class JointPairReport(BaseModel):
    """Same-match conjunction priced from the DC score matrix.

    ``jointProbability`` is the shipped marginals' product plus the corrected
    matrix covariance, clamped to the Frechet bounds — always consistent with
    the shipped single-market numbers. Raw matrix values are diagnostics.
    """

    pair: Literal["over25_btts", "home_over25", "home_btts"]
    legA: str
    legB: str
    matrixJointProbability: float
    matrixMarginalProduct: float
    matrixDelta: float
    adjustedDelta: float
    jointProbability: float
    independenceJointProbability: float
    fairParlayOdds: float | None = None
    independenceParlayOdds: float | None = None
    mispricingRatio: float | None = None
    frechetClamped: bool = False


class JointMarketReport(BaseModel):
    artifactVersion: str
    gateStatus: str
    pairs: list[JointPairReport] = Field(default_factory=list)


class InternalPredictRequest(BaseModel):
    jobId: str
    matchId: str
    match: MatchContext
    historicalCandidates: list[HistoricalCandidate] = Field(default_factory=list)
    teamHistories: TeamEventHistory = Field(default_factory=TeamEventHistory)
    refereeProfile: RefereeProfile | None = None
    h2hContext: H2HContext | None = None
    externalPrediction: ExternalPredictionContext | None = None
    intelligence: IntelligencePayload
    odds: OddsPayload


class InternalPredictResponse(BaseModel):
    modelVersion: str
    calibrationVersion: str
    confidenceScore: float
    dataQualityScore: float
    winnerPrediction: dict[str, float]
    markets: dict[str, float]
    confidenceComponents: ConfidenceComponents
    featureSummary: PredictionFeatureSummary
    expectedGoals: ExpectedGoals
    marketConfidence: MarketConfidence
    probabilityModel: ProbabilityModel
    predictionProvenance: PredictionProvenance | None = None
    historicalSummary: HistoricalSummary
    historicalEvidence: HistoricalOddsEvidence | None = None
    breakdown: PredictionBreakdown
    scorelinePrediction: ScorelinePrediction
    marketReport: MarketReport
    handicapReport: HandicapReport | None = None
    jointMarketReport: JointMarketReport | None = None
    calibrationDiagnostics: dict[str, CalibrationDiagnostic] | None = None
    rankedHistoricalMatches: list[SimilarMatch] = Field(default_factory=list)


class InternalExplainRequest(BaseModel):
    jobId: str
    matchId: str
    match: MatchContext
    prediction: InternalPredictResponse
    intelligence: IntelligencePayload
    odds: OddsPayload


class DetailedAnalysis(BaseModel):
    verdict: str
    keySignals: list[str] = Field(default_factory=list)
    marketRead: list[str] = Field(default_factory=list)
    uncertaintyNotes: list[str] = Field(default_factory=list)


class BetRecommendation(BaseModel):
    status: Literal["play", "no_play"]
    id: str | None = None
    market: Literal["1x2", "totals_2_5", "goals_total", "btts", "asian_handicap", "corners_total", "cards_total", "yellow_cards_total", "joint"] | None = None
    selection: str | None = None
    label: str
    lineValue: float | None = None
    averageOdds: float | None = None
    bestOdds: float | None = None
    bestOddsBookmaker: str | None = None
    bestPriceExpectedValue: float | None = None
    expectedClvPercent: float | None = None
    modelProbability: float | None = None
    marketFairProbability: float | None = None
    edge: float | None = None
    expectedValue: float | None = None
    confidence: float
    rationale: list[str] = Field(default_factory=list)
    riskNotes: list[str] = Field(default_factory=list)


class InternalExplainResponse(BaseModel):
    summary: str
    reasons: list[str] = Field(default_factory=list)
    detailedAnalysis: DetailedAnalysis | None = None
    betRecommendation: BetRecommendation | None = None
    betRecommendations: list[BetRecommendation] = Field(default_factory=list)

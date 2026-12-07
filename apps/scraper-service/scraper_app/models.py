from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, HttpUrl

DataState = Literal["fresh", "stale", "partial"]
HealthStatus = Literal["healthy", "degraded", "down"]
AvailabilityStatus = Literal["out", "doubtful", "suspended"]
KeyPlayerTier = Literal["core", "important", "rotation", "depth"]
TeamSide = Literal["home", "away"]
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


class ProviderEndpointCoverage(BaseModel):
    events: bool | None = None
    lineups: bool | None = None
    statistics: bool | None = None
    players: bool | None = None
    predictions: bool | None = None
    odds: bool | None = None
    injuries: bool | None = None


class ScrapeSourceContext(BaseModel):
    provider: str
    externalMatchId: str | None = None
    lastSyncedAt: str | None = None
    dataState: DataState
    coverage: ProviderEndpointCoverage | None = None
    externalPrediction: dict[str, Any] | None = None


class ScrapeTopPlayerSignal(BaseModel):
    playerName: str
    teamName: str | None = None
    position: str | None = None
    kind: Literal["scorer", "assist", "yellow_card", "red_card"]
    rank: int | None = None
    score: float | None = None
    goals: int | None = None
    assists: int | None = None
    yellowCards: int | None = None
    redCards: int | None = None


class ScrapeTeamSeasonMetric(BaseModel):
    teamSide: TeamSide
    teamId: str | None = None
    teamName: str
    xgFor: float
    xgAgainst: float
    sampleSize: int | None = None
    source: str
    syncedAt: str | None = None
    topPlayers: list[ScrapeTopPlayerSignal] = Field(default_factory=list)
    teamProfile: "TeamProfile | None" = None


class ScrapeLineupAppearance(BaseModel):
    teamSide: TeamSide
    playerName: str
    position: str | None = None
    started: bool
    minutesPlayed: int
    matchDate: str
    matchId: str | None = None
    source: str
    metadata: dict[str, Any] | None = None


class ScrapeLineupHistory(BaseModel):
    home: list[ScrapeLineupAppearance] = Field(default_factory=list)
    away: list[ScrapeLineupAppearance] = Field(default_factory=list)


class CompetitionStateSnapshot(BaseModel):
    tablePosition: int | None = None
    points: int | None = None
    matchesPlayed: int | None = None
    gamesRemaining: int | None = None
    pointsToTitle: int | None = None
    pointsToEurope: int | None = None
    pointsToSafety: int | None = None
    pressureType: CompetitionPressureType | None = None
    mustWinIndex: float | None = Field(default=None, ge=0, le=1)
    deadRubber: bool | None = None
    rotationIncentive: float | None = Field(default=None, ge=0, le=1)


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


class ScrapeTeamContext(BaseModel):
    teamSide: TeamSide
    teamId: str | None = None
    teamName: str
    lastMatchAt: str | None = None
    restDays: int | None = None
    tablePosition: int | None = None
    points: int | None = None
    goalDifference: int | None = None
    matchesPlayed: int | None = None
    competitionState: CompetitionStateSnapshot | None = None
    motivation: float | None = None


class ScrapeProviderContext(BaseModel):
    sources: list[ScrapeSourceContext] = Field(default_factory=list)
    teamSeasonMetrics: list[ScrapeTeamSeasonMetric] = Field(default_factory=list)
    teamContext: dict[TeamSide, ScrapeTeamContext | None] = Field(
        default_factory=lambda: {"home": None, "away": None}
    )
    lineupHistory: ScrapeLineupHistory = Field(default_factory=ScrapeLineupHistory)


class InternalScrapeRequest(BaseModel):
    jobId: str
    matchId: str
    targets: list[str] = Field(default_factory=list)
    match: MatchContext
    providerContext: ScrapeProviderContext | None = None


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


class InternalRefereeProfileRequest(BaseModel):
    jobId: str
    matchId: str
    match: MatchContext


class RefereeProfilePayload(BaseModel):
    profile: RefereeProfile | None = None
    provider: str
    dataState: DataState
    collectedAt: str | None = None
    warnings: list[str] = Field(default_factory=list)


class TeamProfile(BaseModel):
    attackRating: float = Field(ge=0, le=1)
    defenseRating: float = Field(ge=0, le=1)
    tempoRating: float = Field(ge=0, le=1)
    aggressionRating: float = Field(ge=0, le=1)
    setPieceRating: float = Field(ge=0, le=1)
    crossingReliance: float = Field(default=0.5, ge=0, le=1)
    aerialReliance: float = Field(default=0.5, ge=0, le=1)
    shortPassingReliance: float = Field(default=0.5, ge=0, le=1)


class PlayerAvailability(BaseModel):
    playerName: str
    position: str
    status: AvailabilityStatus
    impactScore: float = Field(ge=0, le=1)
    sourceImpactScore: float | None = Field(default=None, ge=0, le=1)
    playerImportanceScore: float | None = Field(default=None, ge=0, le=1)
    keyPlayerTier: KeyPlayerTier | None = None
    seasonAppearances: int | None = None
    seasonMinutesPlayed: int | None = None
    marketValueEur: int | None = None
    minutesShare: float | None = Field(default=None, ge=0, le=1)
    attackImpact: float | None = Field(default=None, ge=0, le=1)
    defenseImpact: float | None = Field(default=None, ge=0, le=1)
    replacementQuality: float | None = Field(default=None, ge=0, le=1)
    starterProbability: float | None = Field(default=None, ge=0, le=1)
    note: str | None = None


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
    rotationRisk: float = Field(ge=0, le=1)
    restDays: int | None = None
    motivation: float = Field(ge=-2, le=2)
    lineupConfidence: float = Field(ge=0, le=1)
    tacticalNotes: list[str] = Field(default_factory=list)
    teamProfile: TeamProfile
    availabilityPenalty: float = Field(ge=-1, le=0)
    attackAvailabilityPenalty: float = Field(default=0.0, ge=-1, le=0)
    defenseAvailabilityPenalty: float = Field(default=0.0, ge=-1, le=0)
    squadStability: float = Field(default=1.0, ge=0, le=1)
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


class ProviderSourceHealth(BaseModel):
    provider: str
    endpoint: str
    status: HealthStatus
    message: str
    capturedAt: str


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
    sourceHealth: list[ProviderSourceHealth] = Field(default_factory=list)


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
    metadata: dict[str, Any] | None = None


class OddsPayload(BaseModel):
    snapshots: list[OddsSnapshot] = Field(default_factory=list)
    provider: str
    dataState: DataState
    collectedAt: str | None = None
    warnings: list[str] = Field(default_factory=list)
    sourceHealth: list[ProviderSourceHealth] = Field(default_factory=list)


class ProviderDefinition(BaseModel):
    key: str
    name: str
    base_url: HttpUrl

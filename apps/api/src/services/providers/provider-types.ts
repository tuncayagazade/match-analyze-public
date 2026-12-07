type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | { [key: string]: JsonValue } | JsonValue[];
export type JsonObject = { [key: string]: JsonValue };

export type NormalizedTeamProfile = {
  attackRating: number;
  defenseRating: number;
  tempoRating: number;
  aggressionRating: number;
  setPieceRating: number;
  crossingReliance?: number;
  aerialReliance?: number;
  shortPassingReliance?: number;
};

export type NormalizedTopPlayerSignal = {
  playerName: string;
  teamName?: string | null;
  position?: string | null;
  kind: "scorer" | "assist" | "yellow_card" | "red_card";
  rank?: number | null;
  score?: number | null;
  goals?: number | null;
  assists?: number | null;
  yellowCards?: number | null;
  redCards?: number | null;
};

export type NormalizedTeamStatisticsProfile = {
  teamId?: string | null;
  teamName: string;
  season?: number | null;
  competition?: string | null;
  competitionCode?: string | null;
  goalsForPerMatch: number;
  goalsAgainstPerMatch: number;
  sampleSize?: number | null;
  teamProfile: NormalizedTeamProfile;
  metadata?: JsonValue;
};

export type NormalizedExternalPrediction = {
  provider: string;
  fixtureId: string;
  winnerName?: string | null;
  winnerComment?: string | null;
  advice?: string | null;
  percent?: {
    home?: string | null;
    draw?: string | null;
    away?: string | null;
  };
  probabilities?: {
    home: number;
    draw: number;
    away: number;
  };
  goals?: JsonValue;
  comparison?: JsonValue;
  comparisonOnly: true;
  collectedAt: string;
};

export type SourceHealthWarnings = {
  endpoint?: string;
  provider?: string;
  message: string;
  degradedAt: string;
};

export type NormalizedFixture = {
  matchId: string;
  provider: string;
  externalMatchId: string;
  date: Date;
  kickoffTimezone: string | null;
  league: string;
  leagueId: string | null;
  country: string | null;
  season: number | null;
  status: string | null;
  homeTeam: string;
  homeTeamId: string | null;
  awayTeam: string;
  awayTeamId: string | null;
  venue: string | null;
  venueCity: string | null;
  venueCountry: string | null;
  referee: string | null;
  stats?: NormalizedMatchStats | null;
  sourcePayload: JsonValue;
  sourceHealthWarnings?: SourceHealthWarnings[] | null;
  providerMetadata?: JsonObject;
};

export type NormalizedMatchStats = {
  homeGoals?: number | null;
  awayGoals?: number | null;
  homeCorners?: number | null;
  awayCorners?: number | null;
  homeCards?: number | null;
  awayCards?: number | null;
  homeShots?: number | null;
  awayShots?: number | null;
  homeShotsOnTarget?: number | null;
  awayShotsOnTarget?: number | null;
  homeFouls?: number | null;
  awayFouls?: number | null;
  homeYellowCards?: number | null;
  awayYellowCards?: number | null;
  homeRedCards?: number | null;
  awayRedCards?: number | null;
  attendance?: number | null;
  extraStats?: JsonValue;
};

export type NormalizedTeamForm = {
  teamId: string;
  teamName: string;
  last5Results: string[];
  avgGoalsScored: number;
  avgGoalsConceded: number;
  homeAwayFlag: "home" | "away";
  strengthRating: number | null;
  lastMatchAt?: Date | null;
};

export type NormalizedTeamSeasonMetric = {
  teamId?: string | null;
  teamName: string;
  season?: number | null;
  competition?: string | null;
  competitionCode?: string | null;
  xgFor: number;
  xgAgainst: number;
  sampleSize?: number | null;
  source: string;
  teamProfile?: NormalizedTeamProfile | null;
  metadata?: JsonValue;
};

export type NormalizedLineupAppearance = {
  teamId?: string | null;
  teamName: string;
  matchId?: string | null;
  matchDate: Date;
  playerName: string;
  position?: string | null;
  started: boolean;
  minutesPlayed: number;
  source: string;
  metadata?: JsonValue;
};

export type NormalizedTeamStanding = {
  teamId?: string | null;
  teamName: string;
  position: number;
  points: number;
  goalDifference: number;
  matchesPlayed: number;
};

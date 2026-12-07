import type { H2HContext } from "@match-analyze/contracts";
import type { MatchRepository } from "@match-analyze/db";

type PersistedMatch = NonNullable<Awaited<ReturnType<MatchRepository["findById"]>>>;

export async function buildH2HContext(
  matchRepository: MatchRepository,
  match: PersistedMatch,
  kickoffAt: Date,
  league: string
): Promise<H2HContext | null> {
  const h2hRows = await matchRepository.findH2HMatches({
    homeTeamId: match.homeTeamId ?? null,
    homeTeamName: match.homeTeam,
    awayTeamId: match.awayTeamId ?? null,
    awayTeamName: match.awayTeam,
    league,
    before: kickoffAt,
    limit: 20
  });

  if (h2hRows.length < 3) {
    return null;
  }

  let sameCompCount = 0;
  let homeWins = 0;
  let awayWins = 0;
  let draws = 0;
  let totalHomeGoals = 0;
  let totalAwayGoals = 0;
  let totalCorners = 0;
  let totalCards = 0;
  let goalSampleCount = 0;
  let cornerSampleCount = 0;
  let cardSampleCount = 0;
  let recencyWeight = 0;
  let maxRecencyDays = 0;

  for (const row of h2hRows) {
    const daysAgo = Math.max(0, (kickoffAt.getTime() - row.date.getTime()) / 86400000);
    maxRecencyDays = Math.max(maxRecencyDays, daysAgo);
    const recency = Math.exp(-daysAgo / 365);
    recencyWeight += recency;

    if (row.league && row.league.toLowerCase() === league.toLowerCase()) {
      sameCompCount += 1;
    }

    const stats = row.stats;
    if (!stats || stats.homeGoals === null || stats.awayGoals === null) {
      continue;
    }

    const rowHome = row.homeTeam.toLowerCase().trim() === match.homeTeam.toLowerCase().trim();
    const homeGoals = rowHome ? stats.homeGoals : stats.awayGoals;
    const awayGoals = rowHome ? stats.awayGoals : stats.homeGoals;

    goalSampleCount += 1;
    totalHomeGoals += homeGoals;
    totalAwayGoals += awayGoals;

    if (homeGoals > awayGoals) {
      homeWins += 1;
    } else if (awayGoals > homeGoals) {
      awayWins += 1;
    } else {
      draws += 1;
    }

    if (stats.homeCorners !== null && stats.awayCorners !== null) {
      cornerSampleCount += 1;
      totalCorners += stats.homeCorners + stats.awayCorners;
    }

    const cardsTotal = combineCards(stats.homeCards, stats.awayCards, stats.homeYellowCards, stats.awayYellowCards, stats.homeRedCards, stats.awayRedCards);
    if (cardsTotal !== null) {
      cardSampleCount += 1;
      totalCards += cardsTotal;
    }
  }

  const sampleSize = h2hRows.length;
  const sameCompetitionSupport = sampleSize > 0 ? sameCompCount / sampleSize : 0;
  const teamIdentityConfidence = match.homeTeamId && match.awayTeamId ? 0.85 : 0.55;
  const recencyNormalized = sampleSize > 0 ? recencyWeight / sampleSize : 0;
  const recencyDays = goalSampleCount > 0 ? maxRecencyDays : null;
  const overallConfidence = roundTo(
    clampToUnit(
      0.30 * (sampleSize >= 8 ? 1.0 : sampleSize / 8) +
      0.25 * sameCompetitionSupport +
      0.20 * recencyNormalized +
      0.15 * teamIdentityConfidence +
      0.10 * (goalSampleCount >= 5 ? 1.0 : goalSampleCount / 5)
    ),
    4
  );

  if (overallConfidence < 0.35 || recencyDays !== null && recencyDays > 730) {
    return null;
  }

  const avgHomeGoals = goalSampleCount > 0 ? roundTo(totalHomeGoals / goalSampleCount, 4) : null;
  const avgAwayGoals = goalSampleCount > 0 ? roundTo(totalAwayGoals / goalSampleCount, 4) : null;
  const avgTotalCorners = cornerSampleCount > 0 ? roundTo(totalCorners / cornerSampleCount, 4) : null;
  const avgTotalCards = cardSampleCount > 0 ? roundTo(totalCards / cardSampleCount, 4) : null;
  const homeH2hGoalShare = homeWins + awayWins > 0 ? roundTo(homeWins / (homeWins + awayWins), 4) : null;

  return {
    sampleSize,
    recencyDays: recencyDays !== null ? roundTo(recencyDays, 1) : null,
    sameCompetitionSupport: roundTo(sameCompetitionSupport, 4),
    teamIdentityConfidence: roundTo(teamIdentityConfidence, 4),
    squadRegimeContinuityConfidence: 0.5,
    homeWins,
    awayWins,
    draws,
    avgHomeGoals,
    avgAwayGoals,
    avgTotalCorners,
    avgTotalCards,
    homeH2hGoalShare,
    recencyWeight: roundTo(recencyNormalized, 4),
    overallConfidence
  };
}

function combineCards(
  homeCards: number | null,
  awayCards: number | null,
  homeYellow: number | null,
  awayYellow: number | null,
  homeRed: number | null,
  awayRed: number | null
): number | null {
  const homeTotal = homeCards ?? ((homeYellow ?? 0) + (homeRed ?? 0));
  const awayTotal = awayCards ?? ((awayYellow ?? 0) + (awayRed ?? 0));
  if (homeCards === null && awayCards === null && homeYellow === null && awayYellow === null && homeRed === null && awayRed === null) {
    return null;
  }
  return (homeTotal ?? 0) + (awayTotal ?? 0);
}

function roundTo(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

function clampToUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

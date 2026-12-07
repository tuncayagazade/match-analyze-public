import {
  AnalysisEventState,
  AnalysisJobStatus,
  AnalysisStage,
  DataState,
  HomeAwayFlag,
  Prisma,
  Role,
  SourceHealthStatus
} from "@prisma/client";
import { teamNameAliases } from "./team-identity.js";
import type {
  AnalysisResult,
  AnalysisStatusEvent,
  ClosingLineValueReport,
  MatchSearchQuery,
  RefereeProfile,
  ScrapeTargetUpsertInput
} from "@match-analyze/contracts";
import { buildClosingLineValueReport } from "./clv.js";
import { prisma } from "./client.js";
import { persistedMatchInclude } from "./mappers.js";

export type OddsCapturePhase = "opening" | "movement" | "preclose" | "closing";

export type OddsCaptureCandidate = {
  matchId: string;
  phase: OddsCapturePhase;
  priority: number;
  estimatedCost: number;
};

type ProviderMatchSyncInput = {
  matchId: string;
  provider: string;
  externalMatchId: string;
  dataState: DataState;
  lastSyncedAt: Date;
  weatherSyncedAt?: Date | null;
  formSyncedAt?: Date | null;
  sourcePayload?: Prisma.JsonValue;
  match: {
    date: Date;
    league: string;
    leagueId?: string | null;
    country?: string | null;
    season?: number | null;
    homeTeam: string;
    homeTeamId?: string | null;
    awayTeam: string;
    awayTeamId?: string | null;
    venue?: string | null;
    venueCity?: string | null;
    venueCountry?: string | null;
    venueLatitude?: number | null;
    venueLongitude?: number | null;
    referee?: string | null;
    weather?: string | null;
    weatherDetails?: Prisma.JsonValue;
    weatherUpdatedAt?: Date | null;
    kickoffTimezone?: string | null;
    status?: string | null;
  };
  stats?: {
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
    extraStats?: Prisma.JsonValue;
  };
  forms?: Array<{
    teamId: string;
    teamName: string;
    last5Results: Prisma.JsonValue;
    avgGoalsScored: number;
    avgGoalsConceded: number;
    xgFor?: number | null;
    xgAgainst?: number | null;
    xgDiff?: number | null;
    xgSampleSize?: number | null;
    xgSource?: string | null;
    homeAwayFlag: HomeAwayFlag;
    strengthRating?: number | null;
    provider?: string | null;
    dataState?: DataState;
    syncedAt?: Date | null;
  }>;
};

export class UserRepository {
  async createUser(email: string, passwordHash: string, role: Role = Role.user) {
    return prisma.user.create({
      data: { email, passwordHash, role }
    });
  }

  async findByEmail(email: string) {
    return prisma.user.findUnique({ where: { email } });
  }

  async findById(id: string) {
    return prisma.user.findUnique({ where: { id } });
  }
}

export class RefreshTokenRepository {
  async create(userId: string, tokenHash: string, expiresAt: Date) {
    return prisma.refreshToken.create({
      data: { userId, tokenHash, expiresAt }
    });
  }

  async findActive(tokenHash: string) {
    return prisma.refreshToken.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: new Date() }
      },
      include: { user: true }
    });
  }

  async revoke(id: string) {
    return prisma.refreshToken.update({
      where: { id },
      data: { revokedAt: new Date() }
    });
  }
}

export class MatchRepository {
  async search(filters: MatchSearchQuery) {
    const whereClauses: Prisma.MatchWhereInput[] = [{ isHistorical: false }];
    const pagination = normalizeSearchPagination(filters);

    if (filters.league) {
      whereClauses.push({
        league: { contains: filters.league, mode: "insensitive" }
      });
    }

    if (filters.q) {
      whereClauses.push({
        OR: [
          { homeTeam: { contains: filters.q, mode: "insensitive" } },
          { awayTeam: { contains: filters.q, mode: "insensitive" } }
        ]
      });
    }

    if (filters.date) {
      whereClauses.push({
        date: { gte: new Date(filters.date), lt: nextDay(filters.date) }
      });
    } else {
      whereClauses.push({
        OR: [
          { date: { gte: new Date() } },
          {
            sources: {
              some: {
                provider: "demo-local"
              }
            }
          }
        ]
      });
    }

    const where: Prisma.MatchWhereInput =
      whereClauses.length === 1 ? whereClauses[0]! : { AND: whereClauses };

    return prisma.match.findMany({
      where,
      include: persistedMatchInclude,
      orderBy: { date: "asc" },
      skip: pagination.offset,
      take: pagination.limit + 1
    });
  }

  async findById(id: string) {
    return prisma.match.findUnique({
      where: { id },
      include: persistedMatchInclude
    });
  }

  async findMatchesNeedingOddsCapture(
    now = new Date(),
    options: { limit?: number } = {}
  ): Promise<OddsCaptureCandidate[]> {
    const maxLookaheadMs = 72 * 60 * 60 * 1000;
    const minLeadMs = 5 * 60 * 1000;
    const matches = await prisma.match.findMany({
      where: {
        isHistorical: false,
        date: {
          gt: new Date(now.getTime() + minLeadMs),
          lte: new Date(now.getTime() + maxLookaheadMs)
        },
        sources: {
          some: {
            provider: { not: "demo-local" }
          }
        }
      },
      select: {
        id: true,
        date: true,
        predictions: {
          select: { id: true },
          take: 1
        },
        oddsSnapshots: {
          where: {
            source: { startsWith: "the-odds-api:" }
          },
          select: {
            phase: true,
            capturedAt: true
          },
          orderBy: { capturedAt: "desc" },
          take: 200
        }
      },
      orderBy: { date: "asc" },
      take: 200
    });

    const candidates: OddsCaptureCandidate[] = [];
    for (const match of matches) {
      const leadMs = match.date.getTime() - now.getTime();
      const cadence = oddsCaptureCadenceForLeadMs(leadMs);
      if (!cadence) {
        continue;
      }

      const latestPhaseCapture = latestCapturedAtForPhase(match.oddsSnapshots, cadence.phase);
      const hasPhase = latestPhaseCapture !== null;
      const elapsedSincePhaseMs = latestPhaseCapture ? now.getTime() - latestPhaseCapture.getTime() : Number.POSITIVE_INFINITY;
      if (hasPhase && elapsedSincePhaseMs < cadence.cooldownMs) {
        continue;
      }

      candidates.push({
        matchId: match.id,
        phase: cadence.phase,
        priority: cadence.priority + (match.predictions.length > 0 ? 15 : 0),
        estimatedCost: cadence.estimatedCost
      });
    }

    return candidates
      .sort((left, right) => {
        if (right.priority !== left.priority) {
          return right.priority - left.priority;
        }
        return left.estimatedCost - right.estimatedCost;
      })
      .slice(0, options.limit ?? 50);
  }

  async findByProviderMatchId(provider: string, externalMatchId: string) {
    return prisma.match.findFirst({
      where: {
        isHistorical: false,
        sources: {
          some: {
            provider,
            externalMatchId
          }
        }
      },
      include: persistedMatchInclude
    });
  }

  async findLiveMatchCandidatesByDateAndCompetition(input: {
    date: Date;
    league?: string | null;
    leagueId?: string | null;
  }) {
    const startOfDay = new Date(input.date);
    startOfDay.setUTCHours(0, 0, 0, 0);
    const endOfDay = new Date(input.date);
    endOfDay.setUTCHours(23, 59, 59, 999);
    const competitionFilters: Prisma.MatchWhereInput[] = [];
    if (input.leagueId?.trim()) {
      competitionFilters.push({ leagueId: { equals: input.leagueId, mode: "insensitive" } });
    }
    if (input.league?.trim()) {
      competitionFilters.push({ league: { equals: input.league, mode: "insensitive" } });
    }

    return prisma.match.findMany({
      where: {
        isHistorical: false,
        date: { gte: startOfDay, lte: endOfDay },
        ...(competitionFilters.length > 0 ? { OR: competitionFilters } : {})
      },
      include: persistedMatchInclude,
      orderBy: { date: "asc" },
      take: 100
    });
  }

  async findMatchByDateAndTeams(input: {
    date: Date;
    homeTeam: string;
    awayTeam: string;
    league?: string | null;
  }) {
    const lowerHome = input.homeTeam.trim().toLowerCase();
    const lowerAway = input.awayTeam.trim().toLowerCase();
    const startOfDay = new Date(input.date);
    startOfDay.setUTCHours(0, 0, 0, 0);
    const endOfDay = new Date(input.date);
    endOfDay.setUTCHours(23, 59, 59, 999);

    return prisma.match.findFirst({
      where: {
        isHistorical: false,
        date: { gte: startOfDay, lte: endOfDay },
        OR: [
          {
            homeTeam: { equals: input.homeTeam, mode: "insensitive" },
            awayTeam: { equals: input.awayTeam, mode: "insensitive" }
          },
          {
            homeTeam: { equals: lowerHome, mode: "insensitive" },
            awayTeam: { equals: lowerAway, mode: "insensitive" }
          }
        ],
        ...(input.league ? { league: { equals: input.league, mode: "insensitive" } } : {})
      },
      include: persistedMatchInclude
    });
  }

  async findRecentMatchesForTeam(input: {
    teamId?: string | null;
    teamName: string;
    before: Date;
    limit?: number;
  }) {
    const identityFilters = [
      ...teamSideFilters("home", input.teamId, input.teamName),
      ...teamSideFilters("away", input.teamId, input.teamName)
    ];

    const matches = await prisma.match.findMany({
      where: {
        date: { lt: input.before },
        OR: identityFilters,
        stats: {
          is: {
            homeGoals: { not: null },
            awayGoals: { not: null }
          }
        }
      },
      select: {
        id: true,
        date: true,
        homeTeam: true,
        awayTeam: true,
        homeTeamId: true,
        awayTeamId: true,
        referee: true,
        stats: {
          select: {
            homeGoals: true,
            awayGoals: true,
            homeShots: true,
            awayShots: true,
            homeShotsOnTarget: true,
            awayShotsOnTarget: true,
            homeCorners: true,
            awayCorners: true,
            homeCards: true,
            awayCards: true,
            homeFouls: true,
            awayFouls: true,
            homeYellowCards: true,
            awayYellowCards: true,
            homeRedCards: true,
            awayRedCards: true,
            extraStats: true
          }
        }
      },
      orderBy: { date: "desc" },
      take: input.limit ?? 10
    });

    return matches.filter(
      (item) =>
        item.stats !== null &&
        item.stats.homeGoals !== null &&
        item.stats.awayGoals !== null
    );
  }

  async findRecentMarketMatchesForTeam(input: {
    teamId?: string | null;
    teamName: string;
    before: Date;
    limit?: number;
  }) {
    const identityFilters = [
      ...teamSideFilters("home", input.teamId, input.teamName),
      ...teamSideFilters("away", input.teamId, input.teamName)
    ];

    const matches = await prisma.match.findMany({
      where: {
        date: { lt: input.before },
        OR: identityFilters,
        stats: {
          is: {
            homeGoals: { not: null },
            awayGoals: { not: null }
          }
        }
      },
      select: {
        id: true,
        date: true,
        homeTeam: true,
        awayTeam: true,
        homeTeamId: true,
        awayTeamId: true,
        referee: true,
        stats: {
          select: {
            homeGoals: true,
            awayGoals: true,
            homeShots: true,
            awayShots: true,
            homeShotsOnTarget: true,
            awayShotsOnTarget: true,
            homeCorners: true,
            awayCorners: true,
            homeCards: true,
            awayCards: true,
            homeFouls: true,
            awayFouls: true,
            homeYellowCards: true,
            awayYellowCards: true,
            homeRedCards: true,
            awayRedCards: true,
            extraStats: true
          }
        },
        oddsSnapshots: {
          where: {
            market: "1x2",
            phase: { in: ["closing", "preclose"] }
          },
          select: {
            source: true,
            bookmaker: true,
            phase: true,
            selection: true,
            oddsValue: true,
            capturedAt: true
          }
        }
      },
      orderBy: { date: "desc" },
      take: input.limit ?? 750
    });

    return matches.filter(
      (item) =>
        item.stats !== null &&
        item.stats.homeGoals !== null &&
        item.stats.awayGoals !== null
    );
  }

  async findRefereeProfile(input: {
    referee: string;
    before: Date;
    limit?: number;
  }) {
    return prisma.match.findMany({
      where: {
        referee: { equals: input.referee, mode: "insensitive" },
        date: { lt: input.before },
        stats: { isNot: null }
      },
      select: {
        id: true,
        date: true,
        stats: {
          select: {
            homeFouls: true,
            awayFouls: true,
            homeCards: true,
            awayCards: true,
            homeYellowCards: true,
            awayYellowCards: true,
            homeRedCards: true,
            awayRedCards: true,
            extraStats: true
          }
        }
      },
      orderBy: { date: "desc" },
      take: input.limit ?? 80
    });
  }

  async findLatestRefereeSeasonProfile(input: {
    referee: string;
    competition: string;
    season: number;
  }): Promise<RefereeProfile | null> {
    const normalizedName = normalizeRefereeName(input.referee);
    if (!normalizedName) {
      return null;
    }

    const profile = await prisma.refereeSeasonProfile.findFirst({
      where: {
        referee: { normalizedName },
        competition: input.competition,
        season: input.season
      },
      include: { referee: true },
      orderBy: [{ computedAt: "desc" }, { syncedAt: "desc" }]
    });

    return profile ? toPersistedRefereeProfile(profile) : null;
  }

  async upsertRefereeSeasonProfile(input: {
    referee: string;
    provider: string;
    competition: string;
    season: number;
    sampleSize: number;
    foulsPerMatch?: number | null;
    cardsPerMatch?: number | null;
    yellowCardsPerMatch?: number | null;
    redCardsPerMatch?: number | null;
    penaltiesPerMatch?: number | null;
    varMomentsPerMatch?: number | null;
    homePenaltyShare?: number | null;
    homeFoulDifferential?: number | null;
    homeCardDifferential?: number | null;
    sourcePayload?: Prisma.JsonValue;
    computedAt?: Date;
    syncedAt?: Date | null;
  }): Promise<RefereeProfile | null> {
    const normalizedName = normalizeRefereeName(input.referee);
    if (!normalizedName) {
      return null;
    }

    const referee = await prisma.referee.upsert({
      where: { normalizedName },
      update: { canonicalName: input.referee },
      create: {
        canonicalName: input.referee,
        normalizedName
      }
    });

    await prisma.refereeSeasonProfile.upsert({
      where: {
        refereeId_provider_competition_season: {
          refereeId: referee.id,
          provider: input.provider,
          competition: input.competition,
          season: input.season
        }
      },
      update: stripUndefined({
        sampleSize: input.sampleSize,
        foulsPerMatch: input.foulsPerMatch,
        cardsPerMatch: input.cardsPerMatch,
        yellowCardsPerMatch: input.yellowCardsPerMatch,
        redCardsPerMatch: input.redCardsPerMatch,
        penaltiesPerMatch: input.penaltiesPerMatch,
        varMomentsPerMatch: input.varMomentsPerMatch,
        homePenaltyShare: input.homePenaltyShare,
        homeFoulDifferential: input.homeFoulDifferential,
        homeCardDifferential: input.homeCardDifferential,
        sourcePayload: toNullableInputJson(input.sourcePayload),
        computedAt: input.computedAt ?? new Date(),
        syncedAt: input.syncedAt ?? null
      }) as Prisma.RefereeSeasonProfileUncheckedUpdateInput,
      create: stripUndefined({
        refereeId: referee.id,
        provider: input.provider,
        competition: input.competition,
        season: input.season,
        sampleSize: input.sampleSize,
        foulsPerMatch: input.foulsPerMatch,
        cardsPerMatch: input.cardsPerMatch,
        yellowCardsPerMatch: input.yellowCardsPerMatch,
        redCardsPerMatch: input.redCardsPerMatch,
        penaltiesPerMatch: input.penaltiesPerMatch,
        varMomentsPerMatch: input.varMomentsPerMatch,
        homePenaltyShare: input.homePenaltyShare,
        homeFoulDifferential: input.homeFoulDifferential,
        homeCardDifferential: input.homeCardDifferential,
        sourcePayload: toNullableInputJson(input.sourcePayload),
        computedAt: input.computedAt ?? new Date(),
        syncedAt: input.syncedAt ?? null
      }) as Prisma.RefereeSeasonProfileUncheckedCreateInput
    });

    return this.findLatestRefereeSeasonProfile({
      referee: input.referee,
      competition: input.competition,
      season: input.season
    });
  }

  async findH2HMatches(input: {
    homeTeamId?: string | null;
    homeTeamName: string;
    awayTeamId?: string | null;
    awayTeamName: string;
    league?: string | null;
    before: Date;
    limit?: number;
  }) {
    const currentHomeAsHome = teamSideFilters("home", input.homeTeamId, input.homeTeamName);
    const currentAwayAsAway = teamSideFilters("away", input.awayTeamId, input.awayTeamName);
    const currentAwayAsHome = teamSideFilters("home", input.awayTeamId, input.awayTeamName);
    const currentHomeAsAway = teamSideFilters("away", input.homeTeamId, input.homeTeamName);

    const commonWhere: Prisma.MatchWhereInput = {
      date: { lt: input.before },
      ...(input.league ? { league: { equals: input.league, mode: "insensitive" } } : {})
    };

    return prisma.match.findMany({
      where: {
        AND: [
          commonWhere,
          {
            OR: [
              { AND: [{ OR: currentHomeAsHome }, { OR: currentAwayAsAway }] },
              { AND: [{ OR: currentAwayAsHome }, { OR: currentHomeAsAway }] }
            ]
          }
        ]
      },
      select: {
        id: true,
        date: true,
        league: true,
        homeTeam: true,
        awayTeam: true,
        referee: true,
        stats: {
          select: {
            homeGoals: true,
            awayGoals: true,
            homeCorners: true,
            awayCorners: true,
            homeCards: true,
            awayCards: true,
            homeFouls: true,
            awayFouls: true,
            homeYellowCards: true,
            awayYellowCards: true,
            homeRedCards: true,
            awayRedCards: true
          }
        }
      },
      orderBy: { date: "desc" },
      take: input.limit ?? 20
    });
  }

  async findLatestTeamSeasonMetric(input: {
    teamId?: string | null;
    teamName: string;
    season?: number | null;
    competition?: string | null;
    competitionCode?: string | null;
  }) {
    const teamNameFilter: Prisma.TeamSeasonMetricWhereInput = {
      teamName: {
        equals: input.teamName.trim(),
        mode: "insensitive"
      }
    };
    const identityFilters: Prisma.TeamSeasonMetricWhereInput[] = [teamNameFilter];
    if (input.teamId) {
      const idFilter: Prisma.TeamSeasonMetricWhereInput = { teamId: input.teamId };
      identityFilters.push(
        isProviderQualifiedTeamId(input.teamId)
          ? idFilter
          : { AND: [idFilter, teamNameFilter] }
      );
    }
    const competitionFilters: Prisma.TeamSeasonMetricWhereInput[] = [];
    if (input.competitionCode) {
      competitionFilters.push({
        competitionCode: {
          equals: input.competitionCode,
          mode: "insensitive"
        }
      });
    }
    if (input.competition) {
      competitionFilters.push({
        competition: {
          equals: input.competition,
          mode: "insensitive"
        }
      });
    }

    const where: Prisma.TeamSeasonMetricWhereInput = {
      AND: [
        {
          OR: identityFilters
        },
        ...(input.season ? [{ season: input.season }] : []),
        ...(competitionFilters.length > 0 ? [{ OR: competitionFilters }] : [])
      ]
    };

    const rows = await prisma.teamSeasonMetric.findMany({
      where,
      orderBy: [{ syncedAt: "desc" }, { updatedAt: "desc" }, { createdAt: "desc" }],
      take: 5
    });

    return (
      rows.find((row) => input.teamId && row.teamId === input.teamId) ??
      rows.find(
        (row) => row.teamName.trim().toLowerCase() === input.teamName.trim().toLowerCase()
      ) ??
      rows[0] ??
      null
    );
  }

  async findRecentLineupAppearances(input: {
    teamId?: string | null;
    teamName: string;
    before: Date;
    limit?: number;
  }) {
    const teamNameFilter: Prisma.TeamLineupAppearanceWhereInput = {
      teamName: { equals: input.teamName.trim(), mode: "insensitive" }
    };
    const identityFilters: Prisma.TeamLineupAppearanceWhereInput[] = [teamNameFilter];
    if (input.teamId) {
      const idFilter: Prisma.TeamLineupAppearanceWhereInput = { teamId: input.teamId };
      identityFilters.push(
        isProviderQualifiedTeamId(input.teamId)
          ? idFilter
          : { AND: [idFilter, teamNameFilter] }
      );
    }

    return prisma.teamLineupAppearance.findMany({
      where: {
        matchDate: { lt: input.before },
        OR: identityFilters
      },
      orderBy: [{ matchDate: "desc" }, { createdAt: "desc" }],
      take: input.limit ?? 160
    });
  }

  async findLatestLineupSyncStates(input: {
    source: string;
    teams: Array<{
      teamId?: string | null;
      teamName: string;
    }>;
  }) {
    if (input.teams.length === 0) {
      return [] as Array<{
        teamId: string | null;
        teamName: string;
        syncedAt: Date | null;
      }>;
    }

    const rows = await prisma.teamLineupSyncState.findMany({
      where: {
        source: input.source,
        teamKey: {
          in: input.teams.map((team) => lineupTeamKey(team.teamId, team.teamName))
        }
      },
      select: {
        teamId: true,
        teamName: true,
        lastAttemptAt: true
      },
      orderBy: [{ lastAttemptAt: "desc" }]
    });

    return rows.map((row) => ({
      teamId: row.teamId,
      teamName: row.teamName,
      syncedAt: row.lastAttemptAt
    }));
  }

  async upsertTeamLineupSyncState(input: {
    source: string;
    teamId?: string | null;
    teamName: string;
    competitionCode?: string | null;
    season?: number | null;
    lastAttemptAt: Date;
    lastSuccessAt?: Date | null;
    lastRowCount: number;
    metadata?: unknown;
  }) {
    const teamKey = lineupTeamKey(input.teamId, input.teamName);

    return prisma.teamLineupSyncState.upsert({
      where: {
        source_teamKey: {
          source: input.source,
          teamKey
        }
      },
      update: {
        teamId: input.teamId ?? null,
        teamName: input.teamName,
        competitionCode: input.competitionCode ?? null,
        season: input.season ?? null,
        lastAttemptAt: input.lastAttemptAt,
        lastSuccessAt: input.lastSuccessAt ?? null,
        lastRowCount: input.lastRowCount,
        metadata: toNullableInputJson(input.metadata) ?? Prisma.JsonNull
      },
      create: {
        source: input.source,
        teamKey,
        teamId: input.teamId ?? null,
        teamName: input.teamName,
        competitionCode: input.competitionCode ?? null,
        season: input.season ?? null,
        lastAttemptAt: input.lastAttemptAt,
        lastSuccessAt: input.lastSuccessAt ?? null,
        lastRowCount: input.lastRowCount,
        metadata: toNullableInputJson(input.metadata) ?? Prisma.JsonNull
      }
    });
  }

  async upsertTeamSeasonMetric(input: {
    teamId?: string | null;
    teamName: string;
    season?: number | null;
    competition?: string | null;
    competitionCode?: string | null;
    xgFor: number;
    xgAgainst: number;
    sampleSize?: number | null;
    source: string;
    syncedAt?: Date | null;
    metadata?: unknown;
  }) {
    return prisma.teamSeasonMetric.create({
      data: stripUndefined({
        teamId: input.teamId ?? null,
        teamName: input.teamName,
        season: input.season ?? null,
        competition: input.competition ?? null,
        competitionCode: input.competitionCode ?? null,
        xgFor: input.xgFor,
        xgAgainst: input.xgAgainst,
        sampleSize: input.sampleSize ?? null,
        source: input.source,
        syncedAt: input.syncedAt ?? null,
        metadata: toNullableInputJson(input.metadata) ?? Prisma.JsonNull
      }) as Prisma.TeamSeasonMetricUncheckedCreateInput
    });
  }

  async replaceTeamLineupAppearances(input: {
    teamId?: string | null;
    teamName: string;
    source: string;
    appearances: Array<{
      teamId?: string | null;
      teamName: string;
      matchId?: string | null;
      matchDate: Date;
      playerName: string;
      position?: string | null;
      started: boolean;
      minutesPlayed: number;
      source: string;
      syncedAt?: Date | null;
      metadata?: unknown;
    }>;
  }) {
    await prisma.teamLineupAppearance.deleteMany({
      where: {
        source: input.source,
        OR: [
          ...(input.teamId ? [{ teamId: input.teamId }] : []),
          { teamName: { equals: input.teamName, mode: "insensitive" } }
        ]
      }
    });

    if (input.appearances.length === 0) {
      return;
    }

    await prisma.teamLineupAppearance.createMany({
      data: input.appearances.map((appearance) => ({
        teamId: appearance.teamId ?? null,
        teamName: appearance.teamName,
        matchId: appearance.matchId ?? null,
        matchDate: appearance.matchDate,
        playerName: appearance.playerName,
        position: appearance.position ?? null,
        started: appearance.started,
        minutesPlayed: appearance.minutesPlayed,
        source: appearance.source,
        syncedAt: appearance.syncedAt ?? null,
        metadata: toNullableInputJson(appearance.metadata) ?? Prisma.JsonNull
      }))
    });
  }

  async upsertMatchSource(input: {
    matchId: string;
    provider: string;
    externalMatchId?: string | null;
    dataState: DataState;
    isPrimary?: boolean;
    lastSyncedAt?: Date | null;
    weatherSyncedAt?: Date | null;
    formSyncedAt?: Date | null;
    sourcePayload?: unknown;
  }) {
    if (input.isPrimary) {
      await prisma.matchSource.updateMany({
        where: {
          matchId: input.matchId,
          provider: { not: input.provider }
        },
        data: {
          isPrimary: false
        }
      });
    }

    return prisma.matchSource.upsert({
      where: {
        matchId_provider: {
          matchId: input.matchId,
          provider: input.provider
        }
      },
      update: stripUndefined({
        externalMatchId: input.externalMatchId ?? null,
        dataState: input.dataState,
        isPrimary: input.isPrimary ?? false,
        lastSyncedAt: input.lastSyncedAt ?? null,
        weatherSyncedAt: input.weatherSyncedAt ?? null,
        formSyncedAt: input.formSyncedAt ?? null,
        sourcePayload: toNullableInputJson(input.sourcePayload) ?? Prisma.JsonNull
      }) as Prisma.MatchSourceUncheckedUpdateInput,
      create: stripUndefined({
        matchId: input.matchId,
        provider: input.provider,
        externalMatchId: input.externalMatchId ?? null,
        dataState: input.dataState,
        isPrimary: input.isPrimary ?? false,
        lastSyncedAt: input.lastSyncedAt ?? null,
        weatherSyncedAt: input.weatherSyncedAt ?? null,
        formSyncedAt: input.formSyncedAt ?? null,
        sourcePayload: toNullableInputJson(input.sourcePayload) ?? Prisma.JsonNull
      }) as Prisma.MatchSourceUncheckedCreateInput
    });
  }

  async upsertMatch(data: Prisma.MatchUncheckedCreateInput & Prisma.MatchUncheckedUpdateInput) {
    return prisma.match.upsert({
      where: { id: data.id },
      update: data,
      create: data
    });
  }

  async mergeMatchWeatherDetails(matchId: string, details?: Prisma.JsonValue) {
    if (!isRecord(details)) {
      return null;
    }

    const existing = await prisma.match.findUnique({
      where: { id: matchId },
      select: { weatherDetails: true }
    });
    const currentDetails = isRecord(existing?.weatherDetails) ? existing.weatherDetails : {};

    return prisma.match.update({
      where: { id: matchId },
      data: {
        weatherDetails: toNullableInputJson({
          ...currentDetails,
          ...details
        }) ?? Prisma.JsonNull
      }
    });
  }

  async mergeMatchReferee(matchId: string, referee?: string | null) {
    const normalizedReferee = typeof referee === "string" ? referee.trim() : "";
    if (!normalizedReferee) {
      return null;
    }

    const result = await prisma.match.updateMany({
      where: {
        id: matchId,
        OR: [{ referee: null }, { referee: "" }]
      },
      data: {
        referee: normalizedReferee
      }
    });

    if (result.count === 0) {
      return null;
    }

    return prisma.match.findUnique({
      where: { id: matchId }
    });
  }

  async syncProviderMatch(input: ProviderMatchSyncInput) {
    return prisma.$transaction(async (transaction) => {
      await transaction.match.upsert({
        where: { id: input.matchId },
        update: stripUndefined({
          date: input.match.date,
          league: input.match.league,
          leagueId: input.match.leagueId,
          country: input.match.country,
          season: input.match.season,
          homeTeam: input.match.homeTeam,
          homeTeamId: input.match.homeTeamId,
          awayTeam: input.match.awayTeam,
          awayTeamId: input.match.awayTeamId,
          venue: input.match.venue,
          venueCity: input.match.venueCity,
          venueCountry: input.match.venueCountry,
          venueLatitude: input.match.venueLatitude,
          venueLongitude: input.match.venueLongitude,
          referee: input.match.referee,
          weather: input.match.weather,
          weatherDetails: toNullableInputJson(input.match.weatherDetails),
          weatherUpdatedAt: input.match.weatherUpdatedAt,
          kickoffTimezone: input.match.kickoffTimezone,
          status: input.match.status
        }) as Prisma.MatchUncheckedUpdateInput,
        create: stripUndefined({
          id: input.matchId,
          date: input.match.date,
          league: input.match.league,
          leagueId: input.match.leagueId,
          country: input.match.country,
          season: input.match.season,
          homeTeam: input.match.homeTeam,
          homeTeamId: input.match.homeTeamId,
          awayTeam: input.match.awayTeam,
          awayTeamId: input.match.awayTeamId,
          venue: input.match.venue,
          venueCity: input.match.venueCity,
          venueCountry: input.match.venueCountry,
          venueLatitude: input.match.venueLatitude,
          venueLongitude: input.match.venueLongitude,
          referee: input.match.referee,
          weather: input.match.weather,
          weatherDetails: toNullableInputJson(input.match.weatherDetails),
          weatherUpdatedAt: input.match.weatherUpdatedAt,
          kickoffTimezone: input.match.kickoffTimezone,
          status: input.match.status
        }) as Prisma.MatchUncheckedCreateInput
      });

      await transaction.matchSource.updateMany({
        where: {
          matchId: input.matchId,
          provider: { not: input.provider }
        },
        data: {
          isPrimary: false
        }
      });

      await transaction.matchSource.upsert({
        where: {
          matchId_provider: {
            matchId: input.matchId,
            provider: input.provider
          }
        },
        update: stripUndefined({
          externalMatchId: input.externalMatchId,
          dataState: input.dataState,
          isPrimary: true,
          lastSyncedAt: input.lastSyncedAt,
          weatherSyncedAt: input.weatherSyncedAt,
          formSyncedAt: input.formSyncedAt,
          sourcePayload: toNullableInputJson(input.sourcePayload) ?? Prisma.JsonNull
        }) as Prisma.MatchSourceUncheckedUpdateInput,
        create: stripUndefined({
          matchId: input.matchId,
          provider: input.provider,
          externalMatchId: input.externalMatchId,
          dataState: input.dataState,
          isPrimary: true,
          lastSyncedAt: input.lastSyncedAt,
          weatherSyncedAt: input.weatherSyncedAt,
          formSyncedAt: input.formSyncedAt,
          sourcePayload: toNullableInputJson(input.sourcePayload) ?? Prisma.JsonNull
        }) as Prisma.MatchSourceUncheckedCreateInput
      });

      if (input.forms) {
        await transaction.teamForm.deleteMany({
          where: {
            matchId: input.matchId
          }
        });

        if (input.forms.length > 0) {
          await transaction.teamForm.createMany({
            data: input.forms.map((form) => ({
              teamId: form.teamId,
              teamName: form.teamName,
              matchId: input.matchId,
              last5Results: toInputJson(form.last5Results),
              avgGoalsScored: form.avgGoalsScored,
              avgGoalsConceded: form.avgGoalsConceded,
              xgFor: form.xgFor ?? null,
              xgAgainst: form.xgAgainst ?? null,
              xgDiff: form.xgDiff ?? null,
              xgSampleSize: form.xgSampleSize ?? null,
              xgSource: form.xgSource ?? null,
              homeAwayFlag: form.homeAwayFlag,
              strengthRating: form.strengthRating ?? null,
              provider: form.provider ?? input.provider,
              dataState: form.dataState ?? input.dataState,
              syncedAt: form.syncedAt ?? input.formSyncedAt ?? input.lastSyncedAt
            }))
          });
        }
      }

      if (input.stats) {
        await transaction.matchStat.upsert({
          where: {
            matchId: input.matchId
          },
          update: stripUndefined({
            homeGoals: input.stats.homeGoals,
            awayGoals: input.stats.awayGoals,
            homeCorners: input.stats.homeCorners,
            awayCorners: input.stats.awayCorners,
            homeCards: input.stats.homeCards,
            awayCards: input.stats.awayCards,
            homeShots: input.stats.homeShots,
            awayShots: input.stats.awayShots,
            homeShotsOnTarget: input.stats.homeShotsOnTarget,
            awayShotsOnTarget: input.stats.awayShotsOnTarget,
            homeFouls: input.stats.homeFouls,
            awayFouls: input.stats.awayFouls,
            homeYellowCards: input.stats.homeYellowCards,
            awayYellowCards: input.stats.awayYellowCards,
            homeRedCards: input.stats.homeRedCards,
            awayRedCards: input.stats.awayRedCards,
            attendance: input.stats.attendance,
            extraStats: toNullableInputJson(input.stats.extraStats)
          }) as Prisma.MatchStatUncheckedUpdateInput,
          create: stripUndefined({
            matchId: input.matchId,
            homeGoals: input.stats.homeGoals,
            awayGoals: input.stats.awayGoals,
            homeCorners: input.stats.homeCorners,
            awayCorners: input.stats.awayCorners,
            homeCards: input.stats.homeCards,
            awayCards: input.stats.awayCards,
            homeShots: input.stats.homeShots,
            awayShots: input.stats.awayShots,
            homeShotsOnTarget: input.stats.homeShotsOnTarget,
            awayShotsOnTarget: input.stats.awayShotsOnTarget,
            homeFouls: input.stats.homeFouls,
            awayFouls: input.stats.awayFouls,
            homeYellowCards: input.stats.homeYellowCards,
            awayYellowCards: input.stats.awayYellowCards,
            homeRedCards: input.stats.homeRedCards,
            awayRedCards: input.stats.awayRedCards,
            attendance: input.stats.attendance,
            extraStats: toNullableInputJson(input.stats.extraStats)
          }) as Prisma.MatchStatUncheckedCreateInput
        });
      }

      return transaction.match.findUnique({
        where: { id: input.matchId },
        include: persistedMatchInclude
      });
    });
  }

  async findSimilarMatches(matchId: string, limit = 5000) {
    const sameLeagueLimit =
      limit <= 25 ? Math.ceil(limit * 0.6) : Math.max(Math.ceil(limit * 0.6), 25);
    const crossLeagueLimit = Math.max(limit - sameLeagueLimit, 0);

    return prisma.$queryRaw<
      Array<{
        id: string;
        date: Date;
        season: number | null;
        league: string;
        homeTeam: string;
        awayTeam: string;
        result: "home" | "draw" | "away" | null;
        homeGoals: number | null;
        awayGoals: number | null;
        totalGoals: number | null;
        totalCorners: number | null;
        totalCards: number | null;
        homeOdds: number | null;
        drawOdds: number | null;
        awayOdds: number | null;
        fairHomeProbability: number | null;
        fairDrawProbability: number | null;
        fairAwayProbability: number | null;
        over25Odds: number | null;
        under25Odds: number | null;
        fairOver25Probability: number | null;
        fairUnder25Probability: number | null;
        fairBttsProbability: number | null;
        asianHandicapLine: number | null;
        asianHandicapHomeOdds: number | null;
        asianHandicapAwayOdds: number | null;
        fairAsianHandicapHomeProbability: number | null;
        fairAsianHandicapAwayProbability: number | null;
        homeFormXgDiff: number | null;
        awayFormXgDiff: number | null;
        homeXgFor: number | null;
        homeXgAgainst: number | null;
        awayXgFor: number | null;
        awayXgAgainst: number | null;
        formSampleSize: number | null;
        homeStrengthRating: number | null;
        awayStrengthRating: number | null;
        homeAvgGoalsScored: number | null;
        awayAvgGoalsScored: number | null;
        homeAvgGoalsConceded: number | null;
        awayAvgGoalsConceded: number | null;
        referee: string | null;
        weatherSummary: string | null;
      }>
    >(Prisma.sql`
      WITH target_match AS (
        SELECT id, league, "leagueId", date
        FROM "Match"
        WHERE id = ${matchId}
      ),
      candidate_forms AS (
        SELECT
          "matchId",
          MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "strengthRating" END) AS home_strength,
          MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "strengthRating" END) AS away_strength,
          MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "avgGoalsScored" END) AS home_goals_scored,
          MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "avgGoalsScored" END) AS away_goals_scored,
          MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "avgGoalsConceded" END) AS home_goals_conceded,
          MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "avgGoalsConceded" END) AS away_goals_conceded,
          MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgFor" END) AS home_xg_for,
          MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgAgainst" END) AS home_xg_against,
          MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgDiff" END) AS home_xg_diff,
          MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgFor" END) AS away_xg_for,
          MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgAgainst" END) AS away_xg_against,
          MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgDiff" END) AS away_xg_diff,
          MAX(CASE WHEN "homeAwayFlag" = 'home' THEN "xgSampleSize" END) AS home_xg_sample_size,
          MAX(CASE WHEN "homeAwayFlag" = 'away' THEN "xgSampleSize" END) AS away_xg_sample_size
        FROM "TeamForm"
        GROUP BY "matchId"
      ),
      closing_1x2 AS (
        SELECT
          "matchId",
          AVG(CASE WHEN selection = 'home' THEN "oddsValue" END) AS home_odds,
          AVG(CASE WHEN selection = 'draw' THEN "oddsValue" END) AS draw_odds,
          AVG(CASE WHEN selection = 'away' THEN "oddsValue" END) AS away_odds,
          AVG(CASE WHEN selection = 'home' THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS home_fair,
          AVG(CASE WHEN selection = 'draw' THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS draw_fair,
          AVG(CASE WHEN selection = 'away' THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS away_fair
        FROM "OddsSnapshot"
        WHERE market = '1x2'
          AND COALESCE(phase, 'closing') = 'closing'
        GROUP BY "matchId"
      ),
      closing_totals AS (
        SELECT
          "matchId",
          AVG(CASE WHEN selection = 'over' THEN "oddsValue" END) AS over_25_odds,
          AVG(CASE WHEN selection = 'under' THEN "oddsValue" END) AS under_25_odds,
          AVG(CASE WHEN selection = 'over' THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS over_25_fair,
          AVG(CASE WHEN selection = 'under' THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS under_25_fair
        FROM "OddsSnapshot"
        WHERE market IN ('ou_2_5', 'totals')
          AND COALESCE("lineValue", 2.5) = 2.5
          AND COALESCE(phase, 'closing') = 'closing'
        GROUP BY "matchId"
      ),
      closing_btts AS (
        SELECT
          "matchId",
          AVG(CASE WHEN selection IN ('yes', 'btts_yes') THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS btts_fair
        FROM "OddsSnapshot"
        WHERE market = 'btts'
          AND COALESCE(phase, 'closing') = 'closing'
        GROUP BY "matchId"
      ),
      closing_ah AS (
        SELECT
          "matchId",
          AVG("lineValue") AS asian_handicap_line,
          AVG(CASE WHEN selection = 'home' THEN "oddsValue" END) AS asian_handicap_home_odds,
          AVG(CASE WHEN selection = 'away' THEN "oddsValue" END) AS asian_handicap_away_odds,
          AVG(CASE WHEN selection = 'home' THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS asian_handicap_home_fair,
          AVG(CASE WHEN selection = 'away' THEN LEAST(1.0, GREATEST(0.0, COALESCE("fairProbability", "impliedProbability"))) END) AS asian_handicap_away_fair
        FROM "OddsSnapshot"
        WHERE market = 'asian_handicap'
          AND COALESCE(phase, 'closing') = 'closing'
        GROUP BY "matchId"
      ),
      base_candidates AS (
        SELECT
          m.id,
          m.date,
          m.season,
          m.league,
          m."homeTeam",
          m."awayTeam",
          CASE
            WHEN ms."homeGoals" IS NULL OR ms."awayGoals" IS NULL THEN NULL
            WHEN ms."homeGoals" > ms."awayGoals" THEN 'home'
            WHEN ms."homeGoals" < ms."awayGoals" THEN 'away'
            ELSE 'draw'
          END AS result,
          ms."homeGoals" AS "homeGoals",
          ms."awayGoals" AS "awayGoals",
          CASE
            WHEN ms."homeGoals" IS NULL OR ms."awayGoals" IS NULL THEN NULL
            ELSE ms."homeGoals" + ms."awayGoals"
          END AS "totalGoals",
          CASE
            WHEN ms."homeCorners" IS NULL OR ms."awayCorners" IS NULL THEN NULL
            ELSE ms."homeCorners" + ms."awayCorners"
          END AS "totalCorners",
          CASE
            WHEN ms."homeCards" IS NULL OR ms."awayCards" IS NULL THEN NULL
            ELSE ms."homeCards" + ms."awayCards"
          END AS "totalCards",
          co.home_odds AS "homeOdds",
          co.draw_odds AS "drawOdds",
          co.away_odds AS "awayOdds",
          co.home_fair AS "fairHomeProbability",
          co.draw_fair AS "fairDrawProbability",
          co.away_fair AS "fairAwayProbability",
          ct.over_25_odds AS "over25Odds",
          ct.under_25_odds AS "under25Odds",
          ct.over_25_fair AS "fairOver25Probability",
          ct.under_25_fair AS "fairUnder25Probability",
          cb.btts_fair AS "fairBttsProbability",
          cah.asian_handicap_line AS "asianHandicapLine",
          cah.asian_handicap_home_odds AS "asianHandicapHomeOdds",
          cah.asian_handicap_away_odds AS "asianHandicapAwayOdds",
          cah.asian_handicap_home_fair AS "fairAsianHandicapHomeProbability",
          cah.asian_handicap_away_fair AS "fairAsianHandicapAwayProbability",
          CAST(ROUND(COALESCE(cf.home_xg_diff, cf.home_goals_scored - cf.home_goals_conceded)::numeric, 4) AS DOUBLE PRECISION) AS "homeFormXgDiff",
          CAST(ROUND(COALESCE(cf.away_xg_diff, cf.away_goals_scored - cf.away_goals_conceded)::numeric, 4) AS DOUBLE PRECISION) AS "awayFormXgDiff",
          cf.home_xg_for AS "homeXgFor",
          cf.home_xg_against AS "homeXgAgainst",
          cf.away_xg_for AS "awayXgFor",
          cf.away_xg_against AS "awayXgAgainst",
          LEAST(COALESCE(cf.home_xg_sample_size, 0), COALESCE(cf.away_xg_sample_size, 0)) AS "formSampleSize",
          cf.home_strength AS "homeStrengthRating",
          cf.away_strength AS "awayStrengthRating",
          cf.home_goals_scored AS "homeAvgGoalsScored",
          cf.away_goals_scored AS "awayAvgGoalsScored",
          cf.home_goals_conceded AS "homeAvgGoalsConceded",
          cf.away_goals_conceded AS "awayAvgGoalsConceded",
          m.referee AS referee,
          m.weather AS "weatherSummary",
          CASE
            WHEN t."leagueId" IS NOT NULL AND m."leagueId" IS NOT NULL AND m."leagueId" = t."leagueId" THEN 1
            WHEN m.league = t.league THEN 1
            WHEN t."leagueId" IS NOT NULL AND m."leagueId" IS NOT NULL AND m."leagueId" <> t."leagueId" THEN 0
            ELSE 0
          END AS same_league_bucket
        FROM "Match" m
        CROSS JOIN target_match t
        LEFT JOIN candidate_forms cf ON cf."matchId" = m.id
        LEFT JOIN closing_1x2 co ON co."matchId" = m.id
        LEFT JOIN closing_totals ct ON ct."matchId" = m.id
        LEFT JOIN closing_btts cb ON cb."matchId" = m.id
        LEFT JOIN closing_ah cah ON cah."matchId" = m.id
        LEFT JOIN "MatchStat" ms ON ms."matchId" = m.id
        WHERE m.id <> ${matchId}
          AND m.date < t.date
          AND ms."homeGoals" IS NOT NULL
          AND ms."awayGoals" IS NOT NULL
          AND co.home_fair IS NOT NULL
          AND co.draw_fair IS NOT NULL
          AND co.away_fair IS NOT NULL
      ),
      ranked_candidates AS (
        SELECT
          *,
          ROW_NUMBER() OVER (
            PARTITION BY same_league_bucket
            ORDER BY date DESC
          ) AS bucket_rank
        FROM base_candidates
      )
      SELECT
        id,
        date,
        season,
        league,
        "homeTeam",
        "awayTeam",
        result,
        "homeGoals",
        "awayGoals",
        "totalGoals",
        "totalCorners",
        "totalCards",
        "homeOdds",
        "drawOdds",
        "awayOdds",
        "fairHomeProbability",
        "fairDrawProbability",
        "fairAwayProbability",
        "over25Odds",
        "under25Odds",
        "fairOver25Probability",
        "fairUnder25Probability",
        "fairBttsProbability",
        "asianHandicapLine",
        "asianHandicapHomeOdds",
        "asianHandicapAwayOdds",
        "fairAsianHandicapHomeProbability",
        "fairAsianHandicapAwayProbability",
        "homeFormXgDiff",
        "awayFormXgDiff",
        "homeXgFor",
        "homeXgAgainst",
        "awayXgFor",
        "awayXgAgainst",
        "formSampleSize",
        "homeStrengthRating",
        "awayStrengthRating",
        "homeAvgGoalsScored",
        "awayAvgGoalsScored",
        "homeAvgGoalsConceded",
        "awayAvgGoalsConceded",
        referee,
        "weatherSummary"
      FROM ranked_candidates
      WHERE
        (same_league_bucket = 1 AND bucket_rank <= ${sameLeagueLimit})
        OR
        (same_league_bucket = 0 AND bucket_rank <= ${crossLeagueLimit})
      ORDER BY
        same_league_bucket DESC,
        date DESC
    `);
  }
}

export class AnalysisRepository {
  async findActiveByMatchId(matchId: string, startedById?: string) {
    return prisma.analysisJob.findFirst({
      where: {
        matchId,
        status: { in: [AnalysisJobStatus.queued, AnalysisJobStatus.running] },
        ...(startedById ? { startedById } : {})
      },
      orderBy: { createdAt: "desc" }
    });
  }

  async createQueuedJob(matchId: string, startedById?: string) {
    return prisma.analysisJob.create({
      data: stripUndefined({
        matchId,
        startedById,
        status: AnalysisJobStatus.queued,
        currentStage: AnalysisStage.base_data,
        progress: 0,
        warnings: []
      }) as Prisma.AnalysisJobUncheckedCreateInput
    });
  }

  async recordEvent(event: AnalysisStatusEvent) {
    const eventWarnings = event.warnings ?? [];

    await prisma.analysisStageEvent.create({
      data: {
        jobId: event.jobId,
        stage: event.stage,
        state: mapEventState(event.state),
        progress: event.progress,
        message: event.message,
        metadata: eventWarnings.length > 0 ? toInputJson({ warnings: eventWarnings }) : Prisma.JsonNull
      }
    });

    await prisma.analysisJob.update({
      where: { id: event.jobId },
      data: stripUndefined({
        currentStage: event.stage,
        progress: event.progress,
        status:
          event.state === "failed"
            ? AnalysisJobStatus.failed
            : event.state === "completed" && event.progress === 100
              ? AnalysisJobStatus.completed
              : AnalysisJobStatus.running,
        warnings: eventWarnings.length > 0 ? toInputJson(eventWarnings) : Prisma.JsonNull,
        completedAt: event.state === "completed" && event.progress === 100 ? new Date(event.updatedAt) : undefined,
        errorMessage: event.state === "failed" ? event.message : undefined
      }) as Prisma.AnalysisJobUncheckedUpdateInput
    });
  }

  async storeResult(jobId: string, result: AnalysisResult) {
    return prisma.analysisJob.update({
      where: { id: jobId },
      data: {
        status: AnalysisJobStatus.completed,
        progress: 100,
        currentStage: AnalysisStage.compile,
        result: toInputJson(result),
        completedAt: new Date()
      }
    });
  }

  async findById(jobId: string) {
    return prisma.analysisJob.findUnique({
      where: { id: jobId },
      include: {
        events: {
          orderBy: { createdAt: "asc" }
        }
      }
    });
  }

  async listCompletedByUser(userId: string, limit = 12) {
    return prisma.analysisJob.findMany({
      where: {
        startedById: userId,
        status: AnalysisJobStatus.completed,
        result: {
          not: Prisma.DbNull
        }
      },
      orderBy: [{ completedAt: "desc" }, { updatedAt: "desc" }],
      take: limit
    });
  }
}

export class OddsRepository {
  async insertSnapshots(
    matchId: string,
    snapshots: Array<{
      source: string;
      bookmaker?: string | null;
      market: string;
      selection: string;
      phase?: string | null;
      lineValue?: number | null;
      oddsValue: number;
      impliedProbability?: number;
      fairProbability?: number | null;
      capturedAt?: string | Date | null;
      metadata?: unknown;
    }>
  ) {
    if (snapshots.length === 0) {
      return;
    }

    const normalized = snapshots.map((snapshot) => ({
      ...snapshot,
      capturedAtDate: snapshot.capturedAt ? new Date(snapshot.capturedAt) : new Date()
    }));
    const existing = await prisma.oddsSnapshot.findMany({
      where: {
        matchId,
        source: { in: [...new Set(normalized.map((snapshot) => snapshot.source))] },
        capturedAt: {
          in: [...new Set(normalized.map((snapshot) => snapshot.capturedAtDate.getTime()))].map(
            (timestamp) => new Date(timestamp)
          )
        }
      },
      select: {
        source: true,
        bookmaker: true,
        market: true,
        selection: true,
        phase: true,
        lineValue: true,
        capturedAt: true
      }
    });
    const existingKeys = new Set(existing.map((snapshot) => oddsSnapshotDedupeKey(snapshot)));
    const deduped = normalized.filter((snapshot) => {
      const key = oddsSnapshotDedupeKey({
        source: snapshot.source,
        bookmaker: snapshot.bookmaker ?? null,
        market: snapshot.market,
        selection: snapshot.selection,
        phase: snapshot.phase ?? null,
        lineValue: snapshot.lineValue ?? null,
        capturedAt: snapshot.capturedAtDate
      });
      if (existingKeys.has(key)) {
        return false;
      }
      existingKeys.add(key);
      return true;
    });

    if (deduped.length === 0) {
      return;
    }

    await prisma.oddsSnapshot.createMany({
      data: deduped.map((snapshot) => ({
        matchId,
        source: snapshot.source,
        bookmaker: snapshot.bookmaker ?? null,
        market: snapshot.market,
        selection: snapshot.selection,
        phase: snapshot.phase ?? null,
        lineValue: snapshot.lineValue ?? null,
        oddsValue: snapshot.oddsValue,
        impliedProbability: snapshot.impliedProbability ?? null,
        fairProbability: snapshot.fairProbability ?? null,
        capturedAt: snapshot.capturedAtDate,
        metadata: toNullableInputJson(snapshot.metadata) ?? Prisma.JsonNull
      }))
    });
  }

  async latestByMatch(matchId: string) {
    return prisma.oddsSnapshot.findMany({
      where: { matchId },
      orderBy: { capturedAt: "desc" },
      distinct: ["source", "bookmaker", "market", "selection", "lineValue", "phase"]
    });
  }

  async estimateOddsApiCreditsSince(since: Date) {
    const snapshots = await prisma.oddsSnapshot.findMany({
      where: {
        source: { startsWith: "the-odds-api:" },
        capturedAt: { gte: since }
      },
      select: {
        matchId: true,
        phase: true,
        capturedAt: true,
        metadata: true
      },
      orderBy: { capturedAt: "desc" }
    });

    const costsByCapture = new Map<string, number>();
    for (const snapshot of snapshots) {
      const metadata = isRecord(snapshot.metadata) ? snapshot.metadata : {};
      const key = typeof metadata.providerCaptureId === "string"
        ? metadata.providerCaptureId
        : [snapshot.matchId, snapshot.phase ?? "", snapshot.capturedAt.toISOString()].join("|");
      const cost = metadataNumber(metadata, "providerRequestCost") ?? 1;
      costsByCapture.set(key, Math.max(costsByCapture.get(key) ?? 0, cost));
    }

    return [...costsByCapture.values()].reduce((sum, cost) => sum + cost, 0);
  }
}

export class ClosingLineValueRepository {
  async report(limit = 1000): Promise<ClosingLineValueReport> {
    const jobs = await prisma.analysisJob.findMany({
      where: {
        status: AnalysisJobStatus.completed,
        result: {
          not: Prisma.DbNull
        }
      },
      select: {
        id: true,
        matchId: true,
        completedAt: true,
        result: true,
        updatedAt: true
      },
      orderBy: [{ completedAt: "desc" }, { updatedAt: "desc" }],
      take: Math.max(1, Math.min(5000, Math.trunc(limit) || 1000))
    });

    const matches = await prisma.match.findMany({
      where: {
        id: {
          in: [...new Set(jobs.map((job) => job.matchId))]
        },
        stats: {
          isNot: null
        },
        oddsSnapshots: {
          some: {
            OR: [{ phase: "closing" }, { phase: null }]
          }
        }
      },
      select: {
        id: true,
        stats: {
          select: {
            homeGoals: true,
            awayGoals: true
          }
        },
        oddsSnapshots: {
          where: {
            OR: [{ phase: "closing" }, { phase: null }]
          },
          select: {
            source: true,
            bookmaker: true,
            market: true,
            selection: true,
            phase: true,
            lineValue: true,
            oddsValue: true,
            impliedProbability: true,
            fairProbability: true,
            capturedAt: true
          }
        }
      }
    });
    const matchesById = new Map(matches.map((match) => [match.id, match]));
    const evaluableJobs = jobs.flatMap((job) => {
      const match = matchesById.get(job.matchId);
      return match ? [{ ...job, match }] : [];
    });

    return buildClosingLineValueReport(evaluableJobs);
  }
}

function oddsSnapshotDedupeKey(snapshot: {
  source: string;
  bookmaker?: string | null;
  market: string;
  selection: string;
  phase?: string | null;
  lineValue?: number | null;
  capturedAt: Date;
}) {
  return [
    snapshot.source,
    snapshot.bookmaker ?? "",
    snapshot.market,
    snapshot.selection,
    snapshot.phase ?? "",
    snapshot.lineValue ?? "",
    snapshot.capturedAt.toISOString()
  ].join("|");
}

export function oddsCaptureCadenceForLeadMs(leadMs: number): {
  phase: OddsCapturePhase;
  cooldownMs: number;
  priority: number;
  estimatedCost: number;
} | null {
  const minute = 60 * 1000;
  const hour = 60 * minute;
  // The scraper requests the whole basket once; each ten books costs one
  // region per market. Include the event-market discovery request.
  const books = process.env.THE_ODDS_API_BOOKMAKERS?.trim();
  const scopeCost = books?.toLowerCase() === "regions"
    ? new Set((process.env.THE_ODDS_API_REGIONS || "eu,uk,us,au").split(",").map(x => x.trim()).filter(Boolean)).size
    : books ? Math.ceil(new Set(books.toLowerCase().split(",").map(x => x.trim()).filter(Boolean)).size / 10) : 3;
  if (leadMs > 72 * hour || leadMs < 5 * minute) {
    return null;
  }
  if (leadMs <= 30 * minute) {
    return { phase: "closing", cooldownMs: 15 * minute, priority: 400, estimatedCost: 5 * scopeCost + 1 };
  }
  if (leadMs <= 60 * minute) {
    return { phase: "preclose", cooldownMs: 30 * minute, priority: 340, estimatedCost: 3 * scopeCost + 1 };
  }
  if (leadMs <= 6 * hour) {
    return { phase: "preclose", cooldownMs: 60 * minute, priority: 300, estimatedCost: 3 * scopeCost + 1 };
  }
  if (leadMs <= 24 * hour) {
    return { phase: "movement", cooldownMs: 6 * hour, priority: 220, estimatedCost: scopeCost };
  }
  return { phase: "opening", cooldownMs: 12 * hour, priority: 160, estimatedCost: scopeCost };
}

function latestCapturedAtForPhase(
  snapshots: Array<{ phase: string | null; capturedAt: Date }>,
  phase: OddsCapturePhase
) {
  const snapshot = snapshots.find((item) => item.phase === phase);
  return snapshot?.capturedAt ?? null;
}

function metadataNumber(metadata: Record<string, unknown>, key: string) {
  const value = metadata[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export class PredictionRepository {
  async create(matchId: string, input: { predictedWinner?: string; predictedGoalsOu?: unknown; predictedCorners?: number; predictedCards?: number; confidenceScore: number; dataQualityScore?: number; calibrationVersion?: string; confidenceComponents?: unknown; modelVersion: string; rationale?: string; markets?: unknown }) {
    return prisma.prediction.create({
      data: stripUndefined({
        matchId,
        predictedWinner: input.predictedWinner,
        predictedGoalsOu: toNullableInputJson(input.predictedGoalsOu),
        predictedCorners: input.predictedCorners,
        predictedCards: input.predictedCards,
        confidenceScore: input.confidenceScore,
        dataQualityScore: input.dataQualityScore,
        calibrationVersion: input.calibrationVersion,
        confidenceComponents: toNullableInputJson(input.confidenceComponents),
        modelVersion: input.modelVersion,
        rationale: input.rationale,
        markets: toNullableInputJson(input.markets)
      }) as Prisma.PredictionUncheckedCreateInput
    });
  }

  async latestByMatch(matchId: string) {
    return prisma.prediction.findFirst({
      where: { matchId },
      orderBy: { createdAt: "desc" }
    });
  }
}

export class AdminRepository {
  async listScrapeTargets() {
    return prisma.scrapeTarget.findMany({
      orderBy: [{ enabled: "desc" }, { key: "asc" }]
    });
  }

  async upsertScrapeTarget(target: ScrapeTargetUpsertInput) {
    return prisma.scrapeTarget.upsert({
      where: { key: target.key },
      update: {
        name: target.name,
        baseUrl: target.baseUrl,
        enabled: target.enabled
      },
      create: {
        key: target.key,
        name: target.name,
        baseUrl: target.baseUrl,
        enabled: target.enabled
      }
    });
  }

  async recordSourceHealth(input: {
    sourceKey: string;
    status: SourceHealthStatus;
    responseTimeMs?: number | null;
    errorMessage?: string | null;
    metadata?: unknown;
  }) {
    return prisma.sourceHealthLog.create({
      data: stripUndefined({
        sourceKey: input.sourceKey,
        status: input.status,
        responseTimeMs: input.responseTimeMs ?? null,
        errorMessage: input.errorMessage ?? null,
        metadata: toNullableInputJson(input.metadata) ?? Prisma.JsonNull
      }) as Prisma.SourceHealthLogUncheckedCreateInput
    });
  }

  async latestSourceHealth() {
    return prisma.$queryRaw<
      Array<{
        sourceKey: string;
        status: SourceHealthStatus;
        responseTimeMs: number | null;
        errorMessage: string | null;
        capturedAt: Date;
      }>
    >(Prisma.sql`
      SELECT DISTINCT ON ("sourceKey")
        "sourceKey",
        status,
        "responseTimeMs",
        "errorMessage",
        "capturedAt"
      FROM "SourceHealthLog"
      ORDER BY "sourceKey", "capturedAt" DESC
    `);
  }
}

function nextDay(dateString: string) {
  const date = new Date(dateString);
  date.setDate(date.getDate() + 1);
  return date;
}

function normalizeSearchPagination(filters: MatchSearchQuery) {
  const limit = Math.max(1, Math.min(50, Math.trunc(Number(filters.limit ?? 25)) || 25));
  const offset = Math.max(0, Math.trunc(Number(filters.offset ?? 0)) || 0);
  return { limit, offset };
}

function mapEventState(state: AnalysisStatusEvent["state"]): AnalysisEventState {
  switch (state) {
    case "queued":
      return AnalysisEventState.queued;
    case "running":
      return AnalysisEventState.running;
    case "warning":
      return AnalysisEventState.warning;
    case "completed":
      return AnalysisEventState.completed;
    case "failed":
      return AnalysisEventState.failed;
  }
}

function stripUndefined<T extends Record<string, unknown>>(value: T) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function teamSideFilters(
  side: "home" | "away",
  teamId: string | null | undefined,
  teamName: string
): Prisma.MatchWhereInput[] {
  const aliases = teamNameAliases(teamName);
  const nameFilter: Prisma.MatchWhereInput =
    side === "home"
      ? { homeTeam: { in: aliases, mode: "insensitive" } }
      : { awayTeam: { in: aliases, mode: "insensitive" } };
  const filters: Prisma.MatchWhereInput[] = [nameFilter];

  if (teamId) {
    const idFilter: Prisma.MatchWhereInput =
      side === "home" ? { homeTeamId: teamId } : { awayTeamId: teamId };
    filters.push(
      isProviderQualifiedTeamId(teamId)
        ? idFilter
        : { AND: [idFilter, nameFilter] }
    );
  }

  return filters;
}

function isProviderQualifiedTeamId(teamId: string) {
  return teamId.includes(":");
}

function lineupTeamKey(teamId: string | null | undefined, teamName: string) {
  return `${teamId ?? "unknown"}:${teamName.trim().toLowerCase()}`;
}

function normalizeRefereeName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function toPersistedRefereeProfile(profile: {
  provider: string;
  sampleSize: number;
  foulsPerMatch: number | null;
  cardsPerMatch: number | null;
  yellowCardsPerMatch: number | null;
  redCardsPerMatch: number | null;
  penaltiesPerMatch: number | null;
  varMomentsPerMatch: number | null;
  homePenaltyShare: number | null;
  homeFoulDifferential: number | null;
  homeCardDifferential: number | null;
  sourcePayload: Prisma.JsonValue | null;
  computedAt: Date;
  referee: { canonicalName: string };
}): RefereeProfile {
  const sourcePayload = isRecord(profile.sourcePayload) ? profile.sourcePayload : {};
  return {
    referee: profile.referee.canonicalName,
    sampleSize: profile.sampleSize,
    foulsPerMatch: profile.foulsPerMatch,
    cardsPerMatch: profile.cardsPerMatch,
    yellowCardsPerMatch: profile.yellowCardsPerMatch,
    redCardsPerMatch: profile.redCardsPerMatch,
    penaltiesPerMatch: profile.penaltiesPerMatch,
    varMomentsPerMatch: profile.varMomentsPerMatch,
    homePenaltyShare: profile.homePenaltyShare,
    homeFoulDifferential: profile.homeFoulDifferential,
    homeCardDifferential: profile.homeCardDifferential,
    shrinkageWeight: profile.sampleSize < 5 ? 0 : roundTo(profile.sampleSize / (profile.sampleSize + 20), 4),
    source: profile.provider,
    computedAt: profile.computedAt.toISOString(),
    sourceUrls: Array.isArray(sourcePayload.sourceUrls)
      ? sourcePayload.sourceUrls.filter((item): item is string => typeof item === "string")
      : [],
    warnings: Array.isArray(sourcePayload.warnings)
      ? sourcePayload.warnings.filter((item): item is string => typeof item === "string")
      : []
  };
}

function roundTo(value: number, digits: number) {
  return Number(value.toFixed(digits));
}

function toInputJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function toNullableInputJson(value: unknown) {
  if (value === undefined) {
    return undefined;
  }

  if (value === null) {
    return Prisma.JsonNull;
  }

  return toInputJson(value);
}

import { cacheTtls, isFresh, loadEnv, providerKeys } from "@match-analyze/config";
import {
  MatchContextSchema,
  MatchSearchResponseSchema,
  type DataState,
  type H2HContext,
  type MatchContext,
  type MatchSearchNotice,
  type MatchSearchQuery,
  type MatchSearchResponse
} from "@match-analyze/contracts";
import { AdminRepository, MatchRepository, getPrimarySource, teamNamesEquivalent, toMatchContext } from "@match-analyze/db";
import { HttpError } from "../lib/http-error.js";
import { matchDetailCacheKey, matchSearchCacheKey, redis } from "../lib/redis.js";
import {
  ApiFootballClient,
  type ApiFootballProviderCoverage,
  type ApiFootballSearchDiagnostics
} from "./providers/api-football-client.js";
import {
  FootballDataClient,
  FootballDataRequestError,
  type FootballDataProviderDiagnostic
} from "./providers/football-data-client.js";
import type {
  NormalizedExternalPrediction,
  NormalizedFixture,
  NormalizedTeamStanding,
  NormalizedTopPlayerSignal
} from "./providers/provider-types.js";

const env = loadEnv();
const DERIVED_FORM_PROVIDER = "derived-local";
const MAX_TRUSTED_REST_DAYS = 30;
const API_FOOTBALL_PRIORITY_LEAGUE_TERMS = [
  "203",
  "super lig",
  "superlig",
  "turkish",
  "turkey",
  "turkiye",
  "turkish league",
  "94",
  "primeira liga",
  "liga portugal",
  "portugal",
  "portuguese",
  "portuguese league",
  "88",
  "eredivisie",
  "netherlands",
  "dutch",
  "holland",
  "netherlands league",
  "uel",
  "europa league",
  "uefa europa league"
] as const;

const API_FOOTBALL_FALLBACK_LEAGUE_TERMS = [
  ...API_FOOTBALL_PRIORITY_LEAGUE_TERMS,
  "wc",
  "world cup",
  "fifa world cup",
  "fifa",
  "international stage"
] as const;

type SyncedFormInput = {
  teamId: string;
  teamName: string;
  last5Results: string[];
  avgGoalsScored: number;
  avgGoalsConceded: number;
  xgFor?: number | null;
  xgAgainst?: number | null;
  xgDiff?: number | null;
  xgSampleSize?: number | null;
  xgSource?: "provider" | "proxy-shots" | "derived-goals" | null;
  homeAwayFlag: "home" | "away";
  strengthRating: number | null;
  provider: string;
  dataState: DataState;
  lastMatchAt?: Date | null;
};

type CompetitionPressureType =
  | "title"
  | "europe"
  | "safety"
  | "dead_rubber"
  | "mid_table"
  | "unknown";

type PersistedCompetitionStateSnapshot = {
  tablePosition: number | null;
  points: number | null;
  matchesPlayed: number | null;
  gamesRemaining: number | null;
  pointsToTitle: number | null;
  pointsToEurope: number | null;
  pointsToSafety: number | null;
  pressureType: CompetitionPressureType;
  mustWinIndex: number;
  deadRubber: boolean;
  rotationIncentive: number;
};

type PersistedTeamContextSnapshot = {
  teamSide: "home" | "away";
  teamId: string | null;
  teamName: string;
  lastMatchAt: string | null;
  restDays: number | null;
  tablePosition: number | null;
  points: number | null;
  goalDifference: number | null;
  matchesPlayed: number | null;
  competitionState: PersistedCompetitionStateSnapshot | null;
  motivation: number | null;
};

type PersistedTeamContextPayload = {
  home: PersistedTeamContextSnapshot | null;
  away: PersistedTeamContextSnapshot | null;
};

type SearchSyncResult = {
  syncedCount: number;
  notice: MatchSearchNotice | null;
};

type MatchIdentityAudit = {
  normalizedHomeTeam: string;
  normalizedAwayTeam: string;
  matchDateKey: string;
  competitionKey: string | null;
  matchedMethod:
    | "exact_provider_source"
    | "same_day_competition_side_normalized"
    | "new_provider_identity";
  confidence: number;
  matchedMatchId?: string;
  skippedConflictReason?: string;
};

export class MatchSyncService {
  constructor(
    private readonly matches = new MatchRepository(),
    private readonly admin = new AdminRepository(),
    private readonly apiFootball = new ApiFootballClient(),
    private readonly footballData = new FootballDataClient()
  ) {}

  async search(query: MatchSearchQuery): Promise<MatchSearchResponse> {
    const cacheKey = matchSearchCacheKey(query);
    const pagination = normalizeSearchPagination(query);
    const preferProviderResults = shouldPreferProviderSearchResults(query);
    const requireApiFootballResults = shouldPrioritizeApiFootballForLeague(query);
    const requireFootballDataResults = shouldPrioritizeFootballDataForLeague(query);
    const cached = await redis.get(cacheKey);
    if (cached) {
      const parsed = parseCachedMatchSearchResponse(cached);
      const filtered = parsed
        ? {
            ...parsed,
            items: filterExpiredUpcomingSearchItems(query, parsed.items)
          }
        : null;
      if (filtered && !shouldBypassProviderSearchCache(query, filtered.items)) {
        return filtered;
      }
    }

    let items = await this.matches.search(query);
    let notice: MatchSearchNotice | undefined;
    const hasFreshItems = items.some((match) => {
      const source = getPrimarySource(match);
      if (!source) {
        return false;
      }

      if (preferProviderResults && isDemoProvider(source.provider)) {
        return false;
      }

      if (requireFootballDataResults && source.provider !== providerKeys.footballData) {
        return false;
      }

      if (requireApiFootballResults && source.provider !== providerKeys.apiFootball) {
        return false;
      }

      return isLocallyFresh(source.lastSyncedAt, env.MATCH_SOURCE_STALE_MINUTES, source.provider);
    });

    if (!hasFreshItems && canSyncProviderSearch(query)) {
      const synced = await this.syncSearchResults(query);
      notice = synced.notice ?? undefined;
      if ((synced.syncedCount ?? 0) > 0 || preferProviderResults) {
        items = await this.matches.search(query);
      }
    } else if (!hasFreshItems && shouldShowNoLeagueProviderNotice(query, items)) {
      notice = buildExplicitLeagueRequiredNotice(query);
    }

    const rawFilteredItems = filterExpiredUpcomingSearchItems(
      query,
      items.map((item) => withEffectiveStates(item))
    );
    const filteredItems = dedupeMatchContextsByFixtureIdentity(rawFilteredItems);
    const formattedItems = filteredItems.slice(0, pagination.limit);
    const formatted = {
      items: formattedItems,
      ...(formattedItems.length === 0 && notice ? { notice } : {}),
      pagination: {
        limit: pagination.limit,
        offset: pagination.offset,
        hasMore: rawFilteredItems.length > pagination.limit
      }
    } satisfies MatchSearchResponse;
    const hasProviderItems = formatted.items.some((item) => !isDemoProvider(item.source.provider));
    const cacheTtlSeconds =
      preferProviderResults && !hasProviderItems ? cacheTtls.oddsSeconds : cacheTtls.matchBaseDataSeconds;
    await redis.setex(cacheKey, cacheTtlSeconds, JSON.stringify(formatted));
    return formatted;
  }

  async getMatch(matchId: string) {
    const cacheKey = matchDetailCacheKey(matchId);
    const cached = await redis.get(cacheKey);
    if (cached) {
      const parsed = MatchContextSchema.safeParse(JSON.parse(cached));
      if (parsed.success && isReusableMatchContext(parsed.data)) {
        return parsed.data;
      }
    }

    let match = await this.matches.findById(matchId);
    if (!match || needsRefresh(match)) {
      if (!match || !isDemoMatch(match)) {
        ensureLiveSyncConfigured();
      }
      try {
        match = await this.syncByMatchId(matchId, true);
      } catch (error) {
        const fallback = fallbackMatchAfterRefreshFailure(match, error);
        if (!fallback) {
          throw error;
        }

        match = fallback;
      }
    }

    if (!match) {
      throw new HttpError(404, "Match not found.");
    }

    const formatted = withEffectiveStates(match);
    await redis.setex(cacheKey, cacheTtls.matchBaseDataSeconds, JSON.stringify(formatted));
    return formatted;
  }

  async ensureAnalysisContext(matchId: string) {
    const existing = await this.matches.findById(matchId);
    const existingSource = existing ? getPrimarySource(existing) : null;

    if (existing && existingSource?.externalMatchId) {
      const needsFreshFormBackfill = needsRefresh(existing);
      const needsApiFootballBackfill =
        existingSource.provider !== providerKeys.apiFootball &&
        hasApiFootballKey() &&
        !existing.sources.some((source) => source.provider === providerKeys.apiFootball);

      if (!needsFreshFormBackfill && !needsApiFootballBackfill) {
        return withEffectiveStates(existing);
      }

      let refreshed: Awaited<ReturnType<MatchSyncService["syncByMatchId"]>> | null = null;
      try {
        refreshed = await this.syncByMatchId(matchId, true);
      } catch (error) {
        const fallback = fallbackMatchAfterRefreshFailure(existing, error);
        if (!fallback) {
          throw error;
        }

        return withEffectiveStates(fallback);
      }

      return withEffectiveStates(refreshed ?? existing);
    }

    const match = await this.getMatch(matchId);
    if (!match.source.externalMatchId) {
      throw new HttpError(409, "Match does not have provider-backed source metadata.");
    }

    return match;
  }

  private async syncSearchResults(query: MatchSearchQuery): Promise<SearchSyncResult> {
    const providerOrder = resolveSearchProviderOrder(query);
    let fallbackNotice: MatchSearchNotice | null = null;

    for (let index = 0; index < providerOrder.length; index += 1) {
      const provider = providerOrder[index];
      const hasFallbackProvider = index < providerOrder.length - 1;

      if (provider === providerKeys.footballData) {
        let synced: SearchSyncResult | null = null;
        try {
          synced = await this.withHealth(
            providerKeys.footballData,
            { mode: "search", query },
            async () => {
              const searchResult = await this.footballData.searchFixturesWithDiagnostics(query);
              await this.recordFootballDataDiagnostics(searchResult.diagnostics, {
                mode: "search",
                query
              });
              const fixtures = searchResult.fixtures;
              let count = 0;
              for (const fixture of fixtures) {
                const result = await this.syncFixture(fixture, false);
                if (result) {
                  count += 1;
                }
              }
              return {
                syncedCount: count,
                notice:
                  count === 0 ? buildFootballDataEmptySearchNotice(query, searchResult.diagnostics) : null
              };
            },
            true
          );
        } catch (error) {
          if (
            error instanceof FootballDataRequestError &&
            (error.statusCode === 401 || error.statusCode === 403) &&
            !hasFallbackProvider
          ) {
            throw createFootballDataAccessError(query.league, error.statusCode);
          }

          if (!hasFallbackProvider) {
            throw error;
          }

          continue;
        }

        if ((synced?.syncedCount ?? 0) > 0) {
          return synced ?? { syncedCount: 0, notice: null };
        }

        fallbackNotice = synced?.notice ?? fallbackNotice;
        continue;
      }

      try {
        const synced = await this.withHealth(
          providerKeys.apiFootball,
          { mode: "search", query },
          async () => {
            const searchResult = await this.apiFootball.searchFixtures(query);
            const fixtures = searchResult.fixtures;
            let count = 0;
            for (const fixture of fixtures) {
              const result = await this.syncFixture(fixture, false);
              if (result) {
                count += 1;
              }
            }
            return {
              syncedCount: count,
              notice:
                count === 0 ? buildApiFootballEmptySearchNotice(query, searchResult.diagnostics) : null
            };
          }
        );

        if ((synced?.syncedCount ?? 0) > 0) {
          return synced ?? { syncedCount: 0, notice: null };
        }
        fallbackNotice = synced?.notice ?? fallbackNotice;
      } catch (error) {
        if (!hasFallbackProvider) {
          throw error;
        }
      }
    }

    return {
      syncedCount: 0,
      notice: fallbackNotice
    };
  }

  private async syncByMatchId(matchId: string, includeForm: boolean) {
    const existing = await this.matches.findById(matchId);
    if (existing && isDemoMatch(existing)) {
      return existing;
    }

    const existingSource = existing ? getPrimarySource(existing) : null;
    const sourceRef = existingSource
      ? { provider: existingSource.provider, externalMatchId: existingSource.externalMatchId }
      : parseMatchId(matchId);

    if (!sourceRef?.externalMatchId) {
      return existing;
    }

    ensureLiveSyncConfigured(sourceRef.provider);

    const fixture = await this.fetchFixtureByProvider(sourceRef.provider, sourceRef.externalMatchId, matchId);

    if (!fixture) {
      return existing;
    }

    await this.recordApiFootballEndpointDegradations(fixture.sourceHealthWarnings, {
      mode: "detail",
      matchId,
      externalMatchId: sourceRef.externalMatchId
    });

    return this.syncFixture(fixture, includeForm);
  }

  private async fetchFixtureByProvider(provider: string, externalMatchId: string, matchId: string) {
    if (provider === providerKeys.footballData) {
      return this.withHealth(
        providerKeys.footballData,
        { mode: "detail", externalMatchId, matchId },
        async () => this.footballData.getFixtureById(externalMatchId),
        true
      );
    }

    return this.withHealth(
      providerKeys.apiFootball,
      { mode: "detail", externalMatchId, matchId },
      async () => this.apiFootball.getFixtureById(externalMatchId)
    );
  }

  private async syncFixture(fixture: NormalizedFixture, includeForm: boolean) {
    let forms: SyncedFormInput[] = [];
    const syncedAt = new Date();

    if (includeForm) {
      const formProvider =
        fixture.provider === providerKeys.footballData
          ? providerKeys.footballData
          : providerKeys.apiFootball;
      const loadTeamForm =
        fixture.provider === providerKeys.footballData
          ? (teamId: string, teamName: string, side: "home" | "away") =>
              this.footballData.getTeamForm(teamId, teamName, side, fixture.season, fixture.date)
          : (teamId: string, teamName: string, side: "home" | "away") =>
              this.apiFootball.getTeamForm(teamId, teamName, side, fixture.season, fixture.date);

      const fetchedForms = await Promise.all([
        fixture.homeTeamId
          ? this.withHealth(
              formProvider,
              { mode: "form", teamId: fixture.homeTeamId, matchId: fixture.matchId },
              async () => loadTeamForm(fixture.homeTeamId!, fixture.homeTeam, "home"),
              true
            )
          : null,
        fixture.awayTeamId
          ? this.withHealth(
              formProvider,
              { mode: "form", teamId: fixture.awayTeamId, matchId: fixture.matchId },
              async () => loadTeamForm(fixture.awayTeamId!, fixture.awayTeam, "away"),
              true
            )
          : null
      ]);

      forms = fetchedForms.flatMap((value) =>
        value
          ? [
              {
                teamId: value.teamId,
                teamName: value.teamName,
                last5Results: value.last5Results.map(String),
                avgGoalsScored: value.avgGoalsScored,
                avgGoalsConceded: value.avgGoalsConceded,
                xgFor: null,
                xgAgainst: null,
                xgDiff: null,
                xgSampleSize: value.last5Results.length,
                xgSource: "provider" as const,
                homeAwayFlag: value.homeAwayFlag,
                strengthRating: value.strengthRating ?? null,
                provider: formProvider,
                dataState: value.last5Results.length >= 3 ? "fresh" as const : "partial" as const,
                lastMatchAt: value.lastMatchAt ?? null
              }
            ]
          : []
      );
    }

    if (includeForm && fixture.provider === providerKeys.apiFootball) {
      await this.syncRecentApiFootballStatHistory(fixture);
    }

    if (
      includeForm &&
      (forms.length < 2 || forms.some((form) => form.dataState !== "fresh" || form.last5Results.length < 3))
    ) {
      forms = await this.buildDerivedForms(fixture, forms);
    }
    forms = await this.attachFreeTeamSeasonMetrics(fixture, forms);
    const teamContext = includeForm
      ? await this.buildStructuredTeamContext(fixture, forms)
      : { home: null, away: null };

    const primaryCoverage =
      fixture.provider === providerKeys.apiFootball
        ? await this.withHealth(
            providerKeys.apiFootball,
            {
              mode: "coverage",
              leagueId: fixture.leagueId,
              season: fixture.season,
              matchId: fixture.matchId
            },
            async () =>
              fixture.leagueId
                ? this.apiFootball.getCompetitionCoverage(fixture.leagueId, fixture.season)
                : null,
            true
          )
        : null;

    let apiFootballPredictionComparison: NormalizedExternalPrediction | null = null;
    let apiFootballH2hContext: H2HContext | null = null;
    if (includeForm && fixture.provider === providerKeys.apiFootball) {
      const topPlayerSignalsResult =
        primaryCoverage?.players === false
          ? null
          : await this.withHealth(
              providerKeys.apiFootball,
              {
                mode: "top-player-signals",
                leagueId: fixture.leagueId,
                season: fixture.season,
                matchId: fixture.matchId
              },
              async () =>
                this.apiFootball.getTopPlayerSignalsWithHealth({
                  leagueId: fixture.leagueId,
                  season: fixture.season
                }),
              true
            );
      await this.recordApiFootballEndpointDegradations(topPlayerSignalsResult?.warnings, {
        mode: "top-player-signals",
        leagueId: fixture.leagueId,
        season: fixture.season,
        matchId: fixture.matchId
      });
      const topPlayerSignals = topPlayerSignalsResult?.data ?? [];

      await this.syncApiFootballTeamStatisticsProfiles({
        fixture,
        coverage: primaryCoverage,
        topPlayerSignals,
        syncedAt
      });

      if (primaryCoverage?.predictions !== false) {
        apiFootballPredictionComparison = await this.withHealth(
          providerKeys.apiFootball,
          {
            mode: "prediction-comparison",
            externalMatchId: fixture.externalMatchId,
            matchId: fixture.matchId
          },
          async () => this.apiFootball.getPredictionComparison(fixture.externalMatchId),
          true
        );
      }

      apiFootballH2hContext = await this.withHealth(
        providerKeys.apiFootball,
        {
          mode: "h2h-context",
          leagueId: fixture.leagueId,
          matchId: fixture.matchId
        },
        async () =>
          this.apiFootball.getHeadToHeadContext(
            fixture.homeTeamId,
            fixture.awayTeamId,
            fixture.leagueId,
            fixture.date
          ),
        true
      );
    }

    const providerMetadata =
      includeForm && fixture.provider === providerKeys.apiFootball
        ? await this.loadApiFootballVenueFallback(fixture)
        : fixture.providerMetadata;

    const identityResolution = await this.resolveCanonicalMatchIdentity(fixture);
    const effectiveMatchId = identityResolution.matchId;

    const fixtureWeatherDetails = buildFixtureWeatherDetails(providerMetadata);
    const syncedMatch = await this.matches.syncProviderMatch({
      matchId: effectiveMatchId,
      provider: fixture.provider,
      externalMatchId: fixture.externalMatchId,
      dataState: "fresh",
      lastSyncedAt: syncedAt,
      formSyncedAt: forms.length > 0 ? syncedAt : null,
      sourcePayload: buildPersistedSourcePayload(
        fixture.sourcePayload,
        primaryCoverage,
        teamContext,
        fixture.sourceHealthWarnings,
        providerMetadata,
        apiFootballPredictionComparison,
        apiFootballH2hContext,
        identityResolution.audit
      ),
      match: {
        date: fixture.date,
        league: fixture.league,
        leagueId: fixture.leagueId,
        country: fixture.country,
        season: fixture.season,
        homeTeam: fixture.homeTeam,
        homeTeamId: fixture.homeTeamId,
        awayTeam: fixture.awayTeam,
        awayTeamId: fixture.awayTeamId,
        venue: fixture.venue,
        venueCity: fixture.venueCity,
        venueCountry: fixture.venueCountry,
        referee: fixture.referee,
        ...(fixtureWeatherDetails ? { weatherDetails: fixtureWeatherDetails } : {}),
        kickoffTimezone: fixture.kickoffTimezone,
        status: fixture.status
      },
      ...(fixture.stats
        ? {
            stats: {
              homeGoals: fixture.stats.homeGoals ?? null,
              awayGoals: fixture.stats.awayGoals ?? null,
              homeCorners: fixture.stats.homeCorners ?? null,
              awayCorners: fixture.stats.awayCorners ?? null,
              homeCards: fixture.stats.homeCards ?? null,
              awayCards: fixture.stats.awayCards ?? null,
              homeShots: fixture.stats.homeShots ?? null,
              awayShots: fixture.stats.awayShots ?? null,
              homeShotsOnTarget: fixture.stats.homeShotsOnTarget ?? null,
              awayShotsOnTarget: fixture.stats.awayShotsOnTarget ?? null,
              homeFouls: fixture.stats.homeFouls ?? null,
              awayFouls: fixture.stats.awayFouls ?? null,
              homeYellowCards: fixture.stats.homeYellowCards ?? null,
              awayYellowCards: fixture.stats.awayYellowCards ?? null,
              homeRedCards: fixture.stats.homeRedCards ?? null,
              awayRedCards: fixture.stats.awayRedCards ?? null,
              attendance: fixture.stats.attendance ?? null,
              ...(fixture.stats.extraStats !== undefined ? { extraStats: fixture.stats.extraStats } : {})
            }
          }
        : {}),
      forms: forms.map((form) => ({
        teamId: form.teamId,
        teamName: form.teamName,
        last5Results: form.last5Results,
        avgGoalsScored: form.avgGoalsScored,
        avgGoalsConceded: form.avgGoalsConceded,
        xgFor: form.xgFor ?? null,
        xgAgainst: form.xgAgainst ?? null,
        xgDiff: form.xgDiff ?? null,
        xgSampleSize: form.xgSampleSize ?? null,
        xgSource: form.xgSource ?? null,
        homeAwayFlag: form.homeAwayFlag,
        strengthRating: form.strengthRating,
        provider: form.provider,
        dataState: form.dataState,
        syncedAt
      }))
    });
    await this.attachMappedApiFootballSource(
      syncedMatch?.id ?? effectiveMatchId,
      fixture,
      syncedAt,
      includeForm
    );
    if (includeForm) {
      await this.syncFixtureTeamLineupHistory(fixture, syncedAt, primaryCoverage);
    }
    return syncedMatch;
  }

  private async resolveCanonicalMatchIdentity(fixture: NormalizedFixture) {
    const fixtureIdentity = buildFixtureIdentityAudit(fixture);
    const existingByProvider = await this.matches.findByProviderMatchId(
      fixture.provider,
      fixture.externalMatchId
    );
    if (existingByProvider) {
      return {
        matchId: existingByProvider.id,
        audit: {
          ...fixtureIdentity,
          matchedMethod: "exact_provider_source",
          confidence: 1,
          matchedMatchId: existingByProvider.id
        } satisfies MatchIdentityAudit
      };
    }

    const candidateRepository = this.matches as MatchRepository & {
      findLiveMatchCandidatesByDateAndCompetition?: (input: {
        date: Date;
        league?: string | null;
        leagueId?: string | null;
      }) => Promise<Array<NonNullable<Awaited<ReturnType<MatchRepository["findById"]>>>>>;
    };
    const candidates = (
      candidateRepository.findLiveMatchCandidatesByDateAndCompetition
      ? await candidateRepository.findLiveMatchCandidatesByDateAndCompetition({
          date: fixture.date,
          league: fixture.league,
          leagueId: fixture.leagueId
        })
      : [
          await this.matches.findMatchByDateAndTeams({
            date: fixture.date,
            homeTeam: fixture.homeTeam,
            awayTeam: fixture.awayTeam,
            league: fixture.league
          })
        ].filter((match): match is NonNullable<Awaited<ReturnType<MatchRepository["findById"]>>> => match !== null)
    ).filter((candidate) => (candidate as { isHistorical?: boolean }).isHistorical !== true);

    const strongMatch = candidates.find((candidate) =>
      isStrongSameFixtureIdentity(fixture, candidate)
    );
    if (strongMatch) {
      return {
        matchId: strongMatch.id,
        audit: {
          ...fixtureIdentity,
          matchedMethod: "same_day_competition_side_normalized",
          confidence: 0.96,
          matchedMatchId: strongMatch.id
        } satisfies MatchIdentityAudit
      };
    }

    return {
      matchId: fixture.matchId,
      audit: {
        ...fixtureIdentity,
        matchedMethod: "new_provider_identity",
        confidence: 0,
        skippedConflictReason: candidates.length > 0 ? "no_strong_side_specific_candidate" : "no_same_day_competition_candidate"
      } satisfies MatchIdentityAudit
    };
  }

  private async loadApiFootballVenueFallback(fixture: NormalizedFixture) {
    if (!needsVenueFallback(fixture.providerMetadata) || !fixture.venue) {
      return fixture.providerMetadata;
    }

    const venueDetails = await this.withHealth(
      providerKeys.apiFootball,
      {
        mode: "venue-details",
        matchId: fixture.matchId,
        venue: fixture.venue,
        city: fixture.venueCity,
        country: fixture.venueCountry ?? fixture.country
      },
      async () =>
        this.apiFootball.getVenueDetails(
          fixture.venue,
          fixture.venueCity,
          fixture.venueCountry ?? fixture.country
        ),
      true
    );

    if (!venueDetails) {
      return fixture.providerMetadata;
    }

    const currentMetadata = fixture.providerMetadata ?? {};
    return {
      ...currentMetadata,
      ...(!currentMetadata.venueName && venueDetails.venueName ? { venueName: venueDetails.venueName } : {}),
      ...(!currentMetadata.venueCity && venueDetails.venueCity ? { venueCity: venueDetails.venueCity } : {}),
      ...(!currentMetadata.venueCountry && venueDetails.venueCountry ? { venueCountry: venueDetails.venueCountry } : {}),
      ...(!currentMetadata.venueAddress && venueDetails.venueAddress ? { venueAddress: venueDetails.venueAddress } : {}),
      ...(normalizeVenueCapacity(currentMetadata.venueCapacity) === null && venueDetails.venueCapacity != null
        ? { venueCapacity: venueDetails.venueCapacity }
        : {}),
      ...(normalizeVenueSurface(currentMetadata.venueSurface) === null && venueDetails.venueSurface
        ? { venueSurface: venueDetails.venueSurface }
        : {})
    };
  }

  private async syncRecentApiFootballStatHistory(fixture: NormalizedFixture) {
    if (!fixture.homeTeamId || !fixture.awayTeamId) {
      return;
    }

    const recentFixtures = dedupeFixturesByMatchId([
      ...(await this.apiFootball.getRecentFixturesWithStats(
        fixture.homeTeamId,
        fixture.homeTeam,
        fixture.season,
        5
      )),
      ...(await this.apiFootball.getRecentFixturesWithStats(
        fixture.awayTeamId,
        fixture.awayTeam,
        fixture.season,
        5
      ))
    ]).filter(
      (item) =>
        item.matchId !== fixture.matchId &&
        item.date.getTime() < fixture.date.getTime() &&
        item.stats
    );

    for (const recent of recentFixtures) {
      await this.recordApiFootballEndpointDegradations(recent.sourceHealthWarnings, {
        mode: "recent-stat-history",
        matchId: fixture.matchId,
        externalMatchId: recent.externalMatchId
      });
      const recentWeatherDetails = buildFixtureWeatherDetails(recent.providerMetadata);
      await this.matches.syncProviderMatch({
        matchId: recent.matchId,
        provider: recent.provider,
        externalMatchId: recent.externalMatchId,
        dataState: "fresh",
        lastSyncedAt: new Date(),
        sourcePayload: buildPersistedSourcePayload(
          recent.sourcePayload,
          null,
          null,
          recent.sourceHealthWarnings,
          recent.providerMetadata
        ),
        match: {
          date: recent.date,
          league: recent.league,
          leagueId: recent.leagueId,
          country: recent.country,
          season: recent.season,
          homeTeam: recent.homeTeam,
          homeTeamId: recent.homeTeamId,
          awayTeam: recent.awayTeam,
          awayTeamId: recent.awayTeamId,
          venue: recent.venue,
          venueCity: recent.venueCity,
          venueCountry: recent.venueCountry,
          referee: recent.referee,
          ...(recentWeatherDetails ? { weatherDetails: recentWeatherDetails } : {}),
          kickoffTimezone: recent.kickoffTimezone,
          status: recent.status
        },
        stats: {
          homeGoals: recent.stats?.homeGoals ?? null,
          awayGoals: recent.stats?.awayGoals ?? null,
          homeCorners: recent.stats?.homeCorners ?? null,
          awayCorners: recent.stats?.awayCorners ?? null,
          homeCards: recent.stats?.homeCards ?? null,
          awayCards: recent.stats?.awayCards ?? null,
          homeShots: recent.stats?.homeShots ?? null,
          awayShots: recent.stats?.awayShots ?? null,
          homeShotsOnTarget: recent.stats?.homeShotsOnTarget ?? null,
          awayShotsOnTarget: recent.stats?.awayShotsOnTarget ?? null,
          homeFouls: recent.stats?.homeFouls ?? null,
          awayFouls: recent.stats?.awayFouls ?? null,
          homeYellowCards: recent.stats?.homeYellowCards ?? null,
          awayYellowCards: recent.stats?.awayYellowCards ?? null,
          homeRedCards: recent.stats?.homeRedCards ?? null,
          awayRedCards: recent.stats?.awayRedCards ?? null,
          attendance: recent.stats?.attendance ?? null,
          ...(recent.stats?.extraStats !== undefined ? { extraStats: recent.stats.extraStats } : {})
        }
      });
    }
  }

  private async attachMappedApiFootballSource(
    matchId: string,
    fixture: NormalizedFixture,
    syncedAt: Date,
    includeAnalysisData: boolean
  ) {
    if (!hasApiFootballKey()) {
      return;
    }

    if (fixture.provider === providerKeys.apiFootball) {
      return;
    }

    const mappedFixture = await this.withHealth(
      providerKeys.apiFootball,
      {
        mode: "mapping",
        matchId,
        referenceProvider: fixture.provider,
        referenceExternalMatchId: fixture.externalMatchId
      },
      async () => this.apiFootball.findMappedFixture(fixture),
      true
    );

    if (!mappedFixture) {
      return;
    }

    const mappedCoverage = await this.withHealth(
      providerKeys.apiFootball,
      {
        mode: "coverage",
        matchId,
        leagueId: mappedFixture.leagueId,
        season: mappedFixture.season
      },
      async () =>
        mappedFixture.leagueId
          ? this.apiFootball.getCompetitionCoverage(
              mappedFixture.leagueId,
              mappedFixture.season
            )
          : null,
      true
    );

    let externalPredictionComparison: NormalizedExternalPrediction | null = null;
    let topPlayerSignals: NormalizedTopPlayerSignal[] = [];
    let apiFootballH2hContext: H2HContext | null = null;
    let mappedProviderMetadata = mappedFixture.providerMetadata;

    if (includeAnalysisData) {
      const topPlayerSignalsResult =
        mappedCoverage?.players === false
          ? null
          : await this.withHealth(
              providerKeys.apiFootball,
              {
                mode: "top-player-signals",
                leagueId: mappedFixture.leagueId,
                season: mappedFixture.season,
                matchId
              },
              async () =>
                this.apiFootball.getTopPlayerSignalsWithHealth({
                  leagueId: mappedFixture.leagueId,
                  season: mappedFixture.season
                }),
              true
            );
      await this.recordApiFootballEndpointDegradations(topPlayerSignalsResult?.warnings, {
        mode: "top-player-signals",
        leagueId: mappedFixture.leagueId,
        season: mappedFixture.season,
        matchId
      });
      topPlayerSignals = topPlayerSignalsResult?.data ?? [];

      if (mappedCoverage?.predictions !== false) {
        externalPredictionComparison = await this.withHealth(
          providerKeys.apiFootball,
          {
            mode: "prediction-comparison",
            externalMatchId: mappedFixture.externalMatchId,
            matchId
          },
          async () => this.apiFootball.getPredictionComparison(mappedFixture.externalMatchId),
          true
        );
      }

      apiFootballH2hContext = await this.withHealth(
        providerKeys.apiFootball,
        {
          mode: "h2h-context",
          leagueId: mappedFixture.leagueId,
          matchId
        },
        async () =>
          this.apiFootball.getHeadToHeadContext(
            mappedFixture.homeTeamId,
            mappedFixture.awayTeamId,
            mappedFixture.leagueId,
            mappedFixture.date
          ),
        true
      );

      mappedProviderMetadata = await this.loadApiFootballVenueFallback(mappedFixture);

      await this.syncApiFootballTeamStatisticsProfiles({
        fixture: mappedFixture,
        coverage: mappedCoverage,
        topPlayerSignals,
        syncedAt
      });

      await this.syncFixtureTeamLineupHistory(mappedFixture, syncedAt, mappedCoverage);
    }

    await this.matches.upsertMatchSource({
      matchId,
      provider: providerKeys.apiFootball,
      externalMatchId: mappedFixture.externalMatchId,
      dataState: "fresh",
      isPrimary: false,
      lastSyncedAt: syncedAt,
      sourcePayload: buildPersistedSourcePayload(
        mappedFixture.sourcePayload,
        mappedCoverage,
        null,
        mappedFixture.sourceHealthWarnings,
        mappedProviderMetadata,
        externalPredictionComparison,
        apiFootballH2hContext
      )
    });

    await this.matches.mergeMatchReferee(matchId, mappedFixture.referee);

    await this.matches.mergeMatchWeatherDetails(
      matchId,
      buildFixtureWeatherDetails(mappedProviderMetadata)
    );
  }

  private async buildDerivedForms(
    fixture: NormalizedFixture,
    existingForms: SyncedFormInput[]
  ) {
    const bySide = new Map(existingForms.map((item) => [item.homeAwayFlag, item]));
    const home = bySide.get("home");
    if (!home || home.dataState !== "fresh" || home.last5Results.length < 3) {
      const snapshot = await this.deriveFormSnapshot(
        fixture.homeTeamId,
        fixture.homeTeam,
        "home",
        fixture.date
      );
      if (snapshot && (!home || snapshot.dataState === "fresh")) {
        bySide.set("home", snapshot);
      }
    }

    const away = bySide.get("away");
    if (!away || away.dataState !== "fresh" || away.last5Results.length < 3) {
      const snapshot = await this.deriveFormSnapshot(
        fixture.awayTeamId,
        fixture.awayTeam,
        "away",
        fixture.date
      );
      if (snapshot && (!away || snapshot.dataState === "fresh")) {
        bySide.set("away", snapshot);
      }
    }

    return (["home", "away"] as const).flatMap((side) => {
      const snapshot = bySide.get(side);
      return snapshot ? [snapshot] : [];
    });
  }

  private async attachFreeTeamSeasonMetrics(
    fixture: NormalizedFixture,
    forms: SyncedFormInput[]
  ) {
    const enrichedForms = [...forms];

    const metricBySide = new Map<
      "home" | "away",
      Awaited<ReturnType<MatchRepository["findLatestTeamSeasonMetric"]>>
    >();

    const [homeMetric, awayMetric] = await Promise.all([
      this.matches.findLatestTeamSeasonMetric({
        teamId: fixture.homeTeamId,
        teamName: fixture.homeTeam,
        season: fixture.season,
        competition: fixture.league,
        competitionCode: fixture.leagueId
      }),
      this.matches.findLatestTeamSeasonMetric({
        teamId: fixture.awayTeamId,
        teamName: fixture.awayTeam,
        season: fixture.season,
        competition: fixture.league,
        competitionCode: fixture.leagueId
      })
    ]);

    metricBySide.set("home", homeMetric);
    metricBySide.set("away", awayMetric);

    return enrichedForms.map((form) => {
      const metric = metricBySide.get(form.homeAwayFlag);
      if (!metric) {
        return form;
      }

      const shouldOverrideDerived =
        metric.source !== "api-football-team-statistics" &&
        (form.xgFor == null || form.xgAgainst == null || form.xgSource !== "provider");

      if (!shouldOverrideDerived) {
        return form;
      }

      return {
        ...form,
        xgFor: metric.xgFor,
        xgAgainst: metric.xgAgainst,
        xgDiff: roundTo(metric.xgFor - metric.xgAgainst, 4),
        xgSampleSize: metric.sampleSize ?? form.xgSampleSize ?? null,
        xgSource: "provider" as const,
        provider: form.provider ?? metric.source
      };
    });
  }

  private async buildStructuredTeamContext(
    fixture: NormalizedFixture,
    forms: SyncedFormInput[]
  ): Promise<PersistedTeamContextPayload> {
    const standings = await this.loadCompetitionStandings(fixture);
    return {
      home: this.buildTeamContextSnapshot(
        "home",
        fixture.homeTeamId,
        fixture.homeTeam,
        fixture.date,
        trustedLastMatchAtForSide(forms, "home", fixture.date),
        standings
      ),
      away: this.buildTeamContextSnapshot(
        "away",
        fixture.awayTeamId,
        fixture.awayTeam,
        fixture.date,
        trustedLastMatchAtForSide(forms, "away", fixture.date),
        standings
      )
    };
  }

  private async loadCompetitionStandings(fixture: NormalizedFixture) {
    if (fixture.provider === providerKeys.apiFootball && fixture.leagueId) {
      const standings = await this.withHealth(
        providerKeys.apiFootball,
        {
          mode: "standings",
          leagueId: fixture.leagueId,
          season: fixture.season,
          matchId: fixture.matchId
        },
        async () => this.apiFootball.getStandings(fixture.leagueId!, fixture.season),
        true
      );
      if (standings && standings.length > 0) {
        return standings;
      }
    }

    if (
      fixture.provider === providerKeys.footballData &&
      fixture.leagueId &&
      hasFootballDataKey()
    ) {
      return (
        (await this.withHealth(
          providerKeys.footballData,
          {
            mode: "standings",
            competitionCode: fixture.leagueId,
            season: fixture.season,
            matchId: fixture.matchId
          },
          async () => this.footballData.getCompetitionStandings(fixture.leagueId!, fixture.season),
          true
        )) ?? []
      );
    }

    return [] as NormalizedTeamStanding[];
  }

  private buildTeamContextSnapshot(
    teamSide: "home" | "away",
    teamId: string | null | undefined,
    teamName: string,
    kickoffAt: Date,
    lastMatchAt: Date | null | undefined,
    standings: NormalizedTeamStanding[]
  ): PersistedTeamContextSnapshot | null {
    const standing = findStanding(standings, teamId, teamName);
    const rawRestDays =
      lastMatchAt != null ? fullDaysBetween(lastMatchAt, kickoffAt) : null;
    const restDays =
      rawRestDays != null && rawRestDays <= MAX_TRUSTED_REST_DAYS ? rawRestDays : null;
    const competitionState =
      standing != null ? deriveCompetitionStateFromStandings(standing, standings) : null;
    const motivation =
      competitionState != null ? deriveMotivationFromCompetitionState(competitionState) : null;

    if (!standing && restDays == null && !lastMatchAt) {
      return null;
    }

    return {
      teamSide,
      teamId: teamId ?? null,
      teamName,
      lastMatchAt: restDays != null ? lastMatchAt?.toISOString() ?? null : null,
      restDays,
      tablePosition: standing?.position ?? null,
      points: standing?.points ?? null,
      goalDifference: standing?.goalDifference ?? null,
      matchesPlayed: standing?.matchesPlayed ?? null,
      competitionState,
      motivation
    };
  }

  private async syncFixtureTeamLineupHistory(
    fixture: NormalizedFixture,
    syncedAt: Date,
    coverage: ApiFootballProviderCoverage | null
  ) {
    const teams = [
      {
        teamId: fixture.homeTeamId,
        teamName: fixture.homeTeam
      },
      {
        teamId: fixture.awayTeamId,
        teamName: fixture.awayTeam
      }
    ];

    for (const team of teams) {
      if (!team.teamId) {
        continue;
      }

      await this.syncTeamLineupHistory({
        fixture,
        teamId: team.teamId,
        teamName: team.teamName,
        syncedAt,
        coverage
      });
    }
  }

  private async syncTeamLineupHistory(input: {
    fixture: NormalizedFixture;
    teamId: string;
    teamName: string;
    syncedAt: Date;
    coverage: ApiFootballProviderCoverage | null;
  }) {
    const { fixture, teamId, teamName, syncedAt, coverage } = input;
    const canUseApiFootball =
      fixture.provider === providerKeys.apiFootball &&
      (coverage?.lineups ?? true);

    if (canUseApiFootball) {
      const lineupResult =
        await this.withHealth(
          providerKeys.apiFootball,
          {
            mode: "lineup-history",
            teamId,
            teamName,
            season: fixture.season,
            matchId: fixture.matchId
          },
          async () => this.apiFootball.getRecentLineupHistoryWithHealth(teamId, teamName, fixture.season, 5),
          true
        );
      await this.recordApiFootballEndpointDegradations(lineupResult?.warnings, {
        mode: "lineup-history",
        teamId,
        teamName,
        season: fixture.season,
        matchId: fixture.matchId
      });
      const appearances = lineupResult?.data ?? [];

      if (appearances.length > 0) {
        await this.matches.replaceTeamLineupAppearances({
          teamId,
          teamName,
          source: "api-football",
          appearances: appearances.map((appearance) => ({
            ...appearance,
            syncedAt,
            metadata: {
              ...(appearance.metadata && typeof appearance.metadata === "object"
                ? appearance.metadata
                : {}),
              refreshedBy: "match-sync-service",
              matchId: fixture.matchId,
              provider: "api-football"
            }
          }))
        });
        await this.matches.upsertTeamLineupSyncState({
          source: "api-football",
          teamId,
          teamName,
          competitionCode: fixture.leagueId,
          season: fixture.season,
          lastAttemptAt: syncedAt,
          lastSuccessAt: syncedAt,
          lastRowCount: appearances.length,
          metadata: { refreshedBy: "match-sync-service", matchId: fixture.matchId }
        });
        return;
      }
    }

    if (fixture.provider !== providerKeys.footballData) {
      return;
    }

    const appearances =
      (await this.withHealth(
        providerKeys.footballData,
        {
          mode: "lineup-history",
          teamId,
          teamName,
          season: fixture.season,
          matchId: fixture.matchId
        },
        async () => this.footballData.getRecentLineupHistory(teamId, teamName, fixture.season, 5),
        true
      )) ?? [];

    await this.matches.upsertTeamLineupSyncState({
      source: "football-data",
      teamId,
      teamName,
      competitionCode: fixture.leagueId,
      season: fixture.season,
      lastAttemptAt: syncedAt,
      lastSuccessAt: appearances.length > 0 ? syncedAt : null,
      lastRowCount: appearances.length,
      metadata: { refreshedBy: "match-sync-service", matchId: fixture.matchId }
    });

    if (appearances.length > 0) {
      await this.matches.replaceTeamLineupAppearances({
        teamId,
        teamName,
        source: "football-data",
        appearances: appearances.map((appearance) => ({
          ...appearance,
          syncedAt,
          metadata: {
            ...(appearance.metadata && typeof appearance.metadata === "object"
              ? appearance.metadata
              : {}),
            refreshedBy: "match-sync-service",
            matchId: fixture.matchId,
            provider: "football-data"
          }
        }))
      });
    }
  }

  private async syncApiFootballTeamStatisticsProfiles(input: {
    fixture: NormalizedFixture;
    coverage: ApiFootballProviderCoverage | null;
    topPlayerSignals: NormalizedTopPlayerSignal[];
    syncedAt: Date;
  }) {
    const { fixture, coverage, topPlayerSignals, syncedAt } = input;
    if (!fixture.leagueId || !fixture.season || coverage?.statistics === false) {
      return;
    }

    const teams = [
      { teamId: fixture.homeTeamId, teamName: fixture.homeTeam },
      { teamId: fixture.awayTeamId, teamName: fixture.awayTeam }
    ];

    await Promise.all(
      teams.map(async (team) => {
        if (!team.teamId) {
          return;
        }

        const profile = await this.withHealth(
          providerKeys.apiFootball,
          {
            mode: "team-statistics-profile",
            teamId: team.teamId,
            teamName: team.teamName,
            leagueId: fixture.leagueId,
            season: fixture.season,
            matchId: fixture.matchId
          },
          async () =>
            this.apiFootball.getTeamStatisticsProfile({
              teamId: team.teamId!,
              teamName: team.teamName,
              leagueId: fixture.leagueId,
              leagueName: fixture.league,
              season: fixture.season
            }),
          true
        );

        if (!profile) {
          return;
        }

        const teamTopPlayers = topPlayerSignals
          .filter(
            (signal) =>
              signal.teamName &&
              signal.teamName.trim().toLowerCase() === team.teamName.trim().toLowerCase()
          )
          .slice(0, 12);

        await this.matches.upsertTeamSeasonMetric({
          teamId: profile.teamId ?? null,
          teamName: profile.teamName,
          season: profile.season ?? null,
          competition: profile.competition ?? null,
          competitionCode: profile.competitionCode ?? null,
          xgFor: profile.goalsForPerMatch,
          xgAgainst: profile.goalsAgainstPerMatch,
          sampleSize: profile.sampleSize ?? null,
          source: "api-football-team-statistics",
          syncedAt,
          metadata: {
            ...(profile.metadata && typeof profile.metadata === "object" ? profile.metadata : {}),
            teamProfile: profile.teamProfile,
            topPlayers: teamTopPlayers
          }
        });
      })
    );
  }

  private async deriveFormSnapshot(
    teamId: string | null | undefined,
    teamName: string,
    preferredSide: "home" | "away",
    kickoffAt: Date
  ): Promise<SyncedFormInput | null> {
    const recentMatches = await this.matches.findRecentMatchesForTeam({
      ...(teamId !== undefined ? { teamId } : {}),
      teamName,
      before: kickoffAt,
      limit: 10
    });

    const preferredSamples: Array<{ result: string; goalsFor: number; goalsAgainst: number; xgFor: number; xgAgainst: number }> = [];
    const fallbackSamples: Array<{ result: string; goalsFor: number; goalsAgainst: number; xgFor: number; xgAgainst: number }> = [];

    for (const match of recentMatches) {
      const stats = match.stats;
      if (!stats || stats.homeGoals === null || stats.awayGoals === null) {
        continue;
      }

      const matchesHome =
        (teamId && match.homeTeamId === teamId) || teamNamesEquivalent(match.homeTeam, teamName);
      const actualSide = matchesHome ? "home" : "away";
      const goalsFor = matchesHome ? stats.homeGoals : stats.awayGoals;
      const goalsAgainst = matchesHome ? stats.awayGoals : stats.homeGoals;
      const shotsFor = matchesHome ? stats.homeShots : stats.awayShots;
      const shotsAgainst = matchesHome ? stats.awayShots : stats.homeShots;
      const shotsOnTargetFor = matchesHome ? stats.homeShotsOnTarget : stats.awayShotsOnTarget;
      const shotsOnTargetAgainst = matchesHome ? stats.awayShotsOnTarget : stats.homeShotsOnTarget;
      const result =
        goalsFor > goalsAgainst ? "W" : goalsFor < goalsAgainst ? "L" : "D";
      const targetBucket = actualSide === preferredSide ? preferredSamples : fallbackSamples;
      targetBucket.push({
        result,
        goalsFor,
        goalsAgainst,
        xgFor: estimateXgFromBoxScore(shotsFor, shotsOnTargetFor, goalsFor),
        xgAgainst: estimateXgFromBoxScore(shotsAgainst, shotsOnTargetAgainst, goalsAgainst),
      });
    }

    const sample = preferredSamples.slice(0, 5);
    if (sample.length < 5) {
      sample.push(...fallbackSamples.slice(0, 5 - sample.length));
    }

    if (sample.length === 0) {
      return null;
    }

    const avgGoalsScored = roundTo(
      sample.reduce((sum, item) => sum + item.goalsFor, 0) / sample.length,
      2
    );
    const avgGoalsConceded = roundTo(
      sample.reduce((sum, item) => sum + item.goalsAgainst, 0) / sample.length,
      2
    );
    const points = sample.reduce(
      (sum, item) => sum + (item.result === "W" ? 3 : item.result === "D" ? 1 : 0),
      0
    );
    const xgFor = roundTo(
      sample.reduce((sum, item) => sum + item.xgFor, 0) / sample.length,
      2
    );
    const xgAgainst = roundTo(
      sample.reduce((sum, item) => sum + item.xgAgainst, 0) / sample.length,
      2
    );
    const goalDiffRating = clampToUnit(
      0.5 + (avgGoalsScored - avgGoalsConceded) / 4
    );
    const strengthRating = roundTo(
      0.65 * (points / (sample.length * 3)) + 0.35 * goalDiffRating,
      3
    );

    return {
      teamId: teamId ?? teamName,
      teamName,
      last5Results: sample.map((item) => item.result),
      avgGoalsScored,
      avgGoalsConceded,
      xgFor,
      xgAgainst,
      xgDiff: roundTo(xgFor - xgAgainst, 2),
      xgSampleSize: sample.length,
      xgSource: "proxy-shots",
      homeAwayFlag: preferredSide,
      strengthRating,
      provider: DERIVED_FORM_PROVIDER,
      dataState: sample.length >= 3 ? "fresh" : "partial",
      lastMatchAt: recentMatches[0]?.date ?? null
    };
  }

  private async withHealth<T>(
    sourceKey: string,
    metadata: Record<string, unknown>,
    operation: () => Promise<T>,
    degradeOnFailure = false
  ) {
    const startedAt = Date.now();
    try {
      const result = await operation();
      await this.admin.recordSourceHealth({
        sourceKey,
        status: "healthy",
        responseTimeMs: Date.now() - startedAt,
        metadata
      });
      return result;
    } catch (error) {
      await this.admin.recordSourceHealth({
        sourceKey,
        status: degradeOnFailure ? "degraded" : "down",
        responseTimeMs: Date.now() - startedAt,
        errorMessage: error instanceof Error ? error.message : "Unknown provider error.",
        metadata
      });

      if (degradeOnFailure && !shouldRethrowDegradedProviderError(error)) {
        return null as T;
      }

      throw error;
    }
  }

  private async recordApiFootballEndpointDegradations(
    warnings: NormalizedFixture["sourceHealthWarnings"] | undefined | null,
    metadata: Record<string, unknown>
  ) {
    if (!warnings?.length) {
      return;
    }

    await Promise.allSettled(
      warnings.map((warning) =>
        this.admin.recordSourceHealth({
          sourceKey: warning.provider ?? providerKeys.apiFootball,
          status: "degraded",
          errorMessage: warning.message,
          metadata: {
            ...metadata,
            endpoint: warning.endpoint,
            degradedAt: warning.degradedAt
          }
        })
      )
    );
  }

  private async recordFootballDataDiagnostics(
    diagnostics: FootballDataProviderDiagnostic[],
    metadata: Record<string, unknown>
  ) {
    const degraded = diagnostics.filter((diagnostic) => diagnostic.status === "degraded" || diagnostic.warnings.length > 0);
    if (degraded.length === 0) {
      return;
    }

    await Promise.allSettled(
      degraded.map((diagnostic) =>
        this.admin.recordSourceHealth({
          sourceKey: providerKeys.footballData,
          status: "degraded",
          errorMessage: diagnostic.message ?? diagnostic.warnings.join(" "),
          metadata: {
            ...metadata,
            endpoint: diagnostic.endpoint,
            competitionCode: diagnostic.competitionCode,
            statusCode: diagnostic.statusCode,
            normalizedFixtureCount: diagnostic.normalizedFixtureCount,
            lastUpdated: diagnostic.lastUpdated,
            warnings: diagnostic.warnings
          }
        })
      )
    );
  }
}

function parseMatchId(matchId: string) {
  if (matchId.startsWith(`${providerKeys.apiFootball}:`)) {
    return {
      provider: providerKeys.apiFootball,
      externalMatchId: matchId.slice(`${providerKeys.apiFootball}:`.length)
    };
  }

  if (matchId.startsWith(`${providerKeys.footballData}:`)) {
    return {
      provider: providerKeys.footballData,
      externalMatchId: matchId.slice(`${providerKeys.footballData}:`.length)
    };
  }

  return null;
}

function ensureLiveSyncConfigured(provider?: string | null) {
  if (provider === providerKeys.footballData && !hasFootballDataKey()) {
    throw new HttpError(
      503,
      "Live match sync is unavailable because FOOTBALL_DATA_API_KEY is not configured. Use the seeded demo-local matches or add a free football-data.org token.",
      "LIVE_SYNC_NOT_CONFIGURED"
    );
  }

  if (provider === providerKeys.apiFootball && !hasApiFootballKey()) {
    throw new HttpError(
      503,
      "Live match sync is unavailable because API_FOOTBALL_KEY is not configured. Use the seeded demo-local matches or add provider keys.",
      "LIVE_SYNC_NOT_CONFIGURED"
    );
  }

  if (!hasFootballDataKey() && !hasApiFootballKey()) {
    throw new HttpError(
      503,
      "Live match sync is unavailable because FOOTBALL_DATA_API_KEY or API_FOOTBALL_KEY is not configured. Use the seeded demo-local matches or add provider keys.",
      "LIVE_SYNC_NOT_CONFIGURED"
    );
  }
}

function hasApiFootballKey() {
  return Boolean(env.API_FOOTBALL_KEY?.trim());
}

function hasFootballDataKey() {
  return Boolean(env.FOOTBALL_DATA_API_KEY?.trim());
}

function formSampleSize(results: unknown) {
  return Array.isArray(results) ? results.length : 0;
}

function needsRefresh(match: Awaited<ReturnType<MatchRepository["findById"]>>) {
  if (!match) {
    return true;
  }

  const source = getPrimarySource(match);
  if (!source) {
    return true;
  }

  if (isStaticLocalProvider(source.provider)) {
    return false;
  }

  if (!isFresh(source.lastSyncedAt, env.MATCH_SOURCE_STALE_MINUTES)) {
    return true;
  }

  const freshSides = new Set(
    match.forms
      .filter(
        (form) =>
          form.dataState === "fresh" &&
          formSampleSize(form.last5Results) >= 3 &&
          (isStaticLocalProvider(form.provider) ||
            form.provider === DERIVED_FORM_PROVIDER ||
            isFresh(form.syncedAt, env.FORM_SOURCE_STALE_MINUTES))
      )
      .map((form) => form.homeAwayFlag)
  );
  return !freshSides.has("home") || !freshSides.has("away");
}

function withEffectiveStates(match: Awaited<ReturnType<MatchRepository["findById"]>>) {
  if (!match) {
    throw new HttpError(404, "Match not found.");
  }

  const context = toMatchContext(match);
  const source = getPrimarySource(match);
  const staticLocalProvider = isStaticLocalProvider(source?.provider);
  const baseState = !source
    ? "partial"
    : staticLocalProvider
      ? source.dataState
      : !isFresh(source.lastSyncedAt, env.MATCH_SOURCE_STALE_MINUTES)
      ? "stale"
      : source.dataState;

  const formState = resolveMatchFormCoverage(match);

  return {
    ...context,
    coverage: {
      baseData: baseState,
      form: formState
    },
    source: {
      ...context.source,
      dataState: baseState
    }
  } satisfies MatchContext;
}

function isReusableMatchContext(match: MatchContext) {
  if (isStaticLocalProvider(match.source.provider)) {
    return true;
  }

  return match.source.dataState === "fresh" && match.coverage.form === "fresh" && match.form.length >= 2;
}

function isDemoMatch(match: NonNullable<Awaited<ReturnType<MatchRepository["findById"]>>>) {
  return isStaticLocalProvider(getPrimarySource(match)?.provider);
}

function isDemoProvider(provider: string | null | undefined) {
  return provider === providerKeys.demoLocal;
}

export function shouldPreferProviderSearchResults(
  query: MatchSearchQuery,
  options: { hasFootballDataKey?: boolean; hasApiFootballKey?: boolean } = {}
) {
  const leagueRequested = Boolean(query.league?.trim());
  const footballDataConfigured = options.hasFootballDataKey ?? hasFootballDataKey();
  const apiFootballConfigured = options.hasApiFootballKey ?? hasApiFootballKey();
  return leagueRequested && (footballDataConfigured || apiFootballConfigured);
}

function canSyncProviderSearch(query: MatchSearchQuery) {
  return Boolean(query.league?.trim());
}

function shouldShowNoLeagueProviderNotice(query: MatchSearchQuery, items: unknown[]) {
  return !query.league?.trim() && items.length === 0 && (Boolean(query.q?.trim()) || Boolean(query.date));
}

function normalizeSearchPagination(query: MatchSearchQuery) {
  const limit = Math.max(1, Math.min(50, Math.trunc(Number(query.limit ?? 25)) || 25));
  const offset = Math.max(0, Math.trunc(Number(query.offset ?? 0)) || 0);
  return { limit, offset };
}

function buildExplicitLeagueRequiredNotice(query: MatchSearchQuery): MatchSearchNotice {
  const searchedFor = query.q?.trim() ? ` for "${query.q.trim()}"` : "";
  return {
    title: "Choose a league to search live provider fixtures.",
    body: `No local fixtures matched${searchedFor}. To protect free provider budget, the app only syncs football-data.org or API-Football when an explicit supported league is selected.`,
    details: [
      "Supported examples: Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Turkish League, Primeira Liga, Eredivisie, UEFA Champions League, UEFA Europa League, FIFA World Cup."
    ]
  };
}

export function shouldPrioritizeApiFootballForLeague(
  query: MatchSearchQuery,
  options: { hasApiFootballKey?: boolean } = {}
) {
  const apiFootballConfigured = options.hasApiFootballKey ?? hasApiFootballKey();
  return apiFootballConfigured && isApiFootballPriorityLeague(query.league);
}

export function canUseApiFootballSearch(
  query: MatchSearchQuery,
  options: { hasApiFootballKey?: boolean } = {}
) {
  const apiFootballConfigured = options.hasApiFootballKey ?? hasApiFootballKey();
  if (!apiFootballConfigured) {
    return false;
  }

  if (query.date) {
    return true;
  }

  const requestedLeague = query.league?.trim();
  if (!requestedLeague) {
    return false;
  }

  if (/^\d+$/.test(requestedLeague)) {
    return true;
  }

  return isApiFootballFallbackLeague(requestedLeague);
}

export function shouldBypassProviderSearchCache(
  query: MatchSearchQuery,
  cachedItems: MatchContext[],
  options: { hasFootballDataKey?: boolean; hasApiFootballKey?: boolean } = {}
) {
  if (!shouldPreferProviderSearchResults(query, options)) {
    return false;
  }

  if (shouldPrioritizeApiFootballForLeague(query, options)) {
    return !cachedItems.some((item) => item.source.provider === providerKeys.apiFootball);
  }

  if (shouldPrioritizeFootballDataForLeague(query, options)) {
    return !cachedItems.some((item) => item.source.provider === providerKeys.footballData);
  }

  return !cachedItems.some((item) => !isDemoProvider(item.source.provider));
}

export function parseCachedMatchSearchItems(cached: string) {
  const parsed = parseCachedMatchSearchResponse(cached);
  return parsed?.items ?? null;
}

export function parseCachedMatchSearchResponse(cached: string) {
  try {
    const payload = JSON.parse(cached);
    const responseParsed = MatchSearchResponseSchema.safeParse(payload);
    if (responseParsed.success) {
      return responseParsed.data;
    }

    const itemsParsed = MatchContextSchema.array().safeParse(payload);
    if (itemsParsed.success) {
      return {
        items: itemsParsed.data
      } satisfies MatchSearchResponse;
    }

    return null;
  } catch {
    return null;
  }
}

export function filterExpiredUpcomingSearchItems(query: MatchSearchQuery, items: MatchContext[], now = Date.now()) {
  if (query.date) {
    return items;
  }

  return items.filter((item) => isDemoProvider(item.source.provider) || !hasKickoffElapsed(item.kickoffAt, now));
}

function dedupeMatchContextsByFixtureIdentity(items: MatchContext[]) {
  const byIdentity = new Map<string, MatchContext>();

  for (const item of items) {
    const identity = [
      matchDateKey(item.kickoffAt),
      normalizeCompetitionIdentity(item.league) ?? normalizeCompetitionIdentity(item.leagueId) ?? "",
      normalizeFixtureIdentityText(item.homeTeam.name),
      normalizeFixtureIdentityText(item.awayTeam.name)
    ].join("|");
    const existing = byIdentity.get(identity);
    if (!existing || preferMatchContext(item, existing)) {
      byIdentity.set(identity, item);
    }
  }

  return [...byIdentity.values()].sort((left, right) => Date.parse(left.kickoffAt) - Date.parse(right.kickoffAt));
}

function preferMatchContext(candidate: MatchContext, existing: MatchContext) {
  if (candidate.source.provider === providerKeys.footballData && existing.source.provider !== providerKeys.footballData) {
    return true;
  }
  if (existing.source.provider === providerKeys.footballData && candidate.source.provider !== providerKeys.footballData) {
    return false;
  }

  const candidateSyncedAt = Date.parse(candidate.source.lastSyncedAt ?? "");
  const existingSyncedAt = Date.parse(existing.source.lastSyncedAt ?? "");
  return (Number.isNaN(candidateSyncedAt) ? 0 : candidateSyncedAt) > (Number.isNaN(existingSyncedAt) ? 0 : existingSyncedAt);
}

function isStaticLocalProvider(provider: string | null | undefined) {
  return (
    provider === providerKeys.demoLocal ||
    provider === providerKeys.footballDataCoUk ||
    provider === providerKeys.oddsportalOddsharvester
  );
}

function hasKickoffElapsed(kickoffAt: string, now: number) {
  const kickoffTime = Date.parse(kickoffAt);
  if (Number.isNaN(kickoffTime)) {
    return false;
  }

  return kickoffTime < now;
}

function isLocallyFresh(
  lastSyncedAt: Date | string | null | undefined,
  staleMinutes: number,
  provider: string | null | undefined
) {
  return isStaticLocalProvider(provider) || isFresh(lastSyncedAt, staleMinutes);
}

function resolveMatchFormCoverage(
  match: NonNullable<Awaited<ReturnType<MatchRepository["findById"]>>>
): DataState {
  if (match.forms.length < 2) {
    return "partial";
  }

  const allDerived = match.forms.every((form) => form.provider === DERIVED_FORM_PROVIDER);
  if (allDerived) {
    return match.forms.some((form) => form.dataState === "partial") ? "partial" : "fresh";
  }

  const hasFreshForms = match.forms.every(
    (form) =>
      form.dataState === "fresh" &&
      formSampleSize(form.last5Results) >= 3 &&
      (isStaticLocalProvider(form.provider) || isFresh(form.syncedAt, env.FORM_SOURCE_STALE_MINUTES))
  );

  if (hasFreshForms) {
    return "fresh";
  }

  return match.forms.some((form) => form.dataState === "partial") ? "partial" : "stale";
}

function buildPersistedSourcePayload(
  rawPayload: NormalizedFixture["sourcePayload"],
  coverage: ApiFootballProviderCoverage | null,
  teamContext?: PersistedTeamContextPayload | null,
  healthWarnings?: NormalizedFixture["sourceHealthWarnings"],
  providerMetadata?: NormalizedFixture["providerMetadata"] | null,
  externalPrediction?: NormalizedExternalPrediction | null,
  apiFootballH2hContext?: H2HContext | null,
  identityAudit?: MatchIdentityAudit | null
): NormalizedFixture["sourcePayload"] {
  if (
    !coverage &&
    !teamContext &&
    !healthWarnings?.length &&
    !providerMetadata &&
    !externalPrediction &&
    !apiFootballH2hContext &&
    !identityAudit
  ) {
    return rawPayload;
  }

  return {
    raw: rawPayload,
    ...(coverage ? { coverage } : {}),
    ...(teamContext ? { teamContext } : {}),
    ...(healthWarnings?.length ? { sourceHealthWarnings: healthWarnings } : {}),
    ...(providerMetadata ? { providerMetadata } : {}),
    ...(externalPrediction ? { externalPrediction } : {}),
    ...(apiFootballH2hContext ? { apiFootballH2hContext } : {}),
    ...(identityAudit ? { identityAudit } : {})
  };
}

function needsVenueFallback(providerMetadata?: NormalizedFixture["providerMetadata"] | null) {
  if (!providerMetadata) {
    return true;
  }
  return (
    normalizeVenueCapacity(providerMetadata.venueCapacity) === null ||
    normalizeVenueSurface(providerMetadata.venueSurface) === null
  );
}

function buildFixtureWeatherDetails(
  providerMetadata?: NormalizedFixture["providerMetadata"] | null
): NormalizedFixture["sourcePayload"] | undefined {
  if (!providerMetadata) {
    return undefined;
  }

  const venueCapacity = normalizeVenueCapacity(providerMetadata.venueCapacity);
  const venueSurface = normalizeVenueSurface(providerMetadata.venueSurface);
  const details: Record<string, string | number> = {};

  if (venueCapacity !== null) {
    details.venueCapacity = venueCapacity;
  }
  if (venueSurface !== null) {
    details.venueSurface = venueSurface;
  }

  return Object.keys(details).length > 0 ? details : undefined;
}

function normalizeVenueCapacity(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.round(value);
  }
  if (typeof value === "string") {
    const normalized = Number(value.replace(/[^\d.]/g, ""));
    if (Number.isFinite(normalized) && normalized >= 0) {
      return Math.round(normalized);
    }
  }
  return null;
}

function normalizeVenueSurface(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function findStanding(
  standings: NormalizedTeamStanding[],
  teamId: string | null | undefined,
  teamName: string
) {
  return (
    standings.find((row) => teamId && row.teamId && row.teamId === teamId) ??
    standings.find(
      (row) => normalizeName(row.teamName) === normalizeName(teamName)
    ) ??
    null
  );
}

export function deriveCompetitionStateFromStandings(
  standing: NormalizedTeamStanding,
  standings: NormalizedTeamStanding[]
): PersistedCompetitionStateSnapshot {
  const ordered = [...standings].sort((left, right) => left.position - right.position);
  const totalTeams = ordered.length;
  const top = ordered[0] ?? standing;
  const fourth = ordered[Math.min(3, totalTeams - 1)] ?? standing;
  const sixth = ordered[Math.min(5, totalTeams - 1)] ?? standing;
  const safety = ordered[Math.max(totalTeams - 4, 0)] ?? standing;
  const maxMatches = totalTeams > 1 ? (totalTeams - 1) * 2 : null;
  const gamesRemaining =
    maxMatches != null ? Math.max(0, maxMatches - standing.matchesPlayed) : null;
  const remainingPoints = Math.max((gamesRemaining ?? 0) * 3, 3);

  const gapToTop = Math.max(0, top.points - standing.points);
  const gapToChampionsLeague = Math.max(0, fourth.points - standing.points);
  const gapToEurope = Math.max(0, sixth.points - standing.points);
  const pointsToSafety = standing.position >= totalTeams - 3
    ? Math.max(0, safety.points - standing.points)
    : 0;
  const gapAboveSafety = Math.max(0, standing.points - safety.points);

  const titlePressure =
    standing.position <= 3 || gapToTop <= 6
      ? pressureIndex(gapToTop, remainingPoints)
      : 0;
  const europePressure =
    standing.position <= 6 || gapToEurope <= 6 || gapToChampionsLeague <= 5
      ? Math.max(
          pressureIndex(gapToChampionsLeague, remainingPoints),
          pressureIndex(gapToEurope, remainingPoints)
        ) * 0.88
      : 0;
  const isSafetyThreat = standing.position >= totalTeams - 4;
  const safetyPressure =
    isSafetyThreat
      ? pressureIndex(pointsToSafety, remainingPoints) * 0.95
      : 0;

  const isComfortablyMidTable =
    totalTeams >= 10 &&
    standing.position > 6 &&
    standing.position < totalTeams - 4 &&
    gapToEurope >= 8 &&
    gapAboveSafety >= 8 &&
    standing.matchesPlayed >= 20;

  const topPressure = Math.max(titlePressure, europePressure, safetyPressure);
  const pressureType = resolvePressureType({
    titlePressure,
    europePressure,
    safetyPressure,
    isComfortablyMidTable
  });
  const lateSeasonScale =
    maxMatches != null ? clampToUnit(0.35 + 0.65 * (standing.matchesPlayed / maxMatches)) : 0.75;
  const mustWinIndex = clampToUnit(topPressure * lateSeasonScale);
  const rotationIncentive = clampToUnit(
    isComfortablyMidTable
      ? 0.52 + 0.12 * lateSeasonScale
      : pressureType === "unknown"
        ? 0
        : Math.max(0, 0.18 - mustWinIndex * 0.2)
  );

  return {
    tablePosition: standing.position,
    points: standing.points,
    matchesPlayed: standing.matchesPlayed,
    gamesRemaining,
    pointsToTitle: gapToTop,
    pointsToEurope: gapToEurope,
    pointsToSafety,
    pressureType,
    mustWinIndex: roundTo(mustWinIndex, 4),
    deadRubber: isComfortablyMidTable,
    rotationIncentive: roundTo(rotationIncentive, 4)
  };
}

export function deriveMotivationFromCompetitionState(
  competitionState: PersistedCompetitionStateSnapshot
) {
  const pressureScore = competitionState.mustWinIndex * 1.45;
  const rotationPenalty = competitionState.rotationIncentive * 0.75;
  return roundTo(Math.max(-2, Math.min(2, pressureScore - rotationPenalty)), 2);
}

function pressureIndex(pointsToTarget: number, remainingPoints: number) {
  return clampToUnit(1 - pointsToTarget / Math.max(remainingPoints, 3));
}

function resolvePressureType(input: {
  titlePressure: number;
  europePressure: number;
  safetyPressure: number;
  isComfortablyMidTable: boolean;
}): CompetitionPressureType {
  if (input.isComfortablyMidTable) {
    return "dead_rubber";
  }

  const ranked = [
    { type: "title" as const, value: input.titlePressure },
    { type: "europe" as const, value: input.europePressure },
    { type: "safety" as const, value: input.safetyPressure }
  ].sort((left, right) => right.value - left.value);

  const best = ranked[0];
  if (!best || best.value < 0.2) {
    return "mid_table";
  }
  return best.type;
}

function fullDaysBetween(start: Date, end: Date) {
  return Math.max(0, Math.floor((end.getTime() - start.getTime()) / 86_400_000));
}

function trustedLastMatchAtForSide(
  forms: SyncedFormInput[],
  side: "home" | "away",
  kickoffAt: Date
) {
  const form = forms.find((item) => item.homeAwayFlag === side);
  if (!form?.lastMatchAt || form.provider === DERIVED_FORM_PROVIDER) {
    return null;
  }

  const restDays = fullDaysBetween(form.lastMatchAt, kickoffAt);
  return restDays <= MAX_TRUSTED_REST_DAYS ? form.lastMatchAt : null;
}

function normalizeName(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ");
}

export function normalizeFixtureIdentityText(value: string | null | undefined) {
  const suffixTokens = new Set([
    "fc",
    "cf",
    "sk",
    "sc",
    "ac",
    "as",
    "jk",
    "fk",
    "afc",
    "club",
    "calcio"
  ]);
  const tokenAliases: Record<string, string> = {
    turkiye: "turkey"
  };
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((token) => token && !suffixTokens.has(token))
    .map((token) => tokenAliases[token] ?? token)
    .join(" ")
    .trim();
}

export function matchDateKey(value: Date | string) {
  const date = typeof value === "string" ? new Date(value) : value;
  return date.toISOString().slice(0, 10);
}

function buildFixtureIdentityAudit(fixture: NormalizedFixture): Omit<
  MatchIdentityAudit,
  "matchedMethod" | "confidence" | "matchedMatchId" | "skippedConflictReason"
> {
  return {
    normalizedHomeTeam: normalizeFixtureIdentityText(fixture.homeTeam),
    normalizedAwayTeam: normalizeFixtureIdentityText(fixture.awayTeam),
    matchDateKey: matchDateKey(fixture.date),
    competitionKey: normalizeCompetitionIdentity(fixture.leagueId ?? fixture.league)
  };
}

function isStrongSameFixtureIdentity(
  fixture: NormalizedFixture,
  candidate: {
    date: Date;
    league?: string | null;
    leagueId?: string | null;
    homeTeam: string;
    awayTeam: string;
  }
) {
  if (matchDateKey(candidate.date) !== matchDateKey(fixture.date)) {
    return false;
  }

  if (!isSameCompetitionIdentity(fixture, candidate)) {
    return false;
  }

  return (
    normalizeFixtureIdentityText(candidate.homeTeam) === normalizeFixtureIdentityText(fixture.homeTeam) &&
    normalizeFixtureIdentityText(candidate.awayTeam) === normalizeFixtureIdentityText(fixture.awayTeam)
  );
}

function normalizeCompetitionIdentity(value: string | null | undefined) {
  const normalized = normalizeFixtureIdentityText(value);
  return normalized || null;
}

function isSameCompetitionIdentity(
  fixture: Pick<NormalizedFixture, "league" | "leagueId">,
  candidate: { league?: string | null; leagueId?: string | null }
) {
  const fixtureKeys = [fixture.leagueId, fixture.league].map(normalizeCompetitionIdentity).filter(Boolean);
  const candidateKeys = [candidate.leagueId, candidate.league].map(normalizeCompetitionIdentity).filter(Boolean);
  if (fixtureKeys.length === 0 || candidateKeys.length === 0) {
    return true;
  }
  return fixtureKeys.some((key) => candidateKeys.includes(key));
}

function roundTo(value: number, digits: number) {
  return Number(value.toFixed(digits));
}

function estimateXgFromBoxScore(
  shots: number | null | undefined,
  shotsOnTarget: number | null | undefined,
  goals: number | null | undefined
) {
  const shotCount = shots ?? 0;
  const onTargetCount = shotsOnTarget ?? 0;
  const goalCount = goals ?? 0;
  return Math.max(0.15, shotCount * 0.09 + onTargetCount * 0.18 + goalCount * 0.3);
}

function dedupeFixturesByMatchId(fixtures: NormalizedFixture[]) {
  const seen = new Set<string>();
  const deduped: NormalizedFixture[] = [];

  for (const fixture of fixtures) {
    if (seen.has(fixture.matchId)) {
      continue;
    }
    seen.add(fixture.matchId);
    deduped.push(fixture);
  }

  return deduped;
}

function clampToUnit(value: number) {
  return Math.max(0, Math.min(1, value));
}

function fallbackMatchAfterRefreshFailure(
  existing: Awaited<ReturnType<MatchRepository["findById"]>>,
  _error: unknown
) {
  if (!existing) {
    return null;
  }

  const source = getPrimarySource(existing);
  if (!source?.externalMatchId || isStaticLocalProvider(source.provider)) {
    return null;
  }

  return existing;
}

function shouldRethrowDegradedProviderError(error: unknown) {
  return error instanceof FootballDataRequestError && (error.statusCode === 401 || error.statusCode === 403);
}

function resolveSearchProviderOrder(query: MatchSearchQuery) {
  const order = shouldPrioritizeApiFootballForLeague(query)
    ? [providerKeys.apiFootball]
    : canUseApiFootballSearch(query)
      ? [providerKeys.footballData, providerKeys.apiFootball]
      : [providerKeys.footballData];

  return order.filter((provider) =>
    provider === providerKeys.apiFootball ? hasApiFootballKey() : hasFootballDataKey()
  );
}

function isApiFootballPriorityLeague(league: string | null | undefined) {
  const normalizedLeague = normalizeLeagueSearchText(league);
  if (!normalizedLeague) {
    return false;
  }

  return API_FOOTBALL_PRIORITY_LEAGUE_TERMS.some((term) => normalizedLeague.includes(term));
}

function isApiFootballFallbackLeague(league: string | null | undefined) {
  const normalizedLeague = normalizeLeagueSearchText(league);
  if (!normalizedLeague) {
    return false;
  }

  return API_FOOTBALL_FALLBACK_LEAGUE_TERMS.some((term) => normalizedLeague.includes(term));
}

export function shouldPrioritizeFootballDataForLeague(
  query: MatchSearchQuery,
  options: { hasFootballDataKey?: boolean; hasApiFootballKey?: boolean } = {}
) {
  const footballDataConfigured = options.hasFootballDataKey ?? hasFootballDataKey();
  if (!footballDataConfigured || !query.league?.trim()) {
    return false;
  }

  return !shouldPrioritizeApiFootballForLeague(query, options);
}

function normalizeLeagueSearchText(value: string | null | undefined) {
  return value?.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ") ?? "";
}

function createFootballDataAccessError(league: string | undefined, statusCode: number) {
  const requestedLeague = league?.trim() || "the selected league";
  const detail =
    statusCode === 401
      ? "The current football-data.org token was rejected."
      : "The current football-data.org token does not have access to this competition.";

  return new HttpError(
    403,
    `Live match sync is unavailable for ${requestedLeague}. ${detail}`,
    "LIVE_SYNC_ACCESS_DENIED"
  );
}

function buildFootballDataEmptySearchNotice(
  query: MatchSearchQuery,
  diagnostics: FootballDataProviderDiagnostic[]
): MatchSearchNotice | null {
  if (diagnostics.length === 0) {
    return null;
  }

  const leagueLabel = query.league?.trim() || "this league";
  const details = diagnostics.flatMap((diagnostic) =>
    diagnostic.warnings.length > 0
      ? diagnostic.warnings
      : diagnostic.message
        ? [diagnostic.message]
        : []
  );

  if (details.length === 0) {
    return null;
  }

  return {
    title: `${leagueLabel} has limited football-data.org coverage right now.`,
    body: `football-data.org did not return usable fixtures for ${leagueLabel}; the app kept the search conservative and exposed the provider state instead of silently spending more requests.`,
    details
  };
}

export function buildApiFootballEmptySearchNotice(
  query: MatchSearchQuery,
  diagnostics: ApiFootballSearchDiagnostics | null
): MatchSearchNotice | null {
  if (!diagnostics) {
    return null;
  }

  const leagueLabel = diagnostics.leagueLabel || query.league?.trim() || "this league";
  const currentDate = new Date().toISOString().slice(0, 10);

  if (query.date && diagnostics.blockedDateMessage && diagnostics.blockedDate === query.date) {
    const allowedWindow =
      diagnostics.blockedWindowStart && diagnostics.blockedWindowEnd
        ? `${diagnostics.blockedWindowStart} to ${diagnostics.blockedWindowEnd}`
        : "the provider's currently allowed date window";

    return {
      title: `${leagueLabel} is outside the API-Football free-plan date window.`,
      body: `${query.date} was rejected directly by API-Football. The provider says this key can only read fixture dates from ${allowedWindow}, so the board cannot load ${leagueLabel} fixtures for ${query.date}.`,
      details: diagnostics.exactMessages
    };
  }

  const allowedWindow =
    diagnostics.blockedWindowStart && diagnostics.blockedWindowEnd
      ? `${diagnostics.blockedWindowStart} to ${diagnostics.blockedWindowEnd}`
      : "the provider's currently exposed free-plan date window";

  return {
    title: `${leagueLabel} is constrained by the API-Football free plan right now.`,
    body: `For ${leagueLabel}, the app cannot use API-Football's blocked Next or season lookups, so it falls back to date-based fixture access. On ${currentDate}, the provider only exposed dates from ${allowedWindow}, and no ${leagueLabel} fixtures were returned inside that exact window.`,
    details: diagnostics.exactMessages
  };
}

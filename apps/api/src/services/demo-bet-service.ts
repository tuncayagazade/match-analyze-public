import {
  AnalysisResultSchema,
  BetRecommendationSchema,
  DemoBetAccountResponseSchema,
  DemoBetSchema,
  DemoBetSettleResponseSchema,
  DemoBetStakingResponseSchema,
  PlaceDemoBetResponseSchema,
  type AnalysisResult,
  type BetRecommendation,
  type DemoBet,
  type DemoBetAccount,
  type DemoBetAccountResponse,
  type DemoBetSettleResponse,
  type DemoBetStakingResponse,
  type PlaceDemoBetInput,
  type PlaceDemoBetResponse
} from "@match-analyze/contracts";
import { ClosingLineValueRepository, persistedMatchInclude, prisma } from "@match-analyze/db";
import { providerKeys } from "@match-analyze/config";
import { HttpError } from "../lib/http-error.js";
import { ApiFootballClient } from "./providers/api-football-client.js";
import { FootballDataClient } from "./providers/football-data-client.js";
import type { NormalizedFixture } from "./providers/provider-types.js";
import { PER_MATCH_EXPOSURE_CAP, suggestedStakes } from "./staking.js";

const STARTING_BALANCE = 100;
const DEFAULT_STAKE_RATIO = 0.02;
const RECENT_BET_LIMIT = 12;
const SETTLEMENT_GRACE_MS = 2 * 60 * 60 * 1000;
const FINISHED_STATUSES = new Set(["FT", "AET", "PEN"]);

type DemoBetRecord = NonNullable<Awaited<ReturnType<typeof prisma.demoBet.findFirst>>>;
type DemoBetAccountRecord = NonNullable<Awaited<ReturnType<typeof prisma.demoBetAccount.findFirst>>>;
type PendingBetRecord = DemoBetRecord & {
  match: any;
};

type SettlementSnapshot = {
  provider: string;
  collectedAt: string;
  status: string | null;
  finished: boolean;
  homeGoals: number | null;
  awayGoals: number | null;
  homeCorners: number | null;
  awayCorners: number | null;
  homeCards: number | null;
  awayCards: number | null;
  homeYellowCards: number | null;
  awayYellowCards: number | null;
  homeRedCards: number | null;
  awayRedCards: number | null;
};

type SettlementOutcome = {
  status: "won" | "lost" | "void";
  payout: number;
  profitLoss: number;
  reason: string;
  resultSnapshot: Record<string, unknown>;
};

export class DemoBetService {
  constructor(
    private readonly apiFootball = new ApiFootballClient(),
    private readonly footballData = new FootballDataClient()
  ) {}

  async getAccount(userId: string): Promise<DemoBetAccountResponse> {
    const account = await this.ensureAccount(userId);
    const [pendingBets, recentBets] = await Promise.all([
      prisma.demoBet.findMany({
        where: { userId, status: "pending" },
        orderBy: { placedAt: "desc" },
        take: RECENT_BET_LIMIT
      }),
      prisma.demoBet.findMany({
        where: { userId, status: { not: "pending" } },
        orderBy: [{ settledAt: "desc" }, { placedAt: "desc" }],
        take: RECENT_BET_LIMIT
      })
    ]);

    return DemoBetAccountResponseSchema.parse({
      account: toDemoBetAccount(account),
      pendingBets: pendingBets.map(toDemoBet),
      recentBets: recentBets.map(toDemoBet)
    });
  }

  /**
   * Kelly-based suggested stakes for a completed analysis job: half-Kelly
   * with CLV-meter uncertainty shrinkage, same-match downscale, and a
   * per-match exposure cap. Deterministic app logic (never LLM output).
   */
  async getStakingSuggestions(userId: string, jobId: string): Promise<DemoBetStakingResponse> {
    const job = await prisma.analysisJob.findUnique({ where: { id: jobId } });
    if (!job || job.status !== "completed" || !job.result) {
      throw new HttpError(404, "Completed analysis result not found.", "DEMO_BET_ANALYSIS_NOT_FOUND");
    }
    if (job.startedById !== userId) {
      throw new HttpError(403, "You can only view staking for your own analysis.", "DEMO_BET_FORBIDDEN");
    }

    const analysis = AnalysisResultSchema.parse(job.result);
    const account = await this.ensureAccount(userId);
    this.closingLineValue ??= new ClosingLineValueRepository();
    const clvReport = await this.closingLineValue.report().catch(() => null);

    const recommendations = dedupeRecommendations([
      ...analysis.explanation.betRecommendations,
      ...(analysis.explanation.betRecommendation ? [analysis.explanation.betRecommendation] : [])
    ]);

    return DemoBetStakingResponseSchema.parse({
      jobId,
      balance: roundMoney(account.balance),
      perMatchCap: roundMoney(account.balance * PER_MATCH_EXPOSURE_CAP),
      suggestions: suggestedStakes(account.balance, recommendations, clvReport)
    });
  }

  // Lazily constructed so unit tests that mock @match-analyze/db without
  // this repository can still instantiate the service.
  private closingLineValue: ClosingLineValueRepository | null = null;

  async placeBet(userId: string, input: PlaceDemoBetInput): Promise<PlaceDemoBetResponse> {
    const job = await prisma.analysisJob.findUnique({
      where: { id: input.jobId }
    });
    if (!job || job.status !== "completed" || !job.result) {
      throw new HttpError(404, "Completed analysis result not found.", "DEMO_BET_ANALYSIS_NOT_FOUND");
    }
    if (job.startedById !== userId) {
      throw new HttpError(403, "You can only demo bet on your own analysis.", "DEMO_BET_FORBIDDEN");
    }

    const analysis = AnalysisResultSchema.parse(job.result);
    if (new Date(analysis.match.kickoffAt).getTime() <= Date.now() && !input.allowNoPlay) {
      throw new HttpError(409, "Demo bets must be placed before kickoff.", "DEMO_BET_MATCH_STARTED");
    }

    const recommendation = findRecommendation(analysis, input.recommendationId);
    if (!recommendation || (recommendation.status !== "play" && !input.allowNoPlay)) {
      throw new HttpError(400, "Selected recommendation is not available for demo betting.", "DEMO_BET_RECOMMENDATION_INVALID");
    }
    if (!recommendation.market || !recommendation.selection || !recommendation.averageOdds) {
      throw new HttpError(400, "Selected recommendation is missing a market, selection, or odds.", "DEMO_BET_RECOMMENDATION_INCOMPLETE");
    }

    const stake = roundMoney(input.stake);
    const betRecommendation = input.allowNoPlay
      ? withManualNoPlayOverride(recommendation)
      : recommendation;
    const recommendationKey = buildRecommendationKey(betRecommendation);

    try {
      const result = await prisma.$transaction(async (transaction) => {
        const rawAccount = await transaction.demoBetAccount.upsert({
          where: { userId },
          update: {},
          create: {
            userId,
            startingBalance: STARTING_BALANCE,
            balance: STARTING_BALANCE
          }
        });
        const account = accountNeedsDemoReset(rawAccount)
          ? await transaction.demoBetAccount.update({
              where: { id: rawAccount.id },
              data: {
                startingBalance: STARTING_BALANCE,
                balance: STARTING_BALANCE
              }
            })
          : rawAccount;

        if (stake > account.balance) {
          throw new HttpError(400, "Stake exceeds demo balance.", "DEMO_BET_INSUFFICIENT_BALANCE");
        }

        const updatedAccount = await transaction.demoBetAccount.update({
          where: { id: account.id },
          data: {
            balance: { decrement: stake },
            totalStaked: { increment: stake }
          }
        });

        const bet = await transaction.demoBet.create({
          data: {
            userId,
            accountId: account.id,
            jobId: job.id,
            matchId: analysis.matchId,
            recommendationId: betRecommendation.id ?? input.recommendationId,
            recommendationKey,
            market: betRecommendation.market!,
            selection: betRecommendation.selection!,
            label: betRecommendation.label,
            lineValue: betRecommendation.lineValue ?? null,
            oddsValue: betRecommendation.averageOdds!,
            stake,
            recommendation: toInputJson(betRecommendation)
          }
        });

        return { account: updatedAccount, bet };
      });

      return PlaceDemoBetResponseSchema.parse({
        account: toDemoBetAccount(result.account),
        bet: toDemoBet(result.bet)
      });
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }
      if (isPrismaUniqueError(error)) {
        throw new HttpError(409, "This recommendation already has a demo bet.", "DEMO_BET_DUPLICATE");
      }
      throw error;
    }
  }

  async settlePendingBets(userId?: string): Promise<DemoBetSettleResponse | { settledBets: DemoBet[] }> {
    const cutoff = new Date(Date.now() - SETTLEMENT_GRACE_MS);
    const pendingBets = await prisma.demoBet.findMany({
      where: {
        status: "pending",
        ...(userId ? { userId } : {}),
        match: {
          date: { lte: cutoff }
        }
      },
      include: {
        match: {
          include: persistedMatchInclude
        }
      },
      orderBy: { placedAt: "asc" },
      take: 100
    });

    const settledBets: DemoBet[] = [];
    for (const bet of pendingBets) {
      const snapshot = await this.resolveSettlementSnapshot(bet).catch(() => null);
      if (!snapshot || !snapshot.finished) {
        continue;
      }

      const outcome = settleBet(bet, snapshot);
      const settled = await this.applySettlement(bet, outcome);
      if (settled) {
        settledBets.push(settled);
      }
    }

    if (!userId) {
      return { settledBets };
    }

    const account = await this.ensureAccount(userId);
    return DemoBetSettleResponseSchema.parse({
      account: toDemoBetAccount(account),
      settledBets
    });
  }

  private async ensureAccount(userId: string) {
    const account = await prisma.demoBetAccount.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        startingBalance: STARTING_BALANCE,
        balance: STARTING_BALANCE
      }
    });

    if (!accountNeedsDemoReset(account)) {
      return account;
    }

    return prisma.demoBetAccount.update({
      where: { id: account.id },
      data: {
        startingBalance: STARTING_BALANCE,
        balance: STARTING_BALANCE
      }
    });
  }

  private async resolveSettlementSnapshot(bet: PendingBetRecord): Promise<SettlementSnapshot | null> {
    const local = settlementFromPersistedMatch(bet.match);
    if (local?.finished) {
      return local;
    }

    const apiFootballSource = bet.match.sources.find(
      (source: { provider?: string; externalMatchId?: string | null }) =>
        source.provider === providerKeys.apiFootball && source.externalMatchId
    );
    if (apiFootballSource?.externalMatchId) {
      const fixture = await this.apiFootball.getFixtureById(apiFootballSource.externalMatchId);
      if (fixture) {
        return settlementFromNormalizedFixture(fixture);
      }
    }

    const footballDataSource = bet.match.sources.find(
      (source: { provider?: string; externalMatchId?: string | null }) =>
        source.provider === providerKeys.footballData && source.externalMatchId
    );
    if (footballDataSource?.externalMatchId) {
      const fixture = await this.footballData.getFixtureById(footballDataSource.externalMatchId);
      if (fixture) {
        return settlementFromNormalizedFixture(fixture);
      }
    }

    return local;
  }

  private async applySettlement(bet: PendingBetRecord, outcome: SettlementOutcome) {
    return prisma.$transaction(async (transaction) => {
      const updated = await transaction.demoBet.updateMany({
        where: {
          id: bet.id,
          status: "pending"
        },
        data: {
          status: outcome.status,
          settledAt: new Date(),
          payout: outcome.payout,
          profitLoss: outcome.profitLoss,
          settlementReason: outcome.reason,
          resultSnapshot: toInputJson(outcome.resultSnapshot)
        }
      });

      if (updated.count === 0) {
        return null;
      }

      if (outcome.payout > 0) {
        await transaction.demoBetAccount.update({
          where: { id: bet.accountId },
          data: {
            balance: { increment: outcome.payout },
            totalReturned: { increment: outcome.payout }
          }
        });
      }

      const settled = await transaction.demoBet.findUnique({
        where: { id: bet.id }
      });
      return settled ? toDemoBet(settled) : null;
    });
  }
}

function findRecommendation(analysis: AnalysisResult, recommendationId: string) {
  return [
    ...analysis.explanation.betRecommendations,
    ...(analysis.explanation.betRecommendation ? [analysis.explanation.betRecommendation] : [])
  ].find((recommendation) => recommendation.id === recommendationId);
}

function buildRecommendationKey(recommendation: BetRecommendation) {
  return [
    recommendation.market ?? "unknown",
    recommendation.selection ?? "unknown",
    recommendation.lineValue ?? "no-line"
  ].join(":");
}

function withManualNoPlayOverride(recommendation: BetRecommendation): BetRecommendation {
  return BetRecommendationSchema.parse({
    ...recommendation,
    label: `Manual override: ${recommendation.label}`,
    riskNotes: [
      "Manual override placed from the archive/full-analysis controls.",
      ...recommendation.riskNotes
    ].slice(0, 5)
  });
}

function settlementFromPersistedMatch(match: PendingBetRecord["match"]): SettlementSnapshot | null {
  return {
    provider: "local-db",
    collectedAt: new Date().toISOString(),
    status: match.status ?? null,
    finished: match.status ? FINISHED_STATUSES.has(match.status) : false,
    homeGoals: match.stats?.homeGoals ?? null,
    awayGoals: match.stats?.awayGoals ?? null,
    homeCorners: match.stats?.homeCorners ?? null,
    awayCorners: match.stats?.awayCorners ?? null,
    homeCards: match.stats?.homeCards ?? null,
    awayCards: match.stats?.awayCards ?? null,
    homeYellowCards: match.stats?.homeYellowCards ?? null,
    awayYellowCards: match.stats?.awayYellowCards ?? null,
    homeRedCards: match.stats?.homeRedCards ?? null,
    awayRedCards: match.stats?.awayRedCards ?? null
  };
}

function settlementFromNormalizedFixture(fixture: NormalizedFixture | null): SettlementSnapshot | null {
  if (!fixture) {
    return null;
  }

  return {
    provider: fixture.provider,
    collectedAt: new Date().toISOString(),
    status: fixture.status,
    finished: fixture.status ? FINISHED_STATUSES.has(fixture.status) : false,
    homeGoals: fixture.stats?.homeGoals ?? null,
    awayGoals: fixture.stats?.awayGoals ?? null,
    homeCorners: fixture.stats?.homeCorners ?? null,
    awayCorners: fixture.stats?.awayCorners ?? null,
    homeCards: fixture.stats?.homeCards ?? null,
    awayCards: fixture.stats?.awayCards ?? null,
    homeYellowCards: fixture.stats?.homeYellowCards ?? null,
    awayYellowCards: fixture.stats?.awayYellowCards ?? null,
    homeRedCards: fixture.stats?.homeRedCards ?? null,
    awayRedCards: fixture.stats?.awayRedCards ?? null
  };
}

function settleBet(bet: PendingBetRecord, snapshot: SettlementSnapshot): SettlementOutcome {
  const resultSnapshot = snapshot as unknown as Record<string, unknown>;
  const stake = bet.stake;
  const odds = bet.oddsValue;

  if (bet.market === "asian_handicap") {
    return settleAsianHandicapBet(bet, snapshot, resultSnapshot);
  }

  const result = resolveBetResult(bet, snapshot);
  if (result === "pending") {
    return {
      status: "void",
      payout: stake,
      profitLoss: 0,
      reason: "Match finished, but required settlement data was unavailable.",
      resultSnapshot
    };
  }
  if (result === "push") {
    return {
      status: "void",
      payout: stake,
      profitLoss: 0,
      reason: "Selection landed exactly on the line, so the demo bet was voided.",
      resultSnapshot
    };
  }

  if (result === "won") {
    const payout = roundMoney(stake * odds);
    return {
      status: "won",
      payout,
      profitLoss: roundMoney(payout - stake),
      reason: "Selection won from the final result.",
      resultSnapshot
    };
  }

  return {
    status: "lost",
    payout: 0,
    profitLoss: -stake,
    reason: "Selection lost from the final result.",
    resultSnapshot
  };
}

function resolveBetResult(bet: PendingBetRecord, snapshot: SettlementSnapshot) {
  if (snapshot.homeGoals === null || snapshot.awayGoals === null) {
    return "pending";
  }

  const totalGoals = snapshot.homeGoals + snapshot.awayGoals;
  switch (bet.market) {
    case "1x2": {
      const actual = snapshot.homeGoals > snapshot.awayGoals ? "home" : snapshot.homeGoals < snapshot.awayGoals ? "away" : "draw";
      return bet.selection === actual ? "won" : "lost";
    }
    case "goals_total":
    case "totals_2_5":
      return compareTotal(totalGoals, bet.lineValue ?? 2.5, bet.selection);
    case "btts": {
      const actual = snapshot.homeGoals > 0 && snapshot.awayGoals > 0 ? "yes" : "no";
      return bet.selection === actual ? "won" : "lost";
    }
    case "asian_handicap":
      return "pending";
    case "corners_total": {
      const total = nullableSum(snapshot.homeCorners, snapshot.awayCorners);
      return total === null ? "pending" : compareTotal(total, bet.lineValue, bet.selection);
    }
    case "cards_total": {
      const total = nullableSum(
        snapshot.homeCards ?? nullableSum(snapshot.homeYellowCards, snapshot.homeRedCards),
        snapshot.awayCards ?? nullableSum(snapshot.awayYellowCards, snapshot.awayRedCards)
      );
      return total === null ? "pending" : compareTotal(total, bet.lineValue, bet.selection);
    }
    case "yellow_cards_total": {
      const total = nullableSum(snapshot.homeYellowCards, snapshot.awayYellowCards);
      return total === null ? "pending" : compareTotal(total, bet.lineValue, bet.selection);
    }
    case "joint": {
      // Same-match conjunction: AND of the legs (see packages/db/src/clv.ts).
      const over25 = totalGoals >= 3;
      const btts = snapshot.homeGoals > 0 && snapshot.awayGoals > 0;
      const homeWin = snapshot.homeGoals > snapshot.awayGoals;
      if (bet.selection === "over25_btts_yes") {
        return over25 && btts ? "won" : "lost";
      }
      if (bet.selection === "home_over25") {
        return homeWin && over25 ? "won" : "lost";
      }
      if (bet.selection === "home_btts_yes") {
        return homeWin && btts ? "won" : "lost";
      }
      return "pending";
    }
    default:
      return "pending";
  }
}

function dedupeRecommendations(recommendations: BetRecommendation[]): BetRecommendation[] {
  const seen = new Set<string>();
  const unique: BetRecommendation[] = [];
  for (const recommendation of recommendations) {
    const key = [
      recommendation.id ?? "",
      recommendation.market ?? "",
      recommendation.selection ?? "",
      recommendation.lineValue ?? ""
    ].join("|");
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(recommendation);
  }
  return unique;
}

function compareTotal(total: number, lineValue: number | null, selection: string) {
  if (lineValue === null) {
    return "pending";
  }
  if (total === lineValue) {
    return "push";
  }
  const actual = total > lineValue ? "over" : "under";
  return selection === actual ? "won" : "lost";
}

function settleAsianHandicapBet(
  bet: PendingBetRecord,
  snapshot: SettlementSnapshot,
  resultSnapshot: Record<string, unknown>
): SettlementOutcome {
  if (snapshot.homeGoals === null || snapshot.awayGoals === null || bet.lineValue === null) {
    return {
      status: "void",
      payout: bet.stake,
      profitLoss: 0,
      reason: "Match finished, but required handicap settlement data was unavailable.",
      resultSnapshot
    };
  }

  const margin = bet.selection === "home"
    ? snapshot.homeGoals - snapshot.awayGoals
    : snapshot.awayGoals - snapshot.homeGoals;
  const returnOnStake = handicapReturnOnStake(margin, bet.lineValue, bet.oddsValue);
  if (returnOnStake > 0) {
    const payout = roundMoney(bet.stake * (1 + returnOnStake));
    return {
      status: "won",
      payout,
      profitLoss: roundMoney(payout - bet.stake),
      reason: "Asian handicap selection returned a positive settlement from the final result.",
      resultSnapshot
    };
  }
  if (returnOnStake < 0) {
    const payout = roundMoney(bet.stake * (1 + returnOnStake));
    return {
      status: "lost",
      payout,
      profitLoss: roundMoney(payout - bet.stake),
      reason: "Asian handicap selection returned a negative settlement from the final result.",
      resultSnapshot
    };
  }
  return {
    status: "void",
    payout: bet.stake,
    profitLoss: 0,
    reason: "Asian handicap selection pushed on the final result.",
    resultSnapshot
  };
}

function handicapReturnOnStake(margin: number, lineValue: number, oddsValue: number) {
  const components = handicapLineComponents(lineValue);
  const componentStake = 1 / components.length;
  return components.reduce((total, line) => {
    const result = margin + line;
    if (result > 0) {
      return total + componentStake * (oddsValue - 1);
    }
    if (result < 0) {
      return total - componentStake;
    }
    return total;
  }, 0);
}

function handicapLineComponents(lineValue: number) {
  const doubled = lineValue * 2;
  if (Math.abs(doubled - Math.round(doubled)) < 0.001) {
    return [roundTo(lineValue, 2)];
  }
  return [roundTo(lineValue - 0.25, 2), roundTo(lineValue + 0.25, 2)];
}

function nullableSum(left: number | null, right: number | null) {
  if (left === null || right === null) {
    return null;
  }
  return left + right;
}

function toDemoBetAccount(account: DemoBetAccountRecord): DemoBetAccount {
  return {
    id: account.id,
    userId: account.userId,
    startingBalance: roundMoney(account.startingBalance),
    balance: roundMoney(account.balance),
    totalStaked: roundMoney(account.totalStaked),
    totalReturned: roundMoney(account.totalReturned),
    defaultStake: roundMoney(account.balance * DEFAULT_STAKE_RATIO),
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString()
  };
}

function accountNeedsDemoReset(account: DemoBetAccountRecord) {
  return (
    account.startingBalance !== STARTING_BALANCE &&
    account.balance === account.startingBalance &&
    account.totalStaked === 0 &&
    account.totalReturned === 0
  );
}

function toDemoBet(bet: DemoBetRecord): DemoBet {
  return DemoBetSchema.parse({
    id: bet.id,
    userId: bet.userId,
    jobId: bet.jobId,
    matchId: bet.matchId,
    recommendationId: bet.recommendationId,
    recommendationKey: bet.recommendationKey,
    market: bet.market,
    selection: bet.selection,
    label: bet.label,
    lineValue: bet.lineValue,
    oddsValue: bet.oddsValue,
    stake: bet.stake,
    status: bet.status,
    placedAt: bet.placedAt.toISOString(),
    settledAt: bet.settledAt?.toISOString() ?? null,
    payout: bet.payout,
    profitLoss: bet.profitLoss,
    settlementReason: bet.settlementReason,
    recommendation: BetRecommendationSchema.parse(bet.recommendation),
    resultSnapshot: isRecord(bet.resultSnapshot) ? bet.resultSnapshot : null
  });
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

function roundTo(value: number, decimals: number) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toInputJson(value: unknown) {
  return JSON.parse(JSON.stringify(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPrismaUniqueError(error: unknown) {
  return isRecord(error) && error.code === "P2002";
}

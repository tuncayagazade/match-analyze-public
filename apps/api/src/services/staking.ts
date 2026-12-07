import type { BetRecommendation, ClosingLineValueReport } from "@match-analyze/contracts";

/**
 * Kelly staking (research Theory 5, all three market-edge papers).
 *
 * - Half-Kelly by default: keeps 75% of maximal log growth for one quarter of
 *   the ruin risk (P(ever halve) drops from 1/2 to 1/8).
 * - Baker–McHale shrinkage kappa = max(0, 1 - (sigma_mu / mu)^2): when the
 *   uncertainty of the edge estimate rivals the edge itself, don't bet. The
 *   CLV meter supplies sigma_mu (per-market stderr of realized fair-close
 *   CLV); until enough fair-basis samples exist a conservative constant is
 *   used, so early on Kelly deliberately suppresses stakes.
 * - Same-match legs collapse breadth (they are driven by one realized score),
 *   so multiple recommendations on one match are downscaled together and the
 *   whole match is capped at a fraction of the bankroll.
 */

export const HALF_KELLY = 0.5;
export const PER_MATCH_EXPOSURE_CAP = 0.05;
export const SAME_MATCH_CORRELATION = 0.5;
export const CONSERVATIVE_SIGMA_MU = 0.03;
export const MIN_SIGMA_MU = 0.015;
export const MIN_CLV_SAMPLES = 50;

export type StakeSuggestion = {
  recommendationId: string | null;
  market: string | null;
  selection: string | null;
  kellyFraction: number;
  shrinkage: number;
  suggestedStake: number;
  kellySuppressed: boolean;
  note: string | null;
};

/** Full-Kelly fraction for a binary bet: f* = (p·o − 1) / (o − 1). */
export function kellyFraction(probability: number, odds: number): number {
  if (!Number.isFinite(probability) || !Number.isFinite(odds) || odds <= 1) {
    return 0;
  }
  const p = Math.min(Math.max(probability, 0), 1);
  return Math.max(0, (p * odds - 1) / (odds - 1));
}

/** Baker–McHale edge-uncertainty shrinkage: max(0, 1 − (σ_μ/μ)²). */
export function bakerMcHaleKappa(edge: number, sigmaMu: number): number {
  if (!Number.isFinite(edge) || edge <= 0) {
    return 0;
  }
  const ratio = sigmaMu / edge;
  return Math.max(0, 1 - ratio * ratio);
}

/** σ_μ for a market from the CLV meter; conservative until samples exist. */
export function sigmaMuForMarket(
  market: string | null,
  clvReport: ClosingLineValueReport | null
): { sigmaMu: number; note: string | null } {
  const stats =
    clvReport?.markets.find((entry) => entry.market === canonicalClvMarket(market)) ?? null;
  if (!stats || stats.sampleSize < MIN_CLV_SAMPLES || stats.clvStd === null) {
    return {
      sigmaMu: CONSERVATIVE_SIGMA_MU,
      note: "CLV meter has too few fair-basis samples; conservative uncertainty applied."
    };
  }
  const stderr = stats.clvStd / Math.sqrt(stats.sampleSize);
  // The stderr measures systematic meter uncertainty; keep a floor for
  // per-bet model uncertainty so kappa never fully trusts a hot streak.
  return { sigmaMu: Math.max(stderr, MIN_SIGMA_MU), note: null };
}

function canonicalClvMarket(market: string | null): string | null {
  if (market === "goals_total" || market === "totals_2_5") {
    return "goals_total";
  }
  return market;
}

export function suggestedStakes(
  balance: number,
  recommendations: BetRecommendation[],
  clvReport: ClosingLineValueReport | null
): StakeSuggestion[] {
  const playable = recommendations.filter((recommendation) => recommendation.status === "play");
  const raw = playable.map((recommendation) => {
    const odds = recommendation.bestOdds ?? recommendation.averageOdds ?? null;
    const probability = recommendation.modelProbability;
    const edge =
      recommendation.bestPriceExpectedValue ?? recommendation.expectedValue ?? null;
    if (odds === null || probability === null || edge === null) {
      return suggestion(recommendation, 0, 0, 0, true, "Missing odds or probability.");
    }
    const fullKelly = kellyFraction(probability, odds);
    const { sigmaMu, note } = sigmaMuForMarket(recommendation.market, clvReport);
    const kappa = bakerMcHaleKappa(edge, sigmaMu);
    const fraction = HALF_KELLY * kappa * fullKelly;
    return suggestion(recommendation, fullKelly, kappa, fraction, fraction <= 0, note);
  });

  // Same-match breadth collapse: k correlated legs on one score are worth far
  // fewer than k independent bets — downscale by 1 / (1 + (k−1)·ρ̄).
  const active = raw.filter((entry) => entry.fraction > 0);
  const downscale = active.length > 1 ? 1 / (1 + (active.length - 1) * SAME_MATCH_CORRELATION) : 1;
  for (const entry of raw) {
    entry.fraction *= downscale;
  }

  // Per-match exposure cap.
  const totalFraction = raw.reduce((sum, entry) => sum + entry.fraction, 0);
  const capScale = totalFraction > PER_MATCH_EXPOSURE_CAP ? PER_MATCH_EXPOSURE_CAP / totalFraction : 1;

  return raw.map((entry) => ({
    ...entry.base,
    suggestedStake: roundMoney(balance * entry.fraction * capScale),
    kellySuppressed: entry.base.kellySuppressed || entry.fraction * capScale <= 0
  }));
}

type WorkingSuggestion = { base: StakeSuggestion; fraction: number };

function suggestion(
  recommendation: BetRecommendation,
  fullKelly: number,
  kappa: number,
  fraction: number,
  suppressed: boolean,
  note: string | null
): WorkingSuggestion {
  return {
    fraction: Math.max(fraction, 0),
    base: {
      recommendationId: recommendation.id ?? null,
      market: recommendation.market,
      selection: recommendation.selection,
      kellyFraction: roundTo(fullKelly, 6),
      shrinkage: roundTo(kappa, 6),
      suggestedStake: 0,
      kellySuppressed: suppressed,
      note
    }
  };
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

function roundTo(value: number, decimals: number) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

import { describe, expect, it } from "vitest";
import type { BetRecommendation, ClosingLineValueReport } from "@match-analyze/contracts";
import {
  bakerMcHaleKappa,
  kellyFraction,
  sigmaMuForMarket,
  suggestedStakes,
  CONSERVATIVE_SIGMA_MU,
  PER_MATCH_EXPOSURE_CAP
} from "../src/services/staking.js";

function recommendation(overrides: Partial<BetRecommendation> = {}): BetRecommendation {
  return {
    id: "1x2_home",
    status: "play",
    market: "1x2",
    selection: "home",
    label: "Home",
    lineValue: null,
    averageOdds: 2.0,
    bestOdds: 2.1,
    bestOddsBookmaker: "pinnacle",
    bestPriceExpectedValue: 0.155,
    expectedClvPercent: 0.02,
    modelProbability: 0.55,
    marketFairProbability: 0.5,
    edge: 0.05,
    expectedValue: 0.1,
    confidence: 0.6,
    rationale: [],
    riskNotes: [],
    ...overrides
  };
}

function clvReport(sampleSize: number, clvStd: number | null, clvMean = 0.01): ClosingLineValueReport {
  const stats = {
    sampleSize,
    clvMean,
    clvStd,
    rawClvMean: null,
    fairBasisShare: 1,
    clvHitRate: 0.55,
    expectedClvMean: 0.012,
    averageEntryOdds: 2.1,
    averageClosingOdds: 2.0,
    averageEntryEdge: 0.03,
    averageClosingEdge: 0.01,
    edgeRetentionRate: 0.5,
    roi: 0.02,
    winRate: 0.5
  };
  return {
    generatedAt: new Date().toISOString(),
    sampleSize,
    global: stats,
    markets: [{ market: "1x2", ...stats }]
  };
}

describe("kelly staking", () => {
  it("computes the closed-form Kelly fraction", () => {
    // f* = (p·o − 1)/(o − 1): p=0.55, o=2.0 → 0.10.
    expect(kellyFraction(0.55, 2.0)).toBeCloseTo(0.1, 9);
    expect(kellyFraction(0.4, 2.0)).toBe(0); // negative edge floors at 0
    expect(kellyFraction(0.5, 1.0)).toBe(0); // degenerate odds
  });

  it("computes Baker-McHale shrinkage", () => {
    // kappa = 1 − (σ/μ)²: μ=0.10, σ=0.05 → 0.75.
    expect(bakerMcHaleKappa(0.1, 0.05)).toBeCloseTo(0.75, 9);
    expect(bakerMcHaleKappa(0.03, 0.03)).toBe(0); // uncertainty == edge → no bet
    expect(bakerMcHaleKappa(0, 0.01)).toBe(0);
  });

  it("uses a conservative sigma when the CLV meter lacks samples", () => {
    expect(sigmaMuForMarket("1x2", clvReport(10, 0.05)).sigmaMu).toBe(CONSERVATIVE_SIGMA_MU);
    expect(sigmaMuForMarket("1x2", null).sigmaMu).toBe(CONSERVATIVE_SIGMA_MU);
    // With samples: stderr = 0.05/sqrt(400) = 0.0025, floored at 0.015.
    expect(sigmaMuForMarket("1x2", clvReport(400, 0.05)).sigmaMu).toBeCloseTo(0.015, 9);
  });

  it("suppresses stakes when uncertainty rivals the edge", () => {
    // Edge 0.02 < conservative sigma 0.03 → kappa 0 → suppressed.
    const suggestions = suggestedStakes(
      100,
      [recommendation({ bestPriceExpectedValue: 0.02 })],
      null
    );
    expect(suggestions[0]?.kellySuppressed).toBe(true);
    expect(suggestions[0]?.suggestedStake).toBe(0);
  });

  it("sizes half-Kelly with shrinkage once the meter has samples", () => {
    // Small edge so the per-match cap does not bind: fullKelly(0.52, 2.0) =
    // 0.04; sigma = 0.015, edge = 0.04 → kappa = 1 − (0.015/0.04)² = 0.8594;
    // stake = 100 × 0.5 × 0.8594 × 0.04 ≈ 1.72.
    const suggestions = suggestedStakes(
      100,
      [recommendation({ modelProbability: 0.52, bestOdds: 2.0, bestPriceExpectedValue: 0.04 })],
      clvReport(400, 0.05)
    );
    expect(suggestions[0]?.kellySuppressed).toBe(false);
    expect(suggestions[0]?.suggestedStake).toBeCloseTo(1.72, 1);
  });

  it("caps a single large-edge bet at the per-match exposure cap", () => {
    // fullKelly(0.55, 2.1) ≈ 0.1409 → half-Kelly ≈ 7% of bankroll, above the
    // 5% per-match cap → capped stake of $5 on a $100 bankroll.
    const suggestions = suggestedStakes(100, [recommendation()], clvReport(400, 0.05));
    expect(suggestions[0]?.kellySuppressed).toBe(false);
    expect(suggestions[0]?.suggestedStake).toBeCloseTo(100 * PER_MATCH_EXPOSURE_CAP, 2);
  });

  it("downscales same-match legs and caps total match exposure", () => {
    const recommendations = [
      recommendation({ id: "a" }),
      recommendation({ id: "b", market: "btts", selection: "yes" }),
      recommendation({ id: "c", market: "goals_total", selection: "over" })
    ];
    const suggestions = suggestedStakes(100, recommendations, clvReport(400, 0.05));
    const total = suggestions.reduce((sum, entry) => sum + entry.suggestedStake, 0);
    // Cap: 5% of 100 = 5. Same-match downscale already shrinks each leg;
    // the cap bounds the sum regardless.
    expect(total).toBeLessThanOrEqual(100 * PER_MATCH_EXPOSURE_CAP + 0.05);
    // And each individual leg is smaller than it would be alone.
    const alone = suggestedStakes(100, [recommendations[0]!], clvReport(400, 0.05));
    expect(suggestions[0]!.suggestedStake).toBeLessThan(alone[0]!.suggestedStake);
  });

  it("ignores no-play recommendations", () => {
    const suggestions = suggestedStakes(
      100,
      [recommendation({ status: "no_play" })],
      clvReport(400, 0.05)
    );
    expect(suggestions).toHaveLength(0);
  });
});

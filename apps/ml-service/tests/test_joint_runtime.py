"""Runtime joint-market pricing: covariance transfer onto shipped marginals."""

from __future__ import annotations

import pytest

from ml_app.services.joint_market import (
    build_joint_market_report,
    delta_correction,
    matrix_pair_probabilities,
)
from ml_app.services.prediction import build_dixon_coles_matrix

ARTIFACT = {
    "version": "joint_market_v1",
    "gate": {
        "status": "passed",
        "pairs": {
            "over25_btts": {"passed": True},
            "home_over25": {"passed": True},
            "home_btts": {"passed": False},
        },
    },
    "defaults": {
        "deltaShrink": 1.05,
        "overProbBuckets": [
            {"minOverProb": 0.0, "maxOverProb": 0.45, "deltaShrink": 1.02},
            {"minOverProb": 0.45, "maxOverProb": 1.0, "deltaShrink": 1.08},
        ],
    },
    "leagues": {"Premier League": {"deltaShrink": 0.95}},
}


def test_matrix_pair_probabilities_consistency() -> None:
    matrix, _ = build_dixon_coles_matrix(1.35, 1.35, -0.06)
    probs = matrix_pair_probabilities(matrix)
    # Joint never exceeds either marginal (Frechet upper bound) and never
    # falls below the product minus one (trivially true) — sanity envelope.
    assert probs["over_btts"] <= min(probs["over"], probs["btts"]) + 1e-9
    assert probs["home_over"] <= min(probs["home"], probs["over"]) + 1e-9
    # The structural covariance is large and positive for Over∧BTTS.
    delta = probs["over_btts"] - probs["over"] * probs["btts"]
    assert 0.10 < delta < 0.17


def test_delta_correction_bucket_and_league() -> None:
    assert delta_correction(ARTIFACT, "Unknown League", 0.30) == pytest.approx(1.02)
    assert delta_correction(ARTIFACT, "Unknown League", 0.60) == pytest.approx(1.08)
    assert delta_correction(ARTIFACT, "Premier League", 0.60) == pytest.approx(1.08 * 0.95)


def test_build_report_uses_shipped_marginals_and_gates_pairs(monkeypatch) -> None:
    monkeypatch.setattr(
        "ml_app.services.joint_market.load_joint_market_artifact", lambda: ARTIFACT
    )
    matrix, _ = build_dixon_coles_matrix(1.5, 1.2, -0.06)
    report = build_joint_market_report(
        matrix, winner_home=0.48, over25=0.55, btts=0.53, league="Premier League"
    )
    assert report is not None
    pairs = {pair.pair: pair for pair in report.pairs}
    # home_btts failed its offline gate and must not be priced.
    assert set(pairs) == {"over25_btts", "home_over25"}

    ob = pairs["over25_btts"]
    # Joint = shipped product + corrected matrix delta (within Frechet).
    expected_shrink = 1.08 * 0.95
    assert ob.independenceJointProbability == pytest.approx(0.55 * 0.53, abs=1e-4)
    assert ob.adjustedDelta == pytest.approx(ob.matrixDelta * expected_shrink, abs=2e-4)
    assert ob.jointProbability == pytest.approx(
        min(max(0.55 * 0.53 + ob.adjustedDelta, 0.55 + 0.53 - 1), min(0.55, 0.53)), abs=1e-3
    )
    assert ob.mispricingRatio == pytest.approx(ob.jointProbability / (0.55 * 0.53), abs=1e-3)
    assert ob.fairParlayOdds == pytest.approx(1 / ob.jointProbability, abs=1e-3)


def test_report_none_when_gate_absent(monkeypatch) -> None:
    monkeypatch.setattr(
        "ml_app.services.joint_market.load_joint_market_artifact",
        lambda: {"gate": {"status": "absent"}},
    )
    matrix, _ = build_dixon_coles_matrix(1.5, 1.2, -0.06)
    assert build_joint_market_report(matrix, 0.48, 0.55, 0.53, "Premier League") is None


def test_frechet_clamp_flags(monkeypatch) -> None:
    monkeypatch.setattr(
        "ml_app.services.joint_market.load_joint_market_artifact", lambda: ARTIFACT
    )
    matrix, _ = build_dixon_coles_matrix(1.5, 1.2, -0.06)
    # Extreme shipped marginals force the upper Frechet bound to bind.
    report = build_joint_market_report(matrix, 0.9, 0.93, 0.94, "Unknown League")
    assert report is not None
    ob = {pair.pair: pair for pair in report.pairs}["over25_btts"]
    assert ob.jointProbability <= min(0.93, 0.94) + 1e-9
    if ob.frechetClamped:
        assert ob.jointProbability == pytest.approx(min(0.93, 0.94), abs=1e-6)

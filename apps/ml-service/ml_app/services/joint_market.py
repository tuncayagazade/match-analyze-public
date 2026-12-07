"""Runtime joint-market (copula) pricing from the shared DC score matrix.

The market prices each marginal but not the dependence between same-match
markets; the score matrix supplies exactly that covariance. The offline gate
(``ml_app.training.joint_cli``) validated on 104k matches that the matrix
covariance carries real out-of-fold information (Over2.5∧BTTS: +0.05 nats,
t≈28) and published per-bucket/per-league corrections to
``artifacts/joint/default.json``. This module prices the three validated
conjunctions by transferring the corrected matrix covariance onto the SHIPPED
(anchored + calibrated) marginals and clamping to the Frechet bounds, so the
joint is always consistent with the single-market numbers the service ships.

Stdlib-only: runs inside the request path.
"""

from __future__ import annotations

from typing import Any

from ml_app.models import JointMarketReport, JointPairReport
from ml_app.services.artifacts import load_joint_market_artifact

# pair -> (matrix key A, matrix key B, joint matrix key, leg labels)
PAIR_SPECS: dict[str, dict[str, Any]] = {
    "over25_btts": {
        "legA": "over_2_5",
        "legB": "btts_yes",
        "events": ("over", "btts", "over_btts"),
    },
    "home_over25": {
        "legA": "1x2_home",
        "legB": "over_2_5",
        "events": ("home", "over", "home_over"),
    },
    "home_btts": {
        "legA": "1x2_home",
        "legB": "btts_yes",
        "events": ("home", "btts", "home_btts"),
    },
}

MIN_PROBABILITY_FOR_ODDS = 0.001


def matrix_pair_probabilities(score_matrix: list[list[float]]) -> dict[str, float]:
    """One pass over the score grid for every marginal/joint the pairs need."""

    over = btts = home = over_btts = home_over = home_btts = total = 0.0
    for home_goals, row in enumerate(score_matrix):
        for away_goals, probability in enumerate(row):
            total += probability
            is_over = home_goals + away_goals >= 3
            is_btts = home_goals > 0 and away_goals > 0
            is_home = home_goals > away_goals
            if is_over:
                over += probability
            if is_btts:
                btts += probability
            if is_home:
                home += probability
            if is_over and is_btts:
                over_btts += probability
            if is_home and is_over:
                home_over += probability
            if is_home and is_btts:
                home_btts += probability
    if total <= 0:
        return {}
    return {
        "over": over / total,
        "btts": btts / total,
        "home": home / total,
        "over_btts": over_btts / total,
        "home_over": home_over / total,
        "home_btts": home_btts / total,
    }


def delta_correction(artifact: dict[str, Any], league: str, over_probability: float) -> float:
    """Bucket (by market Over prob) x league multiplier from the artifact."""

    defaults = artifact.get("defaults", {}) if isinstance(artifact.get("defaults"), dict) else {}
    shrink = float(defaults.get("deltaShrink", 1.0) or 1.0)
    for bucket in defaults.get("overProbBuckets", []) or []:
        try:
            if float(bucket["minOverProb"]) <= over_probability < float(bucket["maxOverProb"]):
                shrink = float(bucket.get("deltaShrink", shrink))
                break
        except (KeyError, TypeError, ValueError):
            continue
    leagues = artifact.get("leagues", {}) if isinstance(artifact.get("leagues"), dict) else {}
    league_entry = leagues.get(league)
    if isinstance(league_entry, dict):
        try:
            shrink *= float(league_entry.get("deltaShrink", 1.0) or 1.0)
        except (TypeError, ValueError):
            pass
    return shrink


def build_joint_market_report(
    score_matrix: list[list[float]],
    winner_home: float,
    over25: float,
    btts: float,
    league: str,
) -> JointMarketReport | None:
    """Price the gate-passing conjunctions; None when no artifact gate passed."""

    artifact = load_joint_market_artifact()
    gate = artifact.get("gate", {}) if isinstance(artifact.get("gate"), dict) else {}
    if gate.get("status") != "passed":
        return None
    pair_gates = gate.get("pairs", {}) if isinstance(gate.get("pairs"), dict) else {}

    matrix = matrix_pair_probabilities(score_matrix)
    if not matrix:
        return None

    shipped = {"over": over25, "btts": btts, "home": winner_home}
    shrink = delta_correction(artifact, league, over25)

    pairs: list[JointPairReport] = []
    for pair, spec in PAIR_SPECS.items():
        pair_gate = pair_gates.get(pair)
        if not (isinstance(pair_gate, dict) and pair_gate.get("passed")):
            continue
        key_a, key_b, key_joint = spec["events"]
        matrix_a, matrix_b = matrix[key_a], matrix[key_b]
        matrix_joint = matrix[key_joint]
        matrix_product = matrix_a * matrix_b
        matrix_delta = matrix_joint - matrix_product

        q_a, q_b = shipped[key_a], shipped[key_b]
        independence = q_a * q_b
        adjusted_delta = shrink * matrix_delta
        lower = max(0.0, q_a + q_b - 1.0)
        upper = min(q_a, q_b)
        raw_joint = independence + adjusted_delta
        joint = min(max(raw_joint, lower), upper)

        pairs.append(
            JointPairReport(
                pair=pair,
                legA=spec["legA"],
                legB=spec["legB"],
                matrixJointProbability=round(matrix_joint, 4),
                matrixMarginalProduct=round(matrix_product, 4),
                matrixDelta=round(matrix_delta, 4),
                adjustedDelta=round(adjusted_delta, 4),
                jointProbability=round(joint, 4),
                independenceJointProbability=round(independence, 4),
                fairParlayOdds=round(1.0 / joint, 4) if joint >= MIN_PROBABILITY_FOR_ODDS else None,
                independenceParlayOdds=round(1.0 / independence, 4)
                if independence >= MIN_PROBABILITY_FOR_ODDS
                else None,
                mispricingRatio=round(joint / independence, 4)
                if independence >= MIN_PROBABILITY_FOR_ODDS
                else None,
                frechetClamped=bool(abs(raw_joint - joint) > 1e-12),
            )
        )

    if not pairs:
        return None
    return JointMarketReport(
        artifactVersion=str(artifact.get("version", "joint_market_v1")),
        gateStatus=str(gate.get("status", "unknown")),
        pairs=pairs,
    )

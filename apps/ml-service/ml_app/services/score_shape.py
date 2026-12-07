"""Conditional exponential calibration of exact scores.

Every winner x Over2.5 x BTTS cell retains its input probability mass.
Only the conditional score/margin distribution inside each cell changes.
"""

from math import exp, isfinite, lgamma

from ml_app.models import OddsSnapshot
from ml_app.services.artifacts import artifact_root, load_cached_json
from ml_app.services.feature_engineering import market_phase_rank
from ml_app.services.winner_calibration import timestamp


def score_group(home: int, away: int) -> int:
    # Preserve every low-score cell, not just their aggregate marginals. This
    # makes the correction orthogonal to the existing Dixon-Coles tau terms.
    if home + away < 3:
        return 12 + 3 * home + away
    outcome = 0 if home > away else 1 if home == away else 2
    return 4 * outcome + 2 * int(home + away >= 3) + int(home > 0 and away > 0)


def score_features(home: int, away: int) -> tuple[float, float, float]:
    return (home + away) / 4, (lgamma(home + 1) + lgamma(away + 1)) / 6, abs(home - away) / 3


def calibrate_score_matrix(matrix: list[list[float]], coefficients: list[float]) -> list[list[float]]:
    """Preserve normalization and protected event masses, including zero cells.

    Invalid inputs return the original matrix without mutating it. This helper
    does not authorize activation; callers must supply a validated artifact.
    """
    if len(coefficients) != 3 or any(not isfinite(value) or abs(value) > 2 for value in coefficients):
        return matrix
    if not any(coefficients):
        return matrix
    if not matrix or not matrix[0] or any(len(row) != len(matrix[0]) for row in matrix):
        return matrix
    if len(matrix) > 32 or len(matrix[0]) > 32:
        return matrix
    if any(not isfinite(value) or value < 0 for row in matrix for value in row):
        return matrix
    masses = [0.0] * 21
    tilted_masses = [0.0] * 21
    tilted = []
    for home, row in enumerate(matrix):
        updated = []
        for away, value in enumerate(row):
            if home + away < 3:
                updated.append(value)
                continue
            group = score_group(home, away)
            tilt = sum(coefficient * feature for coefficient, feature in zip(coefficients, score_features(home, away)))
            probability = value * exp(tilt)
            updated.append(probability)
            masses[group] += value
            tilted_masses[group] += probability
        tilted.append(updated)
    for home, row in enumerate(tilted):
        for away, value in enumerate(row):
            group = score_group(home, away)
            if tilted_masses[group] > 0:
                row[away] = value * masses[group] / tilted_masses[group]
    return tilted


def load_score_shape_artifact() -> dict:
    return load_cached_json(artifact_root() / "score-shape" / "default.json", {"status": "absent"})


def apply_market_score_shape(
    matrix: list[list[float]], *, snapshots: list[OddsSnapshot], kickoff_at: str,
    home_lambda: float, away_lambda: float, rho: float,
    complete_market_anchor: bool,
) -> tuple[list[list[float]], str | None]:
    """Apply only to a timestamped, complete market-conditioned score model.

    Live quotes are analysis-time pre-match prices, not in-play prices. Their
    transfer is supported by the same fixed coefficients tested at both archive
    horizons and runtime sensitivity checks; it is not a live-profitability gate.
    """
    if not complete_market_anchor:
        return matrix, None
    if not (.25 <= home_lambda <= 4.2 and .2 <= away_lambda <= 3.9 and -.18 <= rho <= .12):
        return matrix, None
    artifact = load_score_shape_artifact()
    if not isinstance(artifact, dict) or artifact.get("schemaVersion") != 1 or artifact.get("status") != "passed":
        return matrix, None
    if artifact.get("method") != "conditional_high_score_exponential_v1":
        return matrix, None
    coefficients = artifact.get("coefficients")
    if not isinstance(coefficients, list) or len(coefficients) != 3:
        return matrix, None
    if any(not isinstance(value, (int, float)) or not isfinite(value) or abs(value) > 2 for value in coefficients):
        return matrix, None
    kickoff = timestamp(kickoff_at)
    trained = timestamp(artifact.get("trainedBefore"))
    expires = timestamp(artifact.get("validUntil"))
    if kickoff is None or trained is None or expires is None:
        return matrix, None
    groups = {}
    for snapshot in snapshots:
        market = snapshot.market
        if market in {"ou_2_5", "totals"} and snapshot.lineValue in {None, 2.5}:
            market = "over25"
        if market not in {"1x2", "over25"}:
            continue
        selection = {"over_2_5": "over", "under_2_5": "under"}.get(snapshot.selection, snapshot.selection)
        key = (market, snapshot.source.lower(), (snapshot.phase or "").lower(), snapshot.capturedAt)
        group = groups.setdefault(key, {})
        if selection in group:
            return matrix, None
        group[selection] = snapshot
    chosen_phases = []
    for market, selections in [("1x2", {"home", "draw", "away"}), ("over25", {"over", "under"})]:
        complete = [(key, values) for key, values in groups.items() if key[0] == market and selections <= values.keys()]
        if not complete:
            return matrix, None
        preferred_rank = min(market_phase_rank(key[2]) for key, _ in complete)
        preferred = [(key, values) for key, values in complete if market_phase_rank(key[2]) == preferred_rank]
        for (_market, source, phase, capture), values in preferred:
            if source.startswith("derived") or phase not in {"preclose", "closing", "live"}:
                return matrix, None
            captured = timestamp(capture)
            if captured is None or not trained <= captured < min(kickoff, expires):
                return matrix, None
            if source.startswith("football-data-co-uk:pinnacle") and captured >= timestamp("2025-07-23T00:00:00Z"):
                return matrix, None
            if any(not isfinite(value.oddsValue) or value.oddsValue <= 1 for value in values.values()):
                return matrix, None
            chosen_phases.append(phase)
    if len(set(chosen_phases)) != 1:
        return matrix, None
    updated = calibrate_score_matrix(matrix, coefficients)
    if updated is matrix:
        return matrix, None
    return updated, str(artifact.get("version", "conditional-high-score-v1"))

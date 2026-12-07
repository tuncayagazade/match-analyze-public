"""Chronological winner calibration for its validated preclose input contract."""

from datetime import datetime, timezone
from math import exp, isfinite, log

from ml_app.models import OddsSnapshot
from ml_app.services.artifacts import load_calibration_artifact
from ml_app.services.feature_engineering import (
    fair_probabilities_from_odds,
    market_phase_rank,
)

OUTCOMES = ("home", "draw", "away")
VALIDATED_SOURCES = {
    "football-data-co-uk:market-avg",
    "football-data-co-uk:betbrain-avg",
    "football-data-co-uk:pinnacle",
    "football-data-co-uk:bet365",
}


def timestamp(value: object) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed
    except (TypeError, ValueError):
        return None


def apply_parameters(probabilities: dict[str, float], model: dict) -> dict[str, float] | None:
    """The same bounded, dependency-free transform is used by research and runtime."""
    try:
        slope = float(model["slope"])
        intercepts = [float(model["intercepts"][key]) for key in OUTCOMES]
        values = [float(probabilities[key]) for key in OUTCOMES]
        if not all(isfinite(x) for x in [slope, *intercepts, *values]):
            return None
        if not 0.5 <= slope <= 1.5 or max(map(abs, intercepts)) > 0.25:
            return None
        if min(values) <= 0 or max(values) >= 1:
            return None
        total = sum(values)
        scores = [bias + slope * log(max(value / total, 0.001)) for bias, value in zip(intercepts, values)]
        weights = [exp(score - max(scores)) for score in scores]
        return {key: round(weight / sum(weights), 4) for key, weight in zip(OUTCOMES, weights)}
    except (KeyError, TypeError, ValueError, OverflowError):
        return None


def preclose_winner_calibration(
    probabilities: dict[str, float],
    *,
    market_baseline: dict[str, float] | None,
    snapshots: list[OddsSnapshot],
    kickoff_at: str,
    enabled_residual_groups: list[str],
    external_prediction_present: bool,
) -> tuple[dict[str, float], dict] | None:
    """Fail closed outside the tested horizon, de-vig, capture, or model vintage.

    The archive evaluates one complete canonical source per fixture. Multiple
    current sources, custom fair probabilities, external forecasts and other
    horizons retain legacy calibration until independently evaluated.
    """
    config = load_calibration_artifact().get("winnerPrecloseCalibration")
    if not isinstance(config, dict) or config.get("schemaVersion") != 1 or config.get("status") != "passed":
        return None
    if market_baseline is None or external_prediction_present:
        return None
    if not all(isfinite(market_baseline.get(key, 0)) and market_baseline.get(key, 0) > 0 for key in OUTCOMES):
        return None
    if set(enabled_residual_groups) - {"market_surprise_v2"}:
        return None
    grouped: dict[tuple[str, str, str | None], dict[str, OddsSnapshot]] = {}
    for snapshot in snapshots:
        source = snapshot.source.strip().lower()
        if snapshot.market != "1x2" or source.startswith("derived"):
            continue
        key = (source, (snapshot.phase or "").lower(), snapshot.capturedAt)
        if snapshot.selection in grouped.setdefault(key, {}):
            return None
        grouped[key][snapshot.selection] = snapshot
    complete = [(key, values) for key, values in grouped.items() if set(OUTCOMES) <= values.keys()]
    if not complete:
        return None
    best_rank = min(market_phase_rank(key[1]) for key, _ in complete)
    preferred = [(key, values) for key, values in complete if market_phase_rank(key[1]) == best_rank]
    if len(preferred) != 1:
        return None
    (source, phase, captured_at), values = preferred[0]
    if phase != "preclose":
        return None
    if source not in VALIDATED_SOURCES:
        return None
    captured, kickoff = timestamp(captured_at), timestamp(kickoff_at)
    if captured is None or kickoff is None or captured >= kickoff:
        return None
    if source.startswith("football-data-co-uk:pinnacle") and captured >= datetime(2025, 7, 23, tzinfo=timezone.utc):
        return None
    odds = [values[key].oddsValue for key in OUTCOMES]
    if not all(isfinite(value) and value > 1 for value in odds):
        return None
    expected = fair_probabilities_from_odds(*odds)
    if any(value is None for value in expected):
        return None
    # Reject a different upstream de-vig surface instead of silently transferring
    # coefficients trained on Shin probabilities to power/proportional inputs.
    if any(abs(market_baseline.get(key, 0) - value) > 0.0003 for key, value in zip(OUTCOMES, expected)):
        return None
    lane = "market_surprise_v2" if enabled_residual_groups else "market_only"
    models = config.get("models")
    if not isinstance(models, dict):
        return None
    model = models.get(lane)
    if not isinstance(model, dict) or model.get("status") != "passed":
        return None
    valid_from, valid_until = timestamp(model.get("validFrom")), timestamp(model.get("validUntil"))
    trained_before = timestamp(model.get("trainedBefore"))
    if None in (valid_from, valid_until, trained_before):
        return None
    if not trained_before <= valid_from <= captured < valid_until:
        return None
    calibrated = apply_parameters(probabilities, model)
    if calibrated is None:
        return None
    return calibrated, {
        "method": "rolling_market_multinomial_v1",
        "lane": lane,
        "trainedBefore": model["trainedBefore"],
        "temperature": 1 / float(model["slope"]),
        "legacyReliabilityMixApplied": False,
    }

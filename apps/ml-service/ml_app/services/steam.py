"""Runtime scorer for the closing-line (steam) model.

Loads ``artifacts/steam/default.json`` — published by
``python -m ml_app.training.clv_cli --publish`` and containing ONLY markets
whose out-of-fold gate passed. When the artifact (or a market) is absent the
caller falls back to the static assumption that the closing fair equals the
current consensus fair.

Status 2026-07-05: the gate FAILED on football-data pre->close pairs (drift
R^2 0.005 — the early consensus is already the best closing predictor), so no
artifact ships. The scorer exists so that a future retrain on accumulated
Odds API capture sequences activates without further code changes.
"""

from __future__ import annotations

from math import exp, log
from typing import Any

from ml_app.services.artifacts import artifact_root, load_cached_json

PROB_FLOOR = 1e-3

# Mirror of LEAGUE_GROUPS in ml_app/training/dataset.py (kept inline so the
# runtime never imports the pandas-backed training package).
LEAGUE_GROUPS = {
    "Premier League": "big5",
    "La Liga": "big5",
    "Serie A": "big5",
    "Bundesliga": "big5",
    "Ligue 1": "big5",
    "Championship": "second",
    "Serie B": "second",
    "Segunda Division": "second",
    "2. Bundesliga": "second",
    "Ligue 2": "second",
    "Super Lig": "other_top",
    "Eredivisie": "other_top",
    "Primeira Liga": "other_top",
    "UEFA Champions League": "uefa",
    "UEFA Europa League": "uefa",
}
LEAGUE_GROUP_ORDER = ["big5", "second", "other_top", "uefa", "other"]


def load_steam_artifact() -> dict[str, Any]:
    return load_cached_json(artifact_root() / "steam" / "default.json", {})


def steam_market_model(market: str) -> dict[str, Any] | None:
    artifact = load_steam_artifact()
    markets = artifact.get("markets")
    if not isinstance(markets, dict):
        return None
    model = markets.get(market)
    if not isinstance(model, dict) or model.get("status") != "passed":
        return None
    if not isinstance(model.get("coefficients"), dict) or not isinstance(model.get("normalization"), dict):
        return None
    return model


def _logit(probability: float) -> float:
    bounded = min(max(probability, PROB_FLOOR), 1 - PROB_FLOOR)
    return log(bounded / (1 - bounded))


def _sigmoid(value: float) -> float:
    if value >= 0:
        z = exp(-value)
        return 1 / (1 + z)
    z = exp(value)
    return z / (1 + z)


def steam_feature_values(
    *,
    pre_probability: float,
    overround: float | None,
    disagreement: float | None,
    book_count: float,
    league: str,
    selection_kind: str,
) -> dict[str, float | None]:
    pre = min(max(pre_probability, PROB_FLOOR), 1 - PROB_FLOOR)
    group = LEAGUE_GROUPS.get(league, "other")
    values: dict[str, float | None] = {
        "pre_logit": _logit(pre),
        "pre_prob": pre,
        "longshot": 1.0 / pre,
        "overround": overround,
        "disagreement": disagreement,
        "book_count": float(book_count),
        "is_draw": 1.0 if selection_kind == "draw" else 0.0,
        "is_away": 1.0 if selection_kind == "away" else 0.0,
        "is_over": 1.0 if selection_kind == "over" else 0.0,
    }
    for candidate_group in LEAGUE_GROUP_ORDER[:-1]:
        values[f"league_{candidate_group}"] = 1.0 if group == candidate_group else 0.0
    return values


def predict_closing_probability(
    market: str,
    *,
    pre_probability: float,
    overround: float | None,
    disagreement: float | None,
    book_count: float,
    league: str,
    selection_kind: str,
) -> float | None:
    """Predicted closing fair probability, or None when no gated model."""

    model = steam_market_model(market)
    if model is None:
        return None
    coefficients = model["coefficients"]
    normalization = model["normalization"]
    features = steam_feature_values(
        pre_probability=pre_probability,
        overround=overround,
        disagreement=disagreement,
        book_count=book_count,
        league=league,
        selection_kind=selection_kind,
    )

    drift = float(model.get("intercept", 0.0))
    for name, weight in coefficients.items():
        stats = normalization.get(name)
        if not isinstance(stats, dict):
            continue
        mean = float(stats.get("mean", 0.0))
        std = max(float(stats.get("std", 1.0)), 1e-9)
        missing = float(stats.get("missingValue", mean))
        raw = features.get(name)
        value = float(raw) if isinstance(raw, (int, float)) else missing
        drift += float(weight) * ((value - mean) / std)

    return min(max(_sigmoid(_logit(pre_probability) + drift), PROB_FLOOR), 1 - PROB_FLOOR)

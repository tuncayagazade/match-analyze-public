"""Walk-forward evaluation, value/CLV simulation, and promotion gates.

Every model is judged out-of-fold on the same rows as its baselines:
- required gate baseline: the de-vigged pre-closing market,
- reported reference: the de-vigged closing market (the hardest target).

Folds are whole seasons; training data is strictly earlier seasons, so no
match ever influences a prediction made for it or for anything before it.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from ml_app.training.market_stack import (
    StackModel,
    binary_feature_table,
    fit_stack_model,
    winner_feature_table,
)
from ml_app.training.tilt import TiltModel, fit_binary_tilt, fit_winner_tilt

WINNER_CLASSES = ["home", "draw", "away"]


# ---------------------------------------------------------------------------
# Metrics


def multiclass_metrics(probs: np.ndarray, outcomes: np.ndarray, *, bins: int = 10) -> dict:
    n = len(outcomes)
    if n == 0:
        return {"sampleSize": 0}
    probs = np.clip(probs, 1e-9, 1.0)
    probs = probs / probs.sum(axis=1, keepdims=True)
    onehot = np.eye(probs.shape[1])[outcomes]
    log_loss = float(-np.log(probs[np.arange(n), outcomes]).mean())
    brier = float(((probs - onehot) ** 2).sum(axis=1).mean())

    confidence = probs.max(axis=1)
    predicted = probs.argmax(axis=1)
    correct = (predicted == outcomes).astype(float)
    bin_index = np.minimum((confidence * bins).astype(int), bins - 1)
    ece = 0.0
    bin_rows = []
    for b in range(bins):
        mask = bin_index == b
        count = int(mask.sum())
        if count == 0:
            continue
        avg_conf = float(confidence[mask].mean())
        accuracy = float(correct[mask].mean())
        ece += abs(avg_conf - accuracy) * count
        bin_rows.append(
            {
                "lower": b / bins,
                "upper": (b + 1) / bins,
                "count": count,
                "averageConfidence": round(avg_conf, 4),
                "accuracy": round(accuracy, 4),
            }
        )
    return {
        "sampleSize": n,
        "logLoss": round(log_loss, 4),
        "brierScore": round(brier, 4),
        "expectedCalibrationError": round(ece / n, 4),
        "accuracyTopClass": round(float(correct.mean()), 4),
        "bins": bin_rows,
    }


def binary_metrics(probs: np.ndarray, outcomes: np.ndarray, *, bins: int = 10) -> dict:
    n = len(outcomes)
    if n == 0:
        return {"sampleSize": 0}
    p = np.clip(np.asarray(probs, dtype=float), 1e-9, 1 - 1e-9)
    y = np.asarray(outcomes, dtype=float)
    log_loss = float(-(y * np.log(p) + (1 - y) * np.log(1 - p)).mean())
    brier = float(((p - y) ** 2).mean())

    confidence = np.maximum(p, 1 - p)
    predicted = (p >= 0.5).astype(float)
    correct = (predicted == y).astype(float)
    bin_index = np.minimum((confidence * bins).astype(int), bins - 1)
    ece = 0.0
    for b in range(bins):
        mask = bin_index == b
        count = int(mask.sum())
        if count == 0:
            continue
        ece += abs(float(confidence[mask].mean()) - float(correct[mask].mean())) * count
    return {
        "sampleSize": n,
        "logLoss": round(log_loss, 4),
        "brierScore": round(brier, 4),
        "expectedCalibrationError": round(ece / n, 4),
        "accuracyTopClass": round(float(correct.mean()), 4),
    }


def skill(model_score: float, baseline_score: float) -> float:
    if baseline_score <= 1e-12:
        return 0.0
    return round(float(np.clip(1 - model_score / baseline_score, -1.0, 1.0)), 4)


# ---------------------------------------------------------------------------
# Walk-forward engine


@dataclass
class WalkForwardResult:
    frame_index: np.ndarray = field(default_factory=lambda: np.array([], dtype=int))
    winner_probs: np.ndarray | None = None
    winner_probs_no_market: np.ndarray | None = None
    winner_probs_tilt: np.ndarray | None = None
    over25_probs: np.ndarray | None = None
    over25_probs_no_market: np.ndarray | None = None
    over25_probs_tilt: np.ndarray | None = None
    btts_probs: np.ndarray | None = None
    btts_probs_no_market: np.ndarray | None = None
    btts_probs_tilt: np.ndarray | None = None
    winner_tilt_magnitudes: np.ndarray | None = None
    over25_tilt_magnitudes: np.ndarray | None = None
    btts_tilt_magnitudes: np.ndarray | None = None
    fold_seasons: list[int] = field(default_factory=list)
    final_models: dict[str, StackModel] = field(default_factory=dict)
    final_tilt_models: dict[str, TiltModel] = field(default_factory=dict)


def run_walk_forward(
    frame: pd.DataFrame,
    *,
    min_train_rows: int = 20000,
    regularization_c: float = 1.0,
) -> WalkForwardResult:
    eligible = frame["target_winner"].to_numpy() >= 0
    has_market = (
        frame["pre_p_home"].notna() & frame["pre_p_draw"].notna() & frame["pre_p_away"].notna()
    ).to_numpy()
    market_rows = eligible & has_market

    seasons = frame["season"].to_numpy()
    season_values = sorted(set(seasons[market_rows]))

    winner_market = winner_feature_table(frame, include_market=True)
    winner_plain = winner_feature_table(frame, include_market=False)
    over_market = binary_feature_table(frame, "over25", include_market=True)
    over_plain = binary_feature_table(frame, "over25", include_market=False)
    btts_market = binary_feature_table(frame, "btts", include_market=True)
    btts_plain = binary_feature_table(frame, "btts", include_market=False)

    # Tilt variants: market enters as a fixed offset, so the market logit
    # features are dropped and everything else learns a bounded correction.
    winner_tilt_table = winner_market.drop(columns=["mkt_logit_home", "mkt_logit_away"])
    over_tilt_table = over_market.drop(columns=["mkt_logit"])
    btts_tilt_table = btts_market.drop(columns=["mkt_logit"])
    pre_market_probs = np.column_stack(
        [
            frame["pre_p_home"].to_numpy(float),
            frame["pre_p_draw"].to_numpy(float),
            frame["pre_p_away"].to_numpy(float),
        ]
    )
    pre_over_probs = frame["pre_p_over25"].to_numpy(float)
    pre_btts_probs = frame["pre_p_btts"].to_numpy(float)

    y_winner = frame["target_winner"].to_numpy()
    y_over = frame["target_over25"].to_numpy()
    y_btts = frame["target_btts"].to_numpy()
    over_market_available = frame["pre_p_over25"].notna().to_numpy()
    btts_market_available = frame["pre_p_btts"].notna().to_numpy()

    n = len(frame)
    result = WalkForwardResult()
    winner_oof = np.full((n, 3), np.nan)
    winner_plain_oof = np.full((n, 3), np.nan)
    winner_tilt_oof = np.full((n, 3), np.nan)
    winner_tilt_mag = np.full(n, np.nan)
    over_oof = np.full(n, np.nan)
    over_plain_oof = np.full(n, np.nan)
    over_tilt_oof = np.full(n, np.nan)
    over_tilt_mag = np.full(n, np.nan)
    btts_oof = np.full(n, np.nan)
    btts_plain_oof = np.full(n, np.nan)
    btts_tilt_oof = np.full(n, np.nan)
    btts_tilt_mag = np.full(n, np.nan)

    for season in season_values:
        train_mask = market_rows & (seasons < season)
        test_mask = market_rows & (seasons == season)
        if train_mask.sum() < min_train_rows or test_mask.sum() == 0:
            continue
        result.fold_seasons.append(int(season))

        winner_model = fit_stack_model(
            winner_market.loc[train_mask],
            y_winner[train_mask],
            classes=WINNER_CLASSES,
            regularization_c=regularization_c,
        )
        winner_oof[test_mask] = winner_model.predict_proba(winner_market.loc[test_mask])

        winner_plain_model = fit_stack_model(
            winner_plain.loc[train_mask],
            y_winner[train_mask],
            classes=WINNER_CLASSES,
            regularization_c=regularization_c,
        )
        winner_plain_oof[test_mask] = winner_plain_model.predict_proba(winner_plain.loc[test_mask])

        winner_tilt_model = fit_winner_tilt(
            winner_tilt_table.loc[train_mask],
            pre_market_probs[train_mask],
            y_winner[train_mask],
        )
        winner_tilt_oof[test_mask] = winner_tilt_model.winner_probs(
            winner_tilt_table.loc[test_mask], pre_market_probs[test_mask]
        )
        winner_tilt_mag[test_mask] = np.abs(
            winner_tilt_model.tilt_values(winner_tilt_table.loc[test_mask])
        ).max(axis=1)

        over_train = train_mask & over_market_available & np.isfinite(y_over)
        over_test = test_mask & over_market_available & np.isfinite(y_over)
        if over_train.sum() >= min_train_rows // 4 and over_test.sum() > 0:
            over_model = fit_stack_model(
                over_market.loc[over_train],
                y_over[over_train].astype(int),
                classes=["no", "yes"],
                regularization_c=regularization_c,
            )
            over_oof[over_test] = over_model.predict_proba(over_market.loc[over_test])[:, 1]

            over_tilt_model = fit_binary_tilt(
                over_tilt_table.loc[over_train],
                pre_over_probs[over_train],
                y_over[over_train],
                market="over25",
            )
            over_tilt_oof[over_test] = over_tilt_model.binary_probs(
                over_tilt_table.loc[over_test], pre_over_probs[over_test]
            )
            over_tilt_mag[over_test] = np.abs(
                over_tilt_model.tilt_values(over_tilt_table.loc[over_test])[:, 0]
            )

        over_plain_train = train_mask & np.isfinite(y_over)
        over_plain_test = test_mask & np.isfinite(y_over)
        if over_plain_train.sum() >= min_train_rows // 4 and over_plain_test.sum() > 0:
            over_plain_model = fit_stack_model(
                over_plain.loc[over_plain_train],
                y_over[over_plain_train].astype(int),
                classes=["no", "yes"],
                regularization_c=regularization_c,
            )
            over_plain_oof[over_plain_test] = over_plain_model.predict_proba(
                over_plain.loc[over_plain_test]
            )[:, 1]

        btts_train = train_mask & btts_market_available & np.isfinite(y_btts)
        btts_test = test_mask & btts_market_available & np.isfinite(y_btts)
        if btts_train.sum() >= 4000 and btts_test.sum() > 0:
            btts_model = fit_stack_model(
                btts_market.loc[btts_train],
                y_btts[btts_train].astype(int),
                classes=["no", "yes"],
                regularization_c=regularization_c,
            )
            btts_oof[btts_test] = btts_model.predict_proba(btts_market.loc[btts_test])[:, 1]

            btts_tilt_model = fit_binary_tilt(
                btts_tilt_table.loc[btts_train],
                pre_btts_probs[btts_train],
                y_btts[btts_train],
                market="btts",
            )
            btts_tilt_oof[btts_test] = btts_tilt_model.binary_probs(
                btts_tilt_table.loc[btts_test], pre_btts_probs[btts_test]
            )
            btts_tilt_mag[btts_test] = np.abs(
                btts_tilt_model.tilt_values(btts_tilt_table.loc[btts_test])[:, 0]
            )

        btts_plain_train = train_mask & np.isfinite(y_btts)
        btts_plain_test = test_mask & np.isfinite(y_btts)
        if btts_plain_train.sum() >= 4000 and btts_plain_test.sum() > 0:
            btts_plain_model = fit_stack_model(
                btts_plain.loc[btts_plain_train],
                y_btts[btts_plain_train].astype(int),
                classes=["no", "yes"],
                regularization_c=regularization_c,
            )
            btts_plain_oof[btts_plain_test] = btts_plain_model.predict_proba(
                btts_plain.loc[btts_plain_test]
            )[:, 1]

    # Final models on all eligible market rows (for the runtime artifact).
    if market_rows.sum() >= min_train_rows:
        result.final_models["winner"] = fit_stack_model(
            winner_market.loc[market_rows],
            y_winner[market_rows],
            classes=WINNER_CLASSES,
            regularization_c=regularization_c,
        )
        over_all = market_rows & over_market_available & np.isfinite(y_over)
        if over_all.sum() >= 5000:
            result.final_models["over25"] = fit_stack_model(
                over_market.loc[over_all],
                y_over[over_all].astype(int),
                classes=["no", "yes"],
                regularization_c=regularization_c,
            )
        btts_all = market_rows & btts_market_available & np.isfinite(y_btts)
        if btts_all.sum() >= 5000:
            result.final_models["btts"] = fit_stack_model(
                btts_market.loc[btts_all],
                y_btts[btts_all].astype(int),
                classes=["no", "yes"],
                regularization_c=regularization_c,
            )
        result.final_models["winner_no_market"] = fit_stack_model(
            winner_plain.loc[market_rows],
            y_winner[market_rows],
            classes=WINNER_CLASSES,
            regularization_c=regularization_c,
        )

        result.final_tilt_models["winner"] = fit_winner_tilt(
            winner_tilt_table.loc[market_rows],
            pre_market_probs[market_rows],
            y_winner[market_rows],
        )
        over_all = market_rows & over_market_available & np.isfinite(y_over)
        if over_all.sum() >= 5000:
            result.final_tilt_models["over25"] = fit_binary_tilt(
                over_tilt_table.loc[over_all],
                pre_over_probs[over_all],
                y_over[over_all],
                market="over25",
            )
        btts_all = market_rows & btts_market_available & np.isfinite(y_btts)
        if btts_all.sum() >= 5000:
            result.final_tilt_models["btts"] = fit_binary_tilt(
                btts_tilt_table.loc[btts_all],
                pre_btts_probs[btts_all],
                y_btts[btts_all],
                market="btts",
            )

    result.frame_index = np.arange(n)
    result.winner_probs = winner_oof
    result.winner_probs_no_market = winner_plain_oof
    result.winner_probs_tilt = winner_tilt_oof
    result.winner_tilt_magnitudes = winner_tilt_mag
    result.over25_probs = over_oof
    result.over25_probs_no_market = over_plain_oof
    result.over25_probs_tilt = over_tilt_oof
    result.over25_tilt_magnitudes = over_tilt_mag
    result.btts_probs = btts_oof
    result.btts_probs_no_market = btts_plain_oof
    result.btts_probs_tilt = btts_tilt_oof
    result.btts_tilt_magnitudes = btts_tilt_mag
    return result


# ---------------------------------------------------------------------------
# Report assembly


def market_probs_from_frame(frame: pd.DataFrame, phase: str) -> np.ndarray:
    return np.column_stack(
        [
            frame[f"{phase}_p_home"].to_numpy(float),
            frame[f"{phase}_p_draw"].to_numpy(float),
            frame[f"{phase}_p_away"].to_numpy(float),
        ]
    )


def summarize_winner(
    frame: pd.DataFrame, oof_probs: np.ndarray, *, label: str
) -> dict:
    """Model vs pre/close market on exactly the rows the model predicted."""

    outcomes = frame["target_winner"].to_numpy()
    predicted = np.isfinite(oof_probs).all(axis=1) & (outcomes >= 0)
    pre = market_probs_from_frame(frame, "pre")
    close = market_probs_from_frame(frame, "close")
    pre_available = np.isfinite(pre).all(axis=1)
    close_available = np.isfinite(close).all(axis=1)

    rows = predicted & pre_available
    model_metrics = multiclass_metrics(oof_probs[rows], outcomes[rows])
    pre_metrics = multiclass_metrics(pre[rows] / pre[rows].sum(axis=1, keepdims=True), outcomes[rows])

    close_rows = predicted & close_available
    model_close = multiclass_metrics(oof_probs[close_rows], outcomes[close_rows])
    close_metrics = multiclass_metrics(
        close[close_rows] / close[close_rows].sum(axis=1, keepdims=True), outcomes[close_rows]
    )

    per_season = []
    seasons = frame["season"].to_numpy()
    for season in sorted(set(seasons[rows])):
        season_rows = rows & (seasons == season)
        season_model = multiclass_metrics(oof_probs[season_rows], outcomes[season_rows])
        season_market = multiclass_metrics(
            pre[season_rows] / pre[season_rows].sum(axis=1, keepdims=True), outcomes[season_rows]
        )
        per_season.append(
            {
                "season": int(season),
                "sampleSize": season_model["sampleSize"],
                "modelLogLoss": season_model["logLoss"],
                "marketLogLoss": season_market["logLoss"],
                "logLossSkillVsPreMarket": skill(season_model["logLoss"], season_market["logLoss"]),
                "brierSkillVsPreMarket": skill(season_model["brierScore"], season_market["brierScore"]),
            }
        )

    return {
        "label": label,
        "vsPreMarket": {
            "model": model_metrics,
            "market": pre_metrics,
            "logLossSkill": skill(model_metrics.get("logLoss", 0), pre_metrics.get("logLoss", 0)),
            "brierSkill": skill(model_metrics.get("brierScore", 0), pre_metrics.get("brierScore", 0)),
        },
        "vsClosingMarket": {
            "model": model_close,
            "market": close_metrics,
            "logLossSkill": skill(model_close.get("logLoss", 0), close_metrics.get("logLoss", 0)),
            "brierSkill": skill(model_close.get("brierScore", 0), close_metrics.get("brierScore", 0)),
        },
        "perSeason": per_season,
    }


def summarize_binary(
    frame: pd.DataFrame,
    oof_probs: np.ndarray,
    market: str,
    *,
    label: str,
) -> dict:
    target_column = f"target_{market}"
    pre_column = f"pre_p_{market}"
    close_column = f"close_p_{market}"
    outcomes = frame[target_column].to_numpy(float)
    pre = frame[pre_column].to_numpy(float)
    close = frame[close_column].to_numpy(float)

    predicted = np.isfinite(oof_probs) & np.isfinite(outcomes)
    rows = predicted & np.isfinite(pre)
    close_rows = predicted & np.isfinite(close)

    model_metrics = binary_metrics(oof_probs[rows], outcomes[rows])
    market_metrics = binary_metrics(pre[rows], outcomes[rows])
    model_close = binary_metrics(oof_probs[close_rows], outcomes[close_rows])
    close_metrics = binary_metrics(close[close_rows], outcomes[close_rows])

    return {
        "label": label,
        "vsPreMarket": {
            "model": model_metrics,
            "market": market_metrics,
            "logLossSkill": skill(model_metrics.get("logLoss", 0), market_metrics.get("logLoss", 0)),
            "brierSkill": skill(model_metrics.get("brierScore", 0), market_metrics.get("brierScore", 0)),
        },
        "vsClosingMarket": {
            "model": model_close,
            "market": close_metrics,
            "logLossSkill": skill(model_close.get("logLoss", 0), close_metrics.get("logLoss", 0)),
            "brierSkill": skill(model_close.get("brierScore", 0), close_metrics.get("brierScore", 0)),
        },
    }


def build_gate(summary: dict, *, min_samples: int, ece_tolerance: float = 0.01) -> dict:
    model = summary["vsPreMarket"]["model"]
    market = summary["vsPreMarket"]["market"]
    sample_size = int(model.get("sampleSize", 0))
    brier_delta = round(float(market.get("brierScore", 0.0)) - float(model.get("brierScore", 0.0)), 6)
    logloss_delta = round(float(market.get("logLoss", 0.0)) - float(model.get("logLoss", 0.0)), 6)
    ece_delta = round(
        float(market.get("expectedCalibrationError", 0.0))
        - float(model.get("expectedCalibrationError", 0.0)),
        6,
    )
    reasons = []
    if sample_size < min_samples:
        reasons.append(f"sample {sample_size} below minimum {min_samples}")
    if brier_delta <= 0:
        reasons.append("no positive Brier delta vs pre-closing market")
    if logloss_delta <= 0:
        reasons.append("no positive log-loss delta vs pre-closing market")
    if ece_delta < -ece_tolerance:
        reasons.append("calibration regressed beyond tolerance")
    return {
        "passed": not reasons,
        "sampleSize": sample_size,
        "brierDelta": brier_delta,
        "logLossDelta": logloss_delta,
        "eceDelta": ece_delta,
        "reason": "; ".join(reasons)
        if reasons
        else "Out-of-fold model beat the same-row pre-closing market baseline.",
    }


# ---------------------------------------------------------------------------
# Value / CLV simulation


PRICE_SOURCES = ["b365", "pinn", "bfe"]
PINNACLE_STALE_CUTOFF = pd.Timestamp("2025-07-23T00:00:00Z")


def value_simulation(
    frame: pd.DataFrame,
    oof_probs: np.ndarray,
    *,
    thresholds: tuple[float, ...] = (0.02, 0.03, 0.05),
    fractional_kelly: float = 0.25,
    slippage_rate: float = 0.0,
) -> dict:
    outcomes = frame["target_winner"].to_numpy()
    close = market_probs_from_frame(frame, "close")
    predicted = np.isfinite(oof_probs).all(axis=1) & (outcomes >= 0)

    reports: dict[str, dict] = {}
    for source in PRICE_SOURCES:
        columns = [f"pre_1x2_{sel}_{source}" for sel in ("home", "draw", "away")]
        if not all(column in frame.columns for column in columns):
            continue
        prices = frame[columns].to_numpy(float)
        rows = predicted & np.isfinite(prices).all(axis=1)
        if source == "pinn":
            quality_column = "pre_1x2_source_quality_pinn"
            if quality_column not in frame.columns:
                quality_column = "pre_source_quality_pinn"
            if quality_column in frame.columns:
                rows &= ~frame[quality_column].fillna("").astype(str).str.startswith("excluded_").to_numpy()
            provider_column = "pre_1x2_provider_pinn"
            if provider_column not in frame.columns:
                provider_column = "pre_provider_pinn"
            football_data = (
                frame[provider_column].fillna("").astype(str).str.startswith("football-data-co-uk:").to_numpy()
                if provider_column in frame.columns
                else np.ones(len(frame), dtype=bool)
            )
            dates = pd.to_datetime(frame["date"], utc=True, errors="coerce")
            rows &= ~(football_data & (dates >= PINNACLE_STALE_CUTOFF).to_numpy())
        if rows.sum() == 0:
            continue

        executable_column = f"pre_1x2_is_executable_{source}"
        if executable_column not in frame.columns:
            executable_column = f"pre_is_executable_{source}"
        explicitly_executable = (
            frame[executable_column].astype(str).str.lower().eq("true").to_numpy()
            if executable_column in frame.columns
            else np.zeros(len(frame), dtype=bool)
        )
        commission_column = f"pre_1x2_commission_{source}"
        if commission_column not in frame.columns:
            commission_column = f"pre_commission_{source}"
        commissions = (
            pd.to_numeric(frame[commission_column], errors="coerce").fillna(0.0).to_numpy(float)
            if commission_column in frame.columns
            else np.zeros(len(frame))
        )

        edges = oof_probs[rows] * prices[rows] - 1.0
        best_selection = edges.argmax(axis=1)
        best_edge = edges.max(axis=1)
        taken_odds = prices[rows][np.arange(rows.sum()), best_selection]
        selected_model_probability = oof_probs[rows][np.arange(rows.sum()), best_selection]
        won = best_selection == outcomes[rows]
        close_rows = close[rows]
        with np.errstate(invalid="ignore", divide="ignore"):
            close_fair = np.where(
                np.isfinite(close_rows).all(axis=1)[:, None],
                close_rows / np.nansum(close_rows, axis=1, keepdims=True),
                np.nan,
            )
        close_prob_taken = close_fair[np.arange(rows.sum()), best_selection]

        threshold_rows = {}
        for threshold in thresholds:
            bet_mask = best_edge > threshold
            bets = int(bet_mask.sum())
            if bets == 0:
                threshold_rows[str(threshold)] = {"bets": 0}
                continue
            row_indices = np.flatnonzero(rows)
            selected_commission = np.clip(commissions[row_indices][bet_mask], 0.0, 0.25)
            net_win = (taken_odds[bet_mask] - 1.0) * (1.0 - selected_commission)
            returns = np.where(won[bet_mask], net_win, -1.0) - slippage_rate
            clv_values = taken_odds[bet_mask] * close_prob_taken[bet_mask] - 1.0
            clv_known = np.isfinite(clv_values)
            odds_net = np.maximum(taken_odds[bet_mask] - 1.0, 1e-9)
            raw_kelly = np.clip(best_edge[bet_mask] / odds_net, 0.0, 1.0)
            stakes = fractional_kelly * raw_kelly
            win_growth = np.log(
                np.maximum(1.0 + stakes * (net_win - slippage_rate), 1e-9)
            )
            loss_growth = np.log(np.maximum(1.0 + stakes * (-1.0 - slippage_rate), 1e-9))
            expected_log_growth = (
                selected_model_probability[bet_mask] * win_growth
                + (1.0 - selected_model_probability[bet_mask]) * loss_growth
            )
            threshold_rows[str(threshold)] = {
                "bets": bets,
                "explicitlyExecutableBets": int(
                    explicitly_executable[row_indices][bet_mask].sum()
                ),
                "hitRate": round(float(won[bet_mask].mean()), 4),
                "roiFlat": round(float(returns.mean()), 4),
                "fractionalKellyExpectedLogGrowth": round(
                    float(expected_log_growth.mean()), 6
                ),
                "averageEdge": round(float(best_edge[bet_mask].mean()), 4),
                "averageOdds": round(float(taken_odds[bet_mask].mean()), 4),
                "clvSampleSize": int(clv_known.sum()),
                "clvMean": round(float(clv_values[clv_known].mean()), 4) if clv_known.any() else None,
                "clvHitRate": round(float((clv_values[clv_known] > 0).mean()), 4)
                if clv_known.any()
                else None,
            }
        reports[source] = {
            "rows": int(rows.sum()),
            "explicitlyExecutableRows": int((rows & explicitly_executable).sum()),
            "executionEvidence": "explicit" if (rows & explicitly_executable).any() else "historical_quote_unverified",
            "commissionAndSlippage": {
                "commissionFromSnapshotMetadata": True,
                "assumedSlippageRate": slippage_rate,
                "fractionalKelly": fractional_kelly,
            },
            "thresholds": threshold_rows,
        }
    return reports


# ---------------------------------------------------------------------------
# Odds-space kNN retest (Phase D evidence at full scale)


def knn_retest(
    frame: pd.DataFrame,
    *,
    eval_seasons: list[int],
    k: int = 300,
    kernel_ess: int = 24,
) -> dict:
    from sklearn.neighbors import KDTree

    pre = market_probs_from_frame(frame, "pre")
    outcomes = frame["target_winner"].to_numpy()
    seasons = frame["season"].to_numpy()
    usable = np.isfinite(pre).all(axis=1) & (outcomes >= 0)

    eval_mask = usable & np.isin(seasons, eval_seasons)
    if eval_mask.sum() == 0:
        return {"status": "skipped", "reason": "no evaluation rows"}

    empirical_rows = []
    kernel_rows = []
    market_rows_list = []
    outcome_rows = []

    for season in eval_seasons:
        train = usable & (seasons < season)
        test = usable & (seasons == season)
        if train.sum() < 1000 or test.sum() == 0:
            continue
        tree = KDTree(pre[train])
        train_outcomes = outcomes[train]
        k_eff = min(k, train.sum())
        distances, indices = tree.query(pre[test], k=k_eff)

        neighbor_outcomes = train_outcomes[indices]
        empirical = np.stack(
            [(neighbor_outcomes == c).mean(axis=1) for c in range(3)], axis=1
        )

        bandwidth = np.maximum(distances[:, min(kernel_ess, k_eff - 1)], 1e-4)[:, None]
        weights = np.exp(-0.5 * (distances / bandwidth) ** 2)
        kernel = np.stack(
            [
                np.where(neighbor_outcomes == c, weights, 0.0).sum(axis=1) / weights.sum(axis=1)
                for c in range(3)
            ],
            axis=1,
        )

        empirical_rows.append(empirical)
        kernel_rows.append(kernel)
        market_rows_list.append(pre[test] / pre[test].sum(axis=1, keepdims=True))
        outcome_rows.append(outcomes[test])

    if not outcome_rows:
        return {"status": "skipped", "reason": "insufficient training history"}

    empirical_all = np.vstack(empirical_rows)
    kernel_all = np.vstack(kernel_rows)
    market_all = np.vstack(market_rows_list)
    outcomes_all = np.concatenate(outcome_rows)

    market_metrics = multiclass_metrics(market_all, outcomes_all)
    empirical_metrics = multiclass_metrics(np.clip(empirical_all, 1e-4, 1), outcomes_all)
    kernel_metrics = multiclass_metrics(np.clip(kernel_all, 1e-4, 1), outcomes_all)
    return {
        "status": "completed",
        "sampleSize": int(len(outcomes_all)),
        "market": market_metrics,
        "empiricalTopK": {
            **empirical_metrics,
            "brierSkillVsMarket": skill(empirical_metrics["brierScore"], market_metrics["brierScore"]),
            "logLossSkillVsMarket": skill(empirical_metrics["logLoss"], market_metrics["logLoss"]),
        },
        "gaussianKernel": {
            **kernel_metrics,
            "brierSkillVsMarket": skill(kernel_metrics["brierScore"], market_metrics["brierScore"]),
            "logLossSkillVsMarket": skill(kernel_metrics["logLoss"], market_metrics["logLoss"]),
        },
    }


# ---------------------------------------------------------------------------
# Odds-hidden slice (the no-odds path finally gets a baseline)


def odds_hidden_summary(frame: pd.DataFrame, walk: "WalkForwardResult") -> dict:
    outcomes = frame["target_winner"].to_numpy()
    probs = walk.winner_probs_no_market
    if probs is None:
        return {"status": "skipped"}
    predicted = np.isfinite(probs).all(axis=1) & (outcomes >= 0)
    if predicted.sum() == 0:
        return {"status": "skipped"}

    seasons = frame["season"].to_numpy()
    leagues = frame["league"].to_numpy()
    climatology = np.full((len(frame), 3), np.nan)
    counts: dict[str, np.ndarray] = {}
    order = np.arange(len(frame))
    for i in order:
        league = leagues[i]
        tally = counts.setdefault(league, np.ones(3))
        climatology[i] = tally / tally.sum()
        outcome = outcomes[i]
        if outcome >= 0:
            tally[outcome] += 1.0

    model_metrics = multiclass_metrics(probs[predicted], outcomes[predicted])
    climatology_metrics = multiclass_metrics(climatology[predicted], outcomes[predicted])
    pre = market_probs_from_frame(frame, "pre")
    market_reference = multiclass_metrics(
        pre[predicted] / pre[predicted].sum(axis=1, keepdims=True), outcomes[predicted]
    )
    return {
        "status": "completed",
        "note": "Ratings-only model scored on market rows with the market hidden; market shown for reference only.",
        "model": model_metrics,
        "climatology": climatology_metrics,
        "marketReference": market_reference,
        "brierSkillVsClimatology": skill(
            model_metrics["brierScore"], climatology_metrics["brierScore"]
        ),
        "logLossSkillVsClimatology": skill(
            model_metrics["logLoss"], climatology_metrics["logLoss"]
        ),
        "brierGapToMarket": round(
            float(model_metrics["brierScore"]) - float(market_reference["brierScore"]), 4
        ),
    }

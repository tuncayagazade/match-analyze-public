"""Closing-line (steam) model: predict the CLOSING fair probability from the
pre-closing market state.

Why: expected CLV currently assumes the closing fair equals today's consensus
fair. Markets drift systematically between the early lines and the close
(favorite-longshot drift, overround compression), so a model that predicts
the close should rank value bets better than the identity assumption.

Design constraints:
- Features must be computable at runtime inside the explanation service from
  captured snapshots alone: the selection's pre fair logit, price level,
  overround, cross-book disagreement, book count, and league group. No
  ratings, no history joins.
- The model is a plain ridge regression on the logit drift
  (logit(close_fair) - logit(pre_fair)), fitted in closed form with numpy and
  serialized as coefficients + normalization so the runtime scores it in pure
  Python.
- Gate: out-of-fold RMSE (probability scale) must beat the identity baseline
  ("closing = pre consensus") and the model's expected CLV must correlate
  with realized CLV at least as well as the static formula. Otherwise the
  artifact reports failure and the runtime keeps the static computation.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from ml_app.training.dataset import LEAGUE_GROUP_ORDER

PROB_FLOOR = 1e-3
WINNER_SELECTIONS = ("home", "draw", "away")


def logit(values: np.ndarray) -> np.ndarray:
    p = np.clip(np.asarray(values, dtype=float), PROB_FLOOR, 1 - PROB_FLOOR)
    return np.log(p / (1 - p))


def sigmoid(values: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.asarray(values, dtype=float)))


STEAM_FEATURES = [
    "pre_logit",
    "pre_prob",
    "longshot",  # 1/pre_prob, the classic favorite-longshot axis
    "overround",
    "disagreement",
    "book_count",
    "is_draw",
    "is_away",
    "is_over",
]
LEAGUE_FEATURES = [f"league_{group}" for group in LEAGUE_GROUP_ORDER[:-1]]
ALL_FEATURES = STEAM_FEATURES + LEAGUE_FEATURES


def steam_feature_rows(
    pre_prob: np.ndarray,
    overround: np.ndarray,
    disagreement: np.ndarray,
    book_count: np.ndarray,
    league_group: np.ndarray,
    *,
    selection_kind: str,
) -> pd.DataFrame:
    pre_prob = np.clip(np.asarray(pre_prob, dtype=float), PROB_FLOOR, 1 - PROB_FLOOR)
    features = {
        "pre_logit": logit(pre_prob),
        "pre_prob": pre_prob,
        "longshot": 1.0 / pre_prob,
        "overround": np.asarray(overround, dtype=float),
        "disagreement": np.asarray(disagreement, dtype=float),
        "book_count": np.asarray(book_count, dtype=float),
        "is_draw": np.full(len(pre_prob), 1.0 if selection_kind == "draw" else 0.0),
        "is_away": np.full(len(pre_prob), 1.0 if selection_kind == "away" else 0.0),
        "is_over": np.full(len(pre_prob), 1.0 if selection_kind == "over" else 0.0),
    }
    for group in LEAGUE_GROUP_ORDER[:-1]:
        features[f"league_{group}"] = (np.asarray(league_group) == group).astype(float)
    return pd.DataFrame(features)


@dataclass
class SteamModel:
    feature_names: list[str]
    medians: np.ndarray
    means: np.ndarray
    stds: np.ndarray
    coefficients: np.ndarray  # (f,)
    intercept: float
    ridge_lambda: float

    def predict_drift(self, table: pd.DataFrame) -> np.ndarray:
        x = table[self.feature_names].to_numpy(float)
        missing = ~np.isfinite(x)
        if missing.any():
            x = np.where(missing, np.broadcast_to(self.medians, x.shape), x)
        z = (x - self.means) / self.stds
        return z @ self.coefficients + self.intercept

    def predict_close_prob(self, table: pd.DataFrame, pre_prob: np.ndarray) -> np.ndarray:
        drift = self.predict_drift(table)
        return sigmoid(logit(pre_prob) + drift)

    def to_artifact(self) -> dict:
        return {
            "modelType": "steam_logit_drift_v1",
            "features": list(self.feature_names),
            "normalization": {
                name: {
                    "mean": float(self.means[j]),
                    "std": float(self.stds[j]),
                    "missingValue": float(self.medians[j]),
                }
                for j, name in enumerate(self.feature_names)
            },
            "coefficients": {
                name: float(self.coefficients[j]) for j, name in enumerate(self.feature_names)
            },
            "intercept": float(self.intercept),
            "regularization": {"kind": "l2", "lambda": float(self.ridge_lambda)},
        }


def fit_steam_model(table: pd.DataFrame, drift: np.ndarray, *, ridge_lambda: float = 8.0) -> SteamModel:
    x = table.to_numpy(float)
    finite = np.isfinite(x)
    medians = np.zeros(x.shape[1])
    for j in range(x.shape[1]):
        column = x[finite[:, j], j]
        medians[j] = np.median(column) if column.size else 0.0
    x = np.where(finite, x, np.broadcast_to(medians, x.shape))

    means = x.mean(axis=0)
    stds = x.std(axis=0)
    stds = np.where(stds < 1e-9, 1.0, stds)
    z = (x - means) / stds

    design = np.column_stack([z, np.ones(len(z))])
    penalty = np.full(design.shape[1], ridge_lambda)
    penalty[-1] = 1e-8  # unregularized intercept
    gram = design.T @ design + np.diag(penalty)
    solution = np.linalg.solve(gram, design.T @ np.asarray(drift, dtype=float))

    return SteamModel(
        feature_names=list(table.columns),
        medians=medians,
        means=means,
        stds=stds,
        coefficients=solution[:-1],
        intercept=float(solution[-1]),
        ridge_lambda=ridge_lambda,
    )


# ---------------------------------------------------------------------------
# Dataset assembly (long format: one row per match-selection)


def build_winner_steam_frame(frame: pd.DataFrame) -> pd.DataFrame:
    """Rows for every match with BOTH pre and close 1x2 fair probabilities."""

    usable = (
        frame[[f"pre_p_{sel}" for sel in WINNER_SELECTIONS]].notna().all(axis=1)
        & frame[[f"close_p_{sel}" for sel in WINNER_SELECTIONS]].notna().all(axis=1)
    ).to_numpy()

    rows = []
    for selection in WINNER_SELECTIONS:
        sub = frame.loc[usable]
        table = steam_feature_rows(
            sub[f"pre_p_{selection}"].to_numpy(float),
            sub["pre_overround"].to_numpy(float),
            sub["pre_home_disagreement"].to_numpy(float),
            sub["pre_book_count"].to_numpy(float),
            sub["league_group"].to_numpy(),
            selection_kind=selection,
        )
        table["__season"] = sub["season"].to_numpy()
        table["__pre"] = sub[f"pre_p_{selection}"].to_numpy(float)
        table["__close"] = sub[f"close_p_{selection}"].to_numpy(float)
        table["__selection"] = selection
        table["__match_index"] = sub.index.to_numpy()
        rows.append(table)
    return pd.concat(rows, ignore_index=True)


def build_over25_steam_frame(frame: pd.DataFrame) -> pd.DataFrame:
    usable = (frame["pre_p_over25"].notna() & frame["close_p_over25"].notna()).to_numpy()
    sub = frame.loc[usable]
    table = steam_feature_rows(
        sub["pre_p_over25"].to_numpy(float),
        sub["pre_overround"].to_numpy(float),
        sub["pre_home_disagreement"].to_numpy(float),
        sub["pre_book_count"].to_numpy(float),
        sub["league_group"].to_numpy(),
        selection_kind="over",
    )
    table["__season"] = sub["season"].to_numpy()
    table["__pre"] = sub["pre_p_over25"].to_numpy(float)
    table["__close"] = sub["close_p_over25"].to_numpy(float)
    table["__selection"] = "over"
    table["__match_index"] = sub.index.to_numpy()
    return table


# ---------------------------------------------------------------------------
# Walk-forward evaluation


@dataclass
class SteamEvaluation:
    market: str
    sample_size: int
    fold_seasons: list[int]
    model_rmse: float
    baseline_rmse: float
    rmse_improvement: float
    drift_r2: float
    oof_predicted_close: np.ndarray  # aligned with the long frame
    final_model: SteamModel | None

    def to_report(self) -> dict:
        return {
            "market": self.market,
            "sampleSize": self.sample_size,
            "foldSeasons": self.fold_seasons,
            "modelRmse": round(self.model_rmse, 6),
            "baselineRmse": round(self.baseline_rmse, 6),
            "rmseImprovement": round(self.rmse_improvement, 6),
            "driftR2": round(self.drift_r2, 6),
        }


def walk_forward_steam(
    long_frame: pd.DataFrame,
    *,
    market: str,
    min_train_rows: int = 20000,
    ridge_lambda: float = 8.0,
) -> SteamEvaluation:
    seasons = long_frame["__season"].to_numpy()
    pre = long_frame["__pre"].to_numpy(float)
    close = long_frame["__close"].to_numpy(float)
    drift = logit(close) - logit(pre)
    features = long_frame[ALL_FEATURES]

    oof = np.full(len(long_frame), np.nan)
    fold_seasons: list[int] = []
    for season in sorted(set(seasons)):
        train = seasons < season
        test = seasons == season
        if train.sum() < min_train_rows or test.sum() == 0:
            continue
        fold_seasons.append(int(season))
        model = fit_steam_model(features.loc[train], drift[train], ridge_lambda=ridge_lambda)
        oof[test] = model.predict_close_prob(features.loc[test], pre[test])

    scored = np.isfinite(oof)
    model_rmse = float(np.sqrt(np.mean((oof[scored] - close[scored]) ** 2))) if scored.any() else float("nan")
    baseline_rmse = float(np.sqrt(np.mean((pre[scored] - close[scored]) ** 2))) if scored.any() else float("nan")
    drift_pred = logit(np.clip(oof[scored], PROB_FLOOR, 1 - PROB_FLOOR)) - logit(pre[scored])
    drift_true = drift[scored]
    denom = float(np.sum((drift_true - drift_true.mean()) ** 2))
    drift_r2 = float(1 - np.sum((drift_true - drift_pred) ** 2) / denom) if denom > 0 else 0.0

    final_model = (
        fit_steam_model(features, drift, ridge_lambda=ridge_lambda)
        if len(long_frame) >= min_train_rows
        else None
    )
    return SteamEvaluation(
        market=market,
        sample_size=int(scored.sum()),
        fold_seasons=fold_seasons,
        model_rmse=model_rmse,
        baseline_rmse=baseline_rmse,
        rmse_improvement=(baseline_rmse - model_rmse) / baseline_rmse if baseline_rmse > 0 else 0.0,
        drift_r2=drift_r2,
        oof_predicted_close=oof,
        final_model=final_model,
    )


# ---------------------------------------------------------------------------
# Value utility: does model-expected CLV track realized CLV better?


def clv_utility_report(
    frame: pd.DataFrame,
    winner_long: pd.DataFrame,
    oof_predicted_close: np.ndarray,
    *,
    price_source: str = "mmax",
) -> dict:
    """For every (match, selection) with a best price: compare
    expected CLV under the static assumption (close == pre consensus) vs the
    steam prediction, against realized CLV (close consensus). Reported as
    correlation, MAE, and the realized CLV of bets each basis would flag."""

    scored = np.isfinite(oof_predicted_close)
    if not scored.any():
        return {"status": "skipped", "reason": "no out-of-fold predictions"}

    match_index = winner_long["__match_index"].to_numpy()[scored]
    selections = winner_long["__selection"].to_numpy()[scored]
    pre = winner_long["__pre"].to_numpy(float)[scored]
    close = winner_long["__close"].to_numpy(float)[scored]
    predicted = oof_predicted_close[scored]

    price_columns = {
        sel: f"pre_1x2_{sel}_{price_source}" for sel in WINNER_SELECTIONS
    }
    if not all(column in frame.columns for column in price_columns.values()):
        return {"status": "skipped", "reason": f"missing {price_source} price columns"}

    prices = np.full(len(pre), np.nan)
    for sel in WINNER_SELECTIONS:
        mask = selections == sel
        prices[mask] = frame[price_columns[sel]].to_numpy(float)[match_index[mask]]

    priced = np.isfinite(prices)
    static_expected = prices[priced] * pre[priced] - 1
    model_expected = prices[priced] * predicted[priced] - 1
    realized = prices[priced] * close[priced] - 1

    def basis_stats(expected: np.ndarray) -> dict:
        flagged = expected > 0
        return {
            "correlationWithRealized": round(float(np.corrcoef(expected, realized)[0, 1]), 4),
            "maeVsRealized": round(float(np.mean(np.abs(expected - realized))), 6),
            "flaggedBets": int(flagged.sum()),
            "flaggedRealizedClvMean": round(float(realized[flagged].mean()), 6) if flagged.any() else None,
            "flaggedRealizedClvHitRate": round(float((realized[flagged] > 0).mean()), 4) if flagged.any() else None,
        }

    return {
        "status": "completed",
        "priceSource": price_source,
        "sampleSize": int(priced.sum()),
        "static": basis_stats(static_expected),
        "steamModel": basis_stats(model_expected),
    }


def build_steam_gate(evaluation: SteamEvaluation, utility: dict, *, min_samples: int = 20000) -> dict:
    reasons: list[str] = []
    if evaluation.sample_size < min_samples:
        reasons.append(f"sample {evaluation.sample_size} below minimum {min_samples}")
    if not (evaluation.rmse_improvement > 0.01):
        reasons.append("closing-probability RMSE improvement below 1% vs identity baseline")
    if utility.get("status") == "completed":
        static_corr = utility["static"]["correlationWithRealized"]
        model_corr = utility["steamModel"]["correlationWithRealized"]
        if model_corr < static_corr:
            reasons.append("expected-CLV correlation with realized CLV regressed vs static basis")
        static_hit = utility["static"]["flaggedRealizedClvHitRate"] or 0.0
        model_hit = utility["steamModel"]["flaggedRealizedClvHitRate"] or 0.0
        if model_hit + 0.005 < static_hit:
            reasons.append("flagged-bet realized CLV hit rate regressed vs static basis")
    return {
        "passed": not reasons,
        "sampleSize": evaluation.sample_size,
        "rmseImprovement": round(evaluation.rmse_improvement, 6),
        "reason": "; ".join(reasons)
        if reasons
        else "Steam model beat the identity baseline out-of-fold without utility regression.",
    }

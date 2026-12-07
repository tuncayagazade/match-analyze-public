"""Feature builders and the stacked market models.

The stacked model keeps the market as the backbone: de-vigged pre-closing
market logits enter as plain features, and everything else (fitted ratings,
form, schedule, market microstructure) learns a bounded tilt around them.
A ratings-only variant serves the odds-hidden slice (fixtures without any
captured market).

Artifacts are plain linear coefficients + normalization stats so the
runtime service can score them without scikit-learn.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from ml_app.training.dataset import LEAGUE_GROUP_ORDER, assert_no_target_columns

PROB_FLOOR = 1e-3
FEATURE_FAMILIES = (
    "form",
    "rating",
    "schedule",
    "league",
    "microstructure",
    "market_surprise",
    "market_surprise_v2",
)


def safe_log_ratio(numerator: pd.Series | np.ndarray, denominator: pd.Series | np.ndarray) -> np.ndarray:
    num = np.clip(np.asarray(numerator, dtype=float), PROB_FLOOR, 1 - PROB_FLOOR)
    den = np.clip(np.asarray(denominator, dtype=float), PROB_FLOOR, 1 - PROB_FLOOR)
    return np.log(num) - np.log(den)


def logit(values: pd.Series | np.ndarray) -> np.ndarray:
    p = np.clip(np.asarray(values, dtype=float), PROB_FLOOR, 1 - PROB_FLOOR)
    return np.log(p / (1 - p))


def context_feature_groups(frame: pd.DataFrame) -> dict[str, dict[str, np.ndarray]]:
    """Strictly pre-match features grouped for incremental-information tests."""

    home_form = frame["home_xg_for"].to_numpy(float) - frame["home_xg_against"].to_numpy(float)
    away_form = frame["away_xg_for"].to_numpy(float) - frame["away_xg_against"].to_numpy(float)
    groups: dict[str, dict[str, np.ndarray]] = {
        "form": {
            "form_xg_edge": home_form - away_form,
            "form_xg_total": (
                frame["home_xg_for"].to_numpy(float)
                + frame["away_xg_for"].to_numpy(float)
                + frame["home_xg_against"].to_numpy(float)
                + frame["away_xg_against"].to_numpy(float)
            )
            / 2.0,
            "strength_edge": frame["home_strength"].to_numpy(float)
            - frame["away_strength"].to_numpy(float),
            "form_sample_size": frame["form_sample_size"].to_numpy(float),
        },
        "schedule": {
            "rest_diff": np.clip(frame["home_rest_days"].to_numpy(float), 0, 30)
            - np.clip(frame["away_rest_days"].to_numpy(float), 0, 30),
            "congestion_diff": frame["home_matches_30d"].to_numpy(float)
            - frame["away_matches_30d"].to_numpy(float),
        },
        "rating": {
            "dc_experience": np.log1p(
                np.minimum(
                    frame["dc_home_matches"].to_numpy(float),
                    frame["dc_away_matches"].to_numpy(float),
                )
            )
        },
        "league": {},
    }
    for group in LEAGUE_GROUP_ORDER[:-1]:
        groups["league"][f"league_{group}"] = (frame["league_group"] == group).to_numpy(float)
    return groups


def shared_context_features(frame: pd.DataFrame) -> dict[str, np.ndarray]:
    features: dict[str, np.ndarray] = {}
    for group in context_feature_groups(frame).values():
        features.update(group)
    return features


def market_micro_features(frame: pd.DataFrame) -> dict[str, np.ndarray]:
    return {
        "pre_realbook_loo_dispersion": frame["pre_realbook_loo_dispersion"].to_numpy(float),
        "pre_realbook_count": frame["pre_realbook_count"].to_numpy(float),
        "pre_exchange_book_divergence": frame["pre_exchange_book_divergence"].to_numpy(float),
        "pre_movement_velocity": frame["pre_movement_velocity"].to_numpy(float),
        "pre_overround": frame["pre_overround"].to_numpy(float),
    }


def rating_features_winner(frame: pd.DataFrame) -> dict[str, np.ndarray]:
    return {
        "dc_logit_home": safe_log_ratio(frame["dc_p_home"], frame["dc_p_draw"]),
        "dc_logit_away": safe_log_ratio(frame["dc_p_away"], frame["dc_p_draw"]),
        "elo_diff": frame["elo_diff"].to_numpy(float) / 100.0,
        "elo_expected_home": logit(frame["elo_expected_home"]),
    }


def winner_offset_feature_table(
    frame: pd.DataFrame,
    *,
    feature_families: tuple[str, ...] = ("form",),
) -> pd.DataFrame:
    """Feature table for a fixed-coefficient market-offset winner model."""

    unknown = sorted(set(feature_families) - set(FEATURE_FAMILIES))
    if unknown:
        raise ValueError(f"Unknown feature families: {unknown}")
    groups = context_feature_groups(frame)
    features: dict[str, np.ndarray] = {}
    if "form" in feature_families:
        features.update(groups["form"])
    if "rating" in feature_families:
        features.update(rating_features_winner(frame))
        features.update(groups["rating"])
    if "schedule" in feature_families:
        features.update(groups["schedule"])
    if "league" in feature_families:
        features.update(groups["league"])
    if "microstructure" in feature_families:
        features.update(market_micro_features(frame))
    if "market_surprise" in feature_families:
        features.update(
            {
                "market_surprise_strength_edge": frame[
                    "market_surprise_strength_edge"
                ].to_numpy(float),
                "market_surprise_draw_mean": frame[
                    "market_surprise_draw_mean"
                ].to_numpy(float),
                "market_surprise_support": frame["market_surprise_support"].to_numpy(float),
            }
        )
    if "market_surprise_v2" in feature_families:
        features.update(
            {
                "market_surprise_v2_home_win": frame[
                    "market_surprise_v2_home_win"
                ].to_numpy(float),
                "market_surprise_v2_away_win": frame[
                    "market_surprise_v2_away_win"
                ].to_numpy(float),
                "market_surprise_v2_home_draw": frame[
                    "market_surprise_v2_home_draw"
                ].to_numpy(float),
                "market_surprise_v2_away_draw": frame[
                    "market_surprise_v2_away_draw"
                ].to_numpy(float),
                "market_surprise_v2_support": frame["market_surprise_support"].to_numpy(float),
            }
        )
    table = pd.DataFrame(features, index=frame.index)
    if table.shape[1] == 0:
        raise ValueError("An offset model needs at least one non-market feature family.")
    assert_no_target_columns(list(table.columns))
    return table


def binary_offset_feature_table(
    frame: pd.DataFrame,
    market: str,
    *,
    feature_families: tuple[str, ...] = ("form",),
) -> pd.DataFrame:
    """Feature-family table for a fixed-offset binary market model."""

    unknown = sorted(set(feature_families) - set(FEATURE_FAMILIES))
    if unknown:
        raise ValueError(f"Unknown feature families: {unknown}")
    if market == "over25":
        rating_column = "dc_p_over25"
    elif market == "btts":
        rating_column = "dc_p_btts"
    else:
        raise ValueError(f"Unsupported binary market: {market}")
    groups = context_feature_groups(frame)
    features: dict[str, np.ndarray] = {}
    if "form" in feature_families:
        features.update(groups["form"])
    if "rating" in feature_families:
        features.update(
            {
                "rating_logit": logit(frame[rating_column]),
                "dc_total_lambda": frame["dc_lambda_home"].to_numpy(float)
                + frame["dc_lambda_away"].to_numpy(float),
                "dc_lambda_edge": frame["dc_lambda_home"].to_numpy(float)
                - frame["dc_lambda_away"].to_numpy(float),
            }
        )
        features.update(groups["rating"])
    if "schedule" in feature_families:
        features.update(groups["schedule"])
    if "league" in feature_families:
        features.update(groups["league"])
    if "microstructure" in feature_families:
        features.update(market_micro_features(frame))
    if "market_surprise" in feature_families:
        features.update(
            {
                "market_surprise_strength_edge": frame[
                    "market_surprise_strength_edge"
                ].to_numpy(float),
                "market_surprise_draw_mean": frame[
                    "market_surprise_draw_mean"
                ].to_numpy(float),
                "market_surprise_support": frame["market_surprise_support"].to_numpy(float),
            }
        )
    if "market_surprise_v2" in feature_families:
        features.update(
            {
                "market_surprise_v2_home_win": frame[
                    "market_surprise_v2_home_win"
                ].to_numpy(float),
                "market_surprise_v2_away_win": frame[
                    "market_surprise_v2_away_win"
                ].to_numpy(float),
                "market_surprise_v2_home_draw": frame[
                    "market_surprise_v2_home_draw"
                ].to_numpy(float),
                "market_surprise_v2_away_draw": frame[
                    "market_surprise_v2_away_draw"
                ].to_numpy(float),
                "market_surprise_v2_support": frame["market_surprise_support"].to_numpy(float),
            }
        )
    table = pd.DataFrame(features, index=frame.index)
    if table.shape[1] == 0:
        raise ValueError("An offset model needs at least one non-market feature family.")
    assert_no_target_columns(list(table.columns))
    return table


def winner_feature_table(frame: pd.DataFrame, *, include_market: bool) -> pd.DataFrame:
    features: dict[str, np.ndarray] = {}
    if include_market:
        features["mkt_logit_home"] = safe_log_ratio(frame["pre_p_home"], frame["pre_p_draw"])
        features["mkt_logit_away"] = safe_log_ratio(frame["pre_p_away"], frame["pre_p_draw"])
        features.update(market_micro_features(frame))
    features.update(
        winner_offset_feature_table(
            frame, feature_families=("form", "rating", "schedule", "league")
        ).to_dict(orient="series")
    )
    table = pd.DataFrame(features, index=frame.index)
    assert_no_target_columns(list(table.columns))
    return table


def binary_feature_table(frame: pd.DataFrame, market: str, *, include_market: bool) -> pd.DataFrame:
    if market == "over25":
        market_column, rating_column = "pre_p_over25", "dc_p_over25"
    elif market == "btts":
        market_column, rating_column = "pre_p_btts", "dc_p_btts"
    else:
        raise ValueError(f"Unsupported binary market: {market}")

    features: dict[str, np.ndarray] = {}
    if include_market:
        features["mkt_logit"] = logit(frame[market_column])
        features.update(market_micro_features(frame))
    features["rating_logit"] = logit(frame[rating_column])
    features["dc_total_lambda"] = frame["dc_lambda_home"].to_numpy(float) + frame["dc_lambda_away"].to_numpy(float)
    features["dc_lambda_edge"] = frame["dc_lambda_home"].to_numpy(float) - frame["dc_lambda_away"].to_numpy(float)
    features.update(shared_context_features(frame))
    table = pd.DataFrame(features, index=frame.index)
    assert_no_target_columns(list(table.columns))
    return table


@dataclass
class StackModel:
    """Linear model + imputation/normalization stats, serializable to JSON."""

    feature_names: list[str]
    medians: np.ndarray
    means: np.ndarray
    stds: np.ndarray
    coefficients: np.ndarray  # (k, f) multinomial or (1, f) binary
    intercepts: np.ndarray
    classes: list[str]
    regularization_c: float

    def transform(self, table: pd.DataFrame) -> np.ndarray:
        x = table[self.feature_names].to_numpy(float)
        missing = ~np.isfinite(x)
        if missing.any():
            x = np.where(missing, np.broadcast_to(self.medians, x.shape), x)
        return (x - self.means) / self.stds

    def predict_proba(self, table: pd.DataFrame) -> np.ndarray:
        z = self.transform(table) @ self.coefficients.T + self.intercepts
        if z.shape[1] == 1:
            p = 1.0 / (1.0 + np.exp(-z[:, 0]))
            return np.column_stack([1 - p, p])
        z = z - z.max(axis=1, keepdims=True)
        expz = np.exp(z)
        return expz / expz.sum(axis=1, keepdims=True)

    def to_artifact(self) -> dict:
        return {
            "modelType": "linear_market_stack_v1",
            "features": list(self.feature_names),
            "classes": list(self.classes),
            "normalization": {
                "medians": [float(v) for v in self.medians],
                "means": [float(v) for v in self.means],
                "stds": [float(v) for v in self.stds],
            },
            "coefficients": [[float(v) for v in row] for row in self.coefficients],
            "intercepts": [float(v) for v in self.intercepts],
            "regularization": {"kind": "l2", "C": float(self.regularization_c)},
        }


def fit_stack_model(
    table: pd.DataFrame,
    targets: np.ndarray,
    *,
    classes: list[str],
    regularization_c: float = 1.0,
    max_iter: int = 2000,
) -> StackModel:
    from sklearn.linear_model import LogisticRegression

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
    x_scaled = (x - means) / stds

    model = LogisticRegression(C=regularization_c, max_iter=max_iter)
    model.fit(x_scaled, targets)

    coefficients = np.asarray(model.coef_, dtype=float)
    intercepts = np.asarray(model.intercept_, dtype=float)
    if len(classes) == 3 and coefficients.shape[0] != 3:
        raise ValueError("Expected multinomial coefficients for 3-class model.")

    return StackModel(
        feature_names=list(table.columns),
        medians=medians,
        means=means,
        stds=stds,
        coefficients=coefficients,
        intercepts=intercepts,
        classes=classes,
        regularization_c=regularization_c,
    )

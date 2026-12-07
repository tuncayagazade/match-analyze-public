"""Market-as-offset tilt models in the runtime residual-model schema.

The stacked model in ``market_stack.py`` treats market logits as free
features — best for measuring headline skill. The runtime engine, however,
applies residual models as bounded tilts added to log market probabilities
(``ml_app/services/artifacts.py::model_tilt``). This module trains exactly
that object: softmax(log p_market + X @ B.T + b) for the winner market and
sigmoid(logit(p_market) + x @ w + b) for binaries, with the market
contribution fixed at coefficient 1. Artifacts serialize into the same
shape ``residualModels`` entries already use, so promotion needs no new
runtime math.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

WINNER_CLASSES = ["home", "draw", "away"]
PROB_FLOOR = 1e-3


def _prepare_matrix(table: pd.DataFrame) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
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
    return (x - means) / stds, medians, means, stds


@dataclass
class TiltModel:
    """Linear tilt on top of the market baseline, runtime-schema friendly."""

    market: str
    feature_names: list[str]
    medians: np.ndarray
    means: np.ndarray
    stds: np.ndarray
    coefficients: np.ndarray  # (3, f) winner / (1, f) binary
    intercepts: np.ndarray
    l2: float

    def transform(self, table: pd.DataFrame) -> np.ndarray:
        x = table[self.feature_names].to_numpy(float)
        missing = ~np.isfinite(x)
        if missing.any():
            x = np.where(missing, np.broadcast_to(self.medians, x.shape), x)
        return (x - self.means) / self.stds

    def winner_probs(self, table: pd.DataFrame, market_probs: np.ndarray) -> np.ndarray:
        z = self.transform(table) @ self.coefficients.T + self.intercepts
        scores = np.log(np.clip(market_probs, PROB_FLOOR, 1.0)) + z
        scores -= scores.max(axis=1, keepdims=True)
        expz = np.exp(scores)
        return expz / expz.sum(axis=1, keepdims=True)

    def binary_probs(self, table: pd.DataFrame, market_probs: np.ndarray) -> np.ndarray:
        z = self.transform(table) @ self.coefficients.T + self.intercepts
        p = np.clip(market_probs, PROB_FLOOR, 1 - PROB_FLOOR)
        return 1.0 / (1.0 + np.exp(-(np.log(p / (1 - p)) + z[:, 0])))

    def tilt_values(self, table: pd.DataFrame) -> np.ndarray:
        """Raw per-row tilts (centered for winner) — used to derive caps."""

        z = self.transform(table) @ self.coefficients.T + self.intercepts
        if z.shape[1] == 3:
            return z - z.mean(axis=1, keepdims=True)
        return z

    def to_runtime_artifact(self, *, group: str, max_allowed_tilt: float, training: dict) -> dict:
        outcomes = WINNER_CLASSES if self.coefficients.shape[0] == 3 else ["yes"]
        coefficients = {}
        for index, outcome in enumerate(outcomes):
            coefficients[outcome] = {
                "intercept": float(self.intercepts[index]),
                "weights": {
                    name: float(self.coefficients[index, j])
                    for j, name in enumerate(self.feature_names)
                },
            }
        normalization = {
            name: {
                "mean": float(self.means[j]),
                "std": float(self.stds[j]),
                "missingValue": float(self.medians[j]),
            }
            for j, name in enumerate(self.feature_names)
        }
        return {
            # Schema 2 identifies the likelihood-fitted, fixed-market-offset
            # trainer accepted by the runtime compatibility guard. The older
            # schema 1 artifacts used a pseudo-logit ridge fit and stay disabled.
            "schemaVersion": 2,
            "status": "passed",
            "market": self.market,
            "group": group,
            "modelType": "fixed_market_offset_likelihood_v2",
            "features": list(self.feature_names),
            "coefficients": coefficients,
            "normalization": normalization,
            "regularization": {"kind": "l2", "lambda": float(self.l2)},
            "maxAllowedTilt": float(max_allowed_tilt),
            "training": training,
        }


def fit_winner_tilt(
    table: pd.DataFrame,
    market_probs: np.ndarray,
    outcomes: np.ndarray,
    *,
    l2: float = 10.0,
    iterations: int = 25,
) -> TiltModel:
    """Newton fit of multinomial logistic with fixed market log-prob offset."""

    x, medians, means, stds = _prepare_matrix(table)
    n, f = x.shape
    offset = np.log(np.clip(market_probs, PROB_FLOOR, 1.0))
    y = np.eye(3)[outcomes]

    design = np.column_stack([x, np.ones(n)])  # intercept last
    params = np.zeros((3, f + 1))
    penalty = np.full(f + 1, l2)
    penalty[-1] = 1e-6  # do not regularize intercepts

    for _ in range(iterations):
        scores = offset + design @ params.T
        scores -= scores.max(axis=1, keepdims=True)
        expz = np.exp(scores)
        probs = expz / expz.sum(axis=1, keepdims=True)

        gradient = (probs - y).T @ design + params * penalty
        gradient_norm = float(np.abs(gradient).max())
        if gradient_norm < 1e-6 * max(n, 1):
            break

        dim = 3 * (f + 1)
        hessian = np.zeros((dim, dim))
        for a in range(3):
            for b in range(3):
                w = probs[:, a] * ((1.0 if a == b else 0.0) - probs[:, b])
                block = design.T @ (design * w[:, None])
                hessian[a * (f + 1) : (a + 1) * (f + 1), b * (f + 1) : (b + 1) * (f + 1)] = block
        hessian += np.diag(np.tile(penalty, 3))
        hessian += np.eye(dim) * 1e-6 * n  # identifiability (softmax shift invariance)

        step = np.linalg.solve(hessian, gradient.reshape(-1))
        params = params - step.reshape(3, f + 1)

    # Center across classes: softmax is shift invariant, centered params keep
    # runtime tilts small and comparable to the existing residual models.
    params = params - params.mean(axis=0, keepdims=True)

    return TiltModel(
        market="winner",
        feature_names=list(table.columns),
        medians=medians,
        means=means,
        stds=stds,
        coefficients=params[:, :f],
        intercepts=params[:, f],
        l2=l2,
    )


def fit_binary_tilt(
    table: pd.DataFrame,
    market_probs: np.ndarray,
    outcomes: np.ndarray,
    *,
    market: str,
    l2: float = 10.0,
    iterations: int = 25,
) -> TiltModel:
    """Newton fit of binary logistic with fixed market logit offset."""

    x, medians, means, stds = _prepare_matrix(table)
    n, f = x.shape
    p_market = np.clip(market_probs, PROB_FLOOR, 1 - PROB_FLOOR)
    offset = np.log(p_market / (1 - p_market))
    y = outcomes.astype(float)

    design = np.column_stack([x, np.ones(n)])
    params = np.zeros(f + 1)
    penalty = np.full(f + 1, l2)
    penalty[-1] = 1e-6

    for _ in range(iterations):
        z = offset + design @ params
        probs = 1.0 / (1.0 + np.exp(-z))
        gradient = design.T @ (probs - y) + params * penalty
        if float(np.abs(gradient).max()) < 1e-6 * max(n, 1):
            break
        w = probs * (1 - probs)
        hessian = design.T @ (design * w[:, None]) + np.diag(penalty)
        params = params - np.linalg.solve(hessian, gradient)

    return TiltModel(
        market=market,
        feature_names=list(table.columns),
        medians=medians,
        means=means,
        stds=stds,
        coefficients=params[None, :f],
        intercepts=params[None, f][:1],
        l2=l2,
    )


def derive_max_allowed_tilt(oof_tilts: np.ndarray, *, brier_delta: float | None) -> float:
    """Cap runtime movement at the 95th percentile of out-of-fold tilts,
    shrunk toward zero when the measured edge is thin. Mirrors the spirit of
    ``residualTiltFromSkill`` in packages/db/src/backtest-refresh.ts."""

    if oof_tilts.size == 0:
        return 0.0
    scale = float(np.quantile(np.abs(oof_tilts), 0.95))
    if brier_delta is None or brier_delta <= 0:
        return round(min(scale, 0.05), 4)
    skill_bonus = min(max(brier_delta, 0.0) * 40.0, 1.0)
    return round(min(scale * (0.5 + 0.5 * skill_bonus), 0.5), 4)


def ratings_snapshot_artifact(dc, elo, *, generated_at: str) -> dict:
    """Serialize final rating states so the runtime can score future
    fixtures with the same features (Phase B prerequisite)."""

    return {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "kind": "offline_ratings_snapshot_v1",
        "dixonColes": {
            "options": {
                "learningRate": dc.learning_rate,
                "halfLifeDays": dc.half_life_days,
                "warmupMatches": dc.warmup_matches,
            },
            "leagues": {
                league: {
                    "logHomeGoals": round(state.log_home_goals, 6),
                    "logAwayGoals": round(state.log_away_goals, 6),
                    "homeAdvantage": round(state.home_advantage, 6),
                    "matches": state.matches,
                }
                for league, state in dc.leagues.items()
            },
            "teams": {
                team: {
                    "attack": round(state.attack, 6),
                    "defense": round(state.defense, 6),
                    "matches": state.matches,
                    "lastSeen": state.last_seen.isoformat() if state.last_seen is not None else None,
                }
                for team, state in dc.teams.items()
            },
        },
        "eloGoals": {
            "options": {"kFactor": elo.k_factor, "homeField": elo.home_field, "spread": elo.spread},
            "ratings": {team: round(value, 2) for team, value in elo.ratings.items()},
            "matches": dict(elo.matches),
        },
    }

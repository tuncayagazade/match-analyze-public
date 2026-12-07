"""Joint-market (copula) offline validation.

Implements the highest-conviction finding of the market-edge research notes:
closing prices pin each *marginal* but leave the *dependence* between markets
unpriced. The Dixon-Coles score matrix supplies the true joint law, so any
venue pricing a conjunction (e.g. Over 2.5 AND BTTS) as a product of marginals
misprices it by the model-computable covariance Delta = P(A and B) - P(A)P(B).

This module grounds that claim on the exported dataset and produces the
``joint_market_v1`` artifact:

- ``fit_market_lambdas`` — vectorized inverse fit of (lambda_home, lambda_away)
  from Shin-devigged closing 1X2 + Over 2.5 prices, replicating the runtime
  ``prediction.derive_market_lambdas`` objective (the Over-2.5 term there does
  not depend on the search variable, so matching the 1X2 term reproduces the
  same optimum).
- ``information_test`` — out-of-fold-by-construction log-loss comparison of the
  structural joint (marginals + matrix covariance, Frechet-clamped) against the
  independence product sharing the *same* marginals, so the test isolates
  dependence information. Cluster bootstrap by calendar month.
- ``dc_consistency_test`` — empirical 2x2 (Over, BTTS) tables per market
  Over-decile vs the DC-implied tables; fits a per-league ``deltaShrink``
  multiplier with empirical-Bayes shrinkage and evaluates it on held-out
  seasons (calibration slope + cell errors).
- ``ah_residual_test`` — report-only satellite (T2d): does the DC fair Asian
  Handicap probability disagreeing with the market price predict outcomes?
- ``loo_dispersion_test`` — report-only satellite: leave-one-book-out consensus
  on OU 2.5, studentized gaps, BH-FDR, scored by realized fair-close CLV
  (winner's-curse-safe by construction).
- ``devig_comparison`` — proportional vs Shin vs power de-vig on closing 1X2,
  the evidence for switching the runtime consensus de-vig.

No historical BTTS *prices* exist in the corpus (0% fill), so the money side
of the joint edge is forward-only; the information test is the honest offline
gate. Do not synthesize historical BTTS prices.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from ml_app.services.artifacts import load_secondary_baselines

GOAL_CAP = 14
PAIRS = ("over25_btts", "home_over25", "home_btts")
DEFAULT_RHO = -0.06
EPS = 1e-6
LAMBDA_CACHE_SCHEMA = "joint-market-lambda-cache-v2"

# Gate thresholds (see research plan). The over/btts pair carries the large
# structural covariance (~+0.13); the home pairs are theoretically small and
# may legitimately fail — each pair gates independently.
GATE_MIN_ROWS = 20000
GATE_THRESHOLDS = {
    "over25_btts": {"minLogLossDelta": 0.015, "minT": 4.0},
    "home_over25": {"minLogLossDelta": 0.002, "minT": 3.0},
    "home_btts": {"minLogLossDelta": 0.002, "minT": 3.0},
}
CALIBRATION_CELL_TOLERANCE = 0.015  # floor; actual tolerance is max(this, 2*SE)
CALIBRATION_CELL_SHARE = 0.80
DELTA_SHRINK_RANGE = (0.7, 1.4)  # matrix covariance magnitude must be confirmed
DELTA_SHRINK_PRIOR_ROWS = 2000
DELTA_SHRINK_MIN_LEAGUE_ROWS = 1000


# ---------------------------------------------------------------------------
# Dixon-Coles vectorized primitives
# ---------------------------------------------------------------------------


def poisson_pmf_rows(lam: np.ndarray, cap: int = GOAL_CAP) -> np.ndarray:
    """(n,) lambdas -> (n, cap+1) Poisson pmf rows, computed iteratively."""

    lam = np.asarray(lam, dtype=float)
    out = np.empty((lam.shape[0], cap + 1), dtype=float)
    out[:, 0] = np.exp(-lam)
    for k in range(1, cap + 1):
        out[:, k] = out[:, k - 1] * lam / k
    return out


def _tau_corrections(
    pois_h: np.ndarray, pois_a: np.ndarray, lh: np.ndarray, la: np.ndarray, rho: np.ndarray
) -> dict[tuple[int, int], np.ndarray]:
    """Additive DC corrections P(h,a) * (tau - 1) for the four low cells.

    Mirrors the runtime ``dixon_coles_tau`` including its 0.01 floor.
    """

    tau00 = np.maximum(0.01, 1 - lh * la * rho)
    tau01 = np.maximum(0.01, 1 + lh * rho)
    tau10 = np.maximum(0.01, 1 + la * rho)
    tau11 = np.maximum(0.01, 1 - rho)
    return {
        (0, 0): pois_h[:, 0] * pois_a[:, 0] * (tau00 - 1.0),
        (0, 1): pois_h[:, 0] * pois_a[:, 1] * (tau01 - 1.0),
        (1, 0): pois_h[:, 1] * pois_a[:, 0] * (tau10 - 1.0),
        (1, 1): pois_h[:, 1] * pois_a[:, 1] * (tau11 - 1.0),
    }


_MASK_CACHE: dict[int, dict[str, np.ndarray]] = {}


def _event_masks(cap: int = GOAL_CAP) -> dict[str, np.ndarray]:
    cached = _MASK_CACHE.get(cap)
    if cached is not None:
        return cached
    h = np.arange(cap + 1)[:, None]
    a = np.arange(cap + 1)[None, :]
    over = (h + a) >= 3
    btts = (h >= 1) & (a >= 1)
    home = h > a
    masks = {
        "over": over,
        "btts": btts,
        "home": home,
        "draw": h == a,
        "away": h < a,
        "over_btts": over & btts,
        "home_over": home & over,
        "home_btts": home & btts,
    }
    _MASK_CACHE[cap] = masks
    return masks


def dc_event_probabilities(
    home_lambda: np.ndarray,
    away_lambda: np.ndarray,
    rho: np.ndarray,
    cap: int = GOAL_CAP,
    chunk: int = 8192,
) -> dict[str, np.ndarray]:
    """Marginal and joint event probabilities from the normalized DC grid."""

    lh = np.asarray(home_lambda, dtype=float)
    la = np.asarray(away_lambda, dtype=float)
    rho = np.broadcast_to(np.asarray(rho, dtype=float), lh.shape).copy()
    n = lh.shape[0]
    masks = _event_masks(cap)
    keys = list(masks.keys())
    out = {key: np.full(n, np.nan) for key in keys}

    for start in range(0, n, chunk):
        stop = min(start + chunk, n)
        ph = poisson_pmf_rows(lh[start:stop], cap)
        pa = poisson_pmf_rows(la[start:stop], cap)
        grid = ph[:, :, None] * pa[:, None, :]
        for (i, j), correction in _tau_corrections(
            ph, pa, lh[start:stop], la[start:stop], rho[start:stop]
        ).items():
            grid[:, i, j] += correction
        np.maximum(grid, 0.0, out=grid)
        total = grid.sum(axis=(1, 2))
        total = np.where(total > 0, total, 1.0)
        for key in keys:
            out[key][start:stop] = grid[:, masks[key]].sum(axis=1) / total
    return out


# ---------------------------------------------------------------------------
# Vectorized inverse fit of (lambda_home, lambda_away) from market prices
# ---------------------------------------------------------------------------


def _total_lambda_from_over25(prob: np.ndarray) -> np.ndarray:
    """Vectorized mirror of ``market_math.total_lambda_from_over25_probability``."""

    target = np.clip(np.asarray(prob, dtype=float), 0.001, 0.999)
    low = np.full_like(target, 0.01)
    high = np.full_like(target, 8.0)
    for _ in range(80):
        mid = (low + high) / 2
        bounded = np.clip(mid, 0.01, 8.0)
        under = np.exp(-bounded) * (1 + bounded + bounded * bounded / 2)
        over = np.clip(1 - under, 0.001, 0.999)
        go_up = over < target
        low = np.where(go_up, mid, low)
        high = np.where(go_up, high, mid)
    return (low + high) / 2


def _winner_objective(
    log_ratio: np.ndarray,
    total_lambda: np.ndarray,
    rho: np.ndarray,
    market_home: np.ndarray,
    market_draw: np.ndarray,
    market_away: np.ndarray,
    cap: int = GOAL_CAP,
) -> np.ndarray:
    """Runtime ``derive_market_lambdas`` objective (its Over-2.5 term is a
    constant in ``log_ratio`` and is omitted — same argmin)."""

    ratio = np.exp(log_ratio)
    lh = total_lambda * ratio / (1 + ratio)
    la = total_lambda / (1 + ratio)
    ph = poisson_pmf_rows(lh, cap)
    pa = poisson_pmf_rows(la, cap)

    masks = _event_masks(cap)
    home_mask = masks["home"]
    draw_mask = masks["draw"]
    grid = ph[:, :, None] * pa[:, None, :]
    corrections = _tau_corrections(ph, pa, lh, la, rho)
    grid[:, 0, 0] += corrections[(0, 0)]
    grid[:, 0, 1] += corrections[(0, 1)]
    grid[:, 1, 0] += corrections[(1, 0)]
    grid[:, 1, 1] += corrections[(1, 1)]
    np.maximum(grid, 0.0, out=grid)
    total = grid.sum(axis=(1, 2))
    total = np.where(total > 0, total, 1.0)
    home = grid[:, home_mask].sum(axis=1) / total
    draw = grid[:, draw_mask].sum(axis=1) / total
    away = 1.0 - home - draw
    return (
        3.0 * (home - market_home) ** 2
        + 2.8 * (draw - market_draw) ** 2
        + 3.0 * (away - market_away) ** 2
    )


def fit_lambda_pair(
    market_home: np.ndarray,
    market_draw: np.ndarray,
    market_away: np.ndarray,
    over25: np.ndarray,
    rho: np.ndarray,
    cap: int = GOAL_CAP,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized coarse-grid + ternary search on the winner objective.

    Returns (home_lambda, away_lambda, total_lambda) with the runtime clamps.
    """

    total_lambda = np.clip(_total_lambda_from_over25(over25), 0.8, 6.0)
    n = total_lambda.shape[0]

    best_obj = np.full(n, np.inf)
    best_lr = np.zeros(n)
    for index in range(161):
        lr = np.full(n, -2.4 + index * 0.03)
        obj = _winner_objective(lr, total_lambda, rho, market_home, market_draw, market_away, cap)
        better = obj < best_obj
        best_obj = np.where(better, obj, best_obj)
        best_lr = np.where(better, lr, best_lr)

    low = np.maximum(-2.4, best_lr - 0.09)
    high = np.minimum(2.4, best_lr + 0.09)
    for _ in range(80):
        left = low + (high - low) / 3
        right = high - (high - low) / 3
        obj_left = _winner_objective(left, total_lambda, rho, market_home, market_draw, market_away, cap)
        obj_right = _winner_objective(right, total_lambda, rho, market_home, market_draw, market_away, cap)
        go_left = obj_left < obj_right
        high = np.where(go_left, right, high)
        low = np.where(go_left, low, left)

    log_ratio = (low + high) / 2
    ratio = np.exp(log_ratio)
    home_lambda = np.clip(np.round(total_lambda * ratio / (1 + ratio), 4), 0.25, 4.2)
    away_lambda = np.clip(np.round(total_lambda / (1 + ratio), 4), 0.2, 3.9)
    return home_lambda, away_lambda, total_lambda


def league_rho_series(leagues: pd.Series) -> np.ndarray:
    baselines = load_secondary_baselines().get("leagues", {})
    global_rho = float(baselines.get("__global__", {}).get("rho", DEFAULT_RHO))
    mapping = {
        name: float(values.get("rho", global_rho))
        for name, values in baselines.items()
        if isinstance(values, dict) and name != "__global__"
    }
    return leagues.map(mapping).fillna(global_rho).to_numpy(dtype=float)


def fit_market_lambdas(
    frame: pd.DataFrame,
    cache_path: str | Path | None = None,
    chunk: int = 8192,
) -> pd.DataFrame:
    """Rows with complete closing 1X2 + OU 2.5 prices -> fitted DC parameters.

    Returns a frame indexed like ``frame`` with columns ``fit_ok, home_lambda,
    away_lambda, total_lambda, rho``. Cached to ``cache_path`` (npz) keyed by a
    signature of the eligible rows, because the fit is the expensive step.
    """

    required = ["close_p_home", "close_p_draw", "close_p_away", "close_p_over25"]
    eligible = frame[required].notna().all(axis=1)
    n = len(frame)
    rho_all = league_rho_series(frame["league"])

    result = pd.DataFrame(
        {
            "fit_ok": eligible.to_numpy(),
            "home_lambda": np.full(n, np.nan),
            "away_lambda": np.full(n, np.nan),
            "total_lambda": np.full(n, np.nan),
            "rho": rho_all,
        },
        index=frame.index,
    )
    idx = np.flatnonzero(eligible.to_numpy())
    if idx.size == 0:
        return result

    signature_hash = hashlib.sha256()
    signature_hash.update(LAMBDA_CACHE_SCHEMA.encode("ascii"))
    signature_hash.update(np.ascontiguousarray(idx, dtype="<i8").tobytes())
    for name in required:
        values = frame[name].to_numpy(dtype="<f8")[idx]
        signature_hash.update(name.encode("ascii"))
        signature_hash.update(np.ascontiguousarray(values).tobytes())
    signature_hash.update(b"rho")
    signature_hash.update(np.ascontiguousarray(rho_all[idx], dtype="<f8").tobytes())
    signature = signature_hash.hexdigest()
    if cache_path is not None:
        path = Path(cache_path)
        if path.exists():
            try:
                with np.load(path, allow_pickle=False) as cached:
                    cache_matches = (
                        "signature" in cached.files
                        and str(cached["signature"].item()) == signature
                        and all(
                            name in cached.files and cached[name].shape == (idx.size,)
                            for name in ("home_lambda", "away_lambda", "total_lambda")
                        )
                    )
                    if cache_matches:
                        result.iloc[idx, result.columns.get_loc("home_lambda")] = cached[
                            "home_lambda"
                        ]
                        result.iloc[idx, result.columns.get_loc("away_lambda")] = cached[
                            "away_lambda"
                        ]
                        result.iloc[idx, result.columns.get_loc("total_lambda")] = cached[
                            "total_lambda"
                        ]
                        return result
            except (KeyError, OSError, ValueError):
                # A legacy or interrupted cache is only an optimization miss.
                # Recompute it rather than failing the training run.
                pass

    home = frame["close_p_home"].to_numpy(dtype=float)[idx]
    draw = frame["close_p_draw"].to_numpy(dtype=float)[idx]
    away = frame["close_p_away"].to_numpy(dtype=float)[idx]
    over = frame["close_p_over25"].to_numpy(dtype=float)[idx]
    rho = rho_all[idx]

    fitted_home = np.empty(idx.size)
    fitted_away = np.empty(idx.size)
    fitted_total = np.empty(idx.size)
    for start in range(0, idx.size, chunk):
        stop = min(start + chunk, idx.size)
        lh, la, total = fit_lambda_pair(
            home[start:stop], draw[start:stop], away[start:stop], over[start:stop], rho[start:stop]
        )
        fitted_home[start:stop] = lh
        fitted_away[start:stop] = la
        fitted_total[start:stop] = total

    result.iloc[idx, result.columns.get_loc("home_lambda")] = fitted_home
    result.iloc[idx, result.columns.get_loc("away_lambda")] = fitted_away
    result.iloc[idx, result.columns.get_loc("total_lambda")] = fitted_total

    if cache_path is not None:
        path = Path(cache_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(
            path,
            signature=signature,
            home_lambda=fitted_home,
            away_lambda=fitted_away,
            total_lambda=fitted_total,
        )
    return result


# ---------------------------------------------------------------------------
# Empirical covariance tables (model-free grounding)
# ---------------------------------------------------------------------------


def _pair_indicators(frame: pd.DataFrame) -> pd.DataFrame:
    goals_known = frame["home_goals"].notna() & frame["away_goals"].notna()
    total = frame["home_goals"] + frame["away_goals"]
    over = (total >= 3).astype(float)
    btts = ((frame["home_goals"] > 0) & (frame["away_goals"] > 0)).astype(float)
    home = (frame["home_goals"] > frame["away_goals"]).astype(float)
    return pd.DataFrame(
        {
            "known": goals_known,
            "y_over": over.where(goals_known),
            "y_btts": btts.where(goals_known),
            "y_home": home.where(goals_known),
            "y_over_btts": (over * btts).where(goals_known),
            "y_home_over": (home * over).where(goals_known),
            "y_home_btts": (home * btts).where(goals_known),
        },
        index=frame.index,
    )


def _covariance(a: pd.Series, b: pd.Series, joint: pd.Series) -> dict[str, float | int]:
    mask = a.notna() & b.notna() & joint.notna()
    if int(mask.sum()) == 0:
        return {"n": 0, "cov": float("nan"), "corr": float("nan"), "ratio": float("nan")}
    pa, pb, pab = float(a[mask].mean()), float(b[mask].mean()), float(joint[mask].mean())
    cov = pab - pa * pb
    denominator = np.sqrt(max(pa * (1 - pa) * pb * (1 - pb), EPS))
    ratio = pab / max(pa * pb, EPS)
    return {
        "n": int(mask.sum()),
        "cov": round(cov, 4),
        "corr": round(cov / denominator, 4),
        "ratio": round(ratio, 4),
    }


def covariance_tables(frame: pd.DataFrame) -> dict:
    """Empirical Cov tables: global, per league, per era, and conditional on
    the market's own Over-decile x 1X2-balance tercile (structural check)."""

    ind = _pair_indicators(frame)
    tables: dict = {
        "global": {
            "overBtts": _covariance(ind["y_over"], ind["y_btts"], ind["y_over_btts"]),
            "homeOver": _covariance(ind["y_home"], ind["y_over"], ind["y_home_over"]),
            "homeBtts": _covariance(ind["y_home"], ind["y_btts"], ind["y_home_btts"]),
        }
    }

    by_league = {}
    for league, group in ind.groupby(frame["league"]):
        stats = _covariance(group["y_over"], group["y_btts"], group["y_over_btts"])
        if stats["n"] >= 1000:
            by_league[str(league)] = stats
    tables["overBttsByLeague"] = by_league

    era = (frame["season"] // 4 * 4).astype(int)
    tables["overBttsByEra"] = {
        str(bucket): _covariance(group["y_over"], group["y_btts"], group["y_over_btts"])
        for bucket, group in ind.groupby(era)
        if len(group) >= 1000
    }

    market_over = frame.get("close_p_over25")
    market_home = frame.get("close_p_home")
    market_away = frame.get("close_p_away")
    if market_over is not None and market_home is not None:
        mask = market_over.notna() & market_home.notna() & ind["known"]
        if int(mask.sum()) >= 1000:
            over_decile = pd.qcut(market_over[mask], 10, labels=False, duplicates="drop")
            balance = (market_home[mask] - market_away[mask]).abs()
            balance_tercile = pd.qcut(balance, 3, labels=False, duplicates="drop")
            sub = ind[mask]
            weighted_cov = 0.0
            total_n = 0
            for _, cell in sub.groupby([over_decile, balance_tercile]):
                if len(cell) < 30:
                    continue
                stats = _covariance(cell["y_over"], cell["y_btts"], cell["y_over_btts"])
                weighted_cov += stats["cov"] * stats["n"]
                total_n += stats["n"]
            tables["conditionalOverBtts"] = {
                "n": total_n,
                "cov": round(weighted_cov / total_n, 4) if total_n else float("nan"),
                "cells": "over_decile x balance_tercile, cells with n>=30",
            }
    return tables


# ---------------------------------------------------------------------------
# Information test (the offline gate)
# ---------------------------------------------------------------------------


def frechet_clamp(product: np.ndarray, delta: np.ndarray, pa: np.ndarray, pb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    lower = np.maximum(0.0, pa + pb - 1.0)
    upper = np.minimum(pa, pb)
    raw = product + delta
    clamped = np.clip(raw, lower, upper)
    return clamped, (raw != clamped)


def _log_loss(y: np.ndarray, q: np.ndarray) -> np.ndarray:
    q = np.clip(q, EPS, 1 - EPS)
    return -(y * np.log(q) + (1 - y) * np.log(1 - q))


def _cluster_bootstrap_t(delta_rows: np.ndarray, clusters: np.ndarray, draws: int = 1000, seed: int = 7) -> float:
    """t-statistic of mean(delta_rows) under a cluster (by month) bootstrap."""

    frame = pd.DataFrame({"delta": delta_rows, "cluster": clusters})
    grouped = frame.groupby("cluster")["delta"].agg(["sum", "count"])
    sums = grouped["sum"].to_numpy()
    counts = grouped["count"].to_numpy()
    total_mean = sums.sum() / counts.sum()
    rng = np.random.default_rng(seed)
    k = sums.shape[0]
    if k < 2:
        return float("nan")
    indices = rng.integers(0, k, size=(draws, k))
    boot_means = sums[indices].sum(axis=1) / np.maximum(counts[indices].sum(axis=1), 1)
    spread = float(boot_means.std(ddof=1))
    return float(total_mean / spread) if spread > 0 else float("inf")


@dataclass
class PairDefinition:
    name: str
    target: str
    matrix_joint: str
    matrix_a: str
    matrix_b: str
    market_a: str | None  # dataset column for the market marginal, if priced
    market_b: str | None


PAIR_DEFINITIONS = [
    PairDefinition("over25_btts", "y_over_btts", "over_btts", "over", "btts", "close_p_over25", None),
    PairDefinition("home_over25", "y_home_over", "home_over", "home", "over", "close_p_home", "close_p_over25"),
    PairDefinition("home_btts", "y_home_btts", "home_btts", "home", "btts", "close_p_home", None),
]


def information_test(
    frame: pd.DataFrame,
    fitted: pd.DataFrame,
    events: dict[str, np.ndarray],
    delta_shrink: float | np.ndarray = 1.0,
) -> dict:
    """Does the matrix covariance add information over the independence
    product, holding the marginals fixed? No outcome-fitted parameters enter
    (``delta_shrink=1``), so every row is out-of-fold by construction."""

    ind = _pair_indicators(frame)
    usable = fitted["fit_ok"].to_numpy() & ind["known"].to_numpy()
    months = frame["date"].dt.strftime("%Y-%m").to_numpy()

    results: dict = {}
    for pair in PAIR_DEFINITIONS:
        y = ind[pair.target].to_numpy(dtype=float)
        matrix_a = events[pair.matrix_a]
        matrix_b = events[pair.matrix_b]
        delta = events[pair.matrix_joint] - matrix_a * matrix_b

        # Marginals: market where priced, matrix otherwise (historical BTTS is
        # never priced). This mirrors the runtime covariance transfer onto
        # shipped marginals.
        pa = frame[pair.market_a].to_numpy(dtype=float) if pair.market_a else matrix_a
        pb = frame[pair.market_b].to_numpy(dtype=float) if pair.market_b else matrix_b

        mask = usable & np.isfinite(y) & np.isfinite(pa) & np.isfinite(pb) & np.isfinite(delta)
        if mask.sum() == 0:
            results[pair.name] = {"rows": 0}
            continue

        y_m, pa_m, pb_m, delta_m = y[mask], pa[mask], pb[mask], delta[mask]
        product = pa_m * pb_m
        adjusted = delta_m * (delta_shrink if np.isscalar(delta_shrink) else np.asarray(delta_shrink)[mask])
        struct, clamped = frechet_clamp(product, adjusted, pa_m, pb_m)

        loss_prod = _log_loss(y_m, product)
        loss_struct = _log_loss(y_m, struct)
        per_row_delta = loss_prod - loss_struct
        t_stat = _cluster_bootstrap_t(per_row_delta, months[mask])

        thresholds = GATE_THRESHOLDS[pair.name]
        delta_nats = float(per_row_delta.mean())
        passed = (
            int(mask.sum()) >= GATE_MIN_ROWS
            and delta_nats >= thresholds["minLogLossDelta"]
            and t_stat >= thresholds["minT"]
        )
        results[pair.name] = {
            "rows": int(mask.sum()),
            "oofLogLossProd": round(float(loss_prod.mean()), 6),
            "oofLogLossStruct": round(float(loss_struct.mean()), 6),
            "logLossDeltaNats": round(delta_nats, 6),
            "bootstrapT": round(t_stat, 2),
            "meanDelta": round(float(delta_m.mean()), 4),
            "frechetClampedShare": round(float(clamped.mean()), 4),
            "passed": bool(passed),
            "thresholds": {**thresholds, "minRows": GATE_MIN_ROWS},
        }
    return results


# ---------------------------------------------------------------------------
# DC-consistency test + deltaShrink calibration
# ---------------------------------------------------------------------------


def _fit_delta_shrink(y: np.ndarray, product: np.ndarray, delta: np.ndarray) -> float:
    """Least-squares shrink of Delta: regress (y - product) on delta through
    the origin. 1.0 means the matrix covariance is exactly right on average."""

    denominator = float((delta * delta).sum())
    if denominator <= 0:
        return 1.0
    return float(((y - product) * delta).sum() / denominator)


def _logistic_slope(y: np.ndarray, q: np.ndarray, iterations: int = 40) -> float:
    """Calibration slope: logistic regression of y on logit(q) (IRLS)."""

    x = np.log(np.clip(q, EPS, 1 - EPS) / np.clip(1 - q, EPS, 1 - EPS))
    beta = np.array([0.0, 1.0])
    design = np.column_stack([np.ones_like(x), x])
    for _ in range(iterations):
        eta = design @ beta
        mu = 1 / (1 + np.exp(-np.clip(eta, -35, 35)))
        weight = np.maximum(mu * (1 - mu), 1e-9)
        gradient = design.T @ (y - mu)
        hessian = design.T @ (design * weight[:, None])
        try:
            step = np.linalg.solve(hessian, gradient)
        except np.linalg.LinAlgError:
            break
        beta = beta + step
        if float(np.abs(step).max()) < 1e-10:
            break
    return float(beta[1])


OVER_PROB_BUCKET_EDGES = [0.0, 0.35, 0.45, 0.55, 0.65, 1.0]


def _bucket_index(over_prob: np.ndarray) -> np.ndarray:
    return np.clip(
        np.searchsorted(OVER_PROB_BUCKET_EDGES, over_prob, side="right") - 1,
        0,
        len(OVER_PROB_BUCKET_EDGES) - 2,
    )


def dc_consistency_test(
    frame: pd.DataFrame,
    fitted: pd.DataFrame,
    events: dict[str, np.ndarray],
    holdout_share: float = 0.3,
) -> dict:
    """Empirical vs DC-implied joint per Over-decile.

    The DC covariance is directionally right but underestimates the joint at
    both market-Over tails (Poisson underdispersion), so a single scalar
    shrink cannot calibrate it. We fit ``deltaShrink`` per market-Over bucket
    (fixed edges — runtime-friendly) with EB shrinkage toward the global
    scalar, plus per-league residual multipliers, and evaluate the corrected
    structural forecast on held-out seasons (calibration slope + cell errors).
    """

    ind = _pair_indicators(frame)
    y = ind["y_over_btts"].to_numpy(dtype=float)
    market_over = frame["close_p_over25"].to_numpy(dtype=float)
    matrix_over = events["over"]
    matrix_btts = events["btts"]
    delta = events["over_btts"] - matrix_over * matrix_btts
    product = market_over * matrix_btts

    mask = (
        fitted["fit_ok"].to_numpy()
        & ind["known"].to_numpy()
        & np.isfinite(y)
        & np.isfinite(market_over)
        & np.isfinite(delta)
    )
    if mask.sum() < 5000:
        return {"status": "insufficient_rows", "rows": int(mask.sum())}

    seasons = frame["season"].to_numpy()[mask]
    leagues = frame["league"].to_numpy()[mask]
    y_m, product_m, delta_m, over_m = y[mask], product[mask], delta[mask], market_over[mask]

    ordered_seasons = np.sort(np.unique(seasons))
    holdout_count = max(int(round(len(ordered_seasons) * holdout_share)), 1)
    holdout_seasons = set(ordered_seasons[-holdout_count:].tolist())
    train = ~np.isin(seasons, list(holdout_seasons))
    holdout = ~train

    global_shrink = _fit_delta_shrink(y_m[train], product_m[train], delta_m[train])

    buckets = _bucket_index(over_m)
    bucket_shrinks: list[dict] = []
    bucket_values = np.full(len(OVER_PROB_BUCKET_EDGES) - 1, global_shrink)
    for bucket in range(len(OVER_PROB_BUCKET_EDGES) - 1):
        rows = train & (buckets == bucket)
        n_bucket = int(rows.sum())
        if n_bucket >= 500:
            raw = _fit_delta_shrink(y_m[rows], product_m[rows], delta_m[rows])
            shrunk = (n_bucket * raw + DELTA_SHRINK_PRIOR_ROWS * global_shrink) / (
                n_bucket + DELTA_SHRINK_PRIOR_ROWS
            )
            bucket_values[bucket] = shrunk
        bucket_shrinks.append(
            {
                "minOverProb": OVER_PROB_BUCKET_EDGES[bucket],
                "maxOverProb": OVER_PROB_BUCKET_EDGES[bucket + 1],
                "deltaShrink": round(float(bucket_values[bucket]), 4),
                "sampleSize": n_bucket,
            }
        )
    bucket_corrected = delta_m * bucket_values[buckets]

    # League multipliers on the bucket-corrected delta, EB-shrunk toward 1.
    league_shrinks: dict[str, dict] = {}
    for league in np.unique(leagues[train]):
        rows = train & (leagues == league)
        n_league = int(rows.sum())
        if n_league < DELTA_SHRINK_MIN_LEAGUE_ROWS:
            continue
        raw = _fit_delta_shrink(y_m[rows], product_m[rows], bucket_corrected[rows])
        shrunk = (n_league * raw + DELTA_SHRINK_PRIOR_ROWS * 1.0) / (
            n_league + DELTA_SHRINK_PRIOR_ROWS
        )
        league_shrinks[str(league)] = {
            "deltaShrink": round(shrunk, 4),
            "rawShrink": round(raw, 4),
            "sampleSize": n_league,
        }

    league_multiplier = np.ones(int(mask.sum()))
    for league, values in league_shrinks.items():
        league_multiplier[leagues == league] = values["deltaShrink"]

    struct_holdout, _ = frechet_clamp(
        product_m[holdout],
        bucket_corrected[holdout] * league_multiplier[holdout],
        over_m[holdout],
        matrix_btts[mask][holdout],
    )
    # Slope is a diagnostic only: it conflates the matrix-BTTS *marginal*
    # bias with dependence error, and the runtime covariance transfer rides
    # on market-anchored marginals instead of the raw matrix marginal.
    slope = _logistic_slope(y_m[holdout], struct_holdout)

    # Cell errors on holdout, by market Over-quintile, with a noise-aware
    # tolerance: |error| <= max(0.015, 2 * SE(cell)). Deciles at n~850 have
    # SE ~0.017 — demanding 0.01 there is statistically incoherent.
    quintile = pd.qcut(pd.Series(over_m[holdout]), 5, labels=False, duplicates="drop").to_numpy()
    cell_flags = []
    cells = []
    for bucket in np.unique(quintile[np.isfinite(quintile.astype(float))]):
        rows = quintile == bucket
        n_cell = int(rows.sum())
        if n_cell < 1000:
            continue
        empirical = float(y_m[holdout][rows].mean())
        predicted = float(struct_holdout[rows].mean())
        independence = float(product_m[holdout][rows].mean())
        cell_se = float(np.sqrt(max(empirical * (1 - empirical), EPS) / n_cell))
        tolerance = max(CALIBRATION_CELL_TOLERANCE, 2 * cell_se)
        cell_flags.append(abs(empirical - predicted) <= tolerance)
        cells.append(
            {
                "quintile": int(bucket),
                "n": n_cell,
                "empiricalJoint": round(empirical, 4),
                "structJoint": round(predicted, 4),
                "independenceJoint": round(independence, 4),
                "absError": round(abs(empirical - predicted), 4),
                "tolerance": round(tolerance, 4),
            }
        )
    share_within = float(np.mean(cell_flags)) if cell_flags else 0.0

    # Holdout log-loss: the corrected structural joint must still beat the
    # independence product by at least half the information-gate margin.
    holdout_loss_struct = float(_log_loss(y_m[holdout], struct_holdout).mean())
    holdout_loss_product = float(
        _log_loss(y_m[holdout], np.clip(product_m[holdout], EPS, 1 - EPS)).mean()
    )
    holdout_gain = holdout_loss_product - holdout_loss_struct
    min_holdout_gain = GATE_THRESHOLDS["over25_btts"]["minLogLossDelta"] / 2

    shrink_in_range = DELTA_SHRINK_RANGE[0] <= global_shrink <= DELTA_SHRINK_RANGE[1]
    passed = (
        bool(cells)
        and share_within >= CALIBRATION_CELL_SHARE
        and shrink_in_range
        and holdout_gain >= min_holdout_gain
    )

    # Marginal diagnostic: how biased is the raw matrix BTTS marginal? This
    # quantifies how much of any joint-level miscalibration is marginal, not
    # dependence (the runtime replaces the marginal with market/calibrated
    # values, so this bias does not ship).
    btts_indicator = _pair_indicators(frame)["y_btts"].to_numpy(dtype=float)[mask]
    matrix_btts_bias = float(np.nanmean(btts_indicator) - np.nanmean(matrix_btts[mask]))

    return {
        "status": "completed",
        "rows": int(mask.sum()),
        "holdoutSeasons": sorted(int(season) for season in holdout_seasons),
        "globalDeltaShrink": round(global_shrink, 4),
        "overProbBuckets": bucket_shrinks,
        "leagues": league_shrinks,
        "holdoutCalibrationSlope": round(slope, 4),
        "matrixBttsMarginalBias": round(matrix_btts_bias, 4),
        "holdoutLogLossStruct": round(holdout_loss_struct, 6),
        "holdoutLogLossProduct": round(holdout_loss_product, 6),
        "holdoutLogLossGain": round(holdout_gain, 6),
        "cellsWithinTolerance": round(share_within, 4),
        "cells": cells,
        "passed": passed,
        "thresholds": {
            "cellTolerance": f"max({CALIBRATION_CELL_TOLERANCE}, 2*SE)",
            "cellShare": CALIBRATION_CELL_SHARE,
            "deltaShrinkRange": list(DELTA_SHRINK_RANGE),
            "minHoldoutLogLossGain": min_holdout_gain,
            "slope": "diagnostic only (marginal-bias-contaminated)",
        },
    }


# ---------------------------------------------------------------------------
# Satellite: Asian Handicap cross-market residual (T2d, report-only)
# ---------------------------------------------------------------------------

AH_SOURCE_ORDER = ["mavg", "pinn", "b365", "bbav"]


def _ah_components(line: float) -> list[float]:
    quarter = round(line * 4) % 2
    if quarter:
        return [line - 0.25, line + 0.25]
    return [line]


def _shin_two_way(yes_odds: np.ndarray, no_odds: np.ndarray) -> np.ndarray:
    from ml_app.training.dataset import shin_devig_matrix

    fair = shin_devig_matrix(np.column_stack([yes_odds, no_odds]))
    return fair[:, 0]


def ah_residual_test(frame: pd.DataFrame, fitted: pd.DataFrame) -> dict:
    """Report-only satellite: DC fair AH cover probability vs the market's;
    does the residual predict outcomes beyond the market price? Walk-forward
    logistic by season, quarter lines split into their half-line components,
    pushes dropped."""

    line_col = next(
        (f"close_ah_line_{src}" for src in AH_SOURCE_ORDER if f"close_ah_line_{src}" in frame.columns),
        None,
    )
    if line_col is None:
        return {"status": "no_ah_columns"}

    parts = []
    for src in AH_SOURCE_ORDER:
        cols = [f"close_ah_line_{src}", f"close_ah_home_{src}", f"close_ah_away_{src}"]
        if not all(col in frame.columns for col in cols):
            continue
        rows = frame[cols].notna().all(axis=1) & fitted["fit_ok"] & frame["home_goals"].notna()
        if not rows.any():
            continue
        sub = frame.loc[rows, cols + ["season", "home_goals", "away_goals"]].copy()
        sub.columns = ["line", "home_odds", "away_odds", "season", "home_goals", "away_goals"]
        sub["home_lambda"] = fitted.loc[rows, "home_lambda"].to_numpy()
        sub["away_lambda"] = fitted.loc[rows, "away_lambda"].to_numpy()
        sub["rho"] = fitted.loc[rows, "rho"].to_numpy()
        parts.append(sub)
        break  # one source per row is enough; order = preference

    if not parts:
        return {"status": "no_ah_rows"}
    data = parts[0].reset_index(drop=True)
    data["p_market"] = _shin_two_way(data["home_odds"].to_numpy(), data["away_odds"].to_numpy())
    data = data[data["p_market"].notna()].reset_index(drop=True)

    # Expand quarter lines into component half/integer lines.
    expanded = []
    for line_value, group in data.groupby("line"):
        for component in _ah_components(float(line_value)):
            piece = group.copy()
            piece["component_line"] = component
            expanded.append(piece)
    long = pd.concat(expanded, ignore_index=True)

    # DC cover probability for the component line via the margin distribution.
    lh = long["home_lambda"].to_numpy()
    la = long["away_lambda"].to_numpy()
    rho = long["rho"].to_numpy()
    component = long["component_line"].to_numpy()
    p_win = np.zeros(len(long))
    p_push = np.zeros(len(long))
    chunk = 8192
    h_idx = np.arange(GOAL_CAP + 1)[:, None]
    a_idx = np.arange(GOAL_CAP + 1)[None, :]
    margin = (h_idx - a_idx).astype(float)
    for start in range(0, len(long), chunk):
        stop = min(start + chunk, len(long))
        ph = poisson_pmf_rows(lh[start:stop])
        pa = poisson_pmf_rows(la[start:stop])
        grid = ph[:, :, None] * pa[:, None, :]
        for (i, j), correction in _tau_corrections(ph, pa, lh[start:stop], la[start:stop], rho[start:stop]).items():
            grid[:, i, j] += correction
        np.maximum(grid, 0.0, out=grid)
        total = grid.sum(axis=(1, 2))
        total = np.where(total > 0, total, 1.0)
        comp = component[start:stop][:, None, None]
        p_win[start:stop] = np.where(margin[None] > -comp, grid, 0.0).sum(axis=(1, 2)) / total
        p_push[start:stop] = np.where(np.isclose(margin[None], -comp), grid, 0.0).sum(axis=(1, 2)) / total

    long["p_dc"] = np.clip(p_win / np.clip(1 - p_push, EPS, None), EPS, 1 - EPS)
    realized_margin = (long["home_goals"] - long["away_goals"]).to_numpy(dtype=float)
    outcome = np.where(
        realized_margin > -long["component_line"].to_numpy(),
        1.0,
        np.where(np.isclose(realized_margin, -long["component_line"].to_numpy()), np.nan, 0.0),
    )
    long["y"] = outcome
    long = long[long["y"].notna()].reset_index(drop=True)
    long["residual"] = long["p_dc"] - long["p_market"]

    seasons = np.sort(long["season"].unique())
    if len(seasons) < 4:
        return {"status": "insufficient_seasons", "rows": int(len(long))}

    losses_market: list[np.ndarray] = []
    losses_augmented: list[np.ndarray] = []
    coefficients: list[float] = []
    for season in seasons[2:]:
        train = long["season"] < season
        test = long["season"] == season
        if int(train.sum()) < 2000 or int(test.sum()) < 100:
            continue
        x_logit = np.log(
            np.clip(long["p_market"], EPS, 1 - EPS) / np.clip(1 - long["p_market"], EPS, 1 - EPS)
        )
        design_train = np.column_stack(
            [np.ones(int(train.sum())), x_logit[train], long.loc[train, "residual"]]
        )
        beta = _irls_logistic(design_train, long.loc[train, "y"].to_numpy(dtype=float))
        design_test = np.column_stack(
            [np.ones(int(test.sum())), x_logit[test], long.loc[test, "residual"]]
        )
        q_augmented = 1 / (1 + np.exp(-np.clip(design_test @ beta, -35, 35)))
        q_market = long.loc[test, "p_market"].to_numpy(dtype=float)
        y_test = long.loc[test, "y"].to_numpy(dtype=float)
        losses_market.append(_log_loss(y_test, q_market))
        losses_augmented.append(_log_loss(y_test, q_augmented))
        coefficients.append(float(beta[2]))

    if not losses_market:
        return {"status": "insufficient_walk_forward", "rows": int(len(long))}
    market_loss = float(np.concatenate(losses_market).mean())
    augmented_loss = float(np.concatenate(losses_augmented).mean())
    return {
        "status": "completed",
        "rows": int(sum(len(chunk_) for chunk_ in losses_market)),
        "oofLogLossMarket": round(market_loss, 6),
        "oofLogLossAugmented": round(augmented_loss, 6),
        "logLossDeltaNats": round(market_loss - augmented_loss, 6),
        "meanResidualCoefficient": round(float(np.mean(coefficients)), 4),
        "note": "report-only satellite (T2d); positive delta = DC/market AH residual carries information",
    }


def _irls_logistic(design: np.ndarray, y: np.ndarray, iterations: int = 40) -> np.ndarray:
    beta = np.zeros(design.shape[1])
    for _ in range(iterations):
        eta = design @ beta
        mu = 1 / (1 + np.exp(-np.clip(eta, -35, 35)))
        weight = np.maximum(mu * (1 - mu), 1e-9)
        gradient = design.T @ (y - mu)
        hessian = design.T @ (design * weight[:, None]) + np.eye(design.shape[1]) * 1e-6
        try:
            step = np.linalg.solve(hessian, gradient)
        except np.linalg.LinAlgError:
            break
        beta = beta + step
        if float(np.abs(step).max()) < 1e-10:
            break
    return beta


# ---------------------------------------------------------------------------
# Satellite: leave-one-book-out dispersion on OU 2.5 (report-only)
# ---------------------------------------------------------------------------

OU_BOOKS = ["b365", "pinn", "bfe"]  # real books only; mavg/mmax/bbav/bbmx are aggregates


def loo_dispersion_test(frame: pd.DataFrame, z_thresholds: tuple[float, ...] = (1.0, 1.5, 2.0)) -> dict:
    """Winner's-curse-safe dispersion diagnostic: for each real book, compare
    its pre-close Over price to the leave-one-out consensus of the other real
    books, studentize the gap per (league group x favourite bucket) cell, and
    score flagged bets by realized fair-close CLV. BH-FDR across cells."""

    fair = {}
    for book in OU_BOOKS:
        over_col, under_col = f"pre_ou25_over_{book}", f"pre_ou25_under_{book}"
        if over_col in frame.columns and under_col in frame.columns:
            fair[book] = _shin_two_way(
                frame[over_col].to_numpy(dtype=float), frame[under_col].to_numpy(dtype=float)
            )
    if len(fair) < 3:
        return {"status": "insufficient_books", "booksFound": sorted(fair)}

    close_fair = frame["close_p_over25"].to_numpy(dtype=float)
    league_group = frame["league_group"].to_numpy()
    records = []
    for book, own in fair.items():
        others = np.column_stack([values for name, values in fair.items() if name != book])
        with np.errstate(invalid="ignore"):
            consensus = np.nanmean(others, axis=1)
        both = np.isfinite(own) & np.isfinite(consensus) & np.isfinite(close_fair)
        odds_col = f"pre_ou25_over_{book}"
        odds = frame[odds_col].to_numpy(dtype=float)
        rows = np.flatnonzero(both & np.isfinite(odds))
        if rows.size == 0:
            continue
        records.append(
            pd.DataFrame(
                {
                    "book": book,
                    "gap": consensus[rows] - own[rows],
                    "own_fair": own[rows],
                    "odds": odds[rows],
                    "close_fair": close_fair[rows],
                    "league_group": league_group[rows],
                }
            )
        )
    if not records:
        return {"status": "no_rows"}
    data = pd.concat(records, ignore_index=True)
    data["fav_bucket"] = pd.cut(
        data["own_fair"], [0, 0.35, 0.5, 0.65, 1.0], labels=["low", "mid_low", "mid_high", "high"]
    )
    data["cell"] = (
        data["book"].astype(str)
        + "|"
        + data["league_group"].astype(str)
        + "|"
        + data["fav_bucket"].astype(str)
    )
    sigma = data.groupby("cell")["gap"].transform(lambda s: max(float(s.std(ddof=0)), 1e-4))
    data["z"] = data["gap"] / sigma
    data["clv"] = data["odds"] * data["close_fair"] - 1.0

    sweep = []
    for threshold in z_thresholds:
        flagged = data[data["z"] > threshold]
        cells = []
        for cell, group in flagged.groupby("cell"):
            n = len(group)
            if n < 50:
                continue
            mean_clv = float(group["clv"].mean())
            se = float(group["clv"].std(ddof=1)) / np.sqrt(n) if n > 1 else float("inf")
            t = mean_clv / se if se > 0 else 0.0
            from math import erf, sqrt as _sqrt

            p_value = 1 - 0.5 * (1 + erf(t / _sqrt(2)))
            cells.append({"cell": cell, "n": n, "meanClv": round(mean_clv, 5), "t": round(t, 2), "p": p_value})
        cells.sort(key=lambda item: item["p"])
        significant = 0
        for rank, cell in enumerate(cells, start=1):
            if cell["p"] <= 0.05 * rank / max(len(cells), 1):
                significant += 1
        sweep.append(
            {
                "zThreshold": threshold,
                "flagged": int(len(flagged)),
                "meanClv": round(float(flagged["clv"].mean()), 5) if len(flagged) else None,
                "cellsTested": len(cells),
                "cellsSignificantFdr05": significant,
                "topCells": [
                    {key: value for key, value in cell.items() if key != "p"} for cell in cells[:5]
                ],
            }
        )
    return {
        "status": "completed",
        "books": sorted(fair),
        "rows": int(len(data)),
        "sweep": sweep,
        "note": "report-only; scored by realized fair-close CLV (winner's-curse-safe)",
    }


# ---------------------------------------------------------------------------
# De-vig comparison (evidence for the runtime consensus switch)
# ---------------------------------------------------------------------------


def _proportional_devig(odds: np.ndarray) -> np.ndarray:
    implied = np.where(odds > 1.0, 1.0 / odds, np.nan)
    total = implied.sum(axis=1, keepdims=True)
    return implied / total


def _power_devig(odds: np.ndarray) -> np.ndarray:
    implied = np.where(odds > 1.0, 1.0 / odds, np.nan)
    out = np.full_like(implied, np.nan)
    valid = np.isfinite(implied).all(axis=1)
    imp = implied[valid]
    low = np.ones((imp.shape[0], 1))
    high = np.full((imp.shape[0], 1), 2.0)
    for _ in range(24):
        total = (imp**high).sum(axis=1, keepdims=True)
        needs = total > 1.0
        high = np.where(needs & (high < 64.0), high * 2, high)
    for _ in range(64):
        mid = (low + high) / 2
        total = (imp**mid).sum(axis=1, keepdims=True)
        go_up = total > 1.0
        low = np.where(go_up, mid, low)
        high = np.where(go_up, high, mid)
    exponent = (low + high) / 2
    powered = imp**exponent
    out[valid] = powered / powered.sum(axis=1, keepdims=True)
    return out


def devig_comparison(frame: pd.DataFrame, source: str = "mavg") -> dict:
    """Closing 1X2 for one source: proportional vs Shin vs power de-vig,
    scored on multiclass log loss / Brier and favourite-longshot slices."""

    from ml_app.training.dataset import shin_devig_matrix

    cols = [f"close_1x2_{sel}_{source}" for sel in ("home", "draw", "away")]
    if not all(col in frame.columns for col in cols):
        return {"status": "source_missing", "source": source}
    rows = frame[cols].notna().all(axis=1) & (frame["target_winner"] >= 0)
    if int(rows.sum()) < 5000:
        return {"status": "insufficient_rows", "rows": int(rows.sum())}

    odds = frame.loc[rows, cols].to_numpy(dtype=float)
    winner = frame.loc[rows, "target_winner"].to_numpy(dtype=int)
    onehot = np.eye(3)[winner]

    methods = {
        "proportional": _proportional_devig(odds),
        "shin": shin_devig_matrix(odds),
        "power": _power_devig(odds),
    }
    report: dict = {"status": "completed", "source": source, "rows": int(rows.sum()), "methods": {}}
    for name, probs in methods.items():
        valid = np.isfinite(probs).all(axis=1)
        p = np.clip(probs[valid], EPS, 1 - EPS)
        y = onehot[valid]
        log_loss = float(-(y * np.log(p)).sum(axis=1).mean())
        brier = float(((p - y) ** 2).sum(axis=1).mean())
        flat_p = p.ravel()
        flat_y = y.ravel()
        longshot = flat_p < 0.15
        favourite = flat_p > 0.75
        report["methods"][name] = {
            "logLoss": round(log_loss, 6),
            "brier": round(brier, 6),
            "longshotBias": round(float(flat_y[longshot].mean() - flat_p[longshot].mean()), 5)
            if longshot.any()
            else None,
            "favouriteBias": round(float(flat_y[favourite].mean() - flat_p[favourite].mean()), 5)
            if favourite.any()
            else None,
        }

    prop = report["methods"]["proportional"]
    shin = report["methods"]["shin"]
    slice_improves = (
        prop["longshotBias"] is not None
        and shin["longshotBias"] is not None
        and max(abs(shin["longshotBias"]), abs(shin["favouriteBias"] or 0.0))
        <= max(abs(prop["longshotBias"]), abs(prop["favouriteBias"] or 0.0))
    )
    report["shinGate"] = {
        "passed": bool(shin["logLoss"] <= prop["logLoss"] and slice_improves),
        "criteria": "shin logLoss <= proportional AND extreme-slice |bias| does not worsen",
    }
    return report


# ---------------------------------------------------------------------------
# Artifact assembly
# ---------------------------------------------------------------------------


def build_artifact(
    information: dict,
    consistency: dict,
    diagnostics: dict,
    dataset_rows: int,
) -> dict:
    pair_gates = {
        name: {key: value for key, value in stats.items() if key != "thresholds"}
        for name, stats in information.items()
    }
    any_passed = any(stats.get("passed") for stats in information.values())
    calibration_ok = consistency.get("passed", False)
    status = "passed" if any_passed and calibration_ok else "failed"

    leagues = {}
    if consistency.get("status") == "completed":
        leagues = {
            league: {
                "deltaShrink": values["deltaShrink"],
                "sampleSize": values["sampleSize"],
            }
            for league, values in consistency.get("leagues", {}).items()
        }

    return {
        "version": "joint_market_v1",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "datasetRows": dataset_rows,
        "gate": {"status": status, "pairs": pair_gates, "calibration": calibration_ok},
        "defaults": {
            "deltaShrink": consistency.get("globalDeltaShrink", 1.0),
            "overProbBuckets": consistency.get("overProbBuckets", []),
            "rhoJoint": None,
        },
        "leagues": leagues,
        "diagnostics": diagnostics,
    }

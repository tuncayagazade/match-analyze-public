"""Nested, market-anchored research evaluation.

This module is deliberately separate from runtime promotion. It treats each
``market x information horizon`` as its own experiment, selects de-vig and
feature-family specifications using only prior out-of-fold predictions, then
scores the complete selection procedure on the next season. Retrospective
success can only create a shadow candidate; it never opens a betting gate.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from math import ceil

import numpy as np
import pandas as pd

from ml_app.training.dataset import (
    DEVIG_METHODS,
    HORIZON_PHASES,
    information_time_audit,
    point_in_time_mask,
)
from ml_app.training.evaluate import binary_metrics, multiclass_metrics
from ml_app.training.market_stack import (
    binary_offset_feature_table,
    winner_offset_feature_table,
)
from ml_app.training.tilt import TiltModel, fit_binary_tilt, fit_winner_tilt

WINNER_SELECTIONS = ("home", "draw", "away")
CALIBRATED_DEVIG = "calibrated_multinomial"
RESEARCH_DEVIG_METHODS = (*DEVIG_METHODS, CALIBRATED_DEVIG)
DEFAULT_FEATURE_SETS: tuple[tuple[str, ...], ...] = (
    ("form",),
    ("rating",),
    ("schedule",),
    ("league",),
    ("microstructure",),
    ("market_surprise",),
    ("form", "rating", "schedule", "league"),
)


@dataclass(frozen=True)
class CandidateSpec:
    devig_method: str
    feature_families: tuple[str, ...] = ()
    training_window_seasons: int | None = None

    @property
    def market_only(self) -> bool:
        return len(self.feature_families) == 0

    @property
    def calibrated_devig(self) -> bool:
        return self.devig_method == CALIBRATED_DEVIG

    @property
    def key(self) -> str:
        families = "+".join(self.feature_families) if self.feature_families else "market_only"
        window = "all" if self.training_window_seasons is None else str(self.training_window_seasons)
        return f"{self.devig_method}:{families}:window_{window}"

    def to_dict(self) -> dict:
        return {
            "key": self.key,
            "devigMethod": self.devig_method,
            "featureFamilies": list(self.feature_families),
            "trainingWindowSeasons": self.training_window_seasons,
            "marketCoefficient": 1.0,
        }


@dataclass
class CandidateRun:
    spec: CandidateSpec
    oof_probs: np.ndarray
    final_model: TiltModel | None = None
    final_baseline_model: CalibratedDevigModel | None = None
    fold_seasons: list[int] = field(default_factory=list)
    eligible_rows: int = 0


@dataclass
class NestedResearchResult:
    market: str
    phase: str
    report: dict
    selected_probs: np.ndarray
    baseline_probs: np.ndarray
    final_spec: CandidateSpec | None
    final_model: TiltModel | None
    final_baseline_model: CalibratedDevigModel | None
    candidate_runs: dict[str, CandidateRun]


@dataclass
class CalibratedDevigModel:
    """Chronologically fitted favourite/longshot and outcome-bias correction.

    Winner uses ``softmax(intercept_k + slope * log(q_k))``. Binary markets
    use ``sigmoid(intercept + slope * logit(q))``. The input ``q`` is the
    proportional de-vig baseline, and the model is fitted only on the training
    side of each rolling-origin split.
    """

    market: str
    intercepts: np.ndarray
    slope: float
    l2: float
    source_models: dict[str, CalibratedDevigModel] = field(default_factory=dict)

    def _predict_parameters(
        self,
        probabilities: np.ndarray,
        intercepts: np.ndarray,
        slope: float,
    ) -> np.ndarray:
        q = np.asarray(probabilities, dtype=float)
        if self.market == "winner":
            scores = intercepts + slope * np.log(np.clip(q, 1e-6, 1.0))
            scores -= scores.max(axis=1, keepdims=True)
            exp_scores = np.exp(scores)
            return exp_scores / exp_scores.sum(axis=1, keepdims=True)
        clipped = np.clip(q, 1e-6, 1 - 1e-6)
        logits = np.log(clipped / (1 - clipped))
        return 1.0 / (
            1.0
            + np.exp(
                -np.clip(intercepts[0] + slope * logits, -40.0, 40.0)
            )
        )

    def predict(
        self,
        probabilities: np.ndarray,
        sources: np.ndarray | pd.Series | None = None,
    ) -> np.ndarray:
        q = np.asarray(probabilities, dtype=float)
        result = self._predict_parameters(q, self.intercepts, self.slope)
        if sources is None or not self.source_models:
            return result
        source_values = np.asarray(sources, dtype=object)
        for source, model in self.source_models.items():
            rows = source_values == source
            if rows.any():
                result[rows] = model._predict_parameters(
                    q[rows], model.intercepts, model.slope
                )
        return result

    def to_dict(self) -> dict:
        return {
            "kind": CALIBRATED_DEVIG,
            "market": self.market,
            "inputMethod": "proportional",
            "intercepts": [float(value) for value in self.intercepts],
            "slope": float(self.slope),
            "sourceModels": {
                source: {
                    "sampleSpecific": True,
                    "intercepts": [float(value) for value in model.intercepts],
                    "slope": float(model.slope),
                }
                for source, model in self.source_models.items()
            },
            "regularization": {"kind": "l2", "lambda": float(self.l2)},
            "runtimeCompatible": False,
        }


def fit_calibrated_devig(
    probabilities: np.ndarray,
    outcomes: np.ndarray,
    *,
    market: str,
    l2: float = 10.0,
    iterations: int = 40,
    sources: np.ndarray | pd.Series | None = None,
    min_source_rows: int = 2000,
) -> CalibratedDevigModel:
    """Fit a low-dimensional multinomial/logistic de-vig calibrator."""

    q = np.asarray(probabilities, dtype=float)
    if market == "winner":
        log_q = np.log(np.clip(q, 1e-6, 1.0))
        y = np.eye(3)[np.asarray(outcomes, dtype=int)]
        intercepts = np.zeros(3)
        slope = 1.0
        for _ in range(iterations):
            scores = intercepts + slope * log_q
            scores -= scores.max(axis=1, keepdims=True)
            exp_scores = np.exp(scores)
            fitted = exp_scores / exp_scores.sum(axis=1, keepdims=True)
            residual = fitted - y
            gradient = np.empty(4)
            gradient[:3] = residual.sum(axis=0) + l2 * intercepts
            gradient[3] = float((residual * log_q).sum()) + l2 * (slope - 1.0)

            hessian = np.zeros((4, 4))
            for a in range(3):
                for b in range(3):
                    weight = fitted[:, a] * (
                        (1.0 if a == b else 0.0) - fitted[:, b]
                    )
                    hessian[a, b] = weight.sum()
                expected_log_q = (fitted * log_q).sum(axis=1)
                cross = fitted[:, a] * (log_q[:, a] - expected_log_q)
                hessian[a, 3] = hessian[3, a] = cross.sum()
            expected = (fitted * log_q).sum(axis=1)
            variance = (fitted * (log_q - expected[:, None]) ** 2).sum(axis=1)
            hessian[3, 3] = variance.sum()
            hessian += np.diag([l2, l2, l2, l2]) + np.eye(4) * 1e-8
            step = np.linalg.solve(hessian, gradient)
            intercepts -= step[:3]
            intercepts -= intercepts.mean()
            slope = float(np.clip(slope - step[3], 0.1, 5.0))
            if float(np.abs(step).max()) < 1e-8:
                break
        model = CalibratedDevigModel(
            market=market,
            intercepts=intercepts,
            slope=slope,
            l2=l2,
        )
    else:
        clipped = np.clip(q, 1e-6, 1 - 1e-6)
        x = np.log(clipped / (1 - clipped))
        y = np.asarray(outcomes, dtype=float)
        params = np.array([0.0, 1.0])
        design = np.column_stack([np.ones(len(x)), x])
        target = np.array([0.0, 1.0])
        for _ in range(iterations):
            logits = design @ params
            fitted = 1.0 / (1.0 + np.exp(-np.clip(logits, -40.0, 40.0)))
            gradient = design.T @ (fitted - y) + l2 * (params - target)
            weights = np.clip(fitted * (1 - fitted), 1e-9, None)
            hessian = design.T @ (design * weights[:, None]) + np.eye(2) * l2
            step = np.linalg.solve(hessian, gradient)
            params -= step
            params[1] = np.clip(params[1], 0.1, 5.0)
            if float(np.abs(step).max()) < 1e-8:
                break
        model = CalibratedDevigModel(
            market=market,
            intercepts=params[:1],
            slope=float(params[1]),
            l2=l2,
        )

    if sources is not None:
        source_values = np.asarray(sources, dtype=object)
        for source in sorted(set(source_values.astype(str))):
            rows = source_values.astype(str) == source
            if rows.sum() < min_source_rows:
                continue
            source_outcomes = np.asarray(outcomes)[rows]
            if len(np.unique(source_outcomes)) < (3 if market == "winner" else 2):
                continue
            model.source_models[source] = fit_calibrated_devig(
                q[rows],
                source_outcomes,
                market=market,
                l2=l2,
                iterations=iterations,
                sources=None,
                min_source_rows=min_source_rows,
            )
    return model


def candidate_grid(phase: str) -> list[CandidateSpec]:
    """Small, falsifiable grid; form receives the empirically relevant windows."""

    specs: list[CandidateSpec] = []
    feature_sets = [families for families in DEFAULT_FEATURE_SETS if phase == "pre" or families != ("microstructure",)]
    for method in RESEARCH_DEVIG_METHODS:
        specs.append(CandidateSpec(method))
        for families in feature_sets:
            windows = (6, 10, None) if families == ("form",) else (None,)
            for window in windows:
                specs.append(CandidateSpec(method, families, window))
    return specs


def _target(frame: pd.DataFrame, market: str) -> np.ndarray:
    if market == "winner":
        return frame["target_winner"].to_numpy(int)
    if market in {"over25", "btts"}:
        return frame[f"target_{market}"].to_numpy(float)
    raise ValueError(f"Unsupported market: {market}")


def _baseline(frame: pd.DataFrame, market: str, phase: str, method: str) -> np.ndarray:
    column_method = "proportional" if method == CALIBRATED_DEVIG else method
    if market == "winner":
        return np.column_stack(
            [
                frame[f"{phase}_{column_method}_p_{selection}"].to_numpy(float)
                for selection in WINNER_SELECTIONS
            ]
        )
    return frame[f"{phase}_{column_method}_p_{market}"].to_numpy(float)


def _source_values(frame: pd.DataFrame, market: str, phase: str) -> np.ndarray:
    if market == "winner":
        column = f"{phase}_1x2_source"
    else:
        prefix = "ou25" if market == "over25" else "btts"
        column = f"{phase}_{prefix}_source"
    return frame[column].fillna("none").astype(str).to_numpy(object)


def _feature_table(frame: pd.DataFrame, market: str, families: tuple[str, ...]) -> pd.DataFrame:
    if market == "winner":
        return winner_offset_feature_table(frame, feature_families=families)
    return binary_offset_feature_table(frame, market, feature_families=families)


def _finite_probabilities(probs: np.ndarray) -> np.ndarray:
    return np.isfinite(probs).all(axis=1) if probs.ndim == 2 else np.isfinite(probs)


def _candidate_eligibility(
    frame: pd.DataFrame,
    market: str,
    phase: str,
    spec: CandidateSpec,
) -> np.ndarray:
    target = _target(frame, market)
    outcome_known = target >= 0 if market == "winner" else np.isfinite(target)
    baseline = _baseline(frame, market, phase, spec.devig_method)
    available_columns: tuple[str, ...] = ()
    if set(spec.feature_families) & {"form", "rating", "schedule"}:
        available_columns = ("home_form_available_at", "away_form_available_at")
    chronology = point_in_time_mask(
        frame,
        phase,
        market=market,
        feature_available_columns=available_columns,
    ).to_numpy()
    return outcome_known & _finite_probabilities(baseline) & chronology


def run_candidate(
    frame: pd.DataFrame,
    *,
    market: str,
    phase: str,
    spec: CandidateSpec,
    min_train_rows: int,
    l2: float = 10.0,
) -> CandidateRun:
    n = len(frame)
    baseline = _baseline(frame, market, phase, spec.devig_method)
    eligible = _candidate_eligibility(frame, market, phase, spec)
    output_shape = (n, 3) if market == "winner" else (n,)
    oof = np.full(output_shape, np.nan)
    result = CandidateRun(spec=spec, oof_probs=oof, eligible_rows=int(eligible.sum()))
    if spec.market_only and not spec.calibrated_devig:
        oof[eligible] = baseline[eligible]
        return result

    table = (
        _feature_table(frame, market, spec.feature_families)
        if not spec.market_only
        else None
    )
    target = _target(frame, market)
    sources = _source_values(frame, market, phase)
    seasons = frame["season"].to_numpy(int)
    season_values = sorted(set(seasons[eligible]))
    for season in season_values:
        train = eligible & (seasons < season)
        if spec.training_window_seasons is not None:
            train &= seasons >= season - spec.training_window_seasons
        test = eligible & (seasons == season)
        if train.sum() < min_train_rows or not test.any():
            continue
        train_baseline = baseline[train]
        test_baseline = baseline[test]
        if spec.calibrated_devig:
            calibrator = fit_calibrated_devig(
                train_baseline,
                target[train],
                market=market,
                l2=l2,
                sources=sources[train],
            )
            train_baseline = calibrator.predict(train_baseline, sources[train])
            test_baseline = calibrator.predict(test_baseline, sources[test])
        if spec.market_only:
            oof[test] = test_baseline
            result.fold_seasons.append(int(season))
            continue
        assert table is not None
        if market == "winner":
            model = fit_winner_tilt(
                table.loc[train], train_baseline, target[train].astype(int), l2=l2
            )
            oof[test] = model.winner_probs(table.loc[test], test_baseline)
        else:
            model = fit_binary_tilt(
                table.loc[train],
                train_baseline,
                target[train],
                market=market,
                l2=l2,
            )
            oof[test] = model.binary_probs(table.loc[test], test_baseline)
        result.fold_seasons.append(int(season))

    final_train = eligible.copy()
    if spec.training_window_seasons is not None and final_train.any():
        last_season = int(seasons[final_train].max())
        final_train &= seasons >= last_season - spec.training_window_seasons + 1
    if final_train.sum() >= min_train_rows:
        final_baseline = baseline[final_train]
        if spec.calibrated_devig:
            result.final_baseline_model = fit_calibrated_devig(
                final_baseline,
                target[final_train],
                market=market,
                l2=l2,
                sources=sources[final_train],
            )
            final_baseline = result.final_baseline_model.predict(
                final_baseline, sources[final_train]
            )
        if spec.market_only:
            return result
        assert table is not None
        if market == "winner":
            result.final_model = fit_winner_tilt(
                table.loc[final_train],
                final_baseline,
                target[final_train].astype(int),
                l2=l2,
            )
        else:
            result.final_model = fit_binary_tilt(
                table.loc[final_train],
                final_baseline,
                target[final_train],
                market=market,
                l2=l2,
            )
    return result


def _losses(probs: np.ndarray, outcomes: np.ndarray, market: str) -> tuple[np.ndarray, np.ndarray]:
    if market == "winner":
        normalized = np.clip(probs, 1e-12, 1.0)
        normalized /= normalized.sum(axis=1, keepdims=True)
        onehot = np.eye(3)[outcomes.astype(int)]
        logloss = -np.log(normalized[np.arange(len(outcomes)), outcomes.astype(int)])
        brier = ((normalized - onehot) ** 2).sum(axis=1)
        return logloss, brier
    p = np.clip(probs, 1e-12, 1 - 1e-12)
    y = outcomes.astype(float)
    return -(y * np.log(p) + (1 - y) * np.log(1 - p)), (p - y) ** 2


def _candidate_score(
    run: CandidateRun,
    outcomes: np.ndarray,
    market: str,
    mask: np.ndarray,
    *,
    reference_rows: int,
    min_rows: int,
    min_coverage: float = 0.9,
) -> tuple[float, float, int, float] | None:
    rows = mask & _finite_probabilities(run.oof_probs)
    count = int(rows.sum())
    coverage = count / max(reference_rows, 1)
    if count < min_rows or coverage < min_coverage:
        return None
    logloss, brier = _losses(run.oof_probs[rows], outcomes[rows], market)
    return float(logloss.mean()), float(brier.mean()), count, coverage


def _select_spec(
    runs: dict[str, CandidateRun],
    outcomes: np.ndarray,
    market: str,
    mask: np.ndarray,
    *,
    min_rows: int,
    market_only: bool | None,
) -> tuple[CandidateSpec, dict] | None:
    reference_rows = int(mask.sum())
    choices: list[tuple[float, float, str, CandidateSpec, dict]] = []
    for run in runs.values():
        if market_only is not None and run.spec.market_only != market_only:
            continue
        score = _candidate_score(
            run,
            outcomes,
            market,
            mask,
            reference_rows=reference_rows,
            min_rows=min_rows,
        )
        if score is None:
            continue
        logloss, brier, count, coverage = score
        choices.append(
            (
                logloss,
                brier,
                run.spec.key,
                run.spec,
                {
                    "sampleSize": count,
                    "coverage": round(coverage, 6),
                    "logLoss": round(logloss, 8),
                    "brierScore": round(brier, 8),
                },
            )
        )
    if not choices:
        return None
    choices.sort(key=lambda item: (item[0], item[1], item[2]))
    best = choices[0]
    return best[3], best[4]


def nested_select(
    frame: pd.DataFrame,
    *,
    market: str,
    phase: str,
    runs: dict[str, CandidateRun],
    min_selection_rows: int,
    selection_history_seasons: int = 6,
) -> tuple[
    np.ndarray,
    np.ndarray,
    list[dict],
    CandidateSpec | None,
    dict[str, dict],
]:
    outcomes = _target(frame, market)
    seasons = frame["season"].to_numpy(int)
    sources = _source_values(frame, market, phase)
    selected = np.full((len(frame), 3), np.nan) if market == "winner" else np.full(len(frame), np.nan)
    baseline = np.full_like(selected, np.nan)
    selections: list[dict] = []
    reference_available = np.zeros(len(frame), dtype=bool)
    for run in runs.values():
        if run.spec.market_only:
            reference_available |= _finite_probabilities(run.oof_probs)

    for outer_season in sorted(set(seasons)):
        history = (seasons < outer_season) & (seasons >= outer_season - selection_history_seasons)
        outcome_known = outcomes >= 0 if market == "winner" else np.isfinite(outcomes)
        history &= outcome_known & reference_available
        pooled_baseline_choice = _select_spec(
            runs,
            outcomes,
            market,
            history,
            min_rows=min_selection_rows,
            market_only=True,
        )
        pooled_model_choice = _select_spec(
            runs,
            outcomes,
            market,
            history,
            min_rows=min_selection_rows,
            market_only=None,
        )
        if pooled_baseline_choice is None or pooled_model_choice is None:
            continue
        test = seasons == outer_season
        test_sources = sorted(set(sources[test & reference_available]))
        for source in test_sources:
            source_history = history & (sources == source)
            baseline_choice = _select_spec(
                runs,
                outcomes,
                market,
                source_history,
                min_rows=min_selection_rows,
                market_only=True,
            )
            model_choice = _select_spec(
                runs,
                outcomes,
                market,
                source_history,
                min_rows=min_selection_rows,
                market_only=None,
            )
            selection_scope = "source"
            if baseline_choice is None or model_choice is None:
                baseline_choice = pooled_baseline_choice
                model_choice = pooled_model_choice
                selection_scope = "pooled_fallback"
            baseline_spec, baseline_score = baseline_choice
            model_spec, model_score = model_choice
            source_test = test & (sources == source)
            model_run = runs[model_spec.key]
            model_available = source_test & _finite_probabilities(model_run.oof_probs)
            baseline_run = runs[baseline_spec.key]
            same_time_baseline = baseline_run.oof_probs
            rows = model_available & _finite_probabilities(same_time_baseline)
            if not rows.any():
                continue
            selected[rows] = model_run.oof_probs[rows]
            baseline[rows] = same_time_baseline[rows]
            selections.append(
                {
                    "outerSeason": int(outer_season),
                    "innerTrainingThroughSeason": int(outer_season - 1),
                    "source": str(source),
                    "selectionScope": selection_scope,
                    "sourceHistoryRows": int(source_history.sum()),
                    "testRows": int(rows.sum()),
                    "selectedBaseline": baseline_spec.to_dict(),
                    "selectedModel": model_spec.to_dict(),
                    "innerBaselineScore": baseline_score,
                    "innerModelScore": model_score,
                }
            )

    last_season = int(seasons[reference_available].max()) if reference_available.any() else 0
    all_history = (
        ((outcomes >= 0) if market == "winner" else np.isfinite(outcomes))
        & reference_available
        & (seasons >= last_season - selection_history_seasons + 1)
    )
    final_choice = _select_spec(
        runs,
        outcomes,
        market,
        all_history,
        min_rows=min_selection_rows,
        market_only=None,
    )
    final_spec = final_choice[0] if final_choice is not None else None
    final_by_source: dict[str, dict] = {}
    for source in sorted(set(sources[all_history])):
        source_history = all_history & (sources == source)
        source_baseline_choice = _select_spec(
            runs,
            outcomes,
            market,
            source_history,
            min_rows=min_selection_rows,
            market_only=True,
        )
        source_model_choice = _select_spec(
            runs,
            outcomes,
            market,
            source_history,
            min_rows=min_selection_rows,
            market_only=None,
        )
        if source_baseline_choice is None or source_model_choice is None:
            continue
        final_by_source[str(source)] = {
            "historyRows": int(source_history.sum()),
            "selectedBaseline": source_baseline_choice[0].to_dict(),
            "selectedModel": source_model_choice[0].to_dict(),
            "baselineScore": source_baseline_choice[1],
            "modelScore": source_model_choice[1],
        }
    return selected, baseline, selections, final_spec, final_by_source


def moving_month_block_interval(
    deltas: np.ndarray,
    dates: pd.Series,
    *,
    samples: int = 1000,
    block_months: int = 3,
    seed: int = 20260720,
) -> dict:
    valid = np.isfinite(deltas) & pd.to_datetime(dates, utc=True, errors="coerce").notna().to_numpy()
    values = np.asarray(deltas, dtype=float)[valid]
    if values.size == 0:
        return {"estimate": None, "lower95": None, "upper95": None, "samples": 0}
    date_values = pd.to_datetime(dates, utc=True, errors="coerce")[valid]
    month_keys = date_values.dt.strftime("%Y-%m").to_numpy()
    months = np.array(sorted(set(month_keys)))
    month_sums = np.array([values[month_keys == month].sum() for month in months])
    month_counts = np.array([(month_keys == month).sum() for month in months])
    estimate = float(values.mean())
    if len(months) < 2 or samples <= 0:
        return {
            "estimate": round(estimate, 8),
            "lower95": round(estimate, 8),
            "upper95": round(estimate, 8),
            "samples": 0,
            "blockMonths": block_months,
            "calendarMonths": int(len(months)),
        }

    block = min(block_months, len(months))
    starts = np.arange(max(len(months) - block + 1, 1))
    rng = np.random.default_rng(seed)
    draws = np.empty(samples)
    required_blocks = ceil(len(months) / block)
    for sample_index in range(samples):
        sampled_months: list[int] = []
        for start in rng.choice(starts, size=required_blocks, replace=True):
            sampled_months.extend(range(int(start), min(int(start) + block, len(months))))
        sampled = np.asarray(sampled_months[: len(months)], dtype=int)
        draws[sample_index] = month_sums[sampled].sum() / month_counts[sampled].sum()
    lower, upper = np.quantile(draws, [0.025, 0.975])
    return {
        "estimate": round(estimate, 8),
        "lower95": round(float(lower), 8),
        "upper95": round(float(upper), 8),
        "positiveShare": round(float((draws > 0).mean()), 4),
        "samples": int(samples),
        "blockMonths": int(block),
        "calendarMonths": int(len(months)),
    }


@dataclass
class RidgeDriftModel:
    """Outcome-independent model of movement from a horizon to fair close."""

    market: str
    feature_names: list[str]
    medians: np.ndarray
    means: np.ndarray
    stds: np.ndarray
    coefficients: np.ndarray
    intercepts: np.ndarray
    l2: float

    def transform(self, table: pd.DataFrame) -> np.ndarray:
        x = table[self.feature_names].to_numpy(float)
        x = np.where(np.isfinite(x), x, np.broadcast_to(self.medians, x.shape))
        return (x - self.means) / self.stds

    def predict(self, table: pd.DataFrame, horizon_probs: np.ndarray) -> np.ndarray:
        delta = self.transform(table) @ self.coefficients + self.intercepts
        if self.market == "winner":
            delta -= delta.mean(axis=1, keepdims=True)
            scores = np.log(np.clip(horizon_probs, 1e-6, 1.0)) + delta
            scores -= scores.max(axis=1, keepdims=True)
            exp_scores = np.exp(scores)
            return exp_scores / exp_scores.sum(axis=1, keepdims=True)
        p = np.clip(horizon_probs, 1e-6, 1 - 1e-6)
        logits = np.log(p / (1 - p)) + delta[:, 0]
        return 1.0 / (1.0 + np.exp(-np.clip(logits, -40.0, 40.0)))

    def to_dict(self) -> dict:
        return {
            "kind": "market_close_drift_ridge_v1",
            "market": self.market,
            "featureNames": self.feature_names,
            "normalization": {
                name: {
                    "median": float(self.medians[index]),
                    "mean": float(self.means[index]),
                    "std": float(self.stds[index]),
                }
                for index, name in enumerate(self.feature_names)
            },
            "coefficients": self.coefficients.tolist(),
            "intercepts": self.intercepts.tolist(),
            "regularization": {"kind": "l2", "lambda": float(self.l2)},
            "purpose": "timing_and_clv_only",
            "outcomeModel": False,
            "runtimeCompatible": False,
        }


def _fit_ridge_drift(
    table: pd.DataFrame,
    targets: np.ndarray,
    *,
    market: str,
    l2: float = 20.0,
) -> RidgeDriftModel:
    x = table.to_numpy(float)
    finite = np.isfinite(x)
    medians = np.array(
        [np.median(x[finite[:, index], index]) if finite[:, index].any() else 0.0 for index in range(x.shape[1])]
    )
    x = np.where(finite, x, np.broadcast_to(medians, x.shape))
    means = x.mean(axis=0)
    stds = x.std(axis=0)
    stds = np.where(stds < 1e-9, 1.0, stds)
    normalized = (x - means) / stds
    design = np.column_stack([normalized, np.ones(len(normalized))])
    penalty = np.eye(design.shape[1]) * l2
    penalty[-1, -1] = 1e-8
    params = np.linalg.solve(design.T @ design + penalty, design.T @ targets)
    return RidgeDriftModel(
        market=market,
        feature_names=list(table.columns),
        medians=medians,
        means=means,
        stds=stds,
        coefficients=params[:-1],
        intercepts=np.atleast_1d(params[-1]),
        l2=l2,
    )


def _drift_feature_table(
    frame: pd.DataFrame,
    *,
    market: str,
    phase: str,
    probabilities: np.ndarray,
) -> pd.DataFrame:
    data: dict[str, np.ndarray] = {}
    if market == "winner":
        q = np.clip(probabilities, 1e-6, 1.0)
        data["log_home_draw_ratio"] = np.log(q[:, 0] / q[:, 1])
        data["log_away_draw_ratio"] = np.log(q[:, 2] / q[:, 1])
        data["market_entropy"] = -(q * np.log(q)).sum(axis=1)
        source_column = f"{phase}_1x2_source"
    else:
        q = np.clip(probabilities, 1e-6, 1 - 1e-6)
        data["market_logit"] = np.log(q / (1 - q))
        data["market_entropy"] = -(q * np.log(q) + (1 - q) * np.log(1 - q))
        prefix = "ou25" if market == "over25" else "btts"
        source_column = f"{phase}_{prefix}_source"
    prefix = phase if market == "winner" else f"{phase}_{'ou25' if market == 'over25' else 'btts'}"
    lead = pd.to_numeric(frame[f"{prefix}_lead_minutes"], errors="coerce").to_numpy(float)
    data["log_lead_minutes"] = np.log1p(np.clip(lead, 0.0, None))
    source = frame[source_column].fillna("none").astype(str)
    for key in ("b365", "pinn", "mavg", "mmax", "bbav", "bbmx", "bfe", "cons"):
        data[f"source_{key}"] = source.eq(key).to_numpy(float)
    return pd.DataFrame(data, index=frame.index)


def evaluate_market_drift(
    frame: pd.DataFrame,
    *,
    market: str,
    phase: str,
    devig_method: str = "power",
    min_train_rows: int = 20000,
    bootstrap_samples: int = 1000,
) -> dict:
    """Predict fair closing movement without using the match outcome.

    This is a timing/CLV research product only. It is evaluated against the
    future closing probability distribution and never enters outcome-model
    selection or probability promotion gates.
    """

    if phase == "close":
        return {
            "market": market,
            "phase": phase,
            "status": "not_applicable",
            "reason": "closing is the target, not an input horizon",
        }
    horizon = _baseline(frame, market, phase, devig_method)
    closing = _baseline(frame, market, "close", devig_method)
    current_valid = point_in_time_mask(frame, phase, market=market).to_numpy()
    closing_valid = point_in_time_mask(frame, "close", market=market).to_numpy()
    current_prefix = phase if market == "winner" else f"{phase}_{'ou25' if market == 'over25' else 'btts'}"
    close_prefix = "close" if market == "winner" else f"close_{'ou25' if market == 'over25' else 'btts'}"
    current_as_of = pd.to_datetime(
        frame[f"{current_prefix}_forecast_as_of"], utc=True, errors="coerce"
    )
    close_as_of = pd.to_datetime(
        frame[f"{close_prefix}_forecast_as_of"], utc=True, errors="coerce"
    )
    eligible = (
        current_valid
        & closing_valid
        & _finite_probabilities(horizon)
        & _finite_probabilities(closing)
        & (close_as_of > current_as_of).to_numpy()
    )
    output = (
        np.full((len(frame), 3), np.nan)
        if market == "winner"
        else np.full(len(frame), np.nan)
    )
    table = _drift_feature_table(
        frame, market=market, phase=phase, probabilities=horizon
    )
    if market == "winner":
        raw_target = np.log(np.clip(closing, 1e-6, 1.0)) - np.log(
            np.clip(horizon, 1e-6, 1.0)
        )
        raw_target -= raw_target.mean(axis=1, keepdims=True)
    else:
        close_clip = np.clip(closing, 1e-6, 1 - 1e-6)
        horizon_clip = np.clip(horizon, 1e-6, 1 - 1e-6)
        raw_target = (
            np.log(close_clip / (1 - close_clip))
            - np.log(horizon_clip / (1 - horizon_clip))
        )[:, None]

    seasons = frame["season"].to_numpy(int)
    folds: list[dict] = []
    for season in sorted(set(seasons[eligible])):
        train = eligible & (seasons < season)
        test = eligible & (seasons == season)
        if train.sum() < min_train_rows or not test.any():
            continue
        model = _fit_ridge_drift(
            table.loc[train], raw_target[train], market=market
        )
        output[test] = model.predict(table.loc[test], horizon[test])
        folds.append(
            {
                "season": int(season),
                "trainRows": int(train.sum()),
                "testRows": int(test.sum()),
                "trainingThroughSeason": int(season - 1),
            }
        )

    evaluated = eligible & _finite_probabilities(output)
    if market == "winner":
        baseline_cross_entropy = -(
            closing[evaluated] * np.log(np.clip(horizon[evaluated], 1e-12, 1.0))
        ).sum(axis=1)
        model_cross_entropy = -(
            closing[evaluated] * np.log(np.clip(output[evaluated], 1e-12, 1.0))
        ).sum(axis=1)
        baseline_mse = ((horizon[evaluated] - closing[evaluated]) ** 2).mean(axis=1)
        model_mse = ((output[evaluated] - closing[evaluated]) ** 2).mean(axis=1)
    else:
        target = closing[evaluated]
        base = np.clip(horizon[evaluated], 1e-12, 1 - 1e-12)
        predicted = np.clip(output[evaluated], 1e-12, 1 - 1e-12)
        baseline_cross_entropy = -(
            target * np.log(base) + (1 - target) * np.log(1 - base)
        )
        model_cross_entropy = -(
            target * np.log(predicted) + (1 - target) * np.log(1 - predicted)
        )
        baseline_mse = (horizon[evaluated] - target) ** 2
        model_mse = (output[evaluated] - target) ** 2
    ce_delta = baseline_cross_entropy - model_cross_entropy
    mse_delta = baseline_mse - model_mse
    final_model = (
        _fit_ridge_drift(table.loc[eligible], raw_target[eligible], market=market)
        if eligible.sum() >= min_train_rows
        else None
    )
    return {
        "market": market,
        "phase": phase,
        "target": "future_same-method_fair_close",
        "devigMethod": devig_method,
        "purpose": "timing_and_clv_only",
        "outcomeModel": False,
        "status": "report_only" if evaluated.any() else "insufficient_coverage",
        "eligibleRows": int(eligible.sum()),
        "sampleSize": int(evaluated.sum()),
        "outerFolds": folds,
        "crossEntropyReduction": (
            round(float(ce_delta.mean()), 8) if len(ce_delta) else None
        ),
        "closingProbabilityMseReduction": (
            round(float(mse_delta.mean()), 8) if len(mse_delta) else None
        ),
        "uncertainty": {
            "crossEntropyReduction": moving_month_block_interval(
                ce_delta,
                frame.loc[evaluated, "date"],
                samples=bootstrap_samples,
                seed=20260722,
            ),
            "closingProbabilityMseReduction": moving_month_block_interval(
                mse_delta,
                frame.loc[evaluated, "date"],
                samples=bootstrap_samples,
                seed=20260723,
            ),
        },
        "finalModel": final_model.to_dict() if final_model is not None else None,
        "promotionBlocked": True,
    }


def _binary_calibration(probs: np.ndarray, outcomes: np.ndarray) -> dict:
    if len(outcomes) < 50 or len(np.unique(outcomes)) < 2:
        return {"intercept": None, "slope": None, "distance": None}
    p = np.clip(np.asarray(probs, dtype=float), 1e-6, 1 - 1e-6)
    y = np.asarray(outcomes, dtype=float)
    x = np.log(p / (1 - p))
    design = np.column_stack([np.ones(len(x)), x])
    params = np.array([0.0, 1.0])
    for _ in range(30):
        z = design @ params
        fitted = 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))
        gradient = design.T @ (fitted - y)
        weights = np.clip(fitted * (1 - fitted), 1e-8, None)
        hessian = design.T @ (design * weights[:, None]) + np.eye(2) * 1e-8
        step = np.linalg.solve(hessian, gradient)
        params -= step
        if np.abs(step).max() < 1e-8:
            break
    distance = abs(float(params[0])) + abs(float(params[1]) - 1.0)
    return {
        "intercept": round(float(params[0]), 6),
        "slope": round(float(params[1]), 6),
        "distance": round(distance, 6),
    }


def calibration_profile(probs: np.ndarray, outcomes: np.ndarray, market: str) -> dict:
    if market != "winner":
        return _binary_calibration(probs, outcomes)
    per_class = []
    for outcome in range(3):
        per_class.append(_binary_calibration(probs[:, outcome], (outcomes == outcome).astype(float)))
    distances = [item["distance"] for item in per_class if item["distance"] is not None]
    return {
        "method": "one_vs_rest",
        "classes": dict(zip(WINNER_SELECTIONS, per_class, strict=True)),
        "distance": round(float(np.mean(distances)), 6) if distances else None,
    }


def _group_evidence(
    frame: pd.DataFrame,
    rows: np.ndarray,
    logloss_delta: np.ndarray,
    brier_delta: np.ndarray,
    phase: str,
    market: str,
) -> dict:
    evidence: dict[str, list[dict]] = {}
    quality_column = (
        f"{phase}_source_quality"
        if market == "winner"
        else f"{phase}_{'ou25' if market == 'over25' else 'btts'}_source_quality"
    )
    for label, values in (
        ("league", frame["league"].astype(str).to_numpy()),
        ("source", _source_values(frame, market, phase).astype(str)),
        ("sourceQuality", frame[quality_column].astype(str).to_numpy()),
    ):
        groups = []
        for value in sorted(set(values[rows])):
            mask = rows & (values == value)
            local = np.flatnonzero(mask)
            if len(local) == 0:
                continue
            position = np.searchsorted(np.flatnonzero(rows), local)
            groups.append(
                {
                    label: value,
                    "sampleSize": int(len(local)),
                    "logLossDelta": round(float(logloss_delta[position].mean()), 8),
                    "brierDelta": round(float(brier_delta[position].mean()), 8),
                    "logLossContribution": round(float(logloss_delta[position].sum()), 8),
                }
            )
        evidence[label] = groups
    def positive_share(label: str) -> float:
        positive = [
            max(item["logLossContribution"], 0.0) for item in evidence[label]
        ]
        total = sum(positive)
        return max(positive, default=0.0) / total if total > 0 else 1.0

    return {
        **evidence,
        "largestPositiveLeagueContributionShare": round(
            float(positive_share("league")), 6
        ),
        "largestPositiveSourceContributionShare": round(
            float(positive_share("source")), 6
        ),
    }


def paired_evaluation(
    frame: pd.DataFrame,
    *,
    market: str,
    phase: str,
    model_probs: np.ndarray,
    baseline_probs: np.ndarray,
    bootstrap_samples: int,
) -> tuple[dict, np.ndarray]:
    outcomes = _target(frame, market)
    outcome_known = outcomes >= 0 if market == "winner" else np.isfinite(outcomes)
    rows = outcome_known & _finite_probabilities(model_probs) & _finite_probabilities(baseline_probs)
    y = outcomes[rows]
    model = model_probs[rows]
    baseline = baseline_probs[rows]
    model_ll, model_brier = _losses(model, y, market)
    baseline_ll, baseline_brier = _losses(baseline, y, market)
    ll_delta = baseline_ll - model_ll
    brier_delta = baseline_brier - model_brier

    metrics = multiclass_metrics if market == "winner" else binary_metrics
    model_metrics = metrics(model, y.astype(int) if market == "winner" else y)
    baseline_metrics = metrics(baseline, y.astype(int) if market == "winner" else y)
    uncertainty = {
        "logLossDelta": moving_month_block_interval(
            ll_delta,
            frame.loc[rows, "date"],
            samples=bootstrap_samples,
            seed=20260720,
        ),
        "brierDelta": moving_month_block_interval(
            brier_delta,
            frame.loc[rows, "date"],
            samples=bootstrap_samples,
            seed=20260721,
        ),
    }
    seasons = frame["season"].to_numpy(int)
    evaluated_seasons = sorted(set(seasons[rows]))
    recent = rows & np.isin(seasons, evaluated_seasons[-3:])
    recent_positions = np.searchsorted(np.flatnonzero(rows), np.flatnonzero(recent))
    group_evidence = _group_evidence(
        frame, rows, ll_delta, brier_delta, phase, market
    )
    summary = {
        "sampleSize": int(rows.sum()),
        "model": model_metrics,
        "sameTimeMarket": baseline_metrics,
        "logLossDelta": round(float(ll_delta.mean()), 8) if len(ll_delta) else None,
        "brierDelta": round(float(brier_delta.mean()), 8) if len(brier_delta) else None,
        "uncertainty": uncertainty,
        "calibration": {
            "model": calibration_profile(model, y, market),
            "market": calibration_profile(baseline, y, market),
        },
        "recentSeasons": {
            "seasons": [int(value) for value in evaluated_seasons[-3:]],
            "sampleSize": int(recent.sum()),
            "logLossDelta": round(float(ll_delta[recent_positions].mean()), 8)
            if len(recent_positions)
            else None,
            "brierDelta": round(float(brier_delta[recent_positions].mean()), 8)
            if len(recent_positions)
            else None,
        },
        "stability": group_evidence,
    }
    return summary, rows


def _runtime_parity(
    frame: pd.DataFrame,
    market: str,
    phase: str,
    spec: CandidateSpec | None,
    model: TiltModel | None,
    baseline_model: CalibratedDevigModel | None,
) -> dict:
    if spec is None:
        return {"passed": False, "reason": "no final specification"}
    if spec.market_only and not spec.calibrated_devig:
        return {"passed": True, "maxAbsoluteDifference": 0.0, "kind": "market_only"}
    if spec.calibrated_devig and baseline_model is None:
        return {"passed": False, "reason": "calibrated baseline was not fitted"}
    if not spec.market_only and model is None:
        return {"passed": False, "reason": "final model was not fitted"}
    baseline = _baseline(frame, market, phase, spec.devig_method)
    if spec.calibrated_devig:
        assert baseline_model is not None
        baseline = baseline_model.predict(
            baseline, _source_values(frame, market, phase)
        )
    usable = _finite_probabilities(baseline)
    indices = np.flatnonzero(usable)[:100]
    if len(indices) == 0:
        return {"passed": False, "reason": "no parity rows"}
    if spec.market_only:
        sums_valid = (
            np.allclose(baseline[indices].sum(axis=1), 1.0)
            if market == "winner"
            else bool(np.all((baseline[indices] > 0) & (baseline[indices] < 1)))
        )
        return {
            "passed": bool(sums_valid),
            "maxAbsoluteDifference": 0.0,
            "kind": CALIBRATED_DEVIG,
            "runtimeCompatible": False,
            "rows": int(len(indices)),
        }
    assert model is not None
    table = _feature_table(frame, market, spec.feature_families)
    transformed = model.transform(table.iloc[indices])
    tilt = transformed @ model.coefficients.T + model.intercepts
    if market == "winner":
        scores = np.log(np.clip(baseline[indices], 1e-3, 1.0)) + tilt
        scores -= scores.max(axis=1, keepdims=True)
        manual = np.exp(scores)
        manual /= manual.sum(axis=1, keepdims=True)
        direct = model.winner_probs(table.iloc[indices], baseline[indices])
    else:
        p = np.clip(baseline[indices], 1e-3, 1 - 1e-3)
        manual = 1.0 / (1.0 + np.exp(-(np.log(p / (1 - p)) + tilt[:, 0])))
        direct = model.binary_probs(table.iloc[indices], baseline[indices])
    difference = float(np.max(np.abs(manual - direct)))
    return {
        "passed": difference < 1e-10,
        "maxAbsoluteDifference": difference,
        "rows": int(len(indices)),
        "runtimeCompatible": not spec.calibrated_devig,
    }


def research_gate(
    summary: dict,
    *,
    info_time: dict,
    runtime_parity: dict,
    min_samples: int,
) -> dict:
    reasons: list[str] = []
    if summary["sampleSize"] < min_samples:
        reasons.append(f"sample {summary['sampleSize']} below minimum {min_samples}")
    for metric in ("logLossDelta", "brierDelta"):
        lower = summary["uncertainty"][metric]["lower95"]
        if lower is None or lower <= 0:
            reasons.append(f"{metric} lower 95% block bound is not above zero")
    recent = summary["recentSeasons"]
    if recent["logLossDelta"] is None or recent["logLossDelta"] <= 0:
        reasons.append("recent-season log-loss delta is not positive")
    if recent["brierDelta"] is None or recent["brierDelta"] <= 0:
        reasons.append("recent-season Brier delta is not positive")
    if summary["stability"]["largestPositiveLeagueContributionShare"] > 0.65:
        reasons.append("more than 65% of positive log-loss contribution comes from one league")
    if summary["stability"]["largestPositiveSourceContributionShare"] > 0.8:
        reasons.append("more than 80% of positive log-loss contribution comes from one source")
    model_calibration = summary["calibration"]["model"].get("distance")
    market_calibration = summary["calibration"]["market"].get("distance")
    if (
        model_calibration is None
        or market_calibration is None
        or model_calibration > market_calibration + 0.02
    ):
        reasons.append("calibration intercept/slope distance is worse than market tolerance")
    chronology_violations = (
        info_time.get("observedAfterAsOf", 0)
        + info_time.get("asOfAtOrAfterKickoff", 0)
    )
    if chronology_violations > 0:
        reasons.append(f"{chronology_violations} odds chronology violations")
    if not runtime_parity.get("passed", False):
        reasons.append("training/runtime score parity failed")
    if runtime_parity.get("runtimeCompatible") is False:
        reasons.append("selected baseline/source policy is not runtime-compatible")

    retrospective_passed = not reasons
    return {
        "retrospectivePassed": retrospective_passed,
        "promotionPassed": False,
        "status": "shadow_required" if retrospective_passed else "rejected",
        "reason": "; ".join(reasons)
        if reasons
        else "Retrospective gates passed; prospective frozen-specification shadow evidence is still mandatory.",
        "prospectiveRequirement": {
            "season": "2026/27",
            "specificationFrozen": retrospective_passed,
            "requiredBeforePromotion": True,
        },
    }


def evaluate_market_horizon(
    frame: pd.DataFrame,
    *,
    market: str,
    phase: str,
    min_train_rows: int = 20000,
    min_selection_rows: int = 3000,
    min_gate_samples: int = 5000,
    bootstrap_samples: int = 1000,
) -> NestedResearchResult:
    if phase not in HORIZON_PHASES:
        raise ValueError(f"Unsupported horizon phase: {phase}")
    runs: dict[str, CandidateRun] = {}
    for spec in candidate_grid(phase):
        run = run_candidate(
            frame,
            market=market,
            phase=phase,
            spec=spec,
            min_train_rows=min_train_rows,
        )
        runs[spec.key] = run

    selected, baseline, selections, final_spec, final_by_source = nested_select(
        frame,
        market=market,
        phase=phase,
        runs=runs,
        min_selection_rows=min_selection_rows,
    )
    final_model = runs[final_spec.key].final_model if final_spec is not None else None
    summary, rows = paired_evaluation(
        frame,
        market=market,
        phase=phase,
        model_probs=selected,
        baseline_probs=baseline,
        bootstrap_samples=bootstrap_samples,
    )
    audit = information_time_audit(frame, market=market)[phase]
    final_baseline_model = (
        runs[final_spec.key].final_baseline_model if final_spec is not None else None
    )
    parity = _runtime_parity(
        frame,
        market,
        phase,
        final_spec,
        final_model,
        final_baseline_model,
    )
    source_model_keys = {
        value["selectedModel"]["key"] for value in final_by_source.values()
    }
    if final_spec is not None and source_model_keys - {final_spec.key}:
        parity = {
            **parity,
            "passed": False,
            "runtimeCompatible": False,
            "reason": "source-specific final selections require multiple model specifications",
            "sourceModelKeys": sorted(source_model_keys),
        }
    gate = research_gate(
        summary,
        info_time=audit,
        runtime_parity=parity,
        min_samples=min_gate_samples,
    )
    report = {
        "market": market,
        "phase": phase,
        "horizons": sorted(set(frame.loc[rows, f"{phase}_horizon"].astype(str))) if rows.any() else [],
        "selectionProtocol": {
            "kind": "nested_prequential_rolling_origin",
            "innerHistorySeasons": 6,
            "outerUnit": "season",
            "sourceSpecificSelection": True,
            "sparseSourcePolicy": "pooled temporal fallback",
            "primaryLoss": "log_loss",
            "secondaryLoss": "brier",
            "marketCoefficient": 1.0,
        },
        "candidateSpecifications": [run.spec.to_dict() for run in runs.values()],
        "outerSelections": selections,
        "finalResearchCandidate": final_spec.to_dict() if final_spec is not None else None,
        "finalResearchCandidateBySource": final_by_source,
        "prospectiveFrozenCandidate": (
            final_spec.to_dict()
            if final_spec is not None and gate["retrospectivePassed"]
            else None
        ),
        "evaluation": summary,
        "informationTimeAudit": audit,
        "runtimeParity": parity,
        "gate": gate,
        "artifactStatus": "report_only",
    }
    return NestedResearchResult(
        market=market,
        phase=phase,
        report=report,
        selected_probs=selected,
        baseline_probs=baseline,
        final_spec=final_spec,
        final_model=final_model,
        final_baseline_model=final_baseline_model,
        candidate_runs=runs,
    )


def data_family_coverage(frame: pd.DataFrame) -> dict:
    """Coverage gates for complementary information pilots."""

    lineup_status = frame.get(
        "lineup_point_in_time_status", pd.Series("unavailable", index=frame.index)
    ).astype(str)
    trajectory = (
        frame["opening_power_p_home"].notna()
        & frame["movement_power_p_home"].notna()
        & frame["pre_power_p_home"].notna()
    )
    direct_btts_columns = [
        column
        for column in frame.columns
        if column.startswith("pre_btts_yes_") and column.endswith(("b365", "pinn", "bfe"))
    ]
    direct_btts = (
        frame[direct_btts_columns].notna().any(axis=1)
        if direct_btts_columns
        else pd.Series(False, index=frame.index)
    )
    direct_ah_columns = [
        column
        for column in frame.columns
        if column.startswith("pre_ah_home_") and column.endswith(("b365", "pinn", "bfe"))
    ]
    direct_ah = (
        frame[direct_ah_columns].notna().any(axis=1)
        if direct_ah_columns
        else pd.Series(False, index=frame.index)
    )
    executable_columns = [column for column in frame.columns if "_is_executable_" in column]
    executable = pd.Series(False, index=frame.index)
    for column in executable_columns:
        executable |= frame[column].astype(str).str.lower().eq("true")
    return {
        "lineupsPlayers": {
            "pointInTimeRows": int(lineup_status.isin(["expected", "confirmed"]).sum()),
            "eligibleForModeling": bool(lineup_status.isin(["expected", "confirmed"]).any()),
            "status": "blocked_no_timestamped_expected_or_confirmed_history",
        },
        "trueEventXg": {
            "rows": int(frame.get("true_xg_available", pd.Series(False, index=frame.index)).sum()),
            "eligibleForModeling": bool(
                frame.get("true_xg_available", pd.Series(False, index=frame.index)).any()
            ),
            "status": "provider_rows_only; proxy-shots and derived-goals are excluded",
        },
        "marketTrajectories": {
            "threeHorizonRows": int(trajectory.sum()),
            "eligibleForModeling": bool(trajectory.any()),
        },
        "directPrices": {
            "bttsRows": int(direct_btts.sum()),
            "asianHandicapRows": int(direct_ah.sum()),
            "explicitlyExecutableRows": int(executable.sum()),
        },
    }


def value_of_information(
    *,
    future_rows: int,
    coverage: float,
    delta_utility: float,
    cost: float,
) -> float:
    return float(future_rows * coverage * delta_utility - cost)

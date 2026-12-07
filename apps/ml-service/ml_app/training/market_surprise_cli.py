"""Focused, report-only research for market-surprise residuals.

The harness evaluates a candidate as a fixed market-offset model, then learns
how much of that candidate to use from prior out-of-fold seasons only. It does
not write runtime artifacts or alter promotion gates.
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from ml_app.training.dataset import DEVIG_METHODS, load_dataset
from ml_app.training.ratings import compute_rating_features
from ml_app.training.research import (
    CALIBRATED_DEVIG,
    CandidateSpec,
    _baseline,
    _finite_probabilities,
    _losses,
    _target,
    paired_evaluation,
    run_candidate,
)


DEFAULT_WEIGHTS = tuple(round(value, 2) for value in np.linspace(0.0, 1.0, 21))


def linear_probability_pool(
    baseline: np.ndarray, candidate: np.ndarray, weight: float
) -> np.ndarray:
    bounded = min(max(float(weight), 0.0), 1.0)
    pooled = (1.0 - bounded) * baseline + bounded * candidate
    if pooled.ndim == 2:
        totals = pooled.sum(axis=1, keepdims=True)
        pooled = np.divide(
            pooled,
            totals,
            out=np.full_like(pooled, np.nan),
            where=totals > 0,
        )
    return pooled


def cap_winner_tilt(
    baseline: np.ndarray, candidate: np.ndarray, max_allowed_tilt: float
) -> np.ndarray:
    """Apply the runtime's centered log-probability tilt cap."""

    baseline = np.clip(baseline, 1e-12, 1.0)
    candidate = np.clip(candidate, 1e-12, 1.0)
    delta = np.log(candidate) - np.log(baseline)
    delta -= delta.mean(axis=1, keepdims=True)
    bounded = np.clip(delta, -max_allowed_tilt, max_allowed_tilt)
    scores = np.log(baseline) + bounded
    scores -= scores.max(axis=1, keepdims=True)
    values = np.exp(scores)
    return values / values.sum(axis=1, keepdims=True)


def observed_tilt_cap(
    baseline: np.ndarray,
    candidate: np.ndarray,
    *,
    quantile: float = 0.999,
    hard_cap: float = 0.2,
) -> tuple[float, dict]:
    valid = _finite_probabilities(baseline) & _finite_probabilities(candidate)
    delta = np.log(np.clip(candidate[valid], 1e-12, 1.0)) - np.log(
        np.clip(baseline[valid], 1e-12, 1.0)
    )
    delta -= delta.mean(axis=1, keepdims=True)
    magnitudes = np.abs(delta).max(axis=1)
    selected = min(float(np.quantile(magnitudes, quantile)), hard_cap)
    selected = max(selected, 0.01)
    return selected, {
        "quantile": quantile,
        "observedQuantile": round(float(np.quantile(magnitudes, quantile)), 8),
        "observedMaximum": round(float(magnitudes.max()), 8),
        "hardCap": hard_cap,
        "selected": round(selected, 8),
    }


def select_safe_weight(
    baseline: np.ndarray,
    candidate: np.ndarray,
    outcomes: np.ndarray,
    *,
    market: str,
    weights: tuple[float, ...] = DEFAULT_WEIGHTS,
) -> tuple[float, list[dict]]:
    """Select log-loss-optimal weight subject to non-worse Brier history."""

    baseline_ll, baseline_brier = _losses(baseline, outcomes, market)
    baseline_log_loss = float(baseline_ll.mean())
    baseline_brier_score = float(baseline_brier.mean())
    diagnostics: list[dict] = []
    eligible: list[tuple[float, float, float]] = []
    for weight in weights:
        pooled = linear_probability_pool(baseline, candidate, weight)
        model_ll, model_brier = _losses(pooled, outcomes, market)
        log_loss = float(model_ll.mean())
        brier = float(model_brier.mean())
        diagnostics.append(
            {
                "weight": weight,
                "logLossDelta": baseline_log_loss - log_loss,
                "brierDelta": baseline_brier_score - brier,
            }
        )
        if log_loss <= baseline_log_loss and brier <= baseline_brier_score:
            eligible.append((log_loss, brier, weight))
    if not eligible:
        return 0.0, diagnostics
    eligible.sort(key=lambda item: (item[0], item[1], item[2]))
    return float(eligible[0][2]), diagnostics


def prequential_safe_blend(
    frame: pd.DataFrame,
    *,
    market: str,
    baseline_probs: np.ndarray,
    candidate_probs: np.ndarray,
    history_seasons: int = 6,
    min_selection_rows: int = 3000,
    selection_groups: np.ndarray | None = None,
    min_group_selection_rows: int = 1000,
    weights: tuple[float, ...] = DEFAULT_WEIGHTS,
) -> tuple[np.ndarray, list[dict]]:
    """Choose blend weight on prior OOF seasons and apply to the next season."""

    seasons = frame["season"].to_numpy(int)
    outcomes = _target(frame, market)
    valid = (
        ((outcomes >= 0) if market == "winner" else np.isfinite(outcomes))
        & _finite_probabilities(baseline_probs)
        & _finite_probabilities(candidate_probs)
    )
    output = np.full_like(candidate_probs, np.nan)
    selections: list[dict] = []
    group_labels = selection_groups.astype(str) if selection_groups is not None else None
    for season in sorted(set(seasons[valid])):
        history = (
            valid
            & (seasons < season)
            & (seasons >= season - history_seasons)
        )
        test = valid & (seasons == season)
        if history.sum() < min_selection_rows or not test.any():
            continue
        pooled_weight, pooled_diagnostics = select_safe_weight(
            baseline_probs[history],
            candidate_probs[history],
            outcomes[history],
            market=market,
            weights=weights,
        )
        if selection_groups is None:
            groups = [("__pooled__", test, history, pooled_weight, pooled_diagnostics)]
        else:
            groups = []
            assert group_labels is not None
            for group in sorted(set(group_labels[test])):
                group_test = test & (group_labels == group)
                group_history = history & (group_labels == group)
                # A sparse specialist has not earned permission to move away
                # from the market. It does not inherit a pooled correction.
                if group_history.sum() < min_group_selection_rows:
                    group_weight = 0.0
                    group_diagnostics = [
                        {"weight": 0.0, "logLossDelta": 0.0, "brierDelta": 0.0}
                    ]
                else:
                    group_weight, group_diagnostics = select_safe_weight(
                        baseline_probs[group_history],
                        candidate_probs[group_history],
                        outcomes[group_history],
                        market=market,
                        weights=weights,
                    )
                groups.append(
                    (group, group_test, group_history, group_weight, group_diagnostics)
                )
        for group, group_test, group_history, weight, diagnostics in groups:
            output[group_test] = linear_probability_pool(
                baseline_probs[group_test], candidate_probs[group_test], weight
            )
            selected = next(item for item in diagnostics if item["weight"] == weight)
            selections.append(
                {
                    "season": int(season),
                    "trainingThroughSeason": int(season - 1),
                    "group": group,
                    "historyRows": int(group_history.sum()),
                    "testRows": int(group_test.sum()),
                    "weight": weight,
                    "pooledWeight": pooled_weight,
                    "historyLogLossDelta": round(selected["logLossDelta"], 8),
                    "historyBrierDelta": round(selected["brierDelta"], 8),
                }
            )
    return output, selections


def prequential_expert_blend(
    frame: pd.DataFrame,
    *,
    market: str,
    baseline_probs: np.ndarray,
    candidate_probs: np.ndarray,
    weights: tuple[float, ...] = DEFAULT_WEIGHTS,
    market_prior_mass: float = 0.5,
) -> tuple[np.ndarray, list[dict]]:
    """Bayesian log-score mixture over fixed residual shrink strengths.

    The pure-market expert receives explicit prior protection. Predictions for
    every timestamp are emitted before outcomes at that timestamp update the
    expert posterior.
    """

    if not 0.0 < market_prior_mass < 1.0:
        raise ValueError("market_prior_mass must be between zero and one")
    if not weights or weights[0] != 0.0:
        raise ValueError("expert weights must start with the pure market")
    outcomes = _target(frame, market)
    valid = (
        ((outcomes >= 0) if market == "winner" else np.isfinite(outcomes))
        & _finite_probabilities(baseline_probs)
        & _finite_probabilities(candidate_probs)
    )
    output = np.full_like(candidate_probs, np.nan)
    log_posterior = np.full(len(weights), np.log((1.0 - market_prior_mass) / (len(weights) - 1)))
    log_posterior[0] = np.log(market_prior_mass)
    dates = pd.to_datetime(frame["date"], utc=True, errors="coerce")
    diagnostics: list[dict] = []
    for as_of, batch_frame in frame.loc[valid].groupby(dates[valid], sort=False):
        batch = batch_frame.index.to_numpy(dtype=int)
        posterior = np.exp(log_posterior - np.max(log_posterior))
        posterior /= posterior.sum()
        effective_weight = float(np.dot(posterior, np.asarray(weights)))
        output[batch] = linear_probability_pool(
            baseline_probs[batch], candidate_probs[batch], effective_weight
        )

        batch_outcomes = outcomes[batch].astype(int)
        for expert_index, weight in enumerate(weights):
            expert = linear_probability_pool(
                baseline_probs[batch], candidate_probs[batch], weight
            )
            if market == "winner":
                realized = expert[np.arange(len(batch)), batch_outcomes]
            else:
                realized = np.where(batch_outcomes > 0, expert, 1.0 - expert)
            log_posterior[expert_index] += float(
                np.log(np.clip(realized, 1e-12, 1.0)).sum()
            )
        log_posterior -= np.max(log_posterior)
        if not diagnostics or pd.Timestamp(as_of).year != diagnostics[-1]["year"]:
            diagnostics.append(
                {
                    "year": int(pd.Timestamp(as_of).year),
                    "effectiveWeight": round(effective_weight, 6),
                    "marketPosterior": round(float(posterior[0]), 6),
                }
            )
        else:
            diagnostics[-1]["effectiveWeightEnd"] = round(effective_weight, 6)
            diagnostics[-1]["marketPosteriorEnd"] = round(float(posterior[0]), 6)
    final_posterior = np.exp(log_posterior - np.max(log_posterior))
    final_posterior /= final_posterior.sum()
    if diagnostics:
        diagnostics[-1]["deploymentEffectiveWeight"] = round(
            float(np.dot(final_posterior, np.asarray(weights))), 8
        )
        diagnostics[-1]["deploymentMarketPosterior"] = round(
            float(final_posterior[0]), 8
        )
    return output, diagnostics


def json_ready(value):
    if isinstance(value, dict):
        return {str(key): json_ready(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_ready(item) for item in value]
    if isinstance(value, (np.floating, np.integer)):
        return value.item()
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, (pd.Timestamp, datetime)):
        return value.isoformat()
    return value


def grouped_score_deltas(
    frame: pd.DataFrame,
    *,
    market: str,
    model_probs: np.ndarray,
    baseline_probs: np.ndarray,
    groups: pd.Series,
) -> list[dict]:
    outcomes = _target(frame, market)
    valid = (
        ((outcomes >= 0) if market == "winner" else np.isfinite(outcomes))
        & _finite_probabilities(model_probs)
        & _finite_probabilities(baseline_probs)
    )
    model_ll, model_brier = _losses(model_probs[valid], outcomes[valid], market)
    baseline_ll, baseline_brier = _losses(
        baseline_probs[valid], outcomes[valid], market
    )
    labels = groups.astype(str).to_numpy()[valid]
    ll_delta = baseline_ll - model_ll
    brier_delta = baseline_brier - model_brier
    evidence: list[dict] = []
    for group in sorted(set(labels)):
        rows = labels == group
        evidence.append(
            {
                "group": group,
                "sampleSize": int(rows.sum()),
                "logLossDelta": round(float(ll_delta[rows].mean()), 8),
                "brierDelta": round(float(brier_delta[rows].mean()), 8),
            }
        )
    return evidence


def expert_promotion_gate(
    evaluation: dict,
    sensitivity: dict[str, dict],
    *,
    min_samples: int = 5000,
    max_calibration_distance_increase: float = 0.02,
    max_league_contribution_share: float = 0.65,
    max_source_contribution_share: float = 0.80,
) -> dict:
    reasons: list[str] = []
    if evaluation["sampleSize"] < min_samples:
        reasons.append("sample size below promotion minimum")
    for metric in ("logLossDelta", "brierDelta"):
        lower = evaluation["uncertainty"][metric]["lower95"]
        if lower is None or lower <= 0:
            reasons.append(f"{metric} lower 95% block bound is not positive")
    recent = evaluation["recentSeasons"]
    if recent["logLossDelta"] <= 0 or recent["brierDelta"] <= 0:
        reasons.append("recent-season proper-score deltas are not both positive")
    calibration_increase = (
        evaluation["calibration"]["model"]["distance"]
        - evaluation["calibration"]["market"]["distance"]
    )
    if calibration_increase > max_calibration_distance_increase:
        reasons.append("calibration distance increase exceeds tolerance")
    league_share = evaluation["stability"]["largestPositiveLeagueContributionShare"]
    source_share = evaluation["stability"]["largestPositiveSourceContributionShare"]
    if league_share > max_league_contribution_share:
        reasons.append("positive evidence is too league-concentrated")
    if source_share > max_source_contribution_share:
        reasons.append("positive evidence is too source-concentrated")
    robust_priors = 0
    for item in sensitivity.values():
        candidate = item["evaluation"]
        if all(
            candidate["uncertainty"][metric]["lower95"] is not None
            and candidate["uncertainty"][metric]["lower95"] > 0
            for metric in ("logLossDelta", "brierDelta")
        ):
            robust_priors += 1
    if robust_priors < 2:
        reasons.append("fewer than two market-prior settings pass both proper-score bounds")
    return {
        "status": "passed" if not reasons else "failed",
        "passed": not reasons,
        "reasons": reasons,
        "sampleSize": evaluation["sampleSize"],
        "logLossDelta": evaluation["logLossDelta"],
        "brierDelta": evaluation["brierDelta"],
        "logLossLower95": evaluation["uncertainty"]["logLossDelta"]["lower95"],
        "brierLower95": evaluation["uncertainty"]["brierDelta"]["lower95"],
        "recentLogLossDelta": recent["logLossDelta"],
        "recentBrierDelta": recent["brierDelta"],
        "calibrationDistanceIncrease": round(calibration_increase, 8),
        "largestPositiveLeagueContributionShare": league_share,
        "largestPositiveSourceContributionShare": source_share,
        "robustMarketPriorSettings": robust_priors,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Market-surprise residual research.")
    parser.add_argument("--dataset", default="ml_app/artifacts/training/dataset.csv")
    parser.add_argument(
        "--out", default="ml_app/artifacts/training/market-surprise-focused.json"
    )
    parser.add_argument(
        "--methods", default="power,shin,proportional,calibrated_multinomial"
    )
    parser.add_argument("--windows", default="all,6")
    parser.add_argument("--feature-family", default="market_surprise")
    parser.add_argument("--min-train-rows", type=int, default=20000)
    parser.add_argument("--min-selection-rows", type=int, default=3000)
    parser.add_argument("--selection-history-seasons", type=int, default=6)
    parser.add_argument("--selection-group", choices=("none", "league"), default="none")
    parser.add_argument("--min-group-selection-rows", type=int, default=1000)
    parser.add_argument("--bootstrap-samples", type=int, default=1000)
    parser.add_argument("--expert-market-priors", default="0.5,0.8,0.95")
    parser.add_argument("--min-runtime-support", type=float, default=float(np.log1p(8.0)))
    parser.add_argument("--artifact-out", default="")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    frame = load_dataset(args.dataset)
    frame = pd.concat([frame, compute_rating_features(frame)], axis=1)
    methods = [item.strip() for item in args.methods.split(",") if item.strip()]
    allowed_methods = {*DEVIG_METHODS, CALIBRATED_DEVIG}
    unknown = sorted(set(methods) - allowed_methods)
    if unknown:
        raise ValueError(f"Unknown methods: {unknown}")
    windows = [
        None if item.strip().lower() == "all" else int(item)
        for item in args.windows.split(",")
        if item.strip()
    ]
    expert_market_priors = tuple(
        float(item) for item in args.expert_market_priors.split(",") if item.strip()
    )

    experiments: dict[str, dict] = {}
    promotion_candidates: list[dict] = []
    for method in methods:
        baseline_spec = CandidateSpec(method)
        baseline_run = run_candidate(
            frame,
            market="winner",
            phase="pre",
            spec=baseline_spec,
            min_train_rows=args.min_train_rows,
        )
        baseline_probs = (
            baseline_run.oof_probs
            if method == CALIBRATED_DEVIG
            else _baseline(frame, "winner", "pre", method)
        )
        for window in windows:
            spec = CandidateSpec(method, (args.feature_family,), window)
            print(f"Evaluating {spec.key} ...", flush=True)
            candidate_run = run_candidate(
                frame,
                market="winner",
                phase="pre",
                spec=spec,
                min_train_rows=args.min_train_rows,
            )
            max_allowed_tilt, tilt_cap_diagnostic = observed_tilt_cap(
                baseline_probs,
                candidate_run.oof_probs,
            )
            runtime_candidate_probs = np.full_like(candidate_run.oof_probs, np.nan)
            runtime_rows = _finite_probabilities(baseline_probs) & _finite_probabilities(
                candidate_run.oof_probs
            )
            supported_rows = runtime_rows & (
                frame["market_surprise_support"].to_numpy(float)
                >= args.min_runtime_support
            )
            sparse_rows = runtime_rows & ~supported_rows
            runtime_candidate_probs[sparse_rows] = baseline_probs[sparse_rows]
            runtime_candidate_probs[supported_rows] = cap_winner_tilt(
                baseline_probs[supported_rows],
                candidate_run.oof_probs[supported_rows],
                max_allowed_tilt,
            )
            direct, direct_rows = paired_evaluation(
                frame,
                market="winner",
                phase="pre",
                model_probs=candidate_run.oof_probs,
                baseline_probs=baseline_probs,
                bootstrap_samples=args.bootstrap_samples,
            )
            runtime_capped_direct, _ = paired_evaluation(
                frame,
                market="winner",
                phase="pre",
                model_probs=runtime_candidate_probs,
                baseline_probs=baseline_probs,
                bootstrap_samples=args.bootstrap_samples,
            )
            outcomes = _target(frame, "winner")
            fixed_weight, fixed_grid = select_safe_weight(
                baseline_probs[direct_rows],
                runtime_candidate_probs[direct_rows],
                outcomes[direct_rows],
                market="winner",
            )
            fixed_probs = np.full_like(candidate_run.oof_probs, np.nan)
            fixed_probs[direct_rows] = linear_probability_pool(
                baseline_probs[direct_rows],
                runtime_candidate_probs[direct_rows],
                fixed_weight,
            )
            fixed, _ = paired_evaluation(
                frame,
                market="winner",
                phase="pre",
                model_probs=fixed_probs,
                baseline_probs=baseline_probs,
                bootstrap_samples=args.bootstrap_samples,
            )
            prequential_probs, selections = prequential_safe_blend(
                frame,
                market="winner",
                baseline_probs=baseline_probs,
                candidate_probs=runtime_candidate_probs,
                history_seasons=args.selection_history_seasons,
                min_selection_rows=args.min_selection_rows,
                selection_groups=(
                    frame["league"].astype(str).to_numpy()
                    if args.selection_group == "league"
                    else None
                ),
                min_group_selection_rows=args.min_group_selection_rows,
            )
            prequential, _ = paired_evaluation(
                frame,
                market="winner",
                phase="pre",
                model_probs=prequential_probs,
                baseline_probs=baseline_probs,
                bootstrap_samples=args.bootstrap_samples,
            )
            expert_sensitivity = {}
            for prior_mass in expert_market_priors:
                expert_probs, expert_diagnostics = prequential_expert_blend(
                    frame,
                    market="winner",
                    baseline_probs=baseline_probs,
                    candidate_probs=runtime_candidate_probs,
                    market_prior_mass=prior_mass,
                )
                expert, _ = paired_evaluation(
                    frame,
                    market="winner",
                    phase="pre",
                    model_probs=expert_probs,
                    baseline_probs=baseline_probs,
                    bootstrap_samples=args.bootstrap_samples,
                )
                expert_sensitivity[str(prior_mass)] = {
                    "marketPriorMass": prior_mass,
                    "diagnostics": expert_diagnostics,
                    "calendarYearEvidence": grouped_score_deltas(
                        frame,
                        market="winner",
                        model_probs=expert_probs,
                        baseline_probs=baseline_probs,
                        groups=frame["date"].dt.year,
                    ),
                    "evaluation": expert,
                }
            primary_key = str(expert_market_priors[0])
            primary_expert = expert_sensitivity[primary_key]
            promotion_gate = expert_promotion_gate(
                primary_expert["evaluation"], expert_sensitivity
            )
            runtime_artifact = None
            if promotion_gate["passed"] and candidate_run.final_model is not None:
                deployment_weight = primary_expert["diagnostics"][-1][
                    "deploymentEffectiveWeight"
                ]
                runtime_artifact = candidate_run.final_model.to_runtime_artifact(
                    group=args.feature_family,
                    max_allowed_tilt=max_allowed_tilt,
                    training={
                        "datasetRows": int(len(frame)),
                        "oofSampleSize": int(primary_expert["evaluation"]["sampleSize"]),
                        "firstEvaluationDate": frame.loc[direct_rows, "date"].min().isoformat(),
                        "lastEvaluationDate": frame.loc[direct_rows, "date"].max().isoformat(),
                        "featureStateHalfLifeDays": 390.0,
                        "featureStatePriorMatches": 8.0,
                        "currentMarketHorizon": "weekly_preclose",
                        "pastMarketPreference": ["closing", "preclose"],
                        "devigMethod": method,
                        "expertMarketPriorMass": expert_market_priors[0],
                    },
                )
                runtime_artifact.update(
                    {
                        "probabilityBlendWeight": deployment_weight,
                        "blendMethod": "linear_probability_pool",
                        "requiredRuntimeFeatures": {
                            "market_surprise_weekly_preclose_horizon": 1.0,
                            "market_surprise_v2_support": args.min_runtime_support,
                        },
                    }
                )
                promotion_candidates.append(
                    {
                        "key": spec.key,
                        "gate": promotion_gate,
                        "model": runtime_artifact,
                    }
                )
            experiments[spec.key] = {
                "specification": spec.to_dict(),
                "direct": direct,
                "runtimeTiltCap": tilt_cap_diagnostic,
                "runtimeSupportGate": {
                    "minimum": args.min_runtime_support,
                    "supportedRows": int(supported_rows.sum()),
                    "copiedMarketRows": int(sparse_rows.sum()),
                },
                "runtimeCappedDirect": runtime_capped_direct,
                "retrospectiveFixedBlend": {
                    "weight": fixed_weight,
                    "grid": fixed_grid,
                    "evaluation": fixed,
                    "selectionUsesFullOofHistory": True,
                    "promotionEligible": False,
                },
                "prequentialSafeBlend": {
                    "historySeasons": args.selection_history_seasons,
                    "selectionGroup": args.selection_group,
                    "minGroupSelectionRows": args.min_group_selection_rows,
                    "selections": selections,
                    "evaluation": prequential,
                },
                "prequentialExpertBlend": {
                    "primaryMarketPriorMass": expert_market_priors[0],
                    "sensitivity": expert_sensitivity,
                },
                "promotionGate": promotion_gate,
                "runtimeArtifact": runtime_artifact,
            }

    report = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "status": "passed_candidate" if promotion_candidates else "report_only",
        "dataset": {"path": args.dataset, "rows": int(len(frame))},
        "selectionContract": {
            "primary": "log_loss",
            "brierConstraint": "non_worse_on_prior_history",
            "weights": list(DEFAULT_WEIGHTS),
            "selectionHistorySeasons": args.selection_history_seasons,
            "selectionGroup": args.selection_group,
            "minGroupSelectionRows": args.min_group_selection_rows,
            "sameTimestampOutcomeUpdates": "batched",
            "automaticPromotion": False,
            "expertMarketPriorMasses": list(expert_market_priors),
        },
        "experiments": experiments,
    }
    path = Path(args.out)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(json_ready(report), indent=2), encoding="utf8")
    print(f"Focused report written to {path}")
    if args.artifact_out:
        if len(promotion_candidates) != 1:
            raise ValueError(
                "--artifact-out requires exactly one passing candidate; "
                f"found {len(promotion_candidates)}"
            )
        artifact_path = Path(args.artifact_out)
        artifact_path.parent.mkdir(parents=True, exist_ok=True)
        artifact_path.write_text(
            json.dumps(
                json_ready(
                    {
                        "schemaVersion": 1,
                        "generatedAt": report["generatedAt"],
                        "status": "passed",
                        **promotion_candidates[0],
                    }
                ),
                indent=2,
            ),
            encoding="utf8",
        )
        print(f"Runtime candidate written to {artifact_path}")


if __name__ == "__main__":
    main()

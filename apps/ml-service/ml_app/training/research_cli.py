"""Run the market-anchored, nested research protocol.

The resulting artifact is always report-only. Even a retrospective pass is
serialized as ``shadow_required`` and cannot be consumed by runtime residual
loading without a separate, explicit promotion step.
"""

from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from ml_app.training.dataset import PINNACLE_STALE_CUTOFF, information_time_audit, load_dataset
from ml_app.training.ratings import compute_rating_features
from ml_app.training.research import (
    data_family_coverage,
    evaluate_market_drift,
    evaluate_market_horizon,
)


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


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Nested market-anchored model research.")
    parser.add_argument("--dataset", default="ml_app/artifacts/training/dataset.csv")
    parser.add_argument(
        "--out", default="ml_app/artifacts/training/market-anchored-research.json"
    )
    parser.add_argument("--markets", default="winner,over25,btts")
    parser.add_argument("--phases", default="opening,movement,pre,close")
    parser.add_argument("--min-train-rows", type=int, default=20000)
    parser.add_argument("--min-selection-rows", type=int, default=3000)
    parser.add_argument("--min-gate-samples", type=int, default=5000)
    parser.add_argument("--bootstrap-samples", type=int, default=1000)
    parser.add_argument("--half-life-days", type=float, default=390.0)
    parser.add_argument("--dc-learning-rate", type=float, default=0.05)
    parser.add_argument("--elo-k", type=float, default=18.0)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    started = time.time()
    frame = load_dataset(args.dataset)
    ratings = compute_rating_features(
        frame,
        learning_rate=args.dc_learning_rate,
        half_life_days=args.half_life_days,
        elo_k=args.elo_k,
    )
    frame = pd.concat([frame, ratings], axis=1)

    markets = [value.strip() for value in args.markets.split(",") if value.strip()]
    phases = [value.strip() for value in args.phases.split(",") if value.strip()]
    experiments = {}
    shadow_candidates = {}
    for market in markets:
        for phase in phases:
            key = f"{market}:{phase}"
            print(f"Evaluating {key} ...")
            result = evaluate_market_horizon(
                frame,
                market=market,
                phase=phase,
                min_train_rows=args.min_train_rows,
                min_selection_rows=args.min_selection_rows,
                min_gate_samples=args.min_gate_samples,
                bootstrap_samples=args.bootstrap_samples,
            )
            experiments[key] = result.report
            retrospectively_eligible = result.report["gate"]["retrospectivePassed"]
            if (
                retrospectively_eligible
                and result.final_spec is not None
                and result.final_model is not None
            ):
                runtime_shape = result.final_model.to_runtime_artifact(
                    group=f"market_anchored_{phase}",
                    max_allowed_tilt=0.0,
                    training={
                        "market": market,
                        "phase": phase,
                        "horizon": result.report["horizons"],
                        "devigMethod": result.final_spec.devig_method,
                        "featureFamilies": list(result.final_spec.feature_families),
                        "trainingWindowSeasons": result.final_spec.training_window_seasons,
                        "trainingCutoff": frame["date"].max().isoformat(),
                        "gate": result.report["gate"],
                    },
                )
                runtime_shape["status"] = result.report["gate"]["status"]
                runtime_shape["maxAllowedTilt"] = 0.0
                runtime_shape["promotionBlocked"] = True
                if result.final_baseline_model is not None:
                    runtime_shape["baselineCalibration"] = (
                        result.final_baseline_model.to_dict()
                    )
                    runtime_shape["runtimeCompatible"] = False
                shadow_candidates[key] = runtime_shape
            elif (
                retrospectively_eligible
                and result.final_spec is not None
                and result.final_baseline_model is not None
            ):
                shadow_candidates[key] = {
                    **result.final_baseline_model.to_dict(),
                    "status": result.report["gate"]["status"],
                    "promotionBlocked": True,
                    "training": {
                        "market": market,
                        "phase": phase,
                        "horizon": result.report["horizons"],
                        "trainingCutoff": frame["date"].max().isoformat(),
                        "gate": result.report["gate"],
                    },
                }

    market_drift_models = {}
    for market in markets:
        for phase in phases:
            if phase == "close":
                continue
            key = f"{market}:{phase}->close"
            print(f"Evaluating drift {key} ...")
            market_drift_models[key] = evaluate_market_drift(
                frame,
                market=market,
                phase=phase,
                min_train_rows=args.min_train_rows,
                bootstrap_samples=args.bootstrap_samples,
            )

    generated_at = datetime.now(timezone.utc).isoformat()
    artifact = {
        "schemaVersion": 2,
        "generatedAt": generated_at,
        "kind": "market_anchored_nested_research_v1",
        "status": "report_only",
        "probabilityObjective": {
            "primary": "log_loss",
            "requiredSecondary": "brier_score",
            "notPrimary": ["accuracy", "ECE", "CLV", "ROI"],
        },
        "informationTimeContract": {
            "rule": "feature.availableAt <= forecast.asOf < kickoff",
            "horizons": {
                "opening": "72h to 24h",
                "movement": "24h to 6h",
                "preclose": "6h to 30m",
                "closing": "30m to 5m",
                "weekly_preclose": "Football-Data historical weekly collection; not live preclose",
            },
            "closingUse": "stretch reference or closing-horizon model only; never an earlier-horizon feature",
            "audit": {
                market: information_time_audit(frame, market=market)
                for market in markets
            },
        },
        "baselinePolicy": {
            "deVigCandidates": [
                "power",
                "shin",
                "proportional",
                "calibrated_multinomial",
            ],
            "selection": "inside prior temporal folds",
            "marketCoefficient": 1.0,
            "aggregatePseudoBooksCountAsBooks": False,
            "pinnacleFootballDataExcludedFrom": PINNACLE_STALE_CUTOFF.isoformat(),
            "stalePinnaclePolicy": "retained raw for audit; excluded from baseline selection, dispersion, and value simulation",
        },
        "dataset": {
            "path": str(args.dataset),
            "rows": int(len(frame)),
            "dateRange": {
                "start": frame["date"].min().isoformat(),
                "end": frame["date"].max().isoformat(),
            },
            "leagues": int(frame["league"].nunique()),
            "dataFamilyCoverage": data_family_coverage(frame),
        },
        "options": {
            "minTrainRows": args.min_train_rows,
            "minSelectionRows": args.min_selection_rows,
            "minGateSamples": args.min_gate_samples,
            "bootstrapSamples": args.bootstrap_samples,
            "halfLifeDays": args.half_life_days,
            "dcLearningRate": args.dc_learning_rate,
            "eloK": args.elo_k,
        },
        "experiments": experiments,
        "marketDriftModels": market_drift_models,
        "shadowCandidates": shadow_candidates,
        "promotionContract": {
            "automaticPromotion": False,
            "prospectiveSeason": "2026/27",
            "bettingGatesChanged": False,
            "executablePriceEvidenceRequiredSeparately": True,
        },
        "elapsedSeconds": round(time.time() - started, 3),
    }
    path = Path(args.out)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(json_ready(artifact), indent=2), encoding="utf8")
    print(f"Research artifact written to {path} in {time.time() - started:.1f}s")


if __name__ == "__main__":
    main()

"""Offline full-scale training CLI.

Usage (from ``apps/ml-service`` with the train extras installed)::

    python -m ml_app.training.train_cli --dataset ml_app/artifacts/training/dataset.csv

Produces ``offline-report.json`` (walk-forward evaluation, gates, value/CLV
simulation, kNN retest, odds-hidden slice) and ``market_stack_v1.json``
(final linear artifacts) in the output directory. Report-only: nothing in
the runtime service changes until an artifact is explicitly promoted.
"""

from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

from ml_app.training.dataset import load_dataset
from ml_app.training.evaluate import (
    build_gate,
    knn_retest,
    odds_hidden_summary,
    run_walk_forward,
    summarize_binary,
    summarize_winner,
    value_simulation,
)
from ml_app.training.ratings import compute_rating_features
from ml_app.training.tilt import derive_max_allowed_tilt, ratings_snapshot_artifact


def json_ready(value):
    if isinstance(value, dict):
        return {str(key): json_ready(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_ready(item) for item in value]
    if isinstance(value, (np.floating, np.integer)):
        return value.item()
    if isinstance(value, np.ndarray):
        return [json_ready(item) for item in value.tolist()]
    if isinstance(value, (pd.Timestamp, datetime)):
        return value.isoformat()
    return value


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Full-scale offline market-stack training.")
    parser.add_argument("--dataset", default="ml_app/artifacts/training/dataset.csv")
    parser.add_argument("--out-dir", default="ml_app/artifacts/training")
    parser.add_argument("--min-train-rows", type=int, default=20000)
    parser.add_argument("--min-gate-samples", type=int, default=5000)
    parser.add_argument("--half-life-days", type=float, default=390.0)
    parser.add_argument("--dc-learning-rate", type=float, default=0.05)
    parser.add_argument("--elo-k", type=float, default=18.0)
    parser.add_argument("--regularization-c", type=float, default=1.0)
    parser.add_argument("--value-thresholds", default="0.02,0.03,0.05")
    parser.add_argument("--skip-knn", action="store_true")
    parser.add_argument("--knn-max-seasons", type=int, default=6)
    parser.add_argument(
        "--publish-ratings",
        action="store_true",
        help="Also copy the ratings snapshot to ml_app/artifacts/ratings/default.json for runtime use.",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    started = time.time()

    print(f"Loading dataset from {args.dataset} ...")
    frame = load_dataset(args.dataset)
    print(f"  {len(frame)} rows, {frame['season'].min()}-{frame['season'].max()} seasons, "
          f"{frame['league'].nunique()} leagues.")

    print("Fitting chronological ratings (online Dixon-Coles + Elo-goals) ...")
    ratings, dc_state, elo_state = compute_rating_features(
        frame,
        learning_rate=args.dc_learning_rate,
        half_life_days=args.half_life_days,
        elo_k=args.elo_k,
        return_state=True,
    )
    frame = pd.concat([frame, ratings], axis=1)
    print(f"  done in {time.time() - started:.1f}s")

    print("Running walk-forward season folds ...")
    walk = run_walk_forward(
        frame,
        min_train_rows=args.min_train_rows,
        regularization_c=args.regularization_c,
    )
    print(f"  evaluated seasons: {walk.fold_seasons}")

    winner_summary = summarize_winner(frame, walk.winner_probs, label="market_stack_winner")
    over_summary = summarize_binary(frame, walk.over25_probs, "over25", label="market_stack_over25")
    btts_summary = summarize_binary(frame, walk.btts_probs, "btts", label="market_stack_btts")

    winner_tilt_summary = summarize_winner(frame, walk.winner_probs_tilt, label="offset_tilt_winner")
    over_tilt_summary = summarize_binary(frame, walk.over25_probs_tilt, "over25", label="offset_tilt_over25")
    btts_tilt_summary = summarize_binary(frame, walk.btts_probs_tilt, "btts", label="offset_tilt_btts")

    gates = {
        "winner": build_gate(winner_summary, min_samples=args.min_gate_samples),
        "over25": build_gate(over_summary, min_samples=args.min_gate_samples),
        "btts": build_gate(btts_summary, min_samples=args.min_gate_samples),
    }
    tilt_gates = {
        "winner": build_gate(winner_tilt_summary, min_samples=args.min_gate_samples),
        "over25": build_gate(over_tilt_summary, min_samples=args.min_gate_samples),
        "btts": build_gate(btts_tilt_summary, min_samples=args.min_gate_samples),
    }

    thresholds = tuple(float(token) for token in args.value_thresholds.split(",") if token)
    print("Running value/CLV simulation ...")
    value_report = value_simulation(frame, walk.winner_probs, thresholds=thresholds)

    print("Scoring the odds-hidden (ratings-only) slice ...")
    hidden_report = odds_hidden_summary(frame, walk)

    if args.skip_knn:
        knn_report = {"status": "skipped", "reason": "--skip-knn"}
    else:
        knn_seasons = walk.fold_seasons[-args.knn_max_seasons :]
        print(f"Re-testing odds-space kNN at full scale on seasons {knn_seasons} ...")
        knn_report = knn_retest(frame, eval_seasons=knn_seasons)

    generated_at = datetime.now(timezone.utc).isoformat()
    report = {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "options": {
            "dataset": str(args.dataset),
            "minTrainRows": args.min_train_rows,
            "minGateSamples": args.min_gate_samples,
            "halfLifeDays": args.half_life_days,
            "dcLearningRate": args.dc_learning_rate,
            "eloK": args.elo_k,
            "regularizationC": args.regularization_c,
            "valueThresholds": list(thresholds),
        },
        "dataset": {
            "rows": int(len(frame)),
            "eligibleMarketRows": int(
                (
                    (frame["target_winner"] >= 0)
                    & frame["pre_p_home"].notna()
                    & frame["pre_p_draw"].notna()
                    & frame["pre_p_away"].notna()
                ).sum()
            ),
            "dateRange": {
                "start": frame["date"].min().isoformat(),
                "end": frame["date"].max().isoformat(),
            },
            "seasons": [int(season) for season in sorted(frame["season"].unique())],
            "leagues": {
                str(league): int(count)
                for league, count in frame["league"].value_counts().items()
            },
        },
        "walkForward": {
            "foldSeasons": walk.fold_seasons,
            "winner": winner_summary,
            "over25": over_summary,
            "btts": btts_summary,
            "winnerOffsetTilt": winner_tilt_summary,
            "over25OffsetTilt": over_tilt_summary,
            "bttsOffsetTilt": btts_tilt_summary,
        },
        "gates": gates,
        "tiltGates": tilt_gates,
        "valueSimulation": value_report,
        "oddsHidden": hidden_report,
        "oddsKnnRetest": knn_report,
        "notes": [
            "Walk-forward by whole seasons: training rows strictly precede every evaluated season.",
            "Gate baseline is the same-row de-vigged pre-closing market; closing market is reported as the stretch benchmark.",
            "Probability models are selected by proper scores (log loss primary, Brier required); ROI, CLV, accuracy, and ECE are diagnostics only.",
            "Report-only output: runtime behavior is unchanged until an artifact is explicitly promoted.",
        ],
    }

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    report_path = out_dir / "offline-report.json"
    report_path.write_text(json.dumps(json_ready(report), indent=2), encoding="utf8")
    print(f"Report written to {report_path}")

    tilt_summaries = {
        "winner": winner_tilt_summary,
        "over25": over_tilt_summary,
        "btts": btts_tilt_summary,
    }
    tilt_magnitudes = {
        "winner": walk.winner_tilt_magnitudes,
        "over25": walk.over25_tilt_magnitudes,
        "btts": walk.btts_tilt_magnitudes,
    }
    runtime_candidates = {}
    for market, model in walk.final_tilt_models.items():
        magnitudes = tilt_magnitudes.get(market)
        finite = magnitudes[np.isfinite(magnitudes)] if magnitudes is not None else np.array([])
        gate = tilt_gates.get(market, {})
        candidate = model.to_runtime_artifact(
            group="offline_market_stack_v1",
            max_allowed_tilt=0.0,
            training={
                "sampleSize": gate.get("sampleSize", 0),
                "oofBrierDelta": gate.get("brierDelta"),
                "oofLogLossDelta": gate.get("logLossDelta"),
                "gatePassed": gate.get("passed", False),
                "vsClosingLogLossSkill": tilt_summaries[market]["vsClosingMarket"]["logLossSkill"],
            },
        )
        candidate["status"] = "shadow_required" if gate.get("passed", False) else "failed"
        candidate["promotionBlocked"] = True
        candidate["retrospectiveMaxAllowedTilt"] = derive_max_allowed_tilt(
            finite, brier_delta=gate.get("brierDelta")
        )
        runtime_candidates[market] = candidate

    artifact = {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "modelFamily": "offline_market_stack_v1",
        "status": "report_only",
        "gates": gates,
        "tiltGates": tilt_gates,
        "models": {name: model.to_artifact() for name, model in walk.final_models.items()},
        "runtimeResidualCandidates": runtime_candidates,
        "training": report["options"],
        "oofSummary": {
            "winner": {
                "vsPreMarket": winner_summary["vsPreMarket"],
                "vsClosingMarket": winner_summary["vsClosingMarket"],
            },
            "over25": {
                "vsPreMarket": over_summary["vsPreMarket"],
                "vsClosingMarket": over_summary["vsClosingMarket"],
            },
            "btts": {
                "vsPreMarket": btts_summary["vsPreMarket"],
                "vsClosingMarket": btts_summary["vsClosingMarket"],
            },
        },
    }
    artifact_path = out_dir / "market_stack_v1.json"
    artifact_path.write_text(json.dumps(json_ready(artifact), indent=2), encoding="utf8")
    print(f"Artifact written to {artifact_path}")

    snapshot = ratings_snapshot_artifact(dc_state, elo_state, generated_at=generated_at)
    snapshot_path = out_dir / "ratings_snapshot_v1.json"
    snapshot_json = json.dumps(json_ready(snapshot), indent=2)
    snapshot_path.write_text(snapshot_json, encoding="utf8")
    print(f"Ratings snapshot written to {snapshot_path}")
    if args.publish_ratings:
        runtime_path = Path("ml_app/artifacts/ratings/default.json")
        runtime_path.parent.mkdir(parents=True, exist_ok=True)
        runtime_path.write_text(snapshot_json, encoding="utf8")
        print(f"Ratings snapshot published to {runtime_path}")

    print("\n=== Walk-forward summary (winner) ===")
    vs_pre = winner_summary["vsPreMarket"]
    vs_close = winner_summary["vsClosingMarket"]
    print(
        f"model logloss {vs_pre['model'].get('logLoss')} vs pre-market {vs_pre['market'].get('logLoss')} "
        f"(skill {vs_pre['logLossSkill']:+.4f}) | vs closing {vs_close['market'].get('logLoss')} "
        f"(skill {vs_close['logLossSkill']:+.4f}) | n={vs_pre['model'].get('sampleSize')}"
    )
    for market, gate in gates.items():
        print(f"gate[{market}]: {'PASSED' if gate['passed'] else 'failed'} — {gate['reason']}")
    for market, gate in tilt_gates.items():
        print(f"tiltGate[{market}]: {'PASSED' if gate['passed'] else 'failed'} — {gate['reason']}")
    print(f"Total runtime {time.time() - started:.1f}s")


if __name__ == "__main__":
    main()

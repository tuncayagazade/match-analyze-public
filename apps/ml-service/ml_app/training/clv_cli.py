"""Steam (closing-line) model training CLI.

Usage (from ``apps/ml-service`` with train extras installed)::

    python -m ml_app.training.clv_cli [--publish]

Trains the closing-probability drift model on the exported dataset, evaluates
it walk-forward against the identity baseline, and writes
``artifacts/training/clv-report.json`` + ``clv_model_v1.json``. With
``--publish`` the artifact is also copied to ``artifacts/steam/default.json``
for the runtime — but only gate-passing markets are published; failed markets
keep the static consensus-fair expected-CLV computation.
"""

from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone
from pathlib import Path

from ml_app.training.clv_model import (
    build_over25_steam_frame,
    build_steam_gate,
    build_winner_steam_frame,
    clv_utility_report,
    walk_forward_steam,
)
from ml_app.training.dataset import load_dataset
from ml_app.training.train_cli import json_ready


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Closing-line steam model training.")
    parser.add_argument("--dataset", default="ml_app/artifacts/training/dataset.csv")
    parser.add_argument("--out-dir", default="ml_app/artifacts/training")
    parser.add_argument("--min-train-rows", type=int, default=20000)
    parser.add_argument("--min-gate-samples", type=int, default=20000)
    parser.add_argument("--ridge-lambda", type=float, default=8.0)
    parser.add_argument("--price-source", default="mmax")
    parser.add_argument("--publish", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    started = time.time()

    print(f"Loading dataset from {args.dataset} ...")
    frame = load_dataset(args.dataset)

    print("Building winner steam rows (pre+close pairs) ...")
    winner_long = build_winner_steam_frame(frame)
    print(f"  {len(winner_long)} selection rows")
    winner_eval = walk_forward_steam(
        winner_long,
        market="winner",
        min_train_rows=args.min_train_rows,
        ridge_lambda=args.ridge_lambda,
    )
    utility = clv_utility_report(
        frame, winner_long, winner_eval.oof_predicted_close, price_source=args.price_source
    )
    winner_gate = build_steam_gate(winner_eval, utility, min_samples=args.min_gate_samples)

    print("Building over25 steam rows ...")
    over_long = build_over25_steam_frame(frame)
    print(f"  {len(over_long)} rows")
    over_eval = walk_forward_steam(
        over_long,
        market="over25",
        min_train_rows=max(args.min_train_rows // 2, 5000),
        ridge_lambda=args.ridge_lambda,
    )
    over_gate = build_steam_gate(over_eval, {"status": "skipped"}, min_samples=args.min_gate_samples // 2)

    generated_at = datetime.now(timezone.utc).isoformat()
    report = {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "options": {
            "dataset": str(args.dataset),
            "minTrainRows": args.min_train_rows,
            "minGateSamples": args.min_gate_samples,
            "ridgeLambda": args.ridge_lambda,
            "priceSource": args.price_source,
        },
        "winner": {
            "evaluation": winner_eval.to_report(),
            "clvUtility": utility,
            "gate": winner_gate,
        },
        "over25": {
            "evaluation": over_eval.to_report(),
            "gate": over_gate,
        },
        "notes": [
            "Baseline is the identity assumption: closing fair == pre-closing consensus fair.",
            "Utility compares expected CLV under each basis against realized CLV at the chosen price source.",
            "Only gate-passing markets are published to the runtime steam artifact.",
        ],
    }

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    report_path = out_dir / "clv-report.json"
    report_path.write_text(json.dumps(json_ready(report), indent=2), encoding="utf8")
    print(f"Report written to {report_path}")

    artifact = {
        "schemaVersion": 1,
        "generatedAt": generated_at,
        "kind": "steam_model_v1",
        "markets": {},
        "gates": {"winner": winner_gate, "over25": over_gate},
    }
    if winner_eval.final_model is not None:
        artifact["markets"]["winner"] = {
            **winner_eval.final_model.to_artifact(),
            "status": "passed" if winner_gate["passed"] else "failed",
        }
    if over_eval.final_model is not None:
        artifact["markets"]["over25"] = {
            **over_eval.final_model.to_artifact(),
            "status": "passed" if over_gate["passed"] else "failed",
        }

    artifact_path = out_dir / "clv_model_v1.json"
    artifact_path.write_text(json.dumps(json_ready(artifact), indent=2), encoding="utf8")
    print(f"Artifact written to {artifact_path}")

    if args.publish:
        published = {
            **artifact,
            "markets": {
                market: model
                for market, model in artifact["markets"].items()
                if model.get("status") == "passed"
            },
        }
        runtime_path = Path("ml_app/artifacts/steam/default.json")
        runtime_path.parent.mkdir(parents=True, exist_ok=True)
        runtime_path.write_text(json.dumps(json_ready(published), indent=2), encoding="utf8")
        print(
            f"Published {sorted(published['markets'])} to {runtime_path}"
            if published["markets"]
            else f"No market passed its gate; wrote empty runtime artifact to {runtime_path}"
        )

    print("\n=== Steam summary ===")
    print(
        f"winner: n={winner_eval.sample_size} rmse {winner_eval.model_rmse:.5f} vs baseline "
        f"{winner_eval.baseline_rmse:.5f} ({winner_eval.rmse_improvement:+.2%}), drift R2 {winner_eval.drift_r2:.3f}"
    )
    if utility.get("status") == "completed":
        print(
            f"  utility[{args.price_source}]: corr static {utility['static']['correlationWithRealized']} -> "
            f"model {utility['steamModel']['correlationWithRealized']}; flagged hit "
            f"{utility['static']['flaggedRealizedClvHitRate']} -> {utility['steamModel']['flaggedRealizedClvHitRate']}"
        )
    print(f"  gate[winner]: {'PASSED' if winner_gate['passed'] else 'failed'} — {winner_gate['reason']}")
    print(
        f"over25: n={over_eval.sample_size} rmse {over_eval.model_rmse:.5f} vs baseline "
        f"{over_eval.baseline_rmse:.5f} ({over_eval.rmse_improvement:+.2%})"
    )
    print(f"  gate[over25]: {'PASSED' if over_gate['passed'] else 'failed'} — {over_gate['reason']}")
    print(f"Total runtime {time.time() - started:.1f}s")


if __name__ == "__main__":
    main()

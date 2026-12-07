"""Joint-market (copula) validation CLI.

Usage (from ``apps/ml-service`` with train extras installed)::

    python -m ml_app.training.joint_cli [--publish-joint] [--dispersion]

Fits per-match Dixon-Coles lambdas from Shin-devigged closing 1X2 + Over 2.5
prices, grounds the joint-market covariance (Over 2.5 AND BTTS and the home
pairs), runs the information test (structural joint vs independence product,
same marginals) and the DC-consistency calibration, and writes
``artifacts/training/joint-report.json`` + ``joint_market_v1.json``. With
``--publish-joint`` the gate-evaluated artifact is copied to
``artifacts/joint/default.json`` for the runtime; the runtime prices joints
only when the artifact gate passed, and only the pairs that passed.

Also runs the report-only satellites (Asian-Handicap cross-market residual,
optional leave-one-book-out OU dispersion) and the de-vig comparison that
gates the runtime consensus switch to Shin.
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

from ml_app.training.dataset import load_dataset
from ml_app.training.joint_market import (
    ah_residual_test,
    build_artifact,
    covariance_tables,
    dc_consistency_test,
    dc_event_probabilities,
    devig_comparison,
    fit_market_lambdas,
    information_test,
    loo_dispersion_test,
)
from ml_app.training.train_cli import json_ready


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Joint-market copula validation.")
    parser.add_argument("--dataset", default="ml_app/artifacts/training/dataset.csv")
    parser.add_argument("--out-dir", default="ml_app/artifacts/training")
    parser.add_argument("--lambda-cache", default="ml_app/artifacts/training/joint_lambdas_cache.npz")
    parser.add_argument("--no-cache", action="store_true", help="Ignore/skip the lambda fit cache.")
    parser.add_argument("--dispersion", action="store_true", help="Run the LOO dispersion satellite.")
    parser.add_argument("--publish-joint", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    started = time.time()

    print(f"Loading dataset from {args.dataset} ...")
    frame = load_dataset(args.dataset)
    print(f"  {len(frame)} rows")

    print("Fitting market lambdas (closing 1X2 + OU 2.5, Shin de-vig) ...")
    fitted = fit_market_lambdas(frame, cache_path=None if args.no_cache else args.lambda_cache)
    fit_rows = int(fitted["fit_ok"].sum())
    print(f"  {fit_rows} rows with complete closing prices fitted")

    print("Computing DC event probabilities ...")
    import numpy as np

    ok = fitted["fit_ok"].to_numpy()
    events = {}
    filled = dc_event_probabilities(
        fitted.loc[ok, "home_lambda"].to_numpy(),
        fitted.loc[ok, "away_lambda"].to_numpy(),
        fitted.loc[ok, "rho"].to_numpy(),
    )
    for key, values in filled.items():
        full = np.full(len(frame), np.nan)
        full[ok] = values
        events[key] = full

    print("Empirical covariance tables ...")
    covariance = covariance_tables(frame)
    print(
        f"  global Cov(Over,BTTS) = {covariance['global']['overBtts']['cov']} "
        f"(ratio {covariance['global']['overBtts']['ratio']}); "
        f"conditional = {covariance.get('conditionalOverBtts', {}).get('cov')}"
    )

    print("Information test (structural joint vs independence product) ...")
    information = information_test(frame, fitted, events)
    for pair, stats in information.items():
        if stats.get("rows"):
            print(
                f"  {pair}: n={stats['rows']} delta {stats['logLossDeltaNats']:+.4f} nats "
                f"t={stats['bootstrapT']} -> {'PASSED' if stats['passed'] else 'failed'}"
            )

    print("DC-consistency / deltaShrink calibration ...")
    consistency = dc_consistency_test(frame, fitted, events)
    if consistency.get("status") == "completed":
        print(
            f"  globalDeltaShrink={consistency['globalDeltaShrink']} "
            f"holdout slope={consistency['holdoutCalibrationSlope']} "
            f"cells within tol={consistency['cellsWithinTolerance']:.0%} -> "
            f"{'PASSED' if consistency['passed'] else 'failed'}"
        )

    print("Satellite: AH cross-market residual (T2d) ...")
    ah = ah_residual_test(frame, fitted)
    if ah.get("status") == "completed":
        print(
            f"  n={ah['rows']} delta {ah['logLossDeltaNats']:+.5f} nats, "
            f"residual coef {ah['meanResidualCoefficient']}"
        )
    else:
        print(f"  {ah.get('status')}")

    dispersion = None
    if args.dispersion:
        print("Satellite: LOO dispersion on OU 2.5 ...")
        dispersion = loo_dispersion_test(frame)
        print(f"  {dispersion.get('status')}")

    print("De-vig comparison (proportional vs Shin vs power) ...")
    devig = devig_comparison(frame)
    if devig.get("status") == "completed":
        methods = devig["methods"]
        print(
            f"  logLoss prop {methods['proportional']['logLoss']} vs shin {methods['shin']['logLoss']} "
            f"-> shin gate {'PASSED' if devig['shinGate']['passed'] else 'failed'}"
        )

    diagnostics = {
        "covOverBtts": covariance["global"]["overBtts"]["cov"],
        "covConditional": covariance.get("conditionalOverBtts", {}).get("cov"),
        "covHomeOver": covariance["global"]["homeOver"]["cov"],
        "covHomeBtts": covariance["global"]["homeBtts"]["cov"],
        "fittedRows": fit_rows,
    }
    artifact = build_artifact(information, consistency, diagnostics, dataset_rows=len(frame))

    report = {
        "schemaVersion": 1,
        "generatedAt": artifact["generatedAt"],
        "options": {
            "dataset": str(args.dataset),
            "dispersion": bool(args.dispersion),
        },
        "covariance": covariance,
        "informationTest": information,
        "dcConsistency": consistency,
        "ahResidual": ah,
        "looDispersion": dispersion,
        "devigComparison": devig,
        "gate": artifact["gate"],
        "notes": [
            "Information test holds the marginals fixed; only the matrix covariance differs, so a positive delta is dependence information the marginals cannot carry.",
            "No historical BTTS prices exist; the money side of the joint edge is forward-only (log joint/SGP quotes, score by fair-close CLV).",
            "Satellites (AH residual, LOO dispersion) are report-only and never publish runtime artifacts.",
        ],
    }

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    report_path = out_dir / "joint-report.json"
    report_path.write_text(json.dumps(json_ready(report), indent=2), encoding="utf8")
    print(f"Report written to {report_path}")

    artifact_path = out_dir / "joint_market_v1.json"
    artifact_path.write_text(json.dumps(json_ready(artifact), indent=2), encoding="utf8")
    print(f"Artifact written to {artifact_path}")

    if args.publish_joint:
        runtime_path = Path("ml_app/artifacts/joint/default.json")
        runtime_path.parent.mkdir(parents=True, exist_ok=True)
        runtime_path.write_text(json.dumps(json_ready(artifact), indent=2), encoding="utf8")
        status = artifact["gate"]["status"]
        passed_pairs = sorted(
            name for name, stats in artifact["gate"]["pairs"].items() if stats.get("passed")
        )
        print(
            f"Published to {runtime_path} (gate {status}; pairs passing: {passed_pairs or 'none'})"
        )

    print(f"Total runtime {time.time() - started:.1f}s")


if __name__ == "__main__":
    main()

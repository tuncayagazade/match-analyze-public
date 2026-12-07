"""Reproduce the Astra preclose calibration experiment; never promote implicitly.

Compare against the legacy *final* runtime probabilities, including its 0.94
temperature and reliability interpolation. Calendar cutoffs use forecast time,
not imported season labels. Every fitted prediction sees only earlier outcomes.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from unittest.mock import patch

import numpy as np
import pandas as pd

from ml_app.services.prediction import calibrate_winner_probabilities
from ml_app.services.winner_calibration import OUTCOMES, apply_parameters
from ml_app.training.dataset import load_dataset, point_in_time_mask
from ml_app.training.market_surprise_cli import cap_winner_tilt, linear_probability_pool
from ml_app.training.research import _losses, fit_calibrated_devig, paired_evaluation
from ml_app.training.tilt import fit_winner_tilt

WINDOW_YEARS = 6
REGULARIZATION = 100.0
MIN_CALIBRATION_ROWS = 5000


def normalize_rows(probabilities: np.ndarray) -> np.ndarray:
    return probabilities / probabilities.sum(axis=1, keepdims=True)


def parameter_record(model, cutoff: pd.Timestamp, samples: int) -> dict:
    return {
        "status": "passed",
        "slope": float(model.slope),
        "intercepts": dict(zip(OUTCOMES, map(float, model.intercepts))),
        "trainedBefore": cutoff.isoformat(),
        "validFrom": cutoff.isoformat(),
        "validUntil": (cutoff + pd.DateOffset(years=1)).isoformat(),
        "trainingRows": int(samples),
        "windowYears": WINDOW_YEARS,
        "regularization": REGULARIZATION,
    }


def rolling_calibration(frame, raw, eligible, *, phase="pre"):
    output = np.full_like(raw, np.nan)
    records = []
    as_of = frame[f"{phase}_forecast_as_of"]
    outcomes = frame.target_winner.to_numpy(int)
    for year in sorted(as_of[eligible].dt.year.unique()):
        cutoff = pd.Timestamp(f"{year}-01-01", tz="UTC")
        # Three hours allow a fixture to finish before its result is available.
        train = eligible & (frame.date + pd.Timedelta(hours=3) < cutoff)
        train &= frame.date >= cutoff - pd.DateOffset(years=WINDOW_YEARS)
        test = eligible & (as_of >= cutoff) & (as_of < cutoff + pd.DateOffset(years=1))
        if train.sum() < MIN_CALIBRATION_ROWS or not test.any():
            continue
        model = fit_calibrated_devig(normalize_rows(raw[train]), outcomes[train], market="winner", l2=REGULARIZATION)
        record = parameter_record(model, cutoff, int(train.sum()))
        for index in np.flatnonzero(test):
            predicted = apply_parameters(dict(zip(OUTCOMES, raw[index])), record)
            if predicted is None:
                raise ValueError("Fitted parameters violate the runtime calibration bounds")
            output[index] = [predicted[key] for key in OUTCOMES]
        records.append(record)
    return output, records


def causal_residual(frame, q, eligible, artifact):
    """Retrain the existing power-offset specification before each test year.

    The deployed residual was trained on power odds but is applied to the
    caller's market baseline. Preserve that detail when replaying Shin inputs.
    Its already-shipped cap and blend are fixed, not retuned by this experiment.
    """
    features = frame[[f"market_surprise_v2_{name}" for name in ("home_win", "away_win", "home_draw", "away_draw")]].copy()
    features["market_surprise_v2_support"] = frame.market_surprise_support
    training_q = frame[[f"pre_power_p_{key}" for key in OUTCOMES]].to_numpy(float)
    raw = np.full_like(q, np.nan)
    config = artifact["residualModels"]["winner"]["market_surprise_v2"]
    as_of = frame.pre_forecast_as_of
    folds = []
    for year in sorted(as_of[eligible].dt.year.unique()):
        cutoff = pd.Timestamp(f"{year}-01-01", tz="UTC")
        train = eligible & (frame.date + pd.Timedelta(hours=3) < cutoff)
        test = eligible & (as_of >= cutoff) & (as_of < cutoff + pd.DateOffset(years=1))
        if train.sum() < 20000 or not test.any():
            continue
        model = fit_winner_tilt(features[train], training_q[train], frame.target_winner[train].to_numpy(int), l2=10)
        raw[test] = q[test]
        supported = test & (frame.market_surprise_support >= np.log(9))
        predicted = model.winner_probs(features[supported], q[supported])
        raw[supported] = linear_probability_pool(
            q[supported], cap_winner_tilt(q[supported], predicted, config["maxAllowedTilt"]), config["probabilityBlendWeight"]
        )
        folds.append({"cutoff": cutoff.isoformat(), "trainingRows": int(train.sum()), "testRows": int(test.sum())})
    return np.round(raw, 4), folds


def evaluate_lane(frame, raw, eligible, artifact, *, phase="pre", samples=2000):
    old = np.full_like(raw, np.nan)
    with patch("ml_app.services.artifacts.load_calibration_artifact", return_value=artifact):
        for index in np.flatnonzero(eligible):
            result = calibrate_winner_probabilities(dict(zip(OUTCOMES, raw[index])))
            old[index] = [result[key] for key in OUTCOMES]
    proposed, vintages = rolling_calibration(frame, raw, eligible, phase=phase)
    valid = eligible & np.isfinite(proposed).all(axis=1)
    reports = {}
    for label, period in {
        "allRollingFolds": np.ones(len(frame), dtype=bool),
        "discoveryThrough2021": frame.date < "2022-01-01",
        "validation2022To2023": (frame.date >= "2022-01-01") & (frame.date < "2024-01-01"),
        "laterEvaluation2024Onward": frame.date >= "2024-01-01",
    }.items():
        mask = valid & period
        local = frame[mask].reset_index(drop=True)
        if not mask.any():
            raise ValueError(f"No evaluation rows for {label}")
        # paired_evaluation calls this field sameTimeMarket. Here its comparator
        # is explicitly the previous FINAL forecast, not uncalibrated market odds.
        summary, _ = paired_evaluation(local, market="winner", phase=phase, model_probs=proposed[mask], baseline_probs=old[mask], bootstrap_samples=samples)
        summary["previousFinalForecast"] = summary.pop("sameTimeMarket")
        summary["firstDate"] = local.date.min().isoformat()
        summary["lastDate"] = local.date.max().isoformat()
        old_losses = _losses(old[mask], local.target_winner.to_numpy(int), "winner")
        new_losses = _losses(proposed[mask], local.target_winner.to_numpy(int), "winner")
        summary["exactScores"] = {
            "beforeLogLoss": float(old_losses[0].mean()), "afterLogLoss": float(new_losses[0].mean()),
            "beforeBrier": float(old_losses[1].mean()), "afterBrier": float(new_losses[1].mean()),
        }
        reports[label] = summary
    recent = reports["laterEvaluation2024Onward"]
    overall = reports["allRollingFolds"]
    passed = all(
        summary["uncertainty"][metric]["lower95"] > 0
        for summary in (overall, recent) for metric in ("logLossDelta", "brierDelta")
    )
    passed &= recent["model"]["expectedCalibrationError"] <= recent["previousFinalForecast"]["expectedCalibrationError"]
    passed &= overall["stability"]["largestPositiveLeagueContributionShare"] < 0.65
    return {"status": "passed" if passed else "failed", "evaluation": reports, "vintages": vintages}, proposed, old


def experiment(frame, artifact, samples=2000):
    if frame.match_id.duplicated().any():
        raise ValueError("Duplicate match IDs in training export")
    frame = frame.copy()
    frame["season"] = frame.date.dt.year
    q = frame[[f"pre_shin_p_{key}" for key in OUTCOMES]].to_numpy(float)
    q = normalize_rows(np.round(q, 4))
    eligible = point_in_time_mask(frame, "pre").to_numpy() & np.isfinite(q).all(axis=1)
    eligible &= frame.target_winner.to_numpy(int) >= 0
    # A derived consensus pivot cannot be recreated as one direct source.
    eligible &= frame.pre_1x2_source.isin(["mavg", "bbav", "pinn", "b365"]).to_numpy()
    # State features are read at kickoff by the legacy builder. Reject fixtures
    # whose teams have a result unavailable at the earlier forecast timestamp.
    last_dates = {}
    history_safe = np.ones(len(frame), dtype=bool)
    for index, row in enumerate(frame[["date", "pre_forecast_as_of", "home_key", "away_key"]].itertuples(index=False)):
        for team in (row.home_key, row.away_key):
            prior = last_dates.get(team)
            if prior is not None and prior + pd.Timedelta(hours=3) >= row.pre_forecast_as_of:
                history_safe[index] = False
            last_dates[team] = row.date
    print("Evaluating final market-only calibration", flush=True)
    market_report, _, _ = evaluate_lane(frame, q, eligible, artifact, samples=samples)
    print("Evaluating causal market-surprise calibration", flush=True)
    raw, residual_folds = causal_residual(frame, q, eligible & history_safe, artifact)
    residual_valid = eligible & history_safe & np.isfinite(raw).all(axis=1)
    residual_report, _, _ = evaluate_lane(frame, raw, residual_valid, artifact, samples=samples)
    print("Checking closing-horizon transfer (report only)", flush=True)
    close = normalize_rows(np.round(frame[[f"close_shin_p_{key}" for key in OUTCOMES]].to_numpy(float), 4))
    close_valid = point_in_time_mask(frame, "close").to_numpy() & np.isfinite(close).all(axis=1)
    close_valid &= (frame.target_winner >= 0).to_numpy()
    close_report, _, _ = evaluate_lane(frame, close, close_valid, artifact, phase="close", samples=samples)
    models = {}
    for name, report in [("market_only", market_report), ("market_surprise_v2", residual_report)]:
        if report["status"] == "passed":
            models[name] = report["vintages"][-1]
    proposed = {"schemaVersion": 1, "status": "passed" if models else "failed", "method": "rolling_market_multinomial_v1", "activation": "single_source_weekly_preclose_shin_no_external_prediction", "models": models}
    return {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "datasetRows": len(frame),
        "chronology": {"ordering": "forecast timestamp calendar year", "outcomeAvailabilityDelayHours": 3, "unsafeTeamHistoryRowsExcluded": int((eligible & ~history_safe).sum()), "sourceTimestamps": "Archive preclose capture times are reconstructed, not independently observed."},
        "limitations": ["Retrospective rolling-origin evidence; the archive has been used in earlier research.", "No fresh external holdout was downloaded: network access failed.", "Baseline uses the frozen pre-experiment legacy calibration table; historical fits cannot establish a prospective live benefit.", "The existing residual cap and blend were selected in previous research on this archive and are held fixed.", "Evaluation covers canonical single-source Shin weekly-preclose inputs, not multisource/live/closing forecasts or external forecast blends.", "2023 can regress; promotion requires positive overall and later-period paired bounds, not improvement every year."],
        "specification": {"windowYears": WINDOW_YEARS, "regularization": REGULARIZATION, "minimumTrainingRows": MIN_CALIBRATION_ROWS, "formula": "softmax(outcome_bias + shared_slope * log(probability))", "bootstrap": "2000 moving three-calendar-month blocks; paired proper scores", "residualFolds": residual_folds},
        "baselineCalibration": {key: artifact[key] for key in ("version", "winnerTemperature", "winnerReliabilityMix", "winnerReliability", "marketGates")},
        "marketOnly": market_report,
        "marketSurprise": residual_report,
        "closingRejected": close_report,
        "proposedArtifact": proposed,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", default="ml_app/artifacts/training/dataset.csv")
    parser.add_argument("--baseline-artifact", required=True, help="Path to a local pre-experiment calibration artifact.")
    parser.add_argument("--out", default="ml_app/artifacts/training/astra-calibration.json")
    args = parser.parse_args()
    dataset = Path(args.dataset)
    artifact_path = Path(args.baseline_artifact)
    baseline = json.loads(artifact_path.read_text(encoding="utf-8"))
    report = experiment(load_dataset(str(dataset)), baseline)
    report["originalRuntimeArtifactSha256"] = baseline.get("sourceArtifactSha256")
    report["datasetSha256"] = hashlib.sha256(dataset.read_bytes()).hexdigest()
    report["baselineArtifactSha256"] = hashlib.sha256(artifact_path.read_bytes()).hexdigest()
    output = Path(args.out)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({"report": str(output), "status": report["proposedArtifact"]["status"], "models": list(report["proposedArtifact"]["models"])}), flush=True)


if __name__ == "__main__":
    main()

"""Fit and evaluate conditional score-shape corrections without auto-promotion."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

from ml_app.services.prediction import build_dixon_coles_matrix, build_lineup_mixture_matrix
from ml_app.services.score_shape import calibrate_score_matrix, score_features, score_group
from ml_app.training.dataset import build_market_probabilities, point_in_time_mask
from ml_app.training.joint_market import fit_market_lambdas
from ml_app.training.research import moving_month_block_interval

CAP = 14
REGULARIZATION = 100.0


def feature_grid(cap=CAP):
    return np.array([score_features(h, a) for h in range(cap + 1) for a in range(cap + 1)])


def group_grid(cap=CAP):
    return np.array([score_group(h, a) for h in range(cap + 1) for a in range(cap + 1)])


def fit_shape(base, outcomes, *, regularization=REGULARIZATION):
    """Convex conditional likelihood with a ridge prior at the identity.

    All rows condition on their observed protected group. That conditioning is
    only used to fit the likelihood; prediction reweights *all* groups and never
    needs the result. Newton steps use analytic gradient/Hessian and line search.
    """
    if len(base) == 0 or len(base) != len(outcomes):
        raise ValueError("Nonempty matching probabilities and outcomes required")
    if not np.isfinite(base).all() or (base < 0).any():
        raise ValueError("Invalid training probabilities")
    x = feature_grid()
    groups = group_grid()
    positive = base[np.arange(len(outcomes)), outcomes] > 0
    if not positive.all():
        raise ValueError("Observed score has no mass in the baseline grid")
    q = base * (groups[None, :] == groups[outcomes, None])
    target_sum = x[outcomes].sum(axis=0)
    beta = np.zeros(3)

    def derivatives(parameters, hessian=False):
        weights = np.exp(x @ parameters)
        z = q @ weights
        weighted_sum = (q.T @ (1 / z)) * weights
        loss = np.log(z).sum() - parameters @ target_sum + regularization * (parameters @ parameters) / 2
        gradient = weighted_sum @ x - target_sum + regularization * parameters
        if not hessian:
            return loss, gradient
        means = (q @ (weights[:, None] * x)) / z[:, None]
        second = x.T @ (weighted_sum[:, None] * x)
        curvature = second - means.T @ means + regularization * np.eye(3)
        return loss, gradient, curvature

    converged = False
    for iteration in range(60):
        loss, gradient, hessian = derivatives(beta, True)
        step = np.linalg.solve(hessian, gradient)
        if np.max(np.abs(step)) < 1e-8:
            converged = True
            break
        for backtrack in range(30):
            candidate = np.clip(beta - step * (0.5 ** backtrack), -2, 2)
            next_loss, _ = derivatives(candidate)
            if next_loss <= loss:
                break
        else:
            raise ValueError("Shape optimizer failed line search")
        beta = candidate
    if not converged:
        raise ValueError("Shape optimizer did not converge")
    return beta, {"iterations": iteration + 1, "trainingRows": len(outcomes), "gradientMaximum": float(np.max(np.abs(derivatives(beta)[1])))}


def apply_shape_rows(base, coefficients):
    x, groups = feature_grid(), group_grid()
    result = base * np.exp(x @ coefficients)
    for group in np.unique(groups):
        selected = groups == group
        mass = base[:, selected].sum(axis=1)
        updated_mass = result[:, selected].sum(axis=1)
        scale = np.divide(mass, updated_mass, out=np.ones_like(mass), where=updated_mass > 0)
        result[:, selected] *= scale[:, None]
    return result


def categorical_scores(probabilities, outcomes):
    observed = probabilities[np.arange(len(outcomes)), outcomes]
    return -np.log(np.clip(observed, 1e-12, 1)), (probabilities ** 2).sum(axis=1) - 2 * observed + 1


def score_report(base, proposed, outcomes, dates, leagues):
    old_ll, old_bs = categorical_scores(base, outcomes)
    new_ll, new_bs = categorical_scores(proposed, outcomes)
    ll_delta, bs_delta = old_ll - new_ll, old_bs - new_bs
    dates = pd.Series(pd.to_datetime(dates, utc=True)).reset_index(drop=True)
    def interval(values, seed):
        return moving_month_block_interval(values, dates, samples=2000, seed=seed)
    return {
        "rows": len(outcomes), "firstDate": dates.min().isoformat(), "lastDate": dates.max().isoformat(),
        "before": {"logLoss": float(old_ll.mean()), "brier": float(old_bs.mean()), "topAccuracy": float(np.mean(base.argmax(axis=1) == outcomes))},
        "after": {"logLoss": float(new_ll.mean()), "brier": float(new_bs.mean()), "topAccuracy": float(np.mean(proposed.argmax(axis=1) == outcomes))},
        "logLossImprovement": interval(ll_delta, 20260907),
        "brierImprovement": interval(bs_delta, 20260908),
        "byYear": {str(year): {"rows": int((dates.dt.year == year).sum()), "logLossImprovement": float(ll_delta[dates.dt.year == year].mean()), "brierImprovement": float(bs_delta[dates.dt.year == year].mean())} for year in sorted(dates.dt.year.unique())},
        "byLeague": {str(league): {"rows": int(np.sum(leagues == league)), "logLossImprovement": float(ll_delta[leagues == league].mean()), "brierImprovement": float(bs_delta[leagues == league].mean())} for league in sorted(set(leagues))},
    }


def runtime_grids(home_lambda, away_lambda, rho):
    base = np.zeros((len(home_lambda), (CAP + 1) ** 2))
    for index, (lh, la, r) in enumerate(zip(home_lambda, away_lambda, rho)):
        matrix, _ = build_dixon_coles_matrix(float(lh), float(la), float(r))
        for home, row in enumerate(matrix):
            base[index, home * (CAP + 1): home * (CAP + 1) + len(row)] = row
    return base


def prepare_dataset(path, phase="close", cache=None):
    # No form or post-match statistics can become features of this model.
    frame = pd.read_csv(path, usecols=lambda c: c in {"match_id", "date", "league", "home_goals", "away_goals"} or c.startswith((f"{phase}_1x2_", f"{phase}_ou25_")), low_memory=False)
    frame.date = pd.to_datetime(frame.date, utc=True)
    frame = frame.sort_values(["date", "match_id"], kind="stable").reset_index(drop=True)
    if frame.match_id.duplicated().any():
        raise ValueError("Duplicate fixture IDs")
    frame = build_market_probabilities(frame)
    if phase != "close":
        # The existing inverse-lambda fitter reads close_* columns. Rename only
        # its input interface; the report retains the actual preclose horizon.
        for key in ["home", "draw", "away", "over25"]:
            frame[f"close_p_{key}"] = frame[f"{phase}_p_{key}"]
    fitted = fit_market_lambdas(frame, cache_path=cache)
    known = frame.home_goals.notna() & frame.away_goals.notna()
    eligible = fitted.fit_ok & known
    eligible &= point_in_time_mask(frame, phase, market="winner")
    eligible &= point_in_time_mask(frame, phase, market="over25")
    for key in ["home_goals", "away_goals"]:
        values = frame.loc[eligible, key]
        if ((values < 0) | (values > CAP) | (values != np.floor(values))).any():
            raise ValueError("Unsupported observed score; extend the evaluation grid")
    selected = frame[eligible].reset_index(drop=True)
    parameters = fitted[eligible].reset_index(drop=True)
    base = runtime_grids(parameters.home_lambda, parameters.away_lambda, parameters.rho)
    return selected, parameters, base


def evaluate(frame, parameters, base, phase="close", fixed_coefficients=None):
    outcomes = frame.home_goals.to_numpy(int) * (CAP + 1) + frame.away_goals.to_numpy(int)
    supported = base[np.arange(len(base)), outcomes] > 0
    cutoff = pd.Timestamp("2024-01-01", tz="UTC")
    train = (frame.date + pd.Timedelta(hours=3) < cutoff).to_numpy() & supported
    test = (frame.date >= cutoff).to_numpy(copy=True)
    test &= (frame[f"{phase}_forecast_as_of"] >= cutoff).to_numpy()
    test &= (frame[f"{phase}_ou25_forecast_as_of"] >= cutoff).to_numpy()
    if train.sum() < 5000 or test.sum() < 5000:
        raise ValueError("Insufficient chronological evaluation coverage")
    if fixed_coefficients is None:
        beta, optimization = fit_shape(base[train], outcomes[train])
    else:
        beta = np.asarray(fixed_coefficients, dtype=float)
        optimization = {"frozenExternalCoefficients": True, "trainingRows": 0}
    proposed = apply_shape_rows(base[test], beta)
    reports = {"exactScore": score_report(base[test], proposed, outcomes[test], frame.date[test], frame.league.to_numpy()[test])}
    h, a = np.indices((CAP + 1, CAP + 1)); h, a = h.ravel(), a.ravel()
    for name, categories, actual in [
        ("totalGoals", h + a, frame.home_goals.to_numpy(int) + frame.away_goals.to_numpy(int)),
        ("winningMargin", h - a, frame.home_goals.to_numpy(int) - frame.away_goals.to_numpy(int)),
    ]:
        unique = np.unique(categories)
        old = np.stack([base[test][:, categories == value].sum(axis=1) for value in unique], axis=1)
        new = np.stack([proposed[:, categories == value].sum(axis=1) for value in unique], axis=1)
        reports[name] = score_report(old, new, np.searchsorted(unique, actual[test]), frame.date[test], frame.league.to_numpy()[test])
        # Discrete CRPS equals the sum of Brier scores over every ordered
        # threshold, directly assessing total-goal and handicap CDF forecasts.
        truth_cdf = (actual[test, None] <= unique[None, :-1]).astype(float)
        old_crps = ((np.cumsum(old, axis=1)[:, :-1] - truth_cdf) ** 2).sum(axis=1)
        new_crps = ((np.cumsum(new, axis=1)[:, :-1] - truth_cdf) ** 2).sum(axis=1)
        reports[name]["discreteCrps"] = {
            "before": float(old_crps.mean()), "after": float(new_crps.mean()),
            "improvement": moving_month_block_interval(old_crps - new_crps, frame.date[test].reset_index(drop=True), samples=2000, seed=20260909),
        }
    # Full, actual-runtime application parity on representative probability grids.
    max_difference = 0.0
    for index in np.linspace(0, len(proposed) - 1, 100, dtype=int):
        original = base[test][index].reshape(CAP + 1, CAP + 1).tolist()
        actual = np.array(calibrate_score_matrix(original, beta.tolist())).ravel()
        max_difference = max(max_difference, float(np.max(np.abs(actual - proposed[index]))))
    groups = group_grid()
    group_error = max(float(np.max(np.abs(proposed[:, groups == group].sum(1) - base[test][:, groups == group].sum(1)))) for group in np.unique(groups))
    passed = all(reports["exactScore"][metric]["lower95"] > 0 for metric in ["logLossImprovement", "brierImprovement"])
    passed &= all(reports["winningMargin"][metric]["lower95"] > 0 for metric in ["logLossImprovement", "brierImprovement"])
    passed &= max_difference < 1e-12 and group_error < 1e-12
    return {
        "schemaVersion": 1, "status": "passed" if passed else "failed", "method": "conditional_high_score_exponential_v1",
        "coefficients": beta.tolist(), "trainedBefore": cutoff.isoformat(), "optimization": optimization,
        "trainingOutsideGridRows": int(((frame.date < cutoff).to_numpy() & ~supported).sum()),
        "testOutsideGridRows": int((test & ~supported).sum()),
        "runtimeParityMaximumError": max_difference, "protectedGroupMaximumError": group_error,
        "evaluation": reports,
        "limitations": ["Reused retrospective archive, not fresh prospective data.", "Pure market-derived Dixon-Coles runtime grids; actual historical lineup payloads are unavailable.", "Raw multiclass score probabilities, not the separately history-calibrated displayed mode probability.", "Winning-margin distribution scores do not establish profitable handicap betting."],
    }


def runtime_sensitivity(frame, parameters, coefficients):
    """Synthetic contexts using the actual runtime; not historical lineup data."""
    selected = (frame.date >= "2024-01-01").to_numpy()
    dates = frame.date[selected].reset_index(drop=True)
    rows = np.flatnonzero(selected)
    results = {}
    scenarios = [
        ("pure_market", None, None, 0, -.06),
        ("neutral_mixture", .5, .25, 0, -.06),
        ("certain_mixture", .95, .05, 0, -.06),
        ("uncertain_mixture", .1, .7, 0, -.06),
        ("absences", .7, .3, -.10, -.06),
        ("rho_low", .5, .25, 0, -.18),
        ("rho_high", .5, .25, 0, .12),
    ]
    for name, certainty, rotation, absence, rho in scenarios:
        side = SimpleNamespace(lineupConfidence=certainty, rotationRisk=rotation, absences=[], attackAvailabilityPenalty=absence, defenseAvailabilityPenalty=absence)
        request = SimpleNamespace(intelligence=SimpleNamespace(home=side, away=side))
        old_grid = np.zeros((len(rows), (CAP + 1) ** 2))
        new_grid = np.zeros_like(old_grid)
        for position, index in enumerate(rows):
            lh, la = float(parameters.home_lambda[index]), float(parameters.away_lambda[index])
            if certainty is None:
                original, _ = build_dixon_coles_matrix(lh, la, rho)
            else:
                original, _ = build_lineup_mixture_matrix(request, lh, la, rho)
            corrected = calibrate_score_matrix(original, list(coefficients))
            for h, (old_row, new_row) in enumerate(zip(original, corrected)):
                old_grid[position, h * (CAP + 1):h * (CAP + 1) + len(old_row)] = old_row
                new_grid[position, h * (CAP + 1):h * (CAP + 1) + len(new_row)] = new_row
        y = frame.home_goals.to_numpy(int)[selected] * (CAP + 1) + frame.away_goals.to_numpy(int)[selected]
        report = score_report(old_grid, new_grid, y, dates, frame.league.to_numpy()[selected])
        results[name] = report
        print(f"Sensitivity {name}: log-loss gain {report['logLossImprovement']['estimate']}; Brier gain {report['brierImprovement']['estimate']}", flush=True)
    return {"scenarioType": "synthetic runtime sensitivity; not historical lineup replay", "coefficients": list(coefficients), "scenarios": results}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", default="ml_app/artifacts/training/dataset.csv")
    parser.add_argument("--phase", choices=["pre", "close"], default="close")
    parser.add_argument("--out", default="ml_app/artifacts/training/astra-score-shape.json")
    parser.add_argument("--evaluate-coefficients-from")
    parser.add_argument("--runtime-sensitivity", action="store_true")
    args = parser.parse_args()
    print(f"Preparing {args.phase} score grids", flush=True)
    frame, parameters, base = prepare_dataset(args.dataset, args.phase, cache=f"ml_app/artifacts/training/astra-shape-{args.phase}-lambdas.npz")
    print(f"Evaluating {len(frame)} matches", flush=True)
    frozen = json.loads(Path(args.evaluate_coefficients_from).read_text(encoding="utf-8")) if args.evaluate_coefficients_from else None
    report = evaluate(frame, parameters, base, args.phase, frozen["coefficients"] if frozen else None)
    if args.runtime_sensitivity:
        report["runtimeSensitivity"] = runtime_sensitivity(frame, parameters, report["coefficients"])
    if frozen:
        report["coefficientSource"] = args.evaluate_coefficients_from
        report["coefficientSourceSha256"] = hashlib.sha256(Path(args.evaluate_coefficients_from).read_bytes()).hexdigest()
    report["sourceVersion"] = "astra-score-shape-v1"
    report.update(generatedAt=datetime.now(timezone.utc).isoformat(), phase=args.phase, datasetSha256=hashlib.sha256(Path(args.dataset).read_bytes()).hexdigest())
    output = Path(args.out); output.parent.mkdir(exist_ok=True, parents=True)
    output.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(json.dumps({"status": report["status"], "report": str(output), "coefficients": report["coefficients"]}), flush=True)


if __name__ == "__main__":
    main()

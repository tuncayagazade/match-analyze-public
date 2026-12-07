import copy
from math import exp, log

import pytest

from ml_app.models import OddsSnapshot
from ml_app.services import winner_calibration as calibration
from ml_app.services.feature_engineering import trusted_market_bundle


@pytest.fixture
def setup(monkeypatch):
    model = {
        "status": "passed", "slope": 1.09,
        "intercepts": {"home": -0.03, "draw": 0.04, "away": -0.01},
        "trainedBefore": "2026-01-01T00:00:00Z",
        "validFrom": "2026-01-01T00:00:00Z", "validUntil": "2027-01-01T00:00:00Z",
    }
    artifact = {"winnerPrecloseCalibration": {"schemaVersion": 1, "status": "passed", "models": {"market_only": model, "market_surprise_v2": copy.deepcopy(model)}}}
    monkeypatch.setattr(calibration, "load_calibration_artifact", lambda: artifact)
    snapshots = [OddsSnapshot(source="football-data-co-uk:market-avg", market="1x2", selection=key, phase="preclose", oddsValue=price, impliedProbability=1 / price, capturedAt="2026-09-06T12:00:00Z") for key, price in zip(calibration.OUTCOMES, [2.2, 3.3, 3.5])]
    baseline = {key: trusted_market_bundle(snapshots)[key] for key in calibration.OUTCOMES}
    args = dict(market_baseline=baseline, snapshots=snapshots, kickoff_at="2026-09-07T12:00:00Z", enabled_residual_groups=[], external_prediction_present=False)
    return artifact, model, baseline, args


def test_parameters_match_multinomial_formula(setup):
    _, model, probabilities, _ = setup
    result = calibration.apply_parameters(probabilities, model)
    total = sum(probabilities.values())
    weights = {key: exp(model["intercepts"][key] + model["slope"] * log(probabilities[key] / total)) for key in calibration.OUTCOMES}
    assert result == {key: round(value / sum(weights.values()), 4) for key, value in weights.items()}
    assert abs(sum(result.values()) - 1) <= 0.0001


@pytest.mark.parametrize("groups,lane", [([], "market_only"), (["market_surprise_v2"], "market_surprise_v2")])
def test_scoped_calibration_uses_correct_residual_lane(setup, groups, lane):
    artifact, _, probabilities, args = setup
    artifact["winnerPrecloseCalibration"]["models"]["market_surprise_v2"]["slope"] = 1.02
    args["enabled_residual_groups"] = groups
    result, diagnostic = calibration.preclose_winner_calibration(probabilities, **args)
    assert result == calibration.apply_parameters(probabilities, artifact["winnerPrecloseCalibration"]["models"][lane])
    assert diagnostic["lane"] == lane
    assert diagnostic["legacyReliabilityMixApplied"] is False


@pytest.mark.parametrize("phase", ["closing", "live", "opening", "movement", "derived", "in_play", None])
def test_unvalidated_horizons_retain_previous_model(setup, phase):
    _, _, probabilities, args = setup
    for snapshot in args["snapshots"]:
        snapshot.phase = phase
    assert calibration.preclose_winner_calibration(probabilities, **args) is None


@pytest.mark.parametrize("reason", ["external", "no_market", "other_residual", "mixed_source", "duplicate", "different_devig", "derived", "stale_pinnacle", "unvalidated_source", "incomplete", "invalid_odds", "nonfinite_odds"])
def test_unvalidated_inputs_do_not_activate(setup, reason):
    _, _, probabilities, args = setup
    if reason == "external": args["external_prediction_present"] = True
    elif reason == "no_market": args["market_baseline"] = None
    elif reason == "other_residual": args["enabled_residual_groups"] = ["other"]
    elif reason == "mixed_source": args["snapshots"] += [s.model_copy(update={"source": "football-data-co-uk:bet365"}) for s in args["snapshots"]]
    elif reason == "duplicate": args["snapshots"].append(args["snapshots"][0].model_copy())
    elif reason == "different_devig": args["market_baseline"] = dict(home=0.7, draw=0.2, away=0.1)
    elif reason in {"derived", "stale_pinnacle"}:
        for s in args["snapshots"]: s.source = "derived:consensus" if reason == "derived" else "football-data-co-uk:pinnacle"
    elif reason == "unvalidated_source":
        for s in args["snapshots"]: s.source = "football-data-co-uk:market-max"
    elif reason == "incomplete": args["snapshots"].pop()
    elif reason == "invalid_odds": args["snapshots"][0].oddsValue = 0
    elif reason == "nonfinite_odds": args["snapshots"][0].oddsValue = float("nan")
    assert calibration.preclose_winner_calibration(probabilities, **args) is None


@pytest.mark.parametrize("captured", [None, "bad-date", "2025-12-31T23:59:59Z", "2027-01-01T00:00:00Z", "2026-09-07T12:00:00Z"])
def test_timestamp_boundaries_fail_closed(setup, captured):
    _, _, probabilities, args = setup
    for s in args["snapshots"]: s.capturedAt = captured
    assert calibration.preclose_winner_calibration(probabilities, **args) is None


@pytest.mark.parametrize("corruption", [None, [], {}, {"status": "failed"}, {"status": "passed", "models": []}])
def test_bad_artifact_falls_back(setup, corruption):
    artifact, _, probabilities, args = setup
    artifact["winnerPrecloseCalibration"] = corruption
    assert calibration.preclose_winner_calibration(probabilities, **args) is None


@pytest.mark.parametrize("slope", [float("nan"), float("inf"), -1, 2, "bad"])
def test_bad_coefficients_fall_back(setup, slope):
    _, model, probabilities, args = setup
    model["slope"] = slope
    assert calibration.preclose_winner_calibration(probabilities, **args) is None


def test_newer_closing_quote_prevents_preclose_activation(setup):
    _, _, probabilities, args = setup
    args["snapshots"] += [s.model_copy(update={"phase": "closing"}) for s in args["snapshots"]]
    assert calibration.preclose_winner_calibration(probabilities, **args) is None


def test_training_does_not_see_future_labels(monkeypatch):
    np = pytest.importorskip("numpy")
    pd = pytest.importorskip("pandas")
    from ml_app.training import astra_calibration_cli as training
    monkeypatch.setattr(training, "MIN_CALIBRATION_ROWS", 100)
    dates = pd.date_range("2020-01-01", "2026-06-01", freq="D", tz="UTC")
    frame = pd.DataFrame(dict(date=dates, pre_forecast_as_of=dates - pd.Timedelta(days=1), target_winner=np.arange(len(dates)) % 3))
    probabilities = np.tile([0.36, 0.32, 0.32], (len(frame), 1))
    valid = np.ones(len(frame), dtype=bool)
    original, records = training.rolling_calibration(frame, probabilities, valid)
    changed = frame.copy()
    changed.loc[changed.date >= "2025-01-01", "target_winner"] = 0
    altered, _ = training.rolling_calibration(changed, probabilities, valid)
    earlier = (frame.pre_forecast_as_of < "2025-01-01").to_numpy()
    np.testing.assert_equal(original[earlier], altered[earlier])
    last = records[-1]
    cutoff = pd.Timestamp(last["trainedBefore"])
    expected = ((frame.date + pd.Timedelta(hours=3) < cutoff) & (frame.date >= cutoff - pd.DateOffset(years=6))).sum()
    assert last["trainingRows"] == expected


def test_prediction_pipeline_applies_once_and_preserves_other_markets(setup):
    from test_internal_routes import prediction_request_payload
    from ml_app.models import InternalPredictRequest
    from ml_app.services.prediction import run_prediction

    artifact, model, probabilities, args = setup
    payload = prediction_request_payload()
    payload["match"]["kickoffAt"] = args["kickoff_at"]
    payload["externalPrediction"] = None
    payload["odds"]["snapshots"] = [s for s in payload["odds"]["snapshots"] if s["market"] != "1x2"] + [s.model_dump() for s in args["snapshots"]]
    artifact["winnerPrecloseCalibration"]["status"] = "failed"
    old = run_prediction(InternalPredictRequest.model_validate(payload))
    artifact["winnerPrecloseCalibration"]["status"] = "passed"
    new = run_prediction(InternalPredictRequest.model_validate(payload))
    assert new.calibrationDiagnostics["winner"].enabledResidualGroups == []
    assert new.winnerPrediction == calibration.apply_parameters(probabilities, model)
    assert new.winnerPrediction != old.winnerPrediction
    assert new.markets == old.markets
    assert new.expectedGoals == old.expectedGoals
    assert new.featureSummary.winnerCalibrationMethod == "rolling_market_multinomial_v1"
    assert new.featureSummary.winnerCalibrationTrainedBefore == model["trainedBefore"]
    assert new.calibrationDiagnostics["winner"].temperature == round(1 / model["slope"], 4)

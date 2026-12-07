import copy
from math import isfinite

import pytest

from ml_app.services.prediction import build_dixon_coles_matrix
from ml_app.services.score_shape import calibrate_score_matrix, score_group
from ml_app.services import score_shape
from ml_app.models import OddsSnapshot


@pytest.mark.parametrize("lh,la,rho", [(1.4, 1.1, -.06), (.25, .2, -.18), (4.2, 3.9, .12), (2.5, .4, -.12)])
def test_shape_preserves_all_protected_cells(lh, la, rho):
    base, _ = build_dixon_coles_matrix(lh, la, rho)
    before = copy.deepcopy(base)
    new = calibrate_score_matrix(base, [-.1, -.1, -.18])
    assert base == before
    assert new != base
    assert sum(map(sum, new)) == pytest.approx(1, abs=1e-12)
    assert all(isfinite(p) and p >= 0 for row in new for p in row)
    for group in range(21):
        old_mass = sum(p for h, row in enumerate(base) for a, p in enumerate(row) if score_group(h, a) == group)
        new_mass = sum(p for h, row in enumerate(new) for a, p in enumerate(row) if score_group(h, a) == group)
        assert new_mass == pytest.approx(old_mass, abs=1e-12)
    for h in range(3):
        for a in range(3-h):
            assert new[h][a] == pytest.approx(base[h][a], abs=1e-15)


def test_identity_and_zero_cells_are_preserved():
    base = [[0.1, 0.1, 0.1, 0], [0.1, 0.1, 0.1, 0.1], [0, 0.1, 0, 0.1]]
    assert calibrate_score_matrix(base, [0, 0, 0]) == base
    new = calibrate_score_matrix(base, [-.1, -.1, -.18])
    assert new[0][3] == 0 and new[2][0] == 0 and new[2][2] == 0
    assert sum(map(sum, new)) == pytest.approx(sum(map(sum, base)), abs=1e-12)


@pytest.mark.parametrize("coefficients", [[0, 0], [float("nan"), 0, 0], [0, float("inf"), 0], [3, 0, 0]])
def test_invalid_coefficients_return_original(coefficients):
    base, _ = build_dixon_coles_matrix(1.5, 1.2, -.06)
    assert calibrate_score_matrix(base, coefficients) is base


@pytest.mark.parametrize("matrix", [[], [[]], [[.2], [.3, .5]], [[float("nan")]], [[-.2, 1.2]]])
def test_invalid_matrix_returns_original(matrix):
    assert calibrate_score_matrix(matrix, [-.1, -.1, -.1]) is matrix


def test_training_and_runtime_formula_parity():
    np = pytest.importorskip("numpy")
    from ml_app.training.score_shape_cli import apply_shape_rows
    matrices = []
    for lh, la in [(1.1, 1.5), (.5, 3), (4, 2)]:
        matrix, _ = build_dixon_coles_matrix(lh, la, -.06)
        padded = np.zeros((15, 15))
        padded[:len(matrix), :len(matrix[0])] = matrix
        matrices.append(padded.ravel())
    base = np.stack(matrices)
    beta = np.array([-.1, -.1, -.18])
    offline = apply_shape_rows(base, beta)
    runtime = np.array([calibrate_score_matrix(row.reshape(15, 15).tolist(), beta.tolist()) for row in base]).reshape(base.shape)
    np.testing.assert_allclose(offline, runtime, atol=1e-14, rtol=0)


def test_convex_fit_recovers_known_tilt_without_test_outcomes():
    np = pytest.importorskip("numpy")
    from ml_app.training.score_shape_cli import apply_shape_rows, fit_shape
    base, _ = build_dixon_coles_matrix(1.5, 1.2, -.06)
    padded = np.zeros((15, 15)); padded[:len(base), :len(base[0])] = base
    beta = np.array([-.1, -.1, -.18])
    probabilities = apply_shape_rows(padded.reshape(1, -1), beta)[0]
    rng = np.random.default_rng(1729)
    outcomes = rng.choice(len(probabilities), size=20000, p=probabilities)
    matrix = np.tile(padded.ravel(), (len(outcomes), 1))
    fitted, diagnostic = fit_shape(matrix, outcomes)
    assert diagnostic["gradientMaximum"] < 1e-4
    predicted = apply_shape_rows(padded.reshape(1, -1), fitted)[0]
    assert np.sum((predicted-probabilities)**2) < np.sum((padded.ravel()-probabilities)**2)


@pytest.fixture
def runtime_case(monkeypatch):
    artifact = dict(schemaVersion=1, status="passed", method="conditional_high_score_exponential_v1", version="test-shape-v1", coefficients=[.04, -.09, -.17], trainedBefore="2024-01-01T00:00:00Z", validUntil="2027-01-01T00:00:00Z")
    monkeypatch.setattr(score_shape, "load_score_shape_artifact", lambda: artifact)
    snapshots = [OddsSnapshot(source="the-odds-api:bet365", market=market, selection=selection, oddsValue=price, impliedProbability=1/price, phase="live", capturedAt="2026-09-07T10:00:00Z", lineValue=line) for market, selection, price, line in [("1x2", "home", 2.2, None), ("1x2", "draw", 3.4, None), ("1x2", "away", 3.5, None), ("ou_2_5", "over", 1.9, 2.5), ("ou_2_5", "under", 1.9, 2.5)]]
    matrix, _ = build_dixon_coles_matrix(1.5, 1.2, -.06)
    args = dict(snapshots=snapshots, kickoff_at="2026-09-07T12:00:00Z", home_lambda=1.5, away_lambda=1.2, rho=-.06, complete_market_anchor=True)
    return artifact, matrix, args


@pytest.mark.parametrize("phase", ["live", "preclose", "closing"])
def test_runtime_applies_to_complete_prematch_prices(runtime_case, phase):
    _, matrix, args = runtime_case
    for snapshot in args["snapshots"]: snapshot.phase = phase
    updated, version = score_shape.apply_market_score_shape(matrix, **args)
    assert version == "test-shape-v1" and updated != matrix
    assert sum(map(sum, updated)) == pytest.approx(sum(map(sum, matrix)), abs=1e-12)


@pytest.mark.parametrize("reason", ["no_market", "incomplete", "derived", "unknown_time", "future_time", "before_training", "expired", "mixed_phases", "in_play", "opening", "duplicate", "stale_pinnacle", "unanchored_lambda", "rho_outside", "nonfinite_price"])
def test_runtime_rejects_unsupported_inputs(runtime_case, reason):
    _, matrix, args = runtime_case
    if reason == "no_market": args["complete_market_anchor"] = False
    elif reason == "incomplete": args["snapshots"].pop()
    elif reason == "duplicate": args["snapshots"].append(args["snapshots"][0].model_copy())
    elif reason == "unanchored_lambda": args["home_lambda"] = .1
    elif reason == "rho_outside": args["rho"] = .2
    elif reason == "nonfinite_price": args["snapshots"][0].oddsValue = float("nan")
    elif reason == "mixed_phases": args["snapshots"][0].phase = "closing"
    else:
        for snapshot in args["snapshots"]:
            if reason == "derived": snapshot.source = "derived:consensus"
            elif reason == "stale_pinnacle": snapshot.source = "football-data-co-uk:pinnacle"
            elif reason == "unknown_time": snapshot.capturedAt = None
            elif reason == "future_time": snapshot.capturedAt = args["kickoff_at"]
            elif reason == "before_training": snapshot.capturedAt = "2023-12-31T23:59:59Z"
            elif reason == "expired": snapshot.capturedAt = "2027-01-01T00:00:00Z"
            elif reason in {"opening", "in_play"}: snapshot.phase = reason
    updated, version = score_shape.apply_market_score_shape(matrix, **args)
    assert updated is matrix and version is None


@pytest.mark.parametrize("key,value", [("status", "failed"), ("schemaVersion", 2), ("coefficients", [None, 0, 0]), ("coefficients", [float("nan"), 0, 0]), ("coefficients", [3, 0, 0]), ("coefficients", []), ("trainedBefore", "bad-date"), ("method", "other")])
def test_runtime_rejects_bad_artifact(runtime_case, key, value):
    artifact, matrix, args = runtime_case
    artifact[key] = value
    updated, version = score_shape.apply_market_score_shape(matrix, **args)
    assert updated is matrix and version is None


def test_full_pipeline_preserves_major_forecasts_and_exposes_distribution(runtime_case):
    from test_internal_routes import prediction_request_payload
    from ml_app.models import InternalPredictRequest
    from ml_app.services.prediction import run_prediction
    artifact, _, args = runtime_case
    payload = prediction_request_payload()
    payload["match"]["kickoffAt"] = args["kickoff_at"]
    payload["odds"]["snapshots"] = [s.model_dump() for s in args["snapshots"]]
    artifact["status"] = "failed"
    old = run_prediction(InternalPredictRequest.model_validate(payload))
    artifact["status"] = "passed"
    new = run_prediction(InternalPredictRequest.model_validate(payload))
    assert new.probabilityModel.scoreShapeVersion == "test-shape-v1"
    assert new.probabilityModel.scoreMatrix is not None
    assert sum(map(sum, new.probabilityModel.scoreMatrix)) == pytest.approx(1, abs=1e-12)
    assert new.winnerPrediction == old.winnerPrediction
    assert new.markets == old.markets
    assert new.expectedGoals == old.expectedGoals
    assert new.jointMarketReport == old.jointMarketReport


def test_handicap_pricing_consumes_the_corrected_margin_distribution(runtime_case):
    from test_internal_routes import prediction_request_payload
    from ml_app.models import InternalPredictRequest
    from ml_app.services.prediction import run_prediction, handicap_probability_and_ev
    artifact, _, args = runtime_case
    payload = prediction_request_payload()
    payload["match"]["kickoffAt"] = args["kickoff_at"]
    payload["odds"]["snapshots"] = [s.model_dump() for s in args["snapshots"]]
    for side, line in [("home", -1.5), ("away", 1.5)]:
        payload["odds"]["snapshots"].append(dict(source="the-odds-api:bet365", market="asian_handicap", selection=side, lineValue=line, oddsValue=2.0, impliedProbability=.5, phase="live", capturedAt="2026-09-07T10:00:00Z"))
    artifact["status"] = "failed"
    old = run_prediction(InternalPredictRequest.model_validate(payload))
    artifact["status"] = "passed"
    new = run_prediction(InternalPredictRequest.model_validate(payload))
    matrix = new.probabilityModel.scoreMatrix
    assert matrix is not None
    assert new.handicapReport is not None
    assert new.handicapReport.selections[0].modelProbability != old.handicapReport.selections[0].modelProbability
    for selection in new.handicapReport.selections:
        probability, _ = handicap_probability_and_ev(matrix, selection.selection, selection.lineValue, 2.0)
        assert selection.modelProbability == round(probability, 4)

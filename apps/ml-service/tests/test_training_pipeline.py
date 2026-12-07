"""Leakage and correctness tests for the offline training pipeline.

These tests require the optional ``train`` extras (numpy/pandas/scikit-learn);
they skip cleanly when the extras are not installed so the default runtime
test run stays dependency-light.
"""

import pytest

np = pytest.importorskip("numpy")
pd = pytest.importorskip("pandas")

from ml_app.training.dataset import (  # noqa: E402
    TARGET_COLUMNS,
    add_market_surprise_features,
    assert_no_target_columns,
    build_market_probabilities,
    devig_matrix,
    derive_season,
    point_in_time_mask,
    power_devig_matrix,
    proportional_devig_matrix,
    shin_devig_matrix,
)
from ml_app.training.evaluate import build_gate, multiclass_metrics  # noqa: E402
from ml_app.training.ratings import compute_rating_features, poisson_market_probabilities  # noqa: E402


def synthetic_frame(rows: int = 60) -> pd.DataFrame:
    rng = np.random.default_rng(7)
    teams = ["alpha", "beta", "gamma", "delta"]
    records = []
    date = pd.Timestamp("2020-08-01", tz="UTC")
    for i in range(rows):
        home, away = rng.choice(teams, size=2, replace=False)
        home_goals = int(rng.poisson(1.5))
        away_goals = int(rng.poisson(1.1))
        records.append(
            {
                "match_id": f"m{i}",
                "date": date + pd.Timedelta(days=3 * i),
                "league": "Testleague",
                "home_key": home,
                "away_key": away,
                "home_goals": home_goals,
                "away_goals": away_goals,
            }
        )
    return pd.DataFrame(records)


def test_shin_devig_rows_sum_to_one_and_reduce_overround():
    odds = np.array(
        [
            [2.0, 3.4, 3.9],
            [1.5, 4.2, 7.0],
            [np.nan, 3.0, 3.0],
        ]
    )
    fair = shin_devig_matrix(odds)
    assert np.allclose(fair[:2].sum(axis=1), 1.0)
    assert np.isnan(fair[2]).all()
    # Shin shortens the favourite less than proportional normalization does.
    implied = 1 / odds[1]
    normalized = implied / implied.sum()
    assert fair[1, 0] > normalized[0]


def test_all_devig_methods_return_valid_probabilities():
    odds = np.array([[2.0, 3.4, 3.9], [1.55, 4.2, 6.8]])
    for method, function in (
        ("power", power_devig_matrix),
        ("shin", shin_devig_matrix),
        ("proportional", proportional_devig_matrix),
    ):
        fair = function(odds)
        assert np.allclose(fair.sum(axis=1), 1.0), method
        assert np.all((fair > 0) & (fair < 1)), method
        assert np.allclose(devig_matrix(odds, method), fair)


def test_derive_season_uses_august_boundary():
    dates = pd.to_datetime(pd.Series(["2021-07-31", "2021-08-01"]), utc=True)
    seasons = derive_season(dates, pd.Series([None, None]))
    assert list(seasons) == [2020, 2021]


def test_assert_no_target_columns_rejects_post_match_fields():
    with pytest.raises(ValueError):
        assert_no_target_columns(["form_xg_edge", TARGET_COLUMNS[0]])


def test_rating_features_are_strictly_pre_match():
    frame = synthetic_frame(60)
    full = compute_rating_features(frame)
    truncated = compute_rating_features(frame.iloc[:40].copy())
    # Features for the first 40 rows must be identical whether or not the
    # future 20 matches exist: ratings may only depend on the past.
    for column in full.columns:
        assert np.allclose(
            full[column].to_numpy()[:40],
            truncated[column].to_numpy(),
            equal_nan=True,
        ), f"rating feature {column} leaked future information"


def test_rating_update_moves_toward_stronger_team():
    frame = synthetic_frame(8)
    # Force alpha to demolish beta repeatedly.
    frame["home_key"] = "alpha"
    frame["away_key"] = "beta"
    frame["home_goals"] = 4
    frame["away_goals"] = 0
    features = compute_rating_features(frame)
    assert features["dc_p_home"].iloc[-1] > features["dc_p_home"].iloc[0]
    assert features["elo_diff"].iloc[-1] > features["elo_diff"].iloc[0]


def test_market_surprise_features_are_strictly_point_in_time():
    dates = pd.to_datetime(
        ["2024-01-01", "2024-01-01", "2024-02-01", "2024-03-01"], utc=True
    )
    frame = pd.DataFrame(
        {
            "date": dates,
            "home_key": ["alpha", "alpha", "alpha", "alpha"],
            "away_key": ["beta", "gamma", "beta", "beta"],
            "target_winner": [0, 2, 0, 0],
            "pre_power_p_home": [0.4, 0.4, 0.4, 0.4],
            "pre_power_p_draw": [0.3, 0.3, 0.3, 0.3],
            "pre_power_p_away": [0.3, 0.3, 0.3, 0.3],
            "close_power_p_home": [0.4, 0.4, 0.4, 0.4],
            "close_power_p_draw": [0.3, 0.3, 0.3, 0.3],
            "close_power_p_away": [0.3, 0.3, 0.3, 0.3],
        }
    )
    full = add_market_surprise_features(frame)
    truncated = add_market_surprise_features(frame.iloc[:3].copy())

    feature_columns = [column for column in full.columns if column.startswith("market_surprise_")]
    assert np.allclose(
        full.loc[:2, feature_columns], truncated[feature_columns], equal_nan=True
    )
    assert full.loc[0, "market_surprise_strength_edge"] == 0.0
    assert full.loc[1, "market_surprise_strength_edge"] == 0.0
    assert full.loc[2, "market_surprise_strength_edge"] != 0.0


def test_runtime_market_surprise_state_matches_training_features():
    from ml_app.models import TeamEventMatch
    from ml_app.services.feature_engineering import _market_surprise_team_state
    from ml_app.training.dataset import power_devig_matrix

    raw_odds = np.array(
        [
            [2.00, 3.20, 4.00],
            [2.50, 3.10, 2.90],
            [1.80, 3.50, 4.80],
        ]
    )
    fair = power_devig_matrix(raw_odds)
    dates = pd.to_datetime(["2024-01-01", "2024-02-01", "2024-03-01"], utc=True)
    frame = pd.DataFrame(
        {
            "date": dates,
            "home_key": ["A", "C", "A"],
            "away_key": ["B", "A", "D"],
            "target_winner": [0, 1, 2],
            "pre_power_p_home": fair[:, 0],
            "pre_power_p_draw": fair[:, 1],
            "pre_power_p_away": fair[:, 2],
            "close_power_p_home": fair[:, 0],
            "close_power_p_draw": fair[:, 1],
            "close_power_p_away": fair[:, 2],
        }
    )
    training = add_market_surprise_features(frame)
    history = [
        TeamEventMatch(
            matchId="m1",
            date=dates[0].isoformat(),
            venueSide="home",
            goalsFor=2,
            goalsAgainst=0,
            marketHomeOdds=raw_odds[0, 0],
            marketDrawOdds=raw_odds[0, 1],
            marketAwayOdds=raw_odds[0, 2],
            marketPhase="closing",
            marketSource="test",
        ),
        TeamEventMatch(
            matchId="m2",
            date=dates[1].isoformat(),
            venueSide="away",
            goalsFor=1,
            goalsAgainst=1,
            marketHomeOdds=raw_odds[1, 0],
            marketDrawOdds=raw_odds[1, 1],
            marketAwayOdds=raw_odds[1, 2],
            marketPhase="closing",
            marketSource="test",
        ),
    ]
    runtime_win, runtime_draw, runtime_support = _market_surprise_team_state(
        history,
        dates[2].to_pydatetime(),
        half_life_days=390.0,
        prior_matches=8.0,
    )

    assert np.isclose(runtime_win, training.loc[2, "market_surprise_v2_home_win"], atol=1e-12)
    assert np.isclose(runtime_draw, training.loc[2, "market_surprise_v2_home_draw"], atol=1e-12)
    assert runtime_support > 0
    assert training.loc[2, "market_surprise_v2_away_win"] == 0.0
    assert training.loc[2, "market_surprise_v2_away_draw"] == 0.0


def test_prequential_market_surprise_blend_never_uses_future_outcomes():
    from ml_app.training.market_surprise_cli import prequential_safe_blend

    seasons = np.repeat(np.arange(2018, 2023), 10)
    baseline = np.tile(np.array([0.45, 0.28, 0.27]), (len(seasons), 1))
    candidate = np.tile(np.array([0.55, 0.24, 0.21]), (len(seasons), 1))
    frame = pd.DataFrame(
        {
            "season": seasons,
            "target_winner": np.where(np.arange(len(seasons)) % 2 == 0, 0, 2),
        }
    )
    first, first_selections = prequential_safe_blend(
        frame,
        market="winner",
        baseline_probs=baseline,
        candidate_probs=candidate,
        history_seasons=3,
        min_selection_rows=10,
        weights=(0.0, 0.5, 1.0),
    )
    changed = frame.copy()
    changed.loc[changed["season"] == 2022, "target_winner"] = 1
    second, second_selections = prequential_safe_blend(
        changed,
        market="winner",
        baseline_probs=baseline,
        candidate_probs=candidate,
        history_seasons=3,
        min_selection_rows=10,
        weights=(0.0, 0.5, 1.0),
    )

    before_final = seasons < 2022
    assert np.allclose(first[before_final], second[before_final], equal_nan=True)
    assert first_selections[:-1] == second_selections[:-1]


def test_sparse_market_surprise_specialist_copies_market():
    from ml_app.training.market_surprise_cli import prequential_safe_blend

    seasons = np.repeat(np.arange(2018, 2022), 12)
    groups = np.where(np.arange(len(seasons)) % 6 == 0, "sparse", "covered")
    baseline = np.tile(np.array([0.45, 0.28, 0.27]), (len(seasons), 1))
    candidate = np.tile(np.array([0.55, 0.24, 0.21]), (len(seasons), 1))
    frame = pd.DataFrame(
        {
            "season": seasons,
            "target_winner": np.where(np.arange(len(seasons)) % 2 == 0, 0, 2),
        }
    )
    pooled, selections = prequential_safe_blend(
        frame,
        market="winner",
        baseline_probs=baseline,
        candidate_probs=candidate,
        history_seasons=10,
        min_selection_rows=10,
        selection_groups=groups,
        min_group_selection_rows=10,
        weights=(0.0, 0.5, 1.0),
    )

    evaluated_sparse = (groups == "sparse") & np.isfinite(pooled).all(axis=1)
    assert evaluated_sparse.any()
    assert np.allclose(pooled[evaluated_sparse], baseline[evaluated_sparse])
    assert all(
        selection["weight"] == 0.0
        for selection in selections
        if selection["group"] == "sparse"
    )


def test_market_surprise_expert_blend_updates_only_after_timestamp():
    from ml_app.training.market_surprise_cli import prequential_expert_blend

    dates = pd.to_datetime(
        ["2024-01-01", "2024-01-01", "2024-02-01", "2024-03-01"], utc=True
    )
    baseline = np.tile(np.array([0.45, 0.28, 0.27]), (4, 1))
    candidate = np.tile(np.array([0.60, 0.22, 0.18]), (4, 1))
    frame = pd.DataFrame(
        {"date": dates, "season": 2023, "target_winner": [0, 2, 0, 0]}
    )
    first, _ = prequential_expert_blend(
        frame,
        market="winner",
        baseline_probs=baseline,
        candidate_probs=candidate,
        weights=(0.0, 0.5, 1.0),
    )
    changed = frame.copy()
    changed.loc[1, "target_winner"] = 0
    second, _ = prequential_expert_blend(
        changed,
        market="winner",
        baseline_probs=baseline,
        candidate_probs=candidate,
        weights=(0.0, 0.5, 1.0),
    )

    assert np.allclose(first[:2], second[:2])
    assert not np.allclose(first[2:], second[2:])


def test_poisson_market_probabilities_are_coherent():
    probs = poisson_market_probabilities(np.array([1.8]), np.array([1.0]))
    total = probs["home"][0] + probs["draw"][0] + probs["away"][0]
    assert abs(total - 1.0) < 1e-6
    assert probs["home"][0] > probs["away"][0]
    assert 0.0 < probs["over25"][0] < 1.0


def test_build_market_probabilities_prefers_market_average():
    frame = pd.DataFrame(
        {
            "pre_1x2_home_mavg": [2.0],
            "pre_1x2_draw_mavg": [3.4],
            "pre_1x2_away_mavg": [3.9],
            "pre_1x2_home_b365": [2.1],
            "pre_1x2_draw_b365": [3.3],
            "pre_1x2_away_b365": [3.8],
        }
    )
    enriched = build_market_probabilities(frame)
    assert enriched["pre_1x2_source"].iloc[0] == "mavg"
    triple = enriched[["pre_p_home", "pre_p_draw", "pre_p_away"]].iloc[0].to_numpy()
    assert abs(triple.sum() - 1.0) < 1e-6


def test_stale_football_data_pinnacle_is_not_selected_or_counted_as_a_book():
    frame = pd.DataFrame(
        {
            "date": pd.to_datetime(["2025-08-01T15:00:00Z"]),
            "pre_1x2_home_pinn": [2.0],
            "pre_1x2_draw_pinn": [3.4],
            "pre_1x2_away_pinn": [3.9],
            "pre_1x2_provider_pinn": ["football-data-co-uk:pinnacle"],
            "pre_1x2_source_quality_pinn": ["excluded_stale_pinnacle"],
            "pre_1x2_home_b365": [2.1],
            "pre_1x2_draw_b365": [3.3],
            "pre_1x2_away_b365": [3.8],
        }
    )
    enriched = build_market_probabilities(frame)
    assert enriched["pre_1x2_source"].iloc[0] == "b365"
    assert enriched["pre_realbook_count"].iloc[0] == 1


def test_point_in_time_mask_enforces_feature_availability_and_kickoff():
    frame = pd.DataFrame(
        {
            "pre_forecast_as_of": pd.to_datetime(["2026-01-01T10:00:00Z"]),
            "pre_odds_observed_at": pd.to_datetime(["2026-01-01T09:59:00Z"]),
            "kickoff_at": pd.to_datetime(["2026-01-01T12:00:00Z"]),
            "date": pd.to_datetime(["2026-01-01T12:00:00Z"]),
            "home_form_available_at": pd.to_datetime(["2026-01-01T09:00:00Z"]),
            "away_form_available_at": pd.to_datetime(["2026-01-01T11:00:00Z"]),
        }
    )
    valid = point_in_time_mask(
        frame,
        "pre",
        feature_available_columns=("home_form_available_at", "away_form_available_at"),
    )
    assert valid.tolist() == [False]


def test_point_in_time_mask_uses_the_requested_markets_observation_time():
    frame = pd.DataFrame(
        {
            "pre_forecast_as_of": pd.to_datetime(["2026-01-01T10:00:00Z"]),
            "pre_odds_observed_at": pd.to_datetime(["2026-01-01T10:00:00Z"]),
            "pre_ou25_forecast_as_of": pd.to_datetime(["2026-01-01T12:01:00Z"]),
            "pre_ou25_odds_observed_at": pd.to_datetime(["2026-01-01T12:01:00Z"]),
            "kickoff_at": pd.to_datetime(["2026-01-01T12:00:00Z"]),
            "date": pd.to_datetime(["2026-01-01T12:00:00Z"]),
        }
    )
    assert point_in_time_mask(frame, "pre", market="winner").tolist() == [True]
    assert point_in_time_mask(frame, "pre", market="over25").tolist() == [False]


def test_gate_requires_positive_deltas_and_samples():
    summary = {
        "vsPreMarket": {
            "model": {
                "sampleSize": 6000,
                "brierScore": 0.60,
                "logLoss": 1.00,
                "expectedCalibrationError": 0.02,
            },
            "market": {
                "sampleSize": 6000,
                "brierScore": 0.61,
                "logLoss": 1.01,
                "expectedCalibrationError": 0.02,
            },
        }
    }
    gate = build_gate(summary, min_samples=5000)
    assert gate["passed"] is True

    worse = {
        "vsPreMarket": {
            "model": summary["vsPreMarket"]["market"],
            "market": summary["vsPreMarket"]["model"],
        }
    }
    gate = build_gate(worse, min_samples=5000)
    assert gate["passed"] is False
    assert "Brier" in gate["reason"] or "log-loss" in gate["reason"]

    small = {
        "vsPreMarket": {
            "model": {**summary["vsPreMarket"]["model"], "sampleSize": 100},
            "market": summary["vsPreMarket"]["market"],
        }
    }
    gate = build_gate(small, min_samples=5000)
    assert gate["passed"] is False


def test_multiclass_metrics_matches_hand_computation():
    probs = np.array([[0.5, 0.3, 0.2], [0.2, 0.5, 0.3]])
    outcomes = np.array([0, 2])
    metrics = multiclass_metrics(probs, outcomes)
    expected_logloss = -(np.log(0.5) + np.log(0.3)) / 2
    assert abs(metrics["logLoss"] - round(expected_logloss, 4)) < 1e-9
    expected_brier = (
        ((0.5 - 1) ** 2 + 0.3**2 + 0.2**2) + (0.2**2 + 0.5**2 + (0.3 - 1) ** 2)
    ) / 2
    assert abs(metrics["brierScore"] - round(expected_brier, 4)) < 1e-9


def synthetic_dataset_csv(path, *, seasons: int = 4, rounds_per_season: int = 40) -> None:
    """Write a small but realistic dataset CSV: latent team strengths drive
    Poisson goals, and the bookmaker quotes true probabilities plus margin."""

    rng = np.random.default_rng(23)
    teams = [f"team{i}" for i in range(8)]
    strength = {team: rng.normal(0.0, 0.35) for team in teams}
    records = []
    match_index = 0
    for season in range(seasons):
        start = pd.Timestamp(f"{2018 + season}-08-10", tz="UTC")
        for round_index in range(rounds_per_season):
            order = rng.permutation(teams)
            date = start + pd.Timedelta(days=7 * round_index)
            for pair in range(0, len(teams), 2):
                home, away = order[pair], order[pair + 1]
                lam_home = float(np.exp(0.25 + strength[home] - strength[away]) * 1.35)
                lam_away = float(np.exp(strength[away] - strength[home]) * 1.10)
                home_goals = int(rng.poisson(lam_home))
                away_goals = int(rng.poisson(lam_away))

                grid = np.arange(9)
                pmf_h = np.exp(grid * np.log(lam_home) - lam_home - np.cumsum(np.log(np.maximum(grid, 1))))
                pmf_a = np.exp(grid * np.log(lam_away) - lam_away - np.cumsum(np.log(np.maximum(grid, 1))))
                joint = np.outer(pmf_h, pmf_a)
                joint /= joint.sum()
                hi, ai = np.meshgrid(grid, grid, indexing="ij")
                p = np.array(
                    [joint[hi > ai].sum(), joint[hi == ai].sum(), joint[hi < ai].sum()]
                )
                noisy = np.clip(p * np.exp(rng.normal(0, 0.05, 3)), 0.02, 0.96)
                noisy /= noisy.sum()
                margin = 1.06
                odds = 1.0 / (noisy * margin)

                records.append(
                    {
                        "match_id": f"s{season}m{match_index}",
                        "date": date.isoformat(),
                        "season": "",
                        "league": "Synthetic League",
                        "home_team": home,
                        "away_team": away,
                        "home_team_id": f"test:team:{home}",
                        "away_team_id": f"test:team:{away}",
                        "referee": "",
                        "home_goals": home_goals,
                        "away_goals": away_goals,
                        "home_xg_for": round(lam_home + rng.normal(0, 0.1), 3),
                        "home_xg_against": round(lam_away + rng.normal(0, 0.1), 3),
                        "away_xg_for": round(lam_away + rng.normal(0, 0.1), 3),
                        "away_xg_against": round(lam_home + rng.normal(0, 0.1), 3),
                        "home_strength": round(0.5 + strength[home], 3),
                        "away_strength": round(0.5 + strength[away], 3),
                        "form_sample_size": 5,
                        "pre_1x2_home_mavg": round(odds[0], 3),
                        "pre_1x2_draw_mavg": round(odds[1], 3),
                        "pre_1x2_away_mavg": round(odds[2], 3),
                        "pre_1x2_home_b365": round(odds[0] * 1.002, 3),
                        "pre_1x2_draw_b365": round(odds[1] * 1.002, 3),
                        "pre_1x2_away_b365": round(odds[2] * 1.002, 3),
                        "close_1x2_home_mavg": round(odds[0] * 0.99, 3),
                        "close_1x2_draw_mavg": round(odds[1] * 0.99, 3),
                        "close_1x2_away_mavg": round(odds[2] * 0.99, 3),
                    }
                )
                match_index += 1
    pd.DataFrame(records).to_csv(path, index=False)


def test_full_pipeline_smoke_on_synthetic_dataset(tmp_path):
    pytest.importorskip("sklearn")
    from ml_app.training.dataset import load_dataset
    from ml_app.training.evaluate import (
        build_gate,
        run_walk_forward,
        summarize_winner,
        value_simulation,
    )

    csv_path = tmp_path / "dataset.csv"
    synthetic_dataset_csv(csv_path)

    frame = load_dataset(str(csv_path))
    assert frame["pre_p_home"].notna().sum() > 0
    assert (frame["target_winner"] >= 0).all()

    ratings = compute_rating_features(frame)
    frame = pd.concat([frame, ratings], axis=1)

    walk = run_walk_forward(frame, min_train_rows=200)
    assert walk.fold_seasons, "expected at least one evaluated season"
    predicted = np.isfinite(walk.winner_probs).all(axis=1)
    assert predicted.sum() > 100

    summary = summarize_winner(frame, walk.winner_probs, label="smoke")
    assert summary["vsPreMarket"]["model"]["sampleSize"] > 100

    gate = build_gate(summary, min_samples=100)
    assert isinstance(gate["passed"], bool)

    value = value_simulation(frame, walk.winner_probs, thresholds=(0.05,))
    assert "b365" in value
    assert "mavg" not in value  # aggregate references are not executable books

    assert "winner" in walk.final_models
    artifact = walk.final_models["winner"].to_artifact()
    assert len(artifact["coefficients"]) == 3


def test_nested_research_is_temporal_and_never_auto_promotes(tmp_path):
    pytest.importorskip("sklearn")
    from ml_app.training.dataset import load_dataset
    from ml_app.training.research import (
        evaluate_market_drift,
        evaluate_market_horizon,
        fit_calibrated_devig,
    )

    csv_path = tmp_path / "research-dataset.csv"
    synthetic_dataset_csv(csv_path, seasons=5, rounds_per_season=18)
    frame = load_dataset(str(csv_path))
    frame = pd.concat([frame, compute_rating_features(frame)], axis=1)

    result = evaluate_market_horizon(
        frame,
        market="winner",
        phase="pre",
        min_train_rows=100,
        min_selection_rows=50,
        min_gate_samples=50,
        bootstrap_samples=40,
    )
    report = result.report
    assert report["selectionProtocol"]["kind"] == "nested_prequential_rolling_origin"
    assert report["outerSelections"]
    assert all(
        selection["innerTrainingThroughSeason"] < selection["outerSeason"]
        for selection in report["outerSelections"]
    )
    assert report["evaluation"]["uncertainty"]["logLossDelta"]["samples"] == 40
    assert report["gate"]["promotionPassed"] is False
    assert report["artifactStatus"] == "report_only"
    assert report["prospectiveFrozenCandidate"] is None
    assert report["gate"]["prospectiveRequirement"]["specificationFrozen"] is False
    assert any(
        candidate["devigMethod"] == "calibrated_multinomial"
        for candidate in report["candidateSpecifications"]
    )

    drift = evaluate_market_drift(
        frame,
        market="winner",
        phase="pre",
        min_train_rows=100,
        bootstrap_samples=40,
    )
    assert drift["sampleSize"] > 0
    assert drift["outcomeModel"] is False
    assert drift["purpose"] == "timing_and_clv_only"
    assert drift["promotionBlocked"] is True

    rng = np.random.default_rng(2026)
    raw = rng.dirichlet([3.0, 2.0, 2.5], size=4000)
    scores = np.array([0.12, -0.08, -0.04]) + 1.25 * np.log(raw)
    scores -= scores.max(axis=1, keepdims=True)
    truth = np.exp(scores)
    truth /= truth.sum(axis=1, keepdims=True)
    outcomes = np.array([rng.choice(3, p=row) for row in truth])
    calibrator = fit_calibrated_devig(raw, outcomes, market="winner", l2=2.0)
    calibrated = calibrator.predict(raw)
    raw_loss = -np.log(raw[np.arange(len(raw)), outcomes]).mean()
    calibrated_loss = -np.log(calibrated[np.arange(len(raw)), outcomes]).mean()
    assert np.allclose(calibrated.sum(axis=1), 1.0)
    assert calibrated_loss < raw_loss


def test_steam_model_learns_synthetic_drift():
    from ml_app.training.clv_model import (
        ALL_FEATURES,
        build_steam_gate,
        steam_feature_rows,
        walk_forward_steam,
    )

    rng = np.random.default_rng(31)
    n = 3000
    pre = rng.uniform(0.15, 0.75, n)
    # True drift: favorites steam toward the close (+0.25 logit on top picks).
    drift_true = 0.25 * (pre - 0.4)
    close = 1 / (1 + np.exp(-(np.log(pre / (1 - pre)) + drift_true)))

    table = steam_feature_rows(
        pre,
        overround=np.full(n, 1.05),
        disagreement=np.full(n, 0.01),
        book_count=np.full(n, 4.0),
        league_group=np.array(["big5"] * n),
        selection_kind="home",
    )
    table["__season"] = np.repeat(np.arange(2015, 2015 + 6), n // 6)
    table["__pre"] = pre
    table["__close"] = close
    table["__selection"] = "home"
    table["__match_index"] = np.arange(n)
    assert set(ALL_FEATURES) <= set(table.columns)

    evaluation = walk_forward_steam(table, market="winner", min_train_rows=400)
    assert evaluation.sample_size > 1000
    assert evaluation.model_rmse < evaluation.baseline_rmse
    assert evaluation.rmse_improvement > 0.2  # the synthetic drift is strong

    gate = build_steam_gate(evaluation, {"status": "skipped"}, min_samples=1000)
    assert gate["passed"] is True

    # And the artifact scores identically through the runtime path.
    from ml_app.services.steam import predict_closing_probability
    from ml_app.services import steam as steam_module

    artifact = {
        "markets": {
            "winner": {**evaluation.final_model.to_artifact(), "status": "passed"}
        }
    }
    original_loader = steam_module.load_steam_artifact
    steam_module.load_steam_artifact = lambda: artifact
    try:
        predicted = predict_closing_probability(
            "winner",
            pre_probability=0.6,
            overround=1.05,
            disagreement=0.01,
            book_count=4.0,
            league="Premier League",
            selection_kind="home",
        )
    finally:
        steam_module.load_steam_artifact = original_loader
    assert predicted is not None
    # Favorites drift up under the synthetic rule.
    assert predicted > 0.6


def test_stack_model_fit_and_artifact_round_trip():
    pytest.importorskip("sklearn")
    from ml_app.training.market_stack import fit_stack_model

    rng = np.random.default_rng(11)
    n = 600
    x = pd.DataFrame(
        {
            "signal": rng.normal(size=n),
            "noise": rng.normal(size=n),
        }
    )
    logits = 1.4 * x["signal"].to_numpy()
    p = 1 / (1 + np.exp(-logits))
    y = (rng.uniform(size=n) < p).astype(int)

    model = fit_stack_model(x, y, classes=["no", "yes"])
    probs = model.predict_proba(x)[:, 1]
    assert probs[np.argmax(x["signal"].to_numpy())] > probs[np.argmin(x["signal"].to_numpy())]

    artifact = model.to_artifact()
    assert artifact["modelType"] == "linear_market_stack_v1"
    assert artifact["features"] == ["signal", "noise"]
    assert len(artifact["coefficients"]) in (1, 2)

    # NaNs at prediction time fall back to training medians instead of crashing.
    x_missing = x.copy()
    x_missing.loc[0, "signal"] = np.nan
    probs_missing = model.predict_proba(x_missing)
    assert np.isfinite(probs_missing).all()


def test_likelihood_offset_artifact_uses_runtime_compatible_schema_two():
    from ml_app.training.tilt import fit_binary_tilt

    rng = np.random.default_rng(31)
    n = 800
    baseline = rng.uniform(0.25, 0.75, size=n)
    signal = rng.normal(size=n)
    logits = np.log(baseline / (1 - baseline)) + 0.35 * signal
    outcomes = (rng.uniform(size=n) < 1 / (1 + np.exp(-logits))).astype(float)
    table = pd.DataFrame({"signal": signal})
    model = fit_binary_tilt(table, baseline, outcomes, market="over25")
    artifact = model.to_runtime_artifact(
        group="test",
        max_allowed_tilt=0.0,
        training={"kind": "unit_test"},
    )
    assert artifact["schemaVersion"] == 2
    assert artifact["modelType"] == "fixed_market_offset_likelihood_v2"

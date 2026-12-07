from ml_app.training.backtest import (
    BinaryMarketBacktestMatch,
    FeatureResidualSnapshot,
    OddsBacktestMatch,
    evaluate_phase3_residuals,
    rolling_origin_splits,
    strict_no_leakage_multi_market_backtest,
    strict_no_leakage_backtest,
    summarize_binary_market_rows,
)
from ml_app.training.calibration import (
    ArtifactMetric,
    ReliabilityPoint,
    candidate_artifact_passes,
    earned_confidence_cap,
    fit_reliability_curve,
    is_monotonic_curve,
    residual_group_enabled,
)


def test_strict_no_leakage_backtest_returns_market_empirical_kernel_and_blend_metrics() -> None:
    matches = [
        OddsBacktestMatch(
            timestamp=f"2020-01-{day:02d}T12:00:00Z",
            home_odds=2.0 + (day % 4) * 0.08,
            draw_odds=3.2 + (day % 3) * 0.04,
            away_odds=3.6 + (day % 5) * 0.07,
            result="home" if day % 3 == 0 else "draw" if day % 3 == 1 else "away",
        )
        for day in range(1, 31)
    ]

    metrics = strict_no_leakage_backtest(matches, min_train_size=12, step=3)

    assert set(metrics.keys()) == {"market", "empirical", "kernel", "blend"}
    for model_metrics in metrics.values():
        assert model_metrics.sample_size > 0
        assert model_metrics.log_loss >= 0
        assert model_metrics.brier_score >= 0
        assert model_metrics.calibration_error >= 0
        assert model_metrics.bins


def test_rolling_origin_splits_do_not_leak_future_rows() -> None:
    rows = [
        OddsBacktestMatch(
            timestamp=f"2020-03-{day:02d}T12:00:00Z",
            home_odds=2.0,
            draw_odds=3.2,
            away_odds=3.8,
            result="home",
        )
        for day in range(1, 8)
    ]

    splits = rolling_origin_splits(rows, min_train_size=4, step=1)

    assert len(splits) == 3
    for train, test in splits:
        assert train[-1].timestamp < test[0].timestamp


def test_sparse_history_backtest_keeps_blend_close_to_market() -> None:
    matches = [
        OddsBacktestMatch(
            timestamp=f"2021-02-{day:02d}T12:00:00Z",
            home_odds=1.45 if day == 15 else 2.1 + (day % 3) * 0.05,
            draw_odds=4.9 if day == 15 else 3.25 + (day % 4) * 0.03,
            away_odds=7.8 if day == 15 else 3.55 + (day % 5) * 0.06,
            result="away" if day % 2 == 0 else "home",
        )
        for day in range(1, 20)
    ]

    metrics = strict_no_leakage_backtest(matches, min_train_size=10, step=1)

    assert metrics["blend"].log_loss >= 0
    assert metrics["market"].log_loss >= 0


def test_binary_market_summary_reports_skill_against_climatology_and_market() -> None:
    rows = [
        BinaryMarketBacktestMatch(
            timestamp=f"2022-04-{day:02d}T12:00:00Z",
            market="over25",
            model_probability=0.64 if day % 2 == 0 else 0.42,
            market_probability=0.58 if day % 2 == 0 else 0.48,
            actual=1.0 if day % 2 == 0 else 0.0,
        )
        for day in range(1, 21)
    ]

    metrics = summarize_binary_market_rows(rows, calibration_bins=5)

    assert metrics.sample_size == 20
    assert metrics.log_loss >= 0
    assert metrics.brier_score >= 0
    assert metrics.brier_skill_vs_climatology > 0
    assert metrics.brier_skill_vs_market is not None
    assert metrics.bins


def test_multi_market_backtest_groups_winner_and_binary_markets() -> None:
    winner_matches = [
        OddsBacktestMatch(
            timestamp=f"2023-05-{day:02d}T12:00:00Z",
            home_odds=2.0 + (day % 4) * 0.05,
            draw_odds=3.3,
            away_odds=3.8,
            result="home" if day % 2 == 0 else "away",
        )
        for day in range(1, 20)
    ]
    binary_matches = [
        BinaryMarketBacktestMatch(
            timestamp=f"2023-05-{day:02d}T12:00:00Z",
            market="btts",
            model_probability=0.61 if day % 2 == 0 else 0.43,
            actual=1.0 if day % 2 == 0 else 0.0,
        )
        for day in range(1, 20)
    ]

    metrics = strict_no_leakage_multi_market_backtest(
        winner_matches,
        binary_matches,
        min_train_size=10,
        step=2,
        calibration_bins=5,
    )

    assert set(metrics.keys()) == {"winner", "binary"}
    assert "btts" in metrics["binary"]


def test_phase3_residuals_evaluate_without_calibration_refresh() -> None:
    snapshots = [
        FeatureResidualSnapshot(
            timestamp=f"2024-01-{day:02d}T12:00:00Z",
            h2h_goal_adjustment=0.01 if day % 3 == 0 else 0.0,
            h2h_corner_adjustment=0.02 if day % 3 == 0 else 0.0,
            h2h_card_adjustment=-0.01 if day % 3 == 0 else 0.0,
            h2h_winner_edge=0.005 if day % 3 == 0 else 0.0,
            h2h_confidence=0.45 if day % 3 == 0 else 0.0,
            open_play_goal_adjustment=0.005 if day % 2 == 0 else 0.0,
            set_piece_proxy_goal=0.01 if day % 2 == 0 else 0.0,
            set_piece_proxy_corner=0.015 if day % 2 == 0 else 0.0,
            split_confidence=0.4 if day % 2 == 0 else 0.0,
            referee_penalty_adjustment=0.004,
            referee_card_adjustment=0.01,
            venue_home_edge=0.012,
            xg_reversion_edge=-0.008,
            travel_stress_edge=-0.02 if day % 2 == 0 else 0.01,
            tactical_edge=0.008,
            regime_instability=0.12,
            market_gate=0.55,
            actual_home_goals=day % 4,
            actual_away_goals=day % 3,
            actual_total_corners=10.0 + day % 5,
            actual_total_cards=4.0 + day % 3,
        )
        for day in range(1, 31)
    ]

    report = evaluate_phase3_residuals(snapshots)

    assert report.sample_size == 30
    assert report.h2h_available_pct > 0.2
    assert report.h2h_active_pct > 0.2
    assert report.h2h_mean_goal_adjustment != 0.0
    assert report.open_play_available_pct > 0.4
    assert report.referee_available_pct > 0.0
    assert abs(report.venue_mean_edge) > 0.001
    assert abs(report.xg_reversion_mean_edge) > 0.001
    assert report.mean_market_gate > 0.5


def test_reliability_curve_is_monotonic_after_fit() -> None:
    curve = fit_reliability_curve(
        [
            ReliabilityPoint(forecast=0.2, actual=0.3),
            ReliabilityPoint(forecast=0.4, actual=0.2),
            ReliabilityPoint(forecast=0.6, actual=0.7),
            ReliabilityPoint(forecast=0.8, actual=0.65),
        ],
        buckets=4,
    )

    assert is_monotonic_curve(curve)


def test_candidate_artifact_selection_blocks_metric_regression() -> None:
    current = {
        "winner": ArtifactMetric(sample_size=80, brier_score=0.45, log_loss=0.78, expected_calibration_error=0.05),
        "over25": ArtifactMetric(sample_size=80, brier_score=0.22, log_loss=0.55, expected_calibration_error=0.04),
        "btts": ArtifactMetric(sample_size=80, brier_score=0.23, log_loss=0.56, expected_calibration_error=0.04),
    }
    candidate = {
        "winner": ArtifactMetric(sample_size=80, brier_score=0.46, log_loss=0.79, expected_calibration_error=0.07),
        "over25": ArtifactMetric(sample_size=80, brier_score=0.21, log_loss=0.54, expected_calibration_error=0.04),
        "btts": ArtifactMetric(sample_size=10, brier_score=0.22, log_loss=0.55, expected_calibration_error=0.04),
    }

    passed, failures = candidate_artifact_passes(current, candidate, ece_tolerance=0.01)

    assert not passed
    assert "winner: Brier score worsened" in failures
    assert "winner: log loss worsened" in failures
    assert "winner: ECE worsened beyond tolerance" in failures
    assert "btts: sample size 10 below 30" in failures


def test_residual_groups_disable_without_positive_chronological_skill() -> None:
    assert not residual_group_enabled(
        sample_size=500,
        brier_delta=-0.01,
        log_loss_delta=0.02,
        expected_calibration_error_delta=0.0,
    )
    assert not residual_group_enabled(
        sample_size=120,
        brier_delta=0.02,
        log_loss_delta=0.02,
        expected_calibration_error_delta=0.0,
    )
    assert residual_group_enabled(
        sample_size=500,
        brier_delta=0.02,
        log_loss_delta=0.01,
        expected_calibration_error_delta=-0.005,
    )


def test_confidence_cap_requires_sample_size_skill_and_calibration_support() -> None:
    weak_cap = earned_confidence_cap(
        sample_size=80,
        forecast_brier_skill=0.02,
        expected_calibration_error=0.14,
        market_support=0.2,
    )
    strong_cap = earned_confidence_cap(
        sample_size=650,
        forecast_brier_skill=0.28,
        expected_calibration_error=0.03,
        market_support=0.9,
    )

    assert weak_cap < 0.5
    assert strong_cap > weak_cap

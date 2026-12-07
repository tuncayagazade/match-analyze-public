"""Closed-form anchors for the joint-market (copula) module.

The independent-Poisson identities come straight from the research notes:
with a = e^-lambda, b = e^-mu, s = lambda + mu,

    P(BTTS)        = (1 - a)(1 - b)
    P(Over 2.5)    = 1 - e^-s (1 + s + s^2/2)
    P(O and B)     = P(BTTS) - lambda * mu * a * b
    Delta          = P(O and B) - P(O) P(B)   (~ +0.1484 at lambda = mu = 1.35)

and the Dixon-Coles tau correction leaves P(Over) and P(O and B) exactly
invariant while shifting P(BTTS) by -rho * lambda * mu * a * b, so

    Delta_DC = Delta + P(O) * rho * lambda * mu * a * b.

These tests lock the vectorized training implementation to the runtime
``dixon_coles_tau`` convention and to those identities.
"""

from __future__ import annotations

from math import exp

import numpy as np
import pandas as pd
import pytest

import ml_app.training.joint_market as joint_market
from ml_app.services.market_math import shin_devig_from_implied
from ml_app.services.prediction import derive_market_lambdas
from ml_app.training.dataset import shin_devig_matrix
from ml_app.training.joint_market import (
    dc_event_probabilities,
    fit_lambda_pair,
    fit_market_lambdas,
    frechet_clamp,
)

LAMBDA = 1.35


def closed_form(lam: float, mu: float) -> dict[str, float]:
    a, b, s = exp(-lam), exp(-mu), lam + mu
    p_btts = (1 - a) * (1 - b)
    p_over = 1 - exp(-s) * (1 + s + s * s / 2)
    p_joint = p_btts - lam * mu * a * b
    return {"over": p_over, "btts": p_btts, "joint": p_joint, "delta": p_joint - p_over * p_btts}


def events_for(lam: float, mu: float, rho: float) -> dict[str, float]:
    result = dc_event_probabilities(np.array([lam]), np.array([mu]), np.array([rho]), cap=16)
    return {key: float(values[0]) for key, values in result.items()}


class TestClosedFormAnchors:
    def test_delta_at_modal_lambdas(self) -> None:
        expected = closed_form(LAMBDA, LAMBDA)
        assert expected["delta"] == pytest.approx(0.1484, abs=1e-3)

        computed = events_for(LAMBDA, LAMBDA, rho=0.0)
        assert computed["over"] == pytest.approx(expected["over"], abs=1e-4)
        assert computed["btts"] == pytest.approx(expected["btts"], abs=1e-4)
        assert computed["over_btts"] == pytest.approx(expected["joint"], abs=1e-4)
        delta = computed["over_btts"] - computed["over"] * computed["btts"]
        assert delta == pytest.approx(expected["delta"], abs=1e-3)

    @pytest.mark.parametrize("rho", [-0.1, 0.08])
    def test_dc_invariance_of_over_and_joint(self, rho: float) -> None:
        base = events_for(LAMBDA, LAMBDA, rho=0.0)
        adjusted = events_for(LAMBDA, LAMBDA, rho=rho)

        # tau moves mass only inside {total <= 2} and is mass-preserving, so
        # P(Over) and P(Over AND BTTS) are exactly invariant.
        assert adjusted["over"] == pytest.approx(base["over"], abs=1e-9)
        assert adjusted["over_btts"] == pytest.approx(base["over_btts"], abs=1e-9)

        # P(BTTS) shifts by exactly -rho * lambda * mu * e^-(lambda+mu).
        shift = -rho * LAMBDA * LAMBDA * exp(-2 * LAMBDA)
        assert adjusted["btts"] - base["btts"] == pytest.approx(shift, abs=1e-9)

        # Hence Delta_DC = Delta + P(O) * rho * lambda * mu * e^-(lambda+mu).
        delta_base = base["over_btts"] - base["over"] * base["btts"]
        delta_dc = adjusted["over_btts"] - adjusted["over"] * adjusted["btts"]
        expected_dc = delta_base + base["over"] * rho * LAMBDA * LAMBDA * exp(-2 * LAMBDA)
        assert delta_dc == pytest.approx(expected_dc, abs=1e-9)

    def test_delta_flat_across_football_region(self) -> None:
        # Research note Table 2: Delta stays ~0.12-0.15 across the region.
        for lam, mu in [(1.6, 1.1), (1.5, 1.5), (1.1, 1.1), (1.9, 1.2), (1.0, 0.8)]:
            computed = events_for(lam, mu, rho=0.0)
            delta = computed["over_btts"] - computed["over"] * computed["btts"]
            expected = closed_form(lam, mu)["delta"]
            assert delta == pytest.approx(expected, abs=1e-3)
            assert 0.11 < delta < 0.16


class TestFrechetClamp:
    def test_upper_bound(self) -> None:
        clamped, flagged = frechet_clamp(
            np.array([0.81]), np.array([0.2]), np.array([0.9]), np.array([0.9])
        )
        assert clamped[0] == pytest.approx(0.9)
        assert bool(flagged[0])

    def test_lower_bound(self) -> None:
        clamped, flagged = frechet_clamp(
            np.array([0.04]), np.array([-0.1]), np.array([0.2]), np.array([0.2])
        )
        assert clamped[0] == pytest.approx(0.0)
        assert bool(flagged[0])

    def test_inside_bounds_untouched(self) -> None:
        clamped, flagged = frechet_clamp(
            np.array([0.28]), np.array([0.14]), np.array([0.5]), np.array([0.55])
        )
        assert clamped[0] == pytest.approx(0.42)
        assert not bool(flagged[0])


class TestShinDevig:
    def test_three_way_exact_forward_inverse(self) -> None:
        # Exact forward Shin model: inverting the devig quadratic
        # p_i = (sqrt(z^2 + 4(1-z) pi_i^2 / B) - z) / (2(1-z)) gives
        # pi_i = sqrt(B * p_i * (z + (1-z) p_i)); the booksum constraint
        # sum(pi) = B forces B = (sum_i sqrt(p_i (z + (1-z) p_i)))^2.
        # De-vigging those quotes must recover the true probabilities.
        true_probs = np.array([0.52, 0.27, 0.21])
        z = 0.03
        u = np.sqrt(true_probs * (z + (1 - z) * true_probs))
        quoted_implied = u.sum() * u  # = sqrt(B) * u with B = (sum u)^2
        assert quoted_implied.sum() > 1.0  # sanity: quotes carry an overround
        shin = np.array(shin_devig_from_implied(list(quoted_implied)))
        assert shin == pytest.approx(true_probs, abs=1e-4)
        # And Shin lands closer to the truth than proportional devig does.
        proportional = quoted_implied / quoted_implied.sum()
        assert np.abs(shin - true_probs).max() < np.abs(proportional - true_probs).max()

    def test_vectorized_matches_runtime_scalar(self) -> None:
        odds = np.array([[2.05, 3.45, 3.9], [1.55, 4.2, 6.6], [2.6, 3.2, 2.9]])
        vectorized = shin_devig_matrix(odds)
        for row_index in range(odds.shape[0]):
            implied = [1 / value for value in odds[row_index]]
            scalar = shin_devig_from_implied(implied)
            assert vectorized[row_index] == pytest.approx(np.array(scalar), abs=1e-4)

    def test_two_way(self) -> None:
        odds = np.array([[1.9, 1.9]])
        fair = shin_devig_matrix(odds)
        assert fair[0, 0] == pytest.approx(0.5, abs=1e-6)
        assert fair[0].sum() == pytest.approx(1.0, abs=1e-6)


class TestFitterParity:
    def test_vectorized_fitter_matches_runtime(self) -> None:
        rng = np.random.default_rng(11)
        count = 40
        true_home = rng.uniform(0.7, 2.6, count)
        true_away = rng.uniform(0.5, 2.2, count)
        rho = np.full(count, -0.06)

        events = dc_event_probabilities(true_home, true_away, rho, cap=16)
        market_home = events["home"]
        market_draw = events["draw"]
        market_away = events["away"]
        market_over = events["over"]

        fitted_home, fitted_away, _ = fit_lambda_pair(
            market_home, market_draw, market_away, market_over, rho
        )

        for index in range(count):
            bundle = {
                "home": float(market_home[index]),
                "draw": float(market_draw[index]),
                "away": float(market_away[index]),
                "over25": float(market_over[index]),
            }
            runtime_home, runtime_away = derive_market_lambdas(bundle, xg_total=0.0, rho=-0.06)
            assert fitted_home[index] == pytest.approx(runtime_home, abs=0.02)
            assert fitted_away[index] == pytest.approx(runtime_away, abs=0.02)


class TestLambdaCache:
    def test_cache_invalidates_when_any_fitted_input_changes(self, tmp_path, monkeypatch) -> None:
        frame = pd.DataFrame(
            {
                "league": ["E0", "E0"],
                "close_p_home": [0.50, 0.42],
                "close_p_draw": [0.27, 0.29],
                "close_p_away": [0.23, 0.29],
                "close_p_over25": [0.56, 0.48],
            }
        )
        calls = 0

        def fake_fit(home, draw, away, over, rho):
            nonlocal calls
            calls += 1
            total = home + draw + away + over + rho
            return total, total / 2, total * 1.5

        monkeypatch.setattr(joint_market, "fit_lambda_pair", fake_fit)
        cache_path = tmp_path / "lambdas.npz"

        initial = fit_market_lambdas(frame, cache_path=cache_path)
        cached = fit_market_lambdas(frame.copy(), cache_path=cache_path)
        assert calls == 1
        assert cached["home_lambda"].to_numpy() == pytest.approx(
            initial["home_lambda"].to_numpy()
        )

        changed = frame.copy()
        changed.loc[0, "close_p_draw"] += 0.02
        refreshed = fit_market_lambdas(changed, cache_path=cache_path)
        assert calls == 2
        assert refreshed.loc[0, "home_lambda"] != pytest.approx(initial.loc[0, "home_lambda"])

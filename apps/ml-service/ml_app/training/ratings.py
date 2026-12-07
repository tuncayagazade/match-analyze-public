"""Chronological team-strength ratings fitted over the full historical dataset.

Two complementary online systems, both strictly leak-free (each row's features
are recorded *before* that match updates any state):

- ``OnlineDixonColes``: per-team log attack/defence with per-league base rate
  and home advantage, updated by Poisson score gradients with time decay.
  Equivalent to a stochastic-gradient Dixon-Coles fit with exponential
  down-weighting of the past.
- ``EloGoals``: classic Elo on match results with a goal-margin multiplier
  (Hvattum & Arntzen style), as a second opinion that is robust to freak
  scorelines.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

SECONDS_PER_DAY = 86400.0


@dataclass
class TeamState:
    attack: float = 0.0
    defense: float = 0.0
    matches: int = 0
    last_seen: pd.Timestamp | None = None


@dataclass
class LeagueState:
    log_home_goals: float = np.log(1.45)
    log_away_goals: float = np.log(1.15)
    home_advantage: float = 0.0
    matches: int = 0


@dataclass
class OnlineDixonColes:
    """Online SGD Dixon-Coles with exponential time decay toward the mean."""

    learning_rate: float = 0.05
    warmup_matches: int = 12
    warmup_boost: float = 2.0
    league_rate: float = 0.004
    half_life_days: float = 390.0
    max_goals_for_update: int = 8

    teams: dict[str, TeamState] = field(default_factory=dict)
    leagues: dict[str, LeagueState] = field(default_factory=dict)

    def _decay(self, state: TeamState, now: pd.Timestamp) -> None:
        if state.last_seen is None:
            return
        gap_days = max((now - state.last_seen).total_seconds() / SECONDS_PER_DAY, 0.0)
        if gap_days <= 0:
            return
        factor = 0.5 ** (gap_days / self.half_life_days)
        state.attack *= factor
        state.defense *= factor

    def _rate(self, state: TeamState) -> float:
        if state.matches < self.warmup_matches:
            return self.learning_rate * self.warmup_boost
        return self.learning_rate

    def expected_lambdas(self, league: str, home_key: str, away_key: str) -> tuple[float, float]:
        league_state = self.leagues.setdefault(league, LeagueState())
        home = self.teams.setdefault(home_key, TeamState())
        away = self.teams.setdefault(away_key, TeamState())
        lambda_home = np.exp(
            league_state.log_home_goals
            + league_state.home_advantage
            + home.attack
            - away.defense
        )
        lambda_away = np.exp(league_state.log_away_goals + away.attack - home.defense)
        return float(np.clip(lambda_home, 0.05, 8.0)), float(np.clip(lambda_away, 0.05, 8.0))

    def update(
        self,
        league: str,
        home_key: str,
        away_key: str,
        date: pd.Timestamp,
        home_goals: float,
        away_goals: float,
        *,
        already_decayed: bool = False,
    ) -> None:
        league_state = self.leagues.setdefault(league, LeagueState())
        home = self.teams.setdefault(home_key, TeamState())
        away = self.teams.setdefault(away_key, TeamState())
        if not already_decayed:
            self._decay(home, date)
            self._decay(away, date)

        lambda_home, lambda_away = self.expected_lambdas(league, home_key, away_key)
        goals_home = min(float(home_goals), float(self.max_goals_for_update))
        goals_away = min(float(away_goals), float(self.max_goals_for_update))

        error_home = goals_home - lambda_home
        error_away = goals_away - lambda_away

        home_rate = self._rate(home)
        away_rate = self._rate(away)
        home.attack += home_rate * error_home
        home.defense += home_rate * -error_away
        away.attack += away_rate * error_away
        away.defense += away_rate * -error_home

        league_state.log_home_goals += self.league_rate * error_home
        league_state.log_away_goals += self.league_rate * error_away
        league_state.home_advantage += self.league_rate * 0.5 * (error_home - error_away)
        league_state.matches += 1

        home.matches += 1
        away.matches += 1
        home.last_seen = date
        away.last_seen = date


@dataclass
class EloGoals:
    """Elo with goal-margin multiplier; ~Hvattum & Arntzen (2010)."""

    k_factor: float = 18.0
    home_field: float = 60.0
    spread: float = 400.0

    ratings: dict[str, float] = field(default_factory=dict)
    matches: dict[str, int] = field(default_factory=dict)

    def expected_home(self, home_key: str, away_key: str) -> float:
        home = self.ratings.get(home_key, 1500.0)
        away = self.ratings.get(away_key, 1500.0)
        return 1.0 / (1.0 + 10 ** ((away - home - self.home_field) / self.spread))

    def update(self, home_key: str, away_key: str, home_goals: float, away_goals: float) -> None:
        expected = self.expected_home(home_key, away_key)
        if home_goals > away_goals:
            actual = 1.0
        elif home_goals == away_goals:
            actual = 0.5
        else:
            actual = 0.0
        margin = abs(float(home_goals) - float(away_goals))
        multiplier = (1.0 + margin) ** 0.8
        delta = self.k_factor * multiplier * (actual - expected)
        self.ratings[home_key] = self.ratings.get(home_key, 1500.0) + delta
        self.ratings[away_key] = self.ratings.get(away_key, 1500.0) - delta
        self.matches[home_key] = self.matches.get(home_key, 0) + 1
        self.matches[away_key] = self.matches.get(away_key, 0) + 1


def poisson_market_probabilities(
    lambda_home: np.ndarray, lambda_away: np.ndarray, max_goals: int = 10
) -> dict[str, np.ndarray]:
    """Vectorized independent-Poisson score matrix marginals per row."""

    lambda_home = np.clip(np.asarray(lambda_home, dtype=float), 0.05, 8.0)
    lambda_away = np.clip(np.asarray(lambda_away, dtype=float), 0.05, 8.0)
    goals = np.arange(max_goals + 1)
    log_factorial = np.cumsum(np.log(np.maximum(goals, 1)))

    def pmf(lam: np.ndarray) -> np.ndarray:
        lam = lam[:, None]
        return np.exp(goals[None, :] * np.log(lam) - lam - log_factorial[None, :])

    home_pmf = pmf(lambda_home)
    away_pmf = pmf(lambda_away)
    joint = home_pmf[:, :, None] * away_pmf[:, None, :]
    joint = joint / joint.sum(axis=(1, 2), keepdims=True)

    home_idx, away_idx = np.meshgrid(goals, goals, indexing="ij")
    p_home = joint[:, home_idx > away_idx].sum(axis=1)
    p_draw = joint[:, home_idx == away_idx].sum(axis=1)
    p_away = joint[:, home_idx < away_idx].sum(axis=1)
    p_over25 = joint[:, (home_idx + away_idx) >= 3].sum(axis=1)
    p_btts = joint[:, (home_idx > 0) & (away_idx > 0)].sum(axis=1)
    return {
        "home": p_home,
        "draw": p_draw,
        "away": p_away,
        "over25": p_over25,
        "btts": p_btts,
    }


def compute_rating_features(
    frame: pd.DataFrame,
    *,
    learning_rate: float = 0.05,
    half_life_days: float = 390.0,
    elo_k: float = 18.0,
    return_state: bool = False,
) -> pd.DataFrame | tuple[pd.DataFrame, OnlineDixonColes, EloGoals]:
    """Run both rating systems chronologically and return per-row features.

    ``frame`` must be sorted by date (enforced by ``dataset.load_dataset``).
    Ratings features for row i depend only on rows < i.
    """

    dc = OnlineDixonColes(learning_rate=learning_rate, half_life_days=half_life_days)
    elo = EloGoals(k_factor=elo_k)

    n = len(frame)
    dc_lambda_home = np.zeros(n)
    dc_lambda_away = np.zeros(n)
    dc_home_matches = np.zeros(n)
    dc_away_matches = np.zeros(n)
    elo_home = np.zeros(n)
    elo_away = np.zeros(n)
    elo_expected_home = np.zeros(n)

    leagues = frame["league"].to_numpy()
    home_keys = frame["home_key"].to_numpy()
    away_keys = frame["away_key"].to_numpy()
    dates = frame["date"].to_numpy()
    home_goals = frame["home_goals"].to_numpy(dtype=float)
    away_goals = frame["away_goals"].to_numpy(dtype=float)

    for i in range(n):
        league = leagues[i]
        home_key = home_keys[i]
        away_key = away_keys[i]
        date = pd.Timestamp(dates[i])

        home_state = dc.teams.setdefault(home_key, TeamState())
        away_state = dc.teams.setdefault(away_key, TeamState())
        dc._decay(home_state, date)
        dc._decay(away_state, date)
        lam_home, lam_away = dc.expected_lambdas(league, home_key, away_key)
        dc_lambda_home[i] = lam_home
        dc_lambda_away[i] = lam_away
        dc_home_matches[i] = home_state.matches
        dc_away_matches[i] = away_state.matches

        elo_home[i] = elo.ratings.get(home_key, 1500.0)
        elo_away[i] = elo.ratings.get(away_key, 1500.0)
        elo_expected_home[i] = elo.expected_home(home_key, away_key)

        if np.isfinite(home_goals[i]) and np.isfinite(away_goals[i]):
            # State was already decayed above when snapshotting pre-match
            # lambdas; decaying again here would double-apply the half-life.
            dc.update(
                league,
                home_key,
                away_key,
                date,
                home_goals[i],
                away_goals[i],
                already_decayed=True,
            )
            elo.update(home_key, away_key, home_goals[i], away_goals[i])

    dc_probs = poisson_market_probabilities(dc_lambda_home, dc_lambda_away)

    out = pd.DataFrame(index=frame.index)
    out["dc_lambda_home"] = dc_lambda_home
    out["dc_lambda_away"] = dc_lambda_away
    out["dc_home_matches"] = dc_home_matches
    out["dc_away_matches"] = dc_away_matches
    out["dc_p_home"] = dc_probs["home"]
    out["dc_p_draw"] = dc_probs["draw"]
    out["dc_p_away"] = dc_probs["away"]
    out["dc_p_over25"] = dc_probs["over25"]
    out["dc_p_btts"] = dc_probs["btts"]
    out["elo_home"] = elo_home
    out["elo_away"] = elo_away
    out["elo_diff"] = elo_home - elo_away
    out["elo_expected_home"] = elo_expected_home
    if return_state:
        return out, dc, elo
    return out

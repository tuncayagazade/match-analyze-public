from dataclasses import dataclass
from datetime import UTC, datetime
from math import exp

from scraper_app.models import InternalScrapeRequest, OddsSnapshot
from scraper_app.providers.placeholder import PROVIDERS


@dataclass
class OddsAdapterResult:
    snapshots: list[OddsSnapshot]
    warnings: list[str]


class DerivedOddsAdapter:
    def __init__(self, provider_key: str) -> None:
        self.provider_key = provider_key

    def collect(self, request: InternalScrapeRequest) -> OddsAdapterResult:
        home_form = next(
            (item for item in request.match.form if item.homeAwayFlag == "home"), None
        )
        away_form = next(
            (item for item in request.match.form if item.homeAwayFlag == "away"), None
        )

        home_strength = home_form.strengthRating if home_form and home_form.strengthRating is not None else 0.5
        away_strength = away_form.strengthRating if away_form and away_form.strengthRating is not None else 0.5
        home_scoring = home_form.avgGoalsScored if home_form else 1.3
        away_scoring = away_form.avgGoalsScored if away_form else 1.1
        home_conceding = home_form.avgGoalsConceded if home_form else 1.15
        away_conceding = away_form.avgGoalsConceded if away_form else 1.2

        home_power = 0.18 + 0.5 * home_strength + 0.22 * (home_scoring - away_conceding)
        away_power = 0.5 * away_strength + 0.22 * (away_scoring - home_conceding)
        draw_score = clamp(
            0.24 + 0.08 * (1 - abs(home_power - away_power)),
            0.18,
            0.34,
        )
        probabilities = softmax_probabilities(home_power, draw_score, away_power)
        expected_home_goals = max(
            0.45,
            0.62 * home_scoring + 0.38 * away_conceding + 0.16 * (home_strength - away_strength),
        )
        expected_away_goals = max(
            0.35,
            0.62 * away_scoring + 0.38 * home_conceding + 0.16 * (away_strength - home_strength),
        )
        expected_total_goals = max(
            1.6,
            0.55 * home_scoring
            + 0.30 * away_conceding
            + 0.55 * away_scoring
            + 0.30 * home_conceding,
        )
        over_2_5_probability = logistic(expected_total_goals - 2.5)
        btts_probability = poisson_nonzero_probability(expected_home_goals) * poisson_nonzero_probability(expected_away_goals)
        under_2_5_probability = 1 - over_2_5_probability

        snapshots = [
            make_snapshot(f"derived-{self.provider_key}", "1x2", "home", probabilities["home"]),
            make_snapshot(f"derived-{self.provider_key}", "1x2", "draw", probabilities["draw"]),
            make_snapshot(f"derived-{self.provider_key}", "1x2", "away", probabilities["away"]),
            make_snapshot(
                f"derived-{self.provider_key}",
                "totals",
                "over",
                over_2_5_probability,
                line_value=2.5,
            ),
            make_snapshot(
                f"derived-{self.provider_key}",
                "totals",
                "under",
                under_2_5_probability,
                line_value=2.5,
            ),
            make_snapshot(f"derived-{self.provider_key}", "btts", "yes", btts_probability),
            make_snapshot(f"derived-{self.provider_key}", "btts", "no", 1 - btts_probability),
        ]

        warnings: list[str] = []
        if request.match.coverage.baseData != "fresh":
            warnings.append("Odds prior is running against stale base match context.")
        warnings.append("Derived odds prior is not a live bookmaker market and will be down-weighted in prediction.")

        return OddsAdapterResult(snapshots=snapshots, warnings=warnings)


ODDS_ADAPTERS = {
    provider.key: DerivedOddsAdapter(provider.key) for provider in PROVIDERS
}


def make_snapshot(
    source: str,
    market: str,
    selection: str,
    probability: float,
    *,
    line_value: float | None = None,
) -> OddsSnapshot:
    normalized_probability = clamp(probability, 0.08, 0.82)
    fair_odds = 1 / normalized_probability
    return OddsSnapshot(
        source=source,
        bookmaker=source.replace("derived-", ""),
        market=market,
        selection=selection,
        phase="derived",
        lineValue=line_value,
        oddsValue=round(max(1.01, fair_odds), 2),
        impliedProbability=round(normalized_probability, 4),
        fairProbability=round(normalized_probability, 4),
        capturedAt=datetime.now(UTC).isoformat(),
    )


def softmax_probabilities(home_power: float, draw_score: float, away_power: float) -> dict[str, float]:
    values = [home_power, draw_score, away_power]
    pivot = max(values)
    exponents = [exp(value - pivot) for value in values]
    total = sum(exponents)
    return {
        "home": round(exponents[0] / total, 4),
        "draw": round(exponents[1] / total, 4),
        "away": round(exponents[2] / total, 4),
    }

def logistic(value: float) -> float:
    return 1 / (1 + exp(-value))


def poisson_nonzero_probability(expected_goals: float) -> float:
    return 1 - exp(-max(expected_goals, 0.05))


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))

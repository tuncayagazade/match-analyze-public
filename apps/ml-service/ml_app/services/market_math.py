import os
from math import exp, log, sqrt


def clamp(value: float, minimum: float = 0.0, maximum: float = 1.0) -> float:
    return max(minimum, min(maximum, value))


def consensus_devig_from_implied(implied: list[float]) -> tuple[float, ...]:
    """Consensus fair probabilities from vig-inclusive implied prices.

    Default is Shin de-vig: the offline A/B on 104k closing 1X2 triplets
    (joint-report.json devigComparison) showed Shin beats proportional on log
    loss with better favourite-longshot slice calibration. Set
    CONSENSUS_DEVIG=proportional to fall back to the legacy behaviour.
    """

    if os.getenv("CONSENSUS_DEVIG", "shin").strip().lower() == "proportional":
        return normalize_probabilities(implied)
    return shin_devig_from_implied(implied)


def normalize_probabilities(values: list[float | None]) -> tuple[float, ...]:
    positive = [max(float(value or 0.0), 0.0001) for value in values]
    total = sum(positive)
    if total <= 0:
        return tuple(0.0 for _value in positive)
    return tuple(value / total for value in positive)


def implied_from_odds(odds: float | None) -> float:
    if odds is None or odds <= 1:
        return 0.0
    return 1 / odds


def power_devig_from_implied(implied: list[float]) -> tuple[float, ...]:
    if not implied or any(value <= 0 for value in implied):
        return normalize_probabilities(implied)
    if sum(implied) <= 1.0:
        return normalize_probabilities(implied)

    low = 1.0
    high = 2.0
    while sum(value**high for value in implied) > 1.0 and high < 64.0:
        high *= 2

    for _ in range(64):
        middle = (low + high) / 2
        total = sum(value**middle for value in implied)
        if abs(total - 1.0) < 1e-10:
            low = high = middle
            break
        if total > 1.0:
            low = middle
        else:
            high = middle

    exponent = (low + high) / 2
    return normalize_probabilities([value**exponent for value in implied])


def power_devig_from_odds(odds: list[float | None]) -> tuple[float, ...] | None:
    if not odds or any(price is None or price <= 1.0 for price in odds):
        return None
    return power_devig_from_implied([1 / float(price) for price in odds])


def shin_devig_from_implied(implied: list[float]) -> tuple[float, ...]:
    overround = sum(implied)
    if overround <= 1.0:
        return normalize_probabilities(implied)

    z_low = 0.0
    z_high = 0.999
    best = normalize_probabilities(implied)
    for _ in range(60):
        z_mid = (z_low + z_high) / 2
        probabilities = [
            max(
                0.0,
                (
                    sqrt(
                        z_mid * z_mid
                        + (4 * (1 - z_mid) * (value * value)) / overround
                    )
                    - z_mid
                )
                / (2 * (1 - z_mid)),
            )
            for value in implied
        ]
        total = sum(probabilities)
        if total <= 0:
            break

        best = normalize_probabilities(probabilities)
        if abs(total - 1.0) < 1e-7:
            break
        if total > 1.0:
            z_low = z_mid
        else:
            z_high = z_mid

    return best


def shin_devig_from_odds(odds: list[float | None]) -> tuple[float, ...] | None:
    if not odds or any(price is None or price <= 1.0 for price in odds):
        return None
    return shin_devig_from_implied([1 / float(price) for price in odds])


def over25_probability_from_total_lambda(total_lambda: float) -> float:
    bounded = clamp(total_lambda, 0.01, 8.0)
    under_or_equal_2 = exp(-bounded) * (1 + bounded + (bounded * bounded) / 2)
    return clamp(1 - under_or_equal_2, 0.001, 0.999)


def total_lambda_from_over25_probability(probability: float) -> float:
    target = clamp(probability, 0.001, 0.999)
    low = 0.01
    high = 8.0
    for _ in range(80):
        middle = (low + high) / 2
        if over25_probability_from_total_lambda(middle) < target:
            low = middle
        else:
            high = middle
    return (low + high) / 2


def logit(probability: float) -> float:
    bounded = clamp(probability, 0.001, 0.999)
    return log(bounded / (1 - bounded))


def sigmoid(value: float) -> float:
    if value >= 0:
        z = exp(-value)
        return 1 / (1 + z)
    z = exp(value)
    return z / (1 + z)

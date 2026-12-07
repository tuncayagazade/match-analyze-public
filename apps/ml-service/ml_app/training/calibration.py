from dataclasses import dataclass


@dataclass
class ReliabilityPoint:
    forecast: float
    actual: float


@dataclass
class ArtifactMetric:
    sample_size: int
    brier_score: float
    log_loss: float
    expected_calibration_error: float


def fit_reliability_curve(points: list[ReliabilityPoint], buckets: int = 6) -> list[list[float]]:
    if not points:
        return [[0.0, 0.08], [1.0, 0.92]]
    ordered = sorted(points, key=lambda item: item.forecast)
    bucket_size = max(len(ordered) // buckets, 1)
    curve: list[list[float]] = []
    for index in range(0, len(ordered), bucket_size):
        bucket = ordered[index : index + bucket_size]
        forecast = sum(item.forecast for item in bucket) / len(bucket)
        actual = sum(item.actual for item in bucket) / len(bucket)
        curve.append([round(forecast, 4), round(actual, 4)])
    curve[0][0] = 0.0
    curve[-1][0] = 1.0
    return enforce_monotonic(curve)


def enforce_monotonic(curve: list[list[float]]) -> list[list[float]]:
    if not curve:
        return curve
    fixed = [curve[0][:]]
    for forecast, actual in curve[1:]:
        actual = max(actual, fixed[-1][1])
        fixed.append([forecast, round(min(actual, 1.0), 4)])
    return fixed


def is_monotonic_curve(curve: list[list[float]]) -> bool:
    if not curve:
        return True
    previous_actual = curve[0][1]
    for _forecast, actual in curve[1:]:
        if actual < previous_actual:
            return False
        previous_actual = actual
    return True


def candidate_artifact_passes(
    current_metrics: dict[str, ArtifactMetric],
    candidate_metrics: dict[str, ArtifactMetric],
    *,
    min_samples: int = 30,
    ece_tolerance: float = 0.01,
) -> tuple[bool, list[str]]:
    failures: list[str] = []
    for market in ("winner", "over25", "btts"):
        candidate = candidate_metrics.get(market)
        current = current_metrics.get(market)
        if candidate is None:
            failures.append(f"{market}: missing candidate metric")
            continue
        if candidate.sample_size < min_samples:
            failures.append(f"{market}: sample size {candidate.sample_size} below {min_samples}")
            continue
        if current is None:
            continue
        if candidate.brier_score > current.brier_score:
            failures.append(f"{market}: Brier score worsened")
        if candidate.log_loss > current.log_loss:
            failures.append(f"{market}: log loss worsened")
        if candidate.expected_calibration_error > current.expected_calibration_error + ece_tolerance:
            failures.append(f"{market}: ECE worsened beyond tolerance")
    return len(failures) == 0, failures


def residual_group_enabled(
    *,
    sample_size: int,
    brier_delta: float,
    log_loss_delta: float,
    expected_calibration_error_delta: float,
    min_samples: int = 300,
    ece_tolerance: float = 0.01,
) -> bool:
    if sample_size < min_samples:
        return False
    if brier_delta <= 0 or log_loss_delta <= 0:
        return False
    return expected_calibration_error_delta >= -ece_tolerance


def earned_confidence_cap(
    *,
    sample_size: int,
    forecast_brier_skill: float,
    expected_calibration_error: float,
    market_support: float,
    min_samples: int = 500,
) -> float:
    sample_support = max(min(sample_size / max(min_samples, 1), 1.0), 0.0)
    skill_support = max(min(forecast_brier_skill, 1.0), 0.0)
    calibration_support = max(min(1.0 - expected_calibration_error / 0.15, 1.0), 0.0)
    market_quality = max(min(market_support, 1.0), 0.0)
    cap = 0.18 + 0.34 * sample_support + 0.24 * skill_support + 0.16 * calibration_support + 0.08 * market_quality
    return round(max(min(cap, 0.88), 0.12), 4)

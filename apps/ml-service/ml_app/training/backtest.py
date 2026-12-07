from dataclasses import dataclass
from datetime import datetime, timezone
from math import log

from ml_app.services.odds_conditioned import (
    candidate_outcome,
    choose_k,
    devig_triplet,
    gaussian_kernel,
    mix_triplets,
    neighborhood_stability,
    normalize_probability_values,
    probability_triplet_from_triplet,
    select_bandwidth,
    weighted_effective_sample_size,
)

OUTCOMES = ("home", "draw", "away")


@dataclass
class BacktestRow:
    timestamp: str
    market: str
    forecast: float
    actual: float


def rolling_origin_splits[T](rows: list[T], min_train_size: int, step: int = 1) -> list[tuple[list[T], list[T]]]:
    splits: list[tuple[list[T], list[T]]] = []
    for index in range(min_train_size, len(rows), step):
        train = rows[:index]
        test = rows[index : index + step]
        if test:
            splits.append((train, test))
    return splits


def brier_score(rows: list[BacktestRow]) -> float:
    if not rows:
        return 0.0
    return sum((row.forecast - row.actual) ** 2 for row in rows) / len(rows)


def log_loss(rows: list[BacktestRow], eps: float = 1e-9) -> float:
    if not rows:
        return 0.0
    total = 0.0
    for row in rows:
        forecast = min(max(row.forecast, eps), 1 - eps)
        total += -(row.actual * __import__("math").log(forecast) + (1 - row.actual) * __import__("math").log(1 - forecast))
    return total / len(rows)


@dataclass
class OddsBacktestMatch:
    timestamp: str
    home_odds: float
    draw_odds: float
    away_odds: float
    result: str


@dataclass
class MultiClassBacktestRow:
    timestamp: str
    model: str
    probabilities: dict[str, float]
    actual: str


@dataclass
class CalibrationBin:
    lower: float
    upper: float
    count: int
    average_confidence: float
    accuracy: float


@dataclass
class BacktestMetrics:
    sample_size: int
    log_loss: float
    brier_score: float
    calibration_error: float
    bins: list[CalibrationBin]
    brier_skill_vs_climatology: float = 0.0
    brier_skill_vs_market: float | None = None


def strict_no_leakage_backtest(
    matches: list[OddsBacktestMatch],
    *,
    min_train_size: int = 500,
    step: int = 1,
    devig_method: str = "power",
    calibration_bins: int = 10,
) -> dict[str, BacktestMetrics]:
    ordered = sorted(matches, key=lambda match: parse_timestamp(match.timestamp))
    model_rows: dict[str, list[MultiClassBacktestRow]] = {
        "market": [],
        "empirical": [],
        "kernel": [],
        "blend": [],
    }

    for train, test in rolling_origin_splits(ordered, min_train_size=min_train_size, step=step):
        for target in test:
            estimates = estimate_probabilities_from_history(train, target, devig_method=devig_method)
            for model_name, probabilities in estimates.items():
                model_rows[model_name].append(
                    MultiClassBacktestRow(
                        timestamp=target.timestamp,
                        model=model_name,
                        probabilities=probabilities,
                        actual=target.result,
                    )
                )

    return {
        model_name: summarize_multiclass_rows(rows, calibration_bins=calibration_bins)
        for model_name, rows in model_rows.items()
    }


def estimate_probabilities_from_history(
    train_matches: list[OddsBacktestMatch],
    target: OddsBacktestMatch,
    *,
    devig_method: str,
) -> dict[str, dict[str, float]]:
    market_triplet = devig_triplet(
        (target.home_odds, target.draw_odds, target.away_odds),
        devig_method,
    )
    if market_triplet is None:
        uniform = {"home": 1 / 3, "draw": 1 / 3, "away": 1 / 3}
        return {
            "market": uniform,
            "empirical": uniform,
            "kernel": uniform,
            "blend": uniform,
        }

    market = probability_triplet_from_triplet(*market_triplet)
    peers: list[tuple[float, str]] = []
    for train_match in train_matches:
        peer_triplet = devig_triplet(
            (train_match.home_odds, train_match.draw_odds, train_match.away_odds),
            devig_method,
        )
        outcome = candidate_outcome_stub(train_match)
        if peer_triplet is None or outcome is None:
            continue
        distance = (
            (peer_triplet[0] - market.home) ** 2
            + (peer_triplet[1] - market.draw) ** 2
            + (peer_triplet[2] - market.away) ** 2
        ) ** 0.5
        peers.append((distance, outcome))

    peers.sort(key=lambda item: item[0])
    if not peers:
        uniform = {"home": market.home, "draw": market.draw, "away": market.away}
        return {
            "market": uniform,
            "empirical": uniform,
            "kernel": uniform,
            "blend": uniform,
        }

    k = choose_k(len(peers))
    top_k = peers[:k]
    empirical = empirical_distribution(top_k, default=(market.home, market.draw, market.away))
    bandwidth = select_bandwidth([distance for distance, _outcome in peers], target_ess=min(24.0, float(len(peers))))
    weights = [gaussian_kernel(distance, bandwidth) for distance, _outcome in peers]
    kernel = weighted_distribution(peers, weights, default=(market.home, market.draw, market.away))
    ess = weighted_effective_sample_size(weights)
    mean_distance = sum(distance * weight for (distance, _outcome), weight in zip(peers, weights)) / max(sum(weights), 1e-9)
    stability = neighborhood_stability(
        probability_triplet_from_triplet(kernel["home"], kernel["draw"], kernel["away"]),
        probability_triplet_from_triplet(empirical["home"], empirical["draw"], empirical["away"]),
        bandwidth,
        mean_distance,
        ess,
    )
    blend = mix_triplets(
        market,
        probability_triplet_from_triplet(kernel["home"], kernel["draw"], kernel["away"]),
        stability,
    )
    return {
        "market": {"home": market.home, "draw": market.draw, "away": market.away},
        "empirical": empirical,
        "kernel": kernel,
        "blend": {"home": blend.home, "draw": blend.draw, "away": blend.away},
    }


def summarize_multiclass_rows(
    rows: list[MultiClassBacktestRow],
    *,
    calibration_bins: int,
) -> BacktestMetrics:
    sample_size = len(rows)
    if sample_size == 0:
        return BacktestMetrics(sample_size=0, log_loss=0.0, brier_score=0.0, calibration_error=0.0, bins=[])

    total_log_loss = 0.0
    total_brier = 0.0
    for row in rows:
        probabilities = normalize_probability_mapping(row.probabilities)
        actual_vector = {outcome: 1.0 if outcome == row.actual else 0.0 for outcome in OUTCOMES}
        total_log_loss += -log(max(probabilities.get(row.actual, 1e-9), 1e-9))
        total_brier += sum(
            (probabilities[outcome] - actual_vector[outcome]) ** 2 for outcome in OUTCOMES
        )

    bins = calibration_summary(rows, bucket_count=calibration_bins)
    calibration_error = expected_calibration_error(bins, sample_size)
    climatology = outcome_climatology(rows)
    climatology_brier = sum(
        sum(
            (climatology[outcome] - (1.0 if outcome == row.actual else 0.0)) ** 2
            for outcome in OUTCOMES
        )
        for row in rows
    ) / sample_size
    brier_skill_vs_climatology = skill_score(total_brier / sample_size, climatology_brier)

    return BacktestMetrics(
        sample_size=sample_size,
        log_loss=total_log_loss / sample_size,
        brier_score=total_brier / sample_size,
        calibration_error=calibration_error,
        bins=bins,
        brier_skill_vs_climatology=brier_skill_vs_climatology,
    )


@dataclass
class BinaryMarketBacktestMatch:
    timestamp: str
    market: str
    model_probability: float
    actual: float
    market_probability: float | None = None


def summarize_binary_market_rows(
    rows: list[BinaryMarketBacktestMatch],
    *,
    calibration_bins: int = 10,
) -> BacktestMetrics:
    sample_size = len(rows)
    if sample_size == 0:
        return BacktestMetrics(sample_size=0, log_loss=0.0, brier_score=0.0, calibration_error=0.0, bins=[])

    binary_rows = [
        BacktestRow(
            timestamp=row.timestamp,
            market=row.market,
            forecast=min(max(row.model_probability, 1e-9), 1 - 1e-9),
            actual=min(max(row.actual, 0.0), 1.0),
        )
        for row in rows
    ]
    model_brier = brier_score(binary_rows)
    climatology_brier = brier_score(prequential_climatology_rows(binary_rows))
    market_rows = [
        BacktestRow(
            timestamp=row.timestamp,
            market=row.market,
            forecast=min(max(float(row.market_probability), 1e-9), 1 - 1e-9),
            actual=min(max(row.actual, 0.0), 1.0),
        )
        for row in rows
        if row.market_probability is not None
    ]
    market_brier = brier_score(market_rows) if market_rows else 0.0
    bins = binary_calibration_summary(binary_rows, bucket_count=calibration_bins)
    return BacktestMetrics(
        sample_size=sample_size,
        log_loss=log_loss(binary_rows),
        brier_score=model_brier,
        calibration_error=expected_calibration_error(bins, sample_size),
        bins=bins,
        brier_skill_vs_climatology=skill_score(model_brier, climatology_brier),
        brier_skill_vs_market=skill_score(model_brier, market_brier) if market_rows else None,
    )


def strict_no_leakage_multi_market_backtest(
    winner_matches: list[OddsBacktestMatch],
    binary_matches: list[BinaryMarketBacktestMatch],
    *,
    min_train_size: int = 500,
    step: int = 1,
    devig_method: str = "power",
    calibration_bins: int = 10,
) -> dict[str, BacktestMetrics | dict[str, BacktestMetrics]]:
    return {
        "winner": strict_no_leakage_backtest(
            winner_matches,
            min_train_size=min_train_size,
            step=step,
            devig_method=devig_method,
            calibration_bins=calibration_bins,
        ),
        "binary": {
            market: summarize_binary_market_rows(
                sorted(
                    [row for row in binary_matches if row.market == market],
                    key=lambda row: parse_timestamp(row.timestamp),
                ),
                calibration_bins=calibration_bins,
            )
            for market in sorted({row.market for row in binary_matches})
        },
    }


def calibration_summary(
    rows: list[MultiClassBacktestRow],
    *,
    bucket_count: int,
) -> list[CalibrationBin]:
    buckets: list[list[tuple[float, float]]] = [[] for _ in range(bucket_count)]
    for row in rows:
        probabilities = normalize_probability_mapping(row.probabilities)
        predicted_outcome, confidence = max(probabilities.items(), key=lambda item: item[1])
        bucket_index = min(int(confidence * bucket_count), bucket_count - 1)
        buckets[bucket_index].append((confidence, 1.0 if predicted_outcome == row.actual else 0.0))

    summary: list[CalibrationBin] = []
    for index, bucket in enumerate(buckets):
        if not bucket:
            continue
        lower = index / bucket_count
        upper = (index + 1) / bucket_count
        average_confidence = sum(confidence for confidence, _actual in bucket) / len(bucket)
        accuracy = sum(actual for _confidence, actual in bucket) / len(bucket)
        summary.append(
            CalibrationBin(
                lower=lower,
                upper=upper,
                count=len(bucket),
                average_confidence=average_confidence,
                accuracy=accuracy,
            )
        )
    return summary


def expected_calibration_error(
    bins: list[CalibrationBin],
    sample_size: int,
) -> float:
    if sample_size <= 0:
        return 0.0
    return sum(abs(bucket.average_confidence - bucket.accuracy) * bucket.count for bucket in bins) / sample_size


def binary_calibration_summary(
    rows: list[BacktestRow],
    *,
    bucket_count: int,
) -> list[CalibrationBin]:
    buckets: list[list[tuple[float, float]]] = [[] for _ in range(bucket_count)]
    for row in rows:
        confidence = max(row.forecast, 1 - row.forecast)
        predicted_actual = 1.0 if row.forecast >= 0.5 else 0.0
        bucket_index = min(int(confidence * bucket_count), bucket_count - 1)
        buckets[bucket_index].append((confidence, 1.0 if predicted_actual == row.actual else 0.0))

    summary: list[CalibrationBin] = []
    for index, bucket in enumerate(buckets):
        if not bucket:
            continue
        summary.append(
            CalibrationBin(
                lower=index / bucket_count,
                upper=(index + 1) / bucket_count,
                count=len(bucket),
                average_confidence=sum(confidence for confidence, _actual in bucket) / len(bucket),
                accuracy=sum(actual for _confidence, actual in bucket) / len(bucket),
            )
        )
    return summary


def outcome_climatology(rows: list[MultiClassBacktestRow]) -> dict[str, float]:
    counts = {outcome: 1.0 for outcome in OUTCOMES}
    for row in rows:
        if row.actual in counts:
            counts[row.actual] += 1.0
    total = sum(counts.values()) or 1.0
    return {outcome: count / total for outcome, count in counts.items()}


def skill_score(model_score: float, baseline_score: float) -> float:
    if baseline_score <= 1e-12:
        return 0.0
    return max(-1.0, min(1.0, 1 - model_score / baseline_score))


def empirical_distribution(
    peers: list[tuple[float, str]],
    *,
    default: tuple[float, float, float],
) -> dict[str, float]:
    counts = {outcome: 0.0 for outcome in OUTCOMES}
    for _distance, outcome in peers:
        counts[outcome] += 1.0
    total = sum(counts.values())
    if total <= 0:
        normalized = normalize_probability_values(list(default))
        return {"home": normalized[0], "draw": normalized[1], "away": normalized[2]}
    return {outcome: counts[outcome] / total for outcome in OUTCOMES}


def weighted_distribution(
    peers: list[tuple[float, str]],
    weights: list[float],
    *,
    default: tuple[float, float, float],
) -> dict[str, float]:
    counts = {outcome: 0.0 for outcome in OUTCOMES}
    total = 0.0
    for (_distance, outcome), weight in zip(peers, weights):
        counts[outcome] += weight
        total += weight
    if total <= 0:
        normalized = normalize_probability_values(list(default))
        return {"home": normalized[0], "draw": normalized[1], "away": normalized[2]}
    return {outcome: counts[outcome] / total for outcome in OUTCOMES}


def normalize_probability_mapping(values: dict[str, float]) -> dict[str, float]:
    normalized = normalize_probability_values([values.get("home", 0.0), values.get("draw", 0.0), values.get("away", 0.0)])
    return {"home": normalized[0], "draw": normalized[1], "away": normalized[2]}


def candidate_outcome_stub(match: OddsBacktestMatch) -> str | None:
    candidate = type(
        "CandidateStub",
        (),
        {"result": match.result, "homeGoals": None, "awayGoals": None},
    )()
    return candidate_outcome(candidate)


def parse_timestamp(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def sortable_timestamp(value: str) -> float:
    try:
        parsed = parse_timestamp(value)
    except ValueError:
        return float("-inf")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def prequential_climatology_rows(rows: list[BacktestRow]) -> list[BacktestRow]:
    """Expanding, prior-seeded event rate so the climatology baseline never sees the
    row it forecasts. A full-sample event rate is in-sample and overstates the
    baseline, which understates the model's skill deficit."""
    ordered = sorted(rows, key=lambda row: sortable_timestamp(row.timestamp))
    prior_weight = 2.0
    prior_rate = 0.5
    hits = 0.0
    result: list[BacktestRow] = []
    for index, row in enumerate(ordered):
        rate = (prior_rate * prior_weight + hits) / (prior_weight + index)
        result.append(
            BacktestRow(
                timestamp=row.timestamp,
                market=row.market,
                forecast=rate,
                actual=row.actual,
            )
        )
        hits += row.actual
    return result


@dataclass
class FeatureResidualSnapshot:
    timestamp: str
    h2h_goal_adjustment: float = 0.0
    h2h_corner_adjustment: float = 0.0
    h2h_card_adjustment: float = 0.0
    h2h_winner_edge: float = 0.0
    h2h_confidence: float = 0.0
    open_play_goal_adjustment: float = 0.0
    set_piece_proxy_goal: float = 0.0
    set_piece_proxy_corner: float = 0.0
    split_confidence: float = 0.0
    referee_penalty_adjustment: float = 0.0
    referee_card_adjustment: float = 0.0
    venue_home_edge: float = 0.0
    xg_reversion_edge: float = 0.0
    travel_stress_edge: float = 0.0
    tactical_edge: float = 0.0
    regime_instability: float = 0.0
    market_gate: float = 1.0
    actual_home_goals: int = 0
    actual_away_goals: int = 0
    actual_total_corners: float = 0.0
    actual_total_cards: float = 0.0


@dataclass
class Phase3ResidualReport:
    sample_size: int
    h2h_available_pct: float
    h2h_active_pct: float
    h2h_mean_goal_adjustment: float
    h2h_mean_corner_adjustment: float
    h2h_mean_card_adjustment: float
    open_play_available_pct: float
    open_play_active_pct: float
    open_play_mean_goal_adjustment: float
    set_piece_mean_goal_adjustment: float
    set_piece_mean_corner_adjustment: float
    referee_available_pct: float
    referee_mean_penalty_adjustment: float
    referee_mean_card_adjustment: float
    venue_available_pct: float
    venue_mean_edge: float
    xg_reversion_available_pct: float
    xg_reversion_mean_edge: float
    travel_available_pct: float
    travel_mean_stress: float
    tactical_available_pct: float
    tactical_mean_edge: float
    regime_available_pct: float
    regime_mean_instability: float
    mean_market_gate: float


def evaluate_phase3_residuals(
    snapshots: list[FeatureResidualSnapshot],
) -> Phase3ResidualReport:
    sample_size = len(snapshots)
    if sample_size == 0:
        return Phase3ResidualReport(
            sample_size=0, h2h_available_pct=0.0, h2h_active_pct=0.0,
            h2h_mean_goal_adjustment=0.0, h2h_mean_corner_adjustment=0.0, h2h_mean_card_adjustment=0.0,
            open_play_available_pct=0.0, open_play_active_pct=0.0,
            open_play_mean_goal_adjustment=0.0, set_piece_mean_goal_adjustment=0.0,
            set_piece_mean_corner_adjustment=0.0,
            referee_available_pct=0.0, referee_mean_penalty_adjustment=0.0, referee_mean_card_adjustment=0.0,
            venue_available_pct=0.0, venue_mean_edge=0.0,
            xg_reversion_available_pct=0.0, xg_reversion_mean_edge=0.0,
            travel_available_pct=0.0, travel_mean_stress=0.0,
            tactical_available_pct=0.0, tactical_mean_edge=0.0,
            regime_available_pct=0.0, regime_mean_instability=0.0,
            mean_market_gate=0.0,
        )

    def safe_mean(values: list[float]) -> float:
        if not values:
            return 0.0
        return sum(values) / len(values)

    def non_zero_pct(values: list[float], threshold: float = 0.0001) -> float:
        if not values:
            return 0.0
        return sum(1 for v in values if abs(v) > threshold) / len(values)

    h2h_goals = [s.h2h_goal_adjustment for s in snapshots]
    h2h_corners = [s.h2h_corner_adjustment for s in snapshots]
    h2h_cards = [s.h2h_card_adjustment for s in snapshots]
    h2h_confidences = [s.h2h_confidence for s in snapshots]

    return Phase3ResidualReport(
        sample_size=sample_size,
        h2h_available_pct=non_zero_pct(h2h_confidences, 0.01),
        h2h_active_pct=non_zero_pct(h2h_goals),
        h2h_mean_goal_adjustment=safe_mean(h2h_goals),
        h2h_mean_corner_adjustment=safe_mean(h2h_corners),
        h2h_mean_card_adjustment=safe_mean(h2h_cards),
        open_play_available_pct=non_zero_pct([s.split_confidence for s in snapshots], 0.01),
        open_play_active_pct=non_zero_pct([s.open_play_goal_adjustment for s in snapshots]),
        open_play_mean_goal_adjustment=safe_mean([s.open_play_goal_adjustment for s in snapshots]),
        set_piece_mean_goal_adjustment=safe_mean([s.set_piece_proxy_goal for s in snapshots]),
        set_piece_mean_corner_adjustment=safe_mean([s.set_piece_proxy_corner for s in snapshots]),
        referee_available_pct=non_zero_pct([abs(s.referee_penalty_adjustment) + abs(s.referee_card_adjustment) for s in snapshots], 0.0005),
        referee_mean_penalty_adjustment=safe_mean([s.referee_penalty_adjustment for s in snapshots]),
        referee_mean_card_adjustment=safe_mean([s.referee_card_adjustment for s in snapshots]),
        venue_available_pct=non_zero_pct([abs(s.venue_home_edge) for s in snapshots]),
        venue_mean_edge=safe_mean([s.venue_home_edge for s in snapshots]),
        xg_reversion_available_pct=non_zero_pct([abs(s.xg_reversion_edge) for s in snapshots]),
        xg_reversion_mean_edge=safe_mean([s.xg_reversion_edge for s in snapshots]),
        travel_available_pct=non_zero_pct([abs(s.travel_stress_edge) for s in snapshots]),
        travel_mean_stress=safe_mean([s.travel_stress_edge for s in snapshots]),
        tactical_available_pct=non_zero_pct([abs(s.tactical_edge) for s in snapshots]),
        tactical_mean_edge=safe_mean([s.tactical_edge for s in snapshots]),
        regime_available_pct=non_zero_pct([s.regime_instability for s in snapshots]),
        regime_mean_instability=safe_mean([s.regime_instability for s in snapshots]),
        mean_market_gate=safe_mean([s.market_gate for s in snapshots]),
    )

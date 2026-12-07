from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from math import exp, log, sqrt

from ml_app.models import (
    HistoricalCandidate,
    HistoricalOddsBlend,
    HistoricalOddsEvidence,
    HistoricalOddsGoalSummary,
    HistoricalOddsMarketComparison,
    HistoricalOddsUncertainty,
    InternalPredictRequest,
    KnnProbabilitySupport,
    MarketProbabilityMethod,
    ProbabilityTriplet,
    SimilarMatch,
)
from ml_app.services.artifacts import historical_similarity_gate_config, historical_similarity_gate_passed
from ml_app.services.feature_engineering import clamp, source_phase_weight

DEVIG_METHODS = ("multiplicative", "power", "shin")
PRIMARY_DEVIG_METHOD = "shin"
OUTCOMES = ("home", "draw", "away")
TARGET_KERNEL_ESS = 24.0
MIN_K = 18
MAX_K = 80
DISPLAY_MATCH_LIMIT = 15
SIMILARITY_RADIUS = 0.05
MAX_BIAS_COEFFICIENT = 1.35
MIN_BIAS_COEFFICIENT = 0.7


@dataclass
class OddsEvidenceEstimate:
    evidence: HistoricalOddsEvidence
    ranked_matches: list[SimilarMatch]
    binary_probabilities: dict[str, float]
    binary_diagnostics: dict[str, dict[str, float | str]]


@dataclass
class CandidatePeer:
    candidate: HistoricalCandidate
    probability_triplet: ProbabilityTriplet
    distance: float
    odds_distance: float
    context_distance: float = 0.0
    feature_coverage: float = 0.0
    weight: float = 0.0


def build_historical_odds_evidence(
    request: InternalPredictRequest,
    contextual_probabilities: dict[str, float],
) -> OddsEvidenceEstimate:
    market_methods = aggregate_market_probability_methods(request)
    market_baseline = (
        probability_triplet_from_method(market_methods.get(PRIMARY_DEVIG_METHOD))
        or probability_triplet_from_mapping(contextual_probabilities)
    )

    odds_peers = collect_candidate_peers(request, market_baseline, "odds_only_current")
    hybrid_peers = collect_candidate_peers(request, market_baseline, "hybrid_similarity_v1")
    winner_gate = historical_similarity_gate_config("winner")
    selected_model = "hybrid_similarity_v1" if historical_similarity_gate_passed("winner") else "odds_only_current"
    peers = hybrid_peers if selected_model == "hybrid_similarity_v1" else odds_peers
    cluster_peers = select_cluster_peers(peers, SIMILARITY_RADIUS)
    active_peers = cluster_peers or peers
    neighbor_count = len(active_peers)
    k = choose_k(neighbor_count)

    if not peers:
        empty_triplet = probability_triplet_from_triplet(
            market_baseline.home, market_baseline.draw, market_baseline.away
        )
        uncertainty = HistoricalOddsUncertainty(
            effectiveSampleSize=0.0,
            kernelSupport=0.0,
            entropy=round(entropy(empty_triplet), 4),
            normalizedEntropy=round(normalized_entropy(empty_triplet), 4),
            dispersion=0.0,
            meanDistance=0.0,
            bandwidth=0.0,
            stability=0.0,
            marketFallbackWeight=1.0,
            neighborCount=0,
            similarityModel=selected_model,
            featureCoverage=0.0,
            featureDistance=None,
            oddsDistance=None,
            contextDistance=None,
            gateStatus=str(winner_gate.get("status", "failed")),
        )
        evidence = HistoricalOddsEvidence(
            devigMethod=PRIMARY_DEVIG_METHOD,
            marketBaseline=market_baseline,
            marketProbabilityMethods=list(market_methods.values()),
            empiricalProbabilities=empty_triplet,
            knnSupport=KnnProbabilitySupport(k=k, probabilities=empty_triplet),
            kernelWeightedProbabilities=empty_triplet,
            shrunkProbabilities=empty_triplet,
            comparisonVsMarket=comparison_vs_market(empty_triplet, market_baseline),
            uncertainty=uncertainty,
            goalSummary=HistoricalOddsGoalSummary(sampleSize=0),
            blend=blend_probabilities(contextual_probabilities, empty_triplet, 0.0),
            similarityModel=selected_model,
            featureCoverage=0.0,
            featureDistance=None,
            oddsDistance=None,
            contextDistance=None,
            gateStatus=str(winner_gate.get("status", "failed")),
        )
        return OddsEvidenceEstimate(evidence=evidence, ranked_matches=[], binary_probabilities={}, binary_diagnostics={})

    active_peers.sort(key=lambda peer: peer.distance)
    top_k = active_peers[:k]
    bandwidth = select_bandwidth(
        [peer.distance for peer in active_peers],
        target_ess=min(TARGET_KERNEL_ESS, float(neighbor_count)),
    )

    weights: list[float] = []
    for peer in active_peers:
        peer.weight = gaussian_kernel(peer.distance, bandwidth)
        weights.append(peer.weight)

    kernel_probabilities = probability_triplet_from_mapping(
        weighted_outcome_distribution(active_peers, use_weights=True, fallback=market_baseline)
    )
    empirical_probabilities = probability_triplet_from_mapping(
        weighted_outcome_distribution(top_k, use_weights=False, fallback=market_baseline)
    )
    kernel_support = sum(weights)
    ess = weighted_effective_sample_size(weights)
    mean_distance = weighted_mean([peer.distance for peer in active_peers], weights)
    mean_odds_distance = weighted_mean([peer.odds_distance for peer in active_peers], weights)
    mean_context_distance = weighted_mean([peer.context_distance for peer in active_peers], weights)
    mean_feature_coverage = weighted_mean([peer.feature_coverage for peer in active_peers], weights)
    dispersion = weighted_std([peer.distance for peer in active_peers], weights, mean_distance)
    stability = neighborhood_stability(
        kernel_probabilities,
        empirical_probabilities,
        bandwidth,
        mean_distance,
        ess,
    )
    fallback_weight = round(1 - stability, 4)
    shrunk_probabilities = mix_triplets(market_baseline, kernel_probabilities, stability)
    goals = build_goal_summary(top_k, active_peers, weights)
    blend = blend_probabilities(contextual_probabilities, shrunk_probabilities, stability)
    ranked_matches = build_ranked_matches(top_k, bandwidth)
    binary_probabilities, binary_diagnostics = build_binary_similarity_probabilities(
        request,
        odds_peers,
        hybrid_peers,
        market_baseline,
    )

    evidence = HistoricalOddsEvidence(
        devigMethod=PRIMARY_DEVIG_METHOD,
        marketBaseline=market_baseline,
        marketProbabilityMethods=list(market_methods.values()),
        empiricalProbabilities=empirical_probabilities,
        knnSupport=KnnProbabilitySupport(k=k, probabilities=empirical_probabilities),
        kernelWeightedProbabilities=kernel_probabilities,
        shrunkProbabilities=shrunk_probabilities,
        comparisonVsMarket=comparison_vs_market(shrunk_probabilities, market_baseline),
        uncertainty=HistoricalOddsUncertainty(
            effectiveSampleSize=round(ess, 4),
            kernelSupport=round(kernel_support, 4),
            entropy=round(entropy(kernel_probabilities), 4),
            normalizedEntropy=round(normalized_entropy(kernel_probabilities), 4),
            dispersion=round(dispersion, 4),
            meanDistance=round(mean_distance, 4),
            bandwidth=round(bandwidth, 4),
            stability=round(stability, 4),
            marketFallbackWeight=fallback_weight,
            neighborCount=neighbor_count,
            similarityModel=selected_model,
            featureCoverage=round(mean_feature_coverage, 4),
            featureDistance=round(mean_distance, 4),
            oddsDistance=round(mean_odds_distance, 4),
            contextDistance=round(mean_context_distance, 4),
            gateStatus=str(winner_gate.get("status", "failed")),
        ),
        goalSummary=goals,
        blend=blend,
        similarityModel=selected_model,
        featureCoverage=round(mean_feature_coverage, 4),
        featureDistance=round(mean_distance, 4),
        oddsDistance=round(mean_odds_distance, 4),
        contextDistance=round(mean_context_distance, 4),
        gateStatus=str(winner_gate.get("status", "failed")),
    )
    return OddsEvidenceEstimate(evidence=evidence, ranked_matches=ranked_matches, binary_probabilities=binary_probabilities, binary_diagnostics=binary_diagnostics)


def aggregate_market_probability_methods(
    request: InternalPredictRequest,
) -> dict[str, MarketProbabilityMethod]:
    grouped: dict[tuple[str, str | None, str | None], dict[str, float]] = {}
    for snapshot in request.odds.snapshots:
        if snapshot.market != "1x2":
            continue
        key = (snapshot.source, snapshot.phase, snapshot.bookmaker)
        entry = grouped.setdefault(key, {})
        entry[str(snapshot.selection)] = float(snapshot.oddsValue)

    weighted_probabilities: dict[str, list[tuple[tuple[float, float, float], float]]] = {
        method: [] for method in DEVIG_METHODS
    }
    weighted_overrounds: list[tuple[float, float]] = []

    complete_groups = [
        (source, phase, bookmaker, prices)
        for (source, phase, bookmaker), prices in grouped.items()
        if {"home", "draw", "away"}.issubset(prices)
    ]
    preferred_groups = filter_preferred_market_groups(complete_groups)

    for source, phase, _bookmaker, prices in preferred_groups:
        odds = (prices["home"], prices["draw"], prices["away"])
        weight = source_phase_weight(source, phase)
        overround = sum(1 / price for price in odds if price > 1.0)
        weighted_overrounds.append((overround, weight))
        for method in DEVIG_METHODS:
            fair = devig_triplet(odds, method)
            if fair is not None:
                weighted_probabilities[method].append((fair, weight))

    average_overround = weighted_average_scalar(weighted_overrounds)
    methods: dict[str, MarketProbabilityMethod] = {}
    for method in DEVIG_METHODS:
        triplet = weighted_average_triplets(weighted_probabilities[method])
        if triplet is None:
            continue
        methods[method] = MarketProbabilityMethod(
            method=method,
            home=triplet[0],
            draw=triplet[1],
            away=triplet[2],
            overround=round(average_overround, 4),
        )
    return methods


def is_future_candidate(candidate: HistoricalCandidate, kickoff_dt: datetime | None) -> bool:
    if kickoff_dt is None:
        return False
    candidate_dt = parse_iso_datetime(candidate.date)
    if candidate_dt is None:
        return False
    return as_utc(candidate_dt) >= as_utc(kickoff_dt)


def as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def collect_candidate_peers(
    request: InternalPredictRequest,
    market_baseline: ProbabilityTriplet,
    model: str,
) -> list[CandidatePeer]:
    peers: list[CandidatePeer] = []
    kickoff_dt = parse_iso_datetime(request.match.kickoffAt)
    # Candidates dated at/after kickoff must never vote, no matter who assembled the
    # request; a same-odds future match (or the target itself) would dominate the kernel.
    eligible_candidates = [
        candidate
        for candidate in request.historicalCandidates
        if not is_future_candidate(candidate, kickoff_dt)
    ]
    target_vector = (market_baseline.home, market_baseline.draw, market_baseline.away)
    target_features = build_similarity_feature_map(request, None, market_baseline)
    candidate_feature_maps: list[dict[str, float | None]] = []
    candidate_triplets: dict[str, ProbabilityTriplet] = {}
    for candidate in eligible_candidates:
        triplet = candidate_probability_triplet(candidate, PRIMARY_DEVIG_METHOD)
        if triplet is None:
            continue
        candidate_triplets[candidate.id] = triplet
        candidate_feature_maps.append(build_similarity_feature_map(request, candidate, triplet))

    for candidate in eligible_candidates:
        triplet = candidate_triplets.get(candidate.id)
        if triplet is None:
            continue
        distance = euclidean_distance(
            target_vector,
            (triplet.home, triplet.draw, triplet.away),
        )
        if model == "hybrid_similarity_v1":
            context_distance, feature_coverage = context_feature_distance(
                target_features,
                build_similarity_feature_map(request, candidate, triplet),
                candidate_feature_maps,
            )
            missing_penalty = min(0.035, (1 - feature_coverage) * 0.018)
            hybrid_distance = 0.82 * distance + 0.18 * context_distance + missing_penalty
            peers.append(
                CandidatePeer(
                    candidate=candidate,
                    probability_triplet=triplet,
                    distance=hybrid_distance,
                    odds_distance=distance,
                    context_distance=context_distance,
                    feature_coverage=feature_coverage,
                )
            )
        else:
            peers.append(
                CandidatePeer(
                    candidate=candidate,
                    probability_triplet=triplet,
                    distance=distance,
                    odds_distance=distance,
                    context_distance=0.0,
                    feature_coverage=0.0,
                )
            )
    return peers


SIMILARITY_FEATURE_WEIGHTS: dict[str, float] = {
    "market_entropy": 0.08,
    "favorite_strength": 0.10,
    "over25": 0.12,
    "btts": 0.10,
    "league_match": 0.08,
    "season_recency": 0.06,
    "xg_form_delta": 0.12,
    "strength_delta": 0.10,
    "expected_total_goals": 0.12,
    "corners_profile": 0.06,
    "cards_profile": 0.06,
}


def build_similarity_feature_map(
    request: InternalPredictRequest,
    candidate: HistoricalCandidate | None,
    triplet: ProbabilityTriplet,
) -> dict[str, float | None]:
    if candidate is None:
        home_form = next((item for item in request.match.form if item.homeAwayFlag == "home"), None)
        away_form = next((item for item in request.match.form if item.homeAwayFlag == "away"), None)
        over25, btts = current_binary_market_probabilities(request)
        return {
            "market_entropy": normalized_entropy(triplet),
            "favorite_strength": max(triplet.home, triplet.draw, triplet.away),
            "over25": over25,
            "btts": btts,
            "league_match": 1.0,
            "season_recency": 1.0,
            "xg_form_delta": nullable_difference(
                xg_diff_from_form(home_form),
                xg_diff_from_form(away_form),
            ),
            "strength_delta": nullable_difference(
                home_form.strengthRating if home_form else None,
                away_form.strengthRating if away_form else None,
            ),
            "expected_total_goals": target_expected_total_goals(request, over25),
            "corners_profile": team_history_average_total(request, "corners"),
            "cards_profile": team_history_average_total(request, "cards"),
        }

    return {
        "market_entropy": normalized_entropy(triplet),
        "favorite_strength": max(triplet.home, triplet.draw, triplet.away),
        "over25": candidate.fairOver25Probability,
        "btts": candidate_btts_probability(candidate),
        "league_match": 1.0 if candidate.league == request.match.league else 0.0,
        "season_recency": candidate_recency(candidate.date, request.match.kickoffAt),
        "xg_form_delta": nullable_difference(candidate.homeFormXgDiff, candidate.awayFormXgDiff),
        "strength_delta": nullable_difference(candidate.homeStrengthRating, candidate.awayStrengthRating),
        "expected_total_goals": candidate_expected_total_goals(candidate),
        "corners_profile": candidate.totalCorners,
        "cards_profile": candidate.totalCards,
    }


def context_feature_distance(
    target: dict[str, float | None],
    candidate: dict[str, float | None],
    population: list[dict[str, float | None]],
) -> tuple[float, float]:
    weighted_squared = 0.0
    observed_weight = 0.0
    total_weight = sum(SIMILARITY_FEATURE_WEIGHTS.values()) or 1.0
    for feature, weight in SIMILARITY_FEATURE_WEIGHTS.items():
        target_value = target.get(feature)
        candidate_value = candidate.get(feature)
        if target_value is None or candidate_value is None:
            continue
        scale = feature_scale(feature, population)
        diff = (target_value - candidate_value) / scale
        weighted_squared += weight * diff * diff
        observed_weight += weight
    if observed_weight <= 0:
        return 0.0, 0.0
    return sqrt(weighted_squared / observed_weight), clamp(observed_weight / total_weight, 0.0, 1.0)


def feature_scale(feature: str, population: list[dict[str, float | None]]) -> float:
    values = [float(row[feature]) for row in population if row.get(feature) is not None]
    if len(values) < 2:
        return 1.0
    mean_value = sum(values) / len(values)
    variance = sum((value - mean_value) ** 2 for value in values) / max(len(values) - 1, 1)
    return max(sqrt(max(variance, 0.0)), 0.05)


def build_binary_similarity_probabilities(
    request: InternalPredictRequest,
    odds_peers: list[CandidatePeer],
    hybrid_peers: list[CandidatePeer],
    market_baseline: ProbabilityTriplet,
) -> tuple[dict[str, float], dict[str, dict[str, float | str]]]:
    probabilities: dict[str, float] = {}
    diagnostics: dict[str, dict[str, float | str]] = {}
    over25, btts = current_binary_market_probabilities(request)
    for market, market_probability in (("over25", over25), ("btts", btts)):
        gate = historical_similarity_gate_config(market)
        selected_model = "hybrid_similarity_v1" if historical_similarity_gate_passed(market) else "odds_only_current"
        peers = hybrid_peers if selected_model == "hybrid_similarity_v1" else odds_peers
        probability, diagnostic = binary_similarity_probability(
            peers,
            market,
            market_probability,
            market_baseline,
            selected_model,
            str(gate.get("status", "failed")),
        )
        probabilities[market] = probability
        diagnostics[market] = diagnostic
    return probabilities, diagnostics


def binary_similarity_probability(
    peers: list[CandidatePeer],
    market: str,
    market_probability: float | None,
    market_baseline: ProbabilityTriplet,
    model: str,
    gate_status: str,
) -> tuple[float, dict[str, float | str]]:
    actual_peers = [
        peer for peer in peers
        if binary_candidate_actual(peer.candidate, market) is not None
    ]
    if not actual_peers:
        fallback = market_probability if market_probability is not None else 0.5
        return fallback, {"similarityModel": model, "gateStatus": gate_status, "stability": 0.0}
    actual_peers.sort(key=lambda peer: peer.distance)
    top_k = actual_peers[:choose_k(len(actual_peers))]
    event_rate = binary_event_rate(top_k, market, market_probability if market_probability is not None else 0.5)
    bandwidth = select_bandwidth([peer.distance for peer in actual_peers], target_ess=min(TARGET_KERNEL_ESS, float(len(actual_peers))))
    weights = [gaussian_kernel(peer.distance, bandwidth) for peer in actual_peers]
    kernel = weighted_binary_rate(actual_peers, weights, market, event_rate)
    stability = binary_stability(actual_peers, weights, event_rate, kernel, bandwidth)
    anchor = market_probability if market_probability is not None else event_rate
    history_weight = clamp(0.1 + 0.45 * stability, 0.1, 0.55)
    probability = clamp((1 - history_weight) * anchor + history_weight * kernel, 0.001, 0.999)
    mean_distance = weighted_mean([peer.distance for peer in actual_peers], weights)
    mean_odds_distance = weighted_mean([peer.odds_distance for peer in actual_peers], weights)
    mean_context_distance = weighted_mean([peer.context_distance for peer in actual_peers], weights)
    mean_feature_coverage = weighted_mean([peer.feature_coverage for peer in actual_peers], weights)
    return round(probability, 4), {
        "similarityModel": model,
        "gateStatus": gate_status,
        "stability": round(stability, 4),
        "featureCoverage": round(mean_feature_coverage, 4),
        "featureDistance": round(mean_distance, 4),
        "oddsDistance": round(mean_odds_distance, 4),
        "contextDistance": round(mean_context_distance, 4),
    }


def current_binary_market_probabilities(request: InternalPredictRequest) -> tuple[float | None, float | None]:
    grouped: dict[tuple[str, str | None, str | None, str, str | None], list[tuple[float, float]]] = {}
    for snapshot in request.odds.snapshots:
        if snapshot.market not in {"totals", "ou_2_5", "btts"}:
            continue
        if snapshot.market in {"totals", "ou_2_5"} and snapshot.lineValue not in (None, 2.5):
            continue
        key = (snapshot.source, snapshot.phase, snapshot.bookmaker, snapshot.market, str(snapshot.lineValue) if snapshot.lineValue is not None else None)
        grouped.setdefault(key, []).append((float(snapshot.fairProbability if snapshot.fairProbability is not None else snapshot.impliedProbability), source_phase_weight(snapshot.source, snapshot.phase)))

    over_values: list[tuple[float, float]] = []
    btts_values: list[tuple[float, float]] = []
    for snapshot in request.odds.snapshots:
        probability = float(snapshot.fairProbability if snapshot.fairProbability is not None else snapshot.impliedProbability)
        weight = source_phase_weight(snapshot.source, snapshot.phase)
        if snapshot.market in {"totals", "ou_2_5"} and snapshot.selection == "over" and snapshot.lineValue in (None, 2.5):
            over_values.append((probability, weight))
        elif snapshot.market == "btts" and snapshot.selection in {"yes", "btts_yes"}:
            btts_values.append((probability, weight))
    return weighted_average_scalar(over_values) or None, weighted_average_scalar(btts_values) or None


def candidate_btts_probability(candidate: HistoricalCandidate) -> float | None:
    value = getattr(candidate, "fairBttsProbability", None)
    return float(value) if value is not None else None


def xg_diff_from_form(form) -> float | None:
    if form is None:
        return None
    if form.xgDiff is not None:
        return float(form.xgDiff)
    if form.xgFor is not None and form.xgAgainst is not None:
        return float(form.xgFor) - float(form.xgAgainst)
    return None


def nullable_difference(left: float | None, right: float | None) -> float | None:
    if left is None or right is None:
        return None
    return float(left) - float(right)


def target_expected_total_goals(request: InternalPredictRequest, over25: float | None) -> float | None:
    home = next((item for item in request.match.form if item.homeAwayFlag == "home"), None)
    away = next((item for item in request.match.form if item.homeAwayFlag == "away"), None)
    components = [
        home.xgFor if home else None,
        away.xgFor if away else None,
        home.avgGoalsScored if home else None,
        away.avgGoalsScored if away else None,
        home.avgGoalsConceded if home else None,
        away.avgGoalsConceded if away else None,
    ]
    numeric_values = [float(value) for value in components if value is not None]
    if len(numeric_values) >= 2:
        return sum(numeric_values[:4]) / len(numeric_values[:4])
    if over25 is not None:
        return 2.45 + (over25 - 0.5) * 2.2
    return None


def candidate_expected_total_goals(candidate: HistoricalCandidate) -> float | None:
    components = [
        candidate.homeXgFor,
        candidate.awayXgFor,
        candidate.homeAvgGoalsScored,
        candidate.awayAvgGoalsScored,
        candidate.homeAvgGoalsConceded,
        candidate.awayAvgGoalsConceded,
    ]
    numeric_values = [float(value) for value in components if value is not None]
    if len(numeric_values) >= 2:
        return sum(numeric_values[:4]) / len(numeric_values[:4])
    if candidate.fairOver25Probability is not None:
        return 2.45 + (float(candidate.fairOver25Probability) - 0.5) * 2.2
    return None


def team_history_average_total(request: InternalPredictRequest, metric: str) -> float | None:
    values: list[float] = []
    for match in [*request.teamHistories.home, *request.teamHistories.away]:
        value = match.totalCorners if metric == "corners" else match.totalCards
        if value is not None:
            values.append(float(value))
    if not values:
        return None
    return sum(values) / len(values)


def candidate_recency(candidate_date: str | None, kickoff_at: str | None) -> float | None:
    candidate_dt = parse_iso_datetime(candidate_date)
    kickoff_dt = parse_iso_datetime(kickoff_at)
    if candidate_dt is None or kickoff_dt is None or candidate_dt >= kickoff_dt:
        return None
    days = max((kickoff_dt - candidate_dt).total_seconds() / 86400, 0.0)
    return clamp(exp(-days / 540), 0.02, 1.0)


def binary_candidate_actual(candidate: HistoricalCandidate, market: str) -> int | None:
    if candidate.homeGoals is None or candidate.awayGoals is None:
        return None
    if market == "over25":
        return 1 if (candidate.homeGoals + candidate.awayGoals) >= 3 else 0
    if market == "btts":
        return 1 if candidate.homeGoals > 0 and candidate.awayGoals > 0 else 0
    return None


def binary_event_rate(peers: list[CandidatePeer], market: str, fallback: float) -> float:
    values = [binary_candidate_actual(peer.candidate, market) for peer in peers]
    observed = [float(value) for value in values if value is not None]
    if not observed:
        return fallback
    return clamp(sum(observed) / len(observed), 0.001, 0.999)


def weighted_binary_rate(peers: list[CandidatePeer], weights: list[float], market: str, fallback: float) -> float:
    numerator = 0.0
    denominator = 0.0
    for peer, weight in zip(peers, weights):
        actual = binary_candidate_actual(peer.candidate, market)
        if actual is None or weight <= 0:
            continue
        numerator += float(actual) * weight
        denominator += weight
    if denominator <= 0:
        return fallback
    return clamp(numerator / denominator, 0.001, 0.999)


def binary_stability(peers: list[CandidatePeer], weights: list[float], empirical: float, kernel: float, bandwidth: float) -> float:
    if not peers:
        return 0.0
    ess = weighted_effective_sample_size(weights)
    mean_distance = weighted_mean([peer.distance for peer in peers], weights)
    agreement = clamp(1 - abs(empirical - kernel), 0.0, 1.0)
    ess_factor = clamp(1 - exp(-ess / 14.0), 0.0, 1.0)
    density_factor = clamp(exp(-mean_distance / max(bandwidth * 2.2, 0.03)), 0.0, 1.0)
    return clamp(agreement * ess_factor * density_factor, 0.0, 1.0)


def filter_preferred_market_groups(
    groups: list[tuple[str, str | None, str | None, dict[str, float]]],
) -> list[tuple[str, str | None, str | None, dict[str, float]]]:
    if not groups:
        return []

    # Canonical phase preference (freshest usable pre-match information first).
    # Must stay aligned with MARKET_PHASE_PREFERENCE in feature_engineering.
    for phases in ({"closing"}, {"preclose"}, {"live"}, {"movement"}, {"opening"}):
        filtered = [group for group in groups if group[1] in phases]
        if filtered:
            return filtered
    return groups


def select_cluster_peers(
    peers: list[CandidatePeer],
    radius: float,
) -> list[CandidatePeer]:
    if not peers:
        return []
    return [peer for peer in peers if peer.distance <= radius]


def candidate_probability_triplet(
    candidate: HistoricalCandidate,
    method: str,
) -> ProbabilityTriplet | None:
    if candidate.homeOdds and candidate.drawOdds and candidate.awayOdds:
        fair = devig_triplet(
            (candidate.homeOdds, candidate.drawOdds, candidate.awayOdds),
            method,
        )
        if fair is not None:
            return probability_triplet_from_triplet(*fair)

    if (
        candidate.fairHomeProbability is None
        or candidate.fairDrawProbability is None
        or candidate.fairAwayProbability is None
    ):
        return None

    normalized = normalize_probability_values(
        [
            candidate.fairHomeProbability,
            candidate.fairDrawProbability,
            candidate.fairAwayProbability,
        ]
    )
    return probability_triplet_from_triplet(*normalized)


def choose_k(candidate_count: int) -> int:
    if candidate_count <= 0:
        return MIN_K
    return max(MIN_K, min(int(round(sqrt(candidate_count))), MAX_K, candidate_count))


def select_bandwidth(distances: list[float], target_ess: float) -> float:
    positive = sorted(max(distance, 1e-6) for distance in distances)
    if not positive:
        return 0.05

    target = max(4.0, min(target_ess, float(len(positive))))
    low = max(positive[0] * 0.5, 1e-5)
    high_index = min(len(positive) - 1, max(int(round(target)) - 1, 0))
    high = max(positive[high_index], 0.02)

    while weighted_effective_sample_size([gaussian_kernel(distance, high) for distance in positive]) < target and high < 2.0:
        high *= 1.5

    for _ in range(32):
        middle = (low + high) / 2
        ess = weighted_effective_sample_size(
            [gaussian_kernel(distance, middle) for distance in positive]
        )
        if ess >= target:
            high = middle
        else:
            low = middle

    return max(high, 1e-4)


def weighted_outcome_distribution(
    peers: list[CandidatePeer],
    *,
    use_weights: bool,
    fallback: ProbabilityTriplet,
) -> dict[str, float]:
    counts = {outcome: 0.0 for outcome in OUTCOMES}
    total = 0.0
    for peer in peers:
        outcome = candidate_outcome(peer.candidate)
        if outcome is None:
            continue
        weight = peer.weight if use_weights else 1.0
        if weight <= 0:
            continue
        counts[outcome] += weight
        total += weight

    if total <= 0:
        return probability_triplet_to_mapping(fallback)

    return {
        outcome: round(counts[outcome] / total, 4)
        for outcome in OUTCOMES
    }


def build_goal_summary(
    top_k: list[CandidatePeer],
    peers: list[CandidatePeer],
    weights: list[float],
) -> HistoricalOddsGoalSummary:
    empirical_candidates = [peer.candidate for peer in top_k if peer.candidate.totalGoals is not None]
    weighted_candidates = [
        (peer.candidate, weight)
        for peer, weight in zip(peers, weights)
        if peer.candidate.totalGoals is not None and weight > 0
    ]

    def average(values: list[float]) -> float | None:
        if not values:
            return None
        return round(sum(values) / len(values), 4)

    empirical_home = [float(candidate.homeGoals) for candidate in empirical_candidates if candidate.homeGoals is not None]
    empirical_away = [float(candidate.awayGoals) for candidate in empirical_candidates if candidate.awayGoals is not None]
    empirical_total = [float(candidate.totalGoals) for candidate in empirical_candidates if candidate.totalGoals is not None]
    empirical_btts_eligible = [
        candidate
        for candidate in empirical_candidates
        if candidate.homeGoals is not None and candidate.awayGoals is not None
    ]
    empirical_btts = [
        1.0
        for candidate in empirical_btts_eligible
        if (candidate.homeGoals or 0) > 0 and (candidate.awayGoals or 0) > 0
    ]
    empirical_over = [
        1.0 for candidate in empirical_candidates if (candidate.totalGoals or 0) >= 3
    ]

    weighted_home = weighted_metric(
        weighted_candidates,
        lambda candidate: candidate.homeGoals,
    )
    weighted_away = weighted_metric(
        weighted_candidates,
        lambda candidate: candidate.awayGoals,
    )
    weighted_total = weighted_metric(
        weighted_candidates,
        lambda candidate: candidate.totalGoals,
    )
    weighted_btts = weighted_metric(
        weighted_candidates,
        lambda candidate: (
            1.0
            if (candidate.homeGoals or 0) > 0 and (candidate.awayGoals or 0) > 0
            else 0.0
        )
        if candidate.homeGoals is not None and candidate.awayGoals is not None
        else None,
    )
    weighted_over = weighted_metric(
        weighted_candidates,
        lambda candidate: 1.0 if (candidate.totalGoals or 0) >= 3 else 0.0,
    )

    return HistoricalOddsGoalSummary(
        sampleSize=len(empirical_candidates),
        avgHomeGoals=average(empirical_home),
        avgAwayGoals=average(empirical_away),
        avgTotalGoals=average(empirical_total),
        bttsRate=round(len(empirical_btts) / len(empirical_btts_eligible), 4) if empirical_btts_eligible else None,
        over25Rate=round(len(empirical_over) / len(empirical_candidates), 4) if empirical_candidates else None,
        weightedAvgHomeGoals=weighted_home,
        weightedAvgAwayGoals=weighted_away,
        weightedAvgTotalGoals=weighted_total,
        weightedBttsRate=weighted_btts,
        weightedOver25Rate=weighted_over,
    )


def build_ranked_matches(top_k: list[CandidatePeer], bandwidth: float) -> list[SimilarMatch]:
    max_weight = max((peer.weight for peer in top_k), default=0.0)
    ranked: list[SimilarMatch] = []
    for peer in top_k[:DISPLAY_MATCH_LIMIT]:
        similarity = exp(-peer.distance / max(bandwidth, 1e-6))
        kernel_weight = peer.weight / max(max_weight, 1e-9) if max_weight > 0 else 0.0
        ranked.append(
            SimilarMatch(
                id=peer.candidate.id,
                date=peer.candidate.date,
                season=peer.candidate.season,
                league=peer.candidate.league,
                homeTeam=peer.candidate.homeTeam,
                awayTeam=peer.candidate.awayTeam,
                similarity=round(clamp(similarity, 0.0, 1.0), 4),
                result=peer.candidate.result,
                homeGoals=peer.candidate.homeGoals,
                awayGoals=peer.candidate.awayGoals,
                totalGoals=peer.candidate.totalGoals,
                totalCorners=peer.candidate.totalCorners,
                totalCards=peer.candidate.totalCards,
                homeOdds=peer.candidate.homeOdds,
                drawOdds=peer.candidate.drawOdds,
                awayOdds=peer.candidate.awayOdds,
                featureDistance=round(peer.distance, 4),
                contextDistance=round(peer.context_distance, 4),
                oddsDistance=round(peer.odds_distance, 4),
                kernelWeight=round(clamp(kernel_weight, 0.0, 1.0), 4),
            )
        )
    return ranked


def blend_probabilities(
    contextual_probabilities: dict[str, float],
    historical_probabilities: ProbabilityTriplet,
    stability: float,
) -> HistoricalOddsBlend:
    contextual_triplet = probability_triplet_from_mapping(contextual_probabilities)
    historical_weight = clamp(0.1 + 0.45 * stability, 0.1, 0.55)
    final_triplet = apply_market_bias_correction(
        contextual_triplet,
        historical_probabilities,
        historical_weight,
    )
    return HistoricalOddsBlend(
        contextual=contextual_triplet,
        historical=historical_probabilities,
        final=final_triplet,
        contextualWeight=round(1 - historical_weight, 4),
        historicalWeight=round(historical_weight, 4),
    )


def apply_market_bias_correction(
    contextual: ProbabilityTriplet,
    historical: ProbabilityTriplet,
    strength: float,
) -> ProbabilityTriplet:
    alpha = clamp(strength, 0.0, 1.0)
    adjusted: list[float] = []
    for contextual_value, historical_value in (
        (contextual.home, historical.home),
        (contextual.draw, historical.draw),
        (contextual.away, historical.away),
    ):
        raw_coefficient = clamp(
            historical_value / max(contextual_value, 1e-6),
            MIN_BIAS_COEFFICIENT,
            MAX_BIAS_COEFFICIENT,
        )
        adjusted.append(contextual_value * exp(alpha * log(raw_coefficient)))
    return probability_triplet_from_triplet(*adjusted)


def comparison_vs_market(
    candidate: ProbabilityTriplet,
    market: ProbabilityTriplet,
) -> HistoricalOddsMarketComparison:
    return HistoricalOddsMarketComparison(
        homeDelta=round(candidate.home - market.home, 4),
        drawDelta=round(candidate.draw - market.draw, 4),
        awayDelta=round(candidate.away - market.away, 4),
        l1Distance=round(
            abs(candidate.home - market.home)
            + abs(candidate.draw - market.draw)
            + abs(candidate.away - market.away),
            4,
        ),
    )


def neighborhood_stability(
    kernel: ProbabilityTriplet,
    empirical: ProbabilityTriplet,
    bandwidth: float,
    mean_distance: float,
    effective_sample_size: float,
) -> float:
    agreement = clamp(
        1
        - (
            abs(kernel.home - empirical.home)
            + abs(kernel.draw - empirical.draw)
            + abs(kernel.away - empirical.away)
        )
        / 1.5,
        0.0,
        1.0,
    )
    ess_factor = clamp(1 - exp(-effective_sample_size / 14.0), 0.0, 1.0)
    density_factor = clamp(exp(-mean_distance / max(bandwidth * 2.2, 0.03)), 0.0, 1.0)
    return clamp(ess_factor * density_factor * agreement, 0.0, 1.0)


def weighted_metric(
    weighted_candidates: list[tuple[HistoricalCandidate, float]],
    extractor,
) -> float | None:
    numerator = 0.0
    denominator = 0.0
    for candidate, weight in weighted_candidates:
        value = extractor(candidate)
        if value is None:
            continue
        numerator += float(value) * weight
        denominator += weight
    if denominator <= 0:
        return None
    return round(numerator / denominator, 4)


def weighted_average_triplets(
    values: list[tuple[tuple[float, float, float], float]],
) -> tuple[float, float, float] | None:
    numerator = [0.0, 0.0, 0.0]
    denominator = 0.0
    for triplet, weight in values:
        for index, value in enumerate(triplet):
            numerator[index] += value * weight
        denominator += weight
    if denominator <= 0:
        return None
    normalized = normalize_probability_values(
        [numerator[0] / denominator, numerator[1] / denominator, numerator[2] / denominator]
    )
    return normalized[0], normalized[1], normalized[2]


def weighted_average_scalar(values: list[tuple[float, float]]) -> float:
    numerator = sum(value * weight for value, weight in values)
    denominator = sum(weight for _value, weight in values)
    if denominator <= 0:
        return 0.0
    return numerator / denominator


def devig_triplet(
    odds: tuple[float, float, float],
    method: str,
) -> tuple[float, float, float] | None:
    if not all(price and price > 1.0 for price in odds):
        return None
    implied = [1 / price for price in odds]
    if method == "multiplicative":
        normalized = normalize_probability_values(implied)
        return normalized[0], normalized[1], normalized[2]
    if method == "power":
        return power_devig(implied)
    if method == "shin":
        return shin_devig(implied)
    return None


def power_devig(implied: list[float]) -> tuple[float, float, float]:
    if sum(implied) <= 1.0:
        normalized = normalize_probability_values(implied)
        return normalized[0], normalized[1], normalized[2]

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
    normalized = normalize_probability_values([value**exponent for value in implied])
    return normalized[0], normalized[1], normalized[2]


def shin_devig(implied: list[float]) -> tuple[float, float, float]:
    overround = sum(implied)
    if overround <= 1.0:
        normalized = normalize_probability_values(implied)
        return normalized[0], normalized[1], normalized[2]

    z_low = 0.0
    z_high = 0.999
    best = normalize_probability_values(implied)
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
        best = normalize_probability_values(probabilities)
        if abs(total - 1.0) < 1e-8:
            break
        if total > 1.0:
            z_low = z_mid
        else:
            z_high = z_mid
    return best[0], best[1], best[2]


def normalize_probability_values(values: list[float]) -> tuple[float, ...]:
    positive = [max(float(value), 1e-9) for value in values]
    total = sum(positive)
    if total <= 0:
        return tuple(1 / len(positive) for _value in positive)
    return tuple(round(value / total, 4) for value in positive)


def probability_triplet_from_method(
    method: MarketProbabilityMethod | None,
) -> ProbabilityTriplet | None:
    if method is None:
        return None
    return ProbabilityTriplet(home=method.home, draw=method.draw, away=method.away)


def probability_triplet_from_mapping(values: dict[str, float]) -> ProbabilityTriplet:
    normalized = normalize_probability_values(
        [values.get("home", 0.0), values.get("draw", 0.0), values.get("away", 0.0)]
    )
    return probability_triplet_from_triplet(*normalized)


def probability_triplet_from_triplet(
    home: float,
    draw: float,
    away: float,
) -> ProbabilityTriplet:
    normalized = normalize_probability_values([home, draw, away])
    return ProbabilityTriplet(home=normalized[0], draw=normalized[1], away=normalized[2])


def probability_triplet_to_mapping(triplet: ProbabilityTriplet) -> dict[str, float]:
    return {"home": triplet.home, "draw": triplet.draw, "away": triplet.away}


def mix_triplets(
    anchor: ProbabilityTriplet,
    update: ProbabilityTriplet,
    weight: float,
) -> ProbabilityTriplet:
    alpha = clamp(weight, 0.0, 1.0)
    return probability_triplet_from_triplet(
        anchor.home * (1 - alpha) + update.home * alpha,
        anchor.draw * (1 - alpha) + update.draw * alpha,
        anchor.away * (1 - alpha) + update.away * alpha,
    )


def candidate_outcome(candidate: HistoricalCandidate) -> str | None:
    if candidate.result in OUTCOMES:
        return str(candidate.result)
    if candidate.homeGoals is None or candidate.awayGoals is None:
        return None
    if candidate.homeGoals > candidate.awayGoals:
        return "home"
    if candidate.homeGoals < candidate.awayGoals:
        return "away"
    return "draw"


def euclidean_distance(
    left: tuple[float, float, float],
    right: tuple[float, float, float],
) -> float:
    return sqrt(sum((left[index] - right[index]) ** 2 for index in range(3)))


def gaussian_kernel(distance: float, bandwidth: float) -> float:
    if bandwidth <= 0:
        return 0.0
    return exp(-0.5 * (distance / bandwidth) ** 2)


def weighted_effective_sample_size(weights: list[float]) -> float:
    total = sum(weights)
    squared = sum(weight * weight for weight in weights)
    if total <= 0 or squared <= 0:
        return 0.0
    return (total * total) / squared


def weighted_mean(values: list[float], weights: list[float]) -> float:
    numerator = sum(value * weight for value, weight in zip(values, weights))
    denominator = sum(weights)
    if denominator <= 0:
        return 0.0
    return numerator / denominator


def weighted_std(values: list[float], weights: list[float], mean: float) -> float:
    denominator = sum(weights)
    if denominator <= 0:
        return 0.0
    variance = sum(weight * (value - mean) ** 2 for value, weight in zip(values, weights)) / denominator
    return sqrt(max(variance, 0.0))


def entropy(triplet: ProbabilityTriplet) -> float:
    probabilities = [triplet.home, triplet.draw, triplet.away]
    return -sum(probability * log(max(probability, 1e-9)) for probability in probabilities)


def normalized_entropy(triplet: ProbabilityTriplet) -> float:
    return clamp(entropy(triplet) / log(3), 0.0, 1.0)


def parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    normalized = value.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(normalized)
    except ValueError:
        return None

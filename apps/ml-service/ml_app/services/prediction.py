from dataclasses import dataclass
from datetime import datetime, timezone
from math import cos, exp, lgamma, log, sin, sqrt

from ml_app.models import CalibrationDiagnostic, ConfidenceComponents, ExpectedGoals, HandicapReport, HandicapSelectionReport, HistoricalCandidate, InternalPredictRequest, InternalPredictResponse, MarketConfidence, MarketReport, OddsSnapshot, PredictionBreakdown, PredictionContribution, PredictionProvenance, ProbabilityModel, ScorelinePrediction, SimilarMatch, TeamEventMatch
from ml_app.services.artifacts import apply_binary_residual_models, apply_winner_residual_models, artifact_version, calibrate_binary_probability, calibration_parameters, distill_btts_fallback_probability, enabled_residual_groups, expected_calibration_error, league_baseline, market_confidence_cap, market_gate_config, market_skill_signal, market_temperature, reliability_confidence, reliability_from_probability, reliability_mix, residual_confidence_cap, residual_evidence_weight
from ml_app.services.feature_engineering import MarketSurpriseV2Features, attacking_defensive_absence_adjustments, build_competition_state_features, build_expected_xi_delta, build_feature_summary, build_goalkeeper_proxy_features, build_h2h_continuity_features, build_market_movement_features, build_market_quality_features, build_market_surprise_v2_features, build_open_play_set_piece_proxy_features, build_referee_crowd_penalty_features, build_regime_state_features, build_set_piece_penalty_features, build_tactical_matchup_features, build_travel_load_features, build_venue_effect_features, build_weather_features, build_xg_results_reversion_features, clamp, current_market_bundle, data_quality_score, exponential_rotation_penalty, get_form_snapshot, lineup_scenario_weights, market_bundle_has_market, market_phase_rank, motivation_adjustment, nonlinear_availability_adjustment, short_rest_penalty, summarize_historical_matches, time_decayed_form_score, trusted_market_bundle as build_trusted_market_bundle, xg_pair
from ml_app.services.market_math import logit, over25_probability_from_total_lambda, sigmoid, total_lambda_from_over25_probability
from ml_app.services.joint_market import build_joint_market_report
from ml_app.services.odds_conditioned import build_historical_odds_evidence
from ml_app.services.team_ratings import build_ratings_prior
from ml_app.services.winner_calibration import preclose_winner_calibration
from ml_app.services.score_shape import apply_market_score_shape

ESS_TARGET = 20.0
OUTCOME_ORDER = ("home", "draw", "away")
DEFAULT_WINNER_PRIOR = {"home": 0.45, "draw": 0.27, "away": 0.28}
GOALS_HISTORY_DECAY_DAYS = 45.0
CORNERS_HISTORY_DECAY_DAYS = 60.0
CARDS_HISTORY_DECAY_DAYS = 55.0
ESS_CORNERS_THRESHOLD = 12.0
ESS_DISCIPLINE_THRESHOLD = 10.0
CONFIDENCE_TALM_FLOOR_WEIGHT = 0.65
HISTORICAL_ODDS_CONFIDENCE_MIN = 0.94
HISTORICAL_ODDS_CONFIDENCE_MAX = 1.06
MODEL_VERSION = "JJ-forecast v1.0 preview"


@dataclass
class LeagueCalibration:
    rho: float
    goal_sample_size: int
    corners_mean: float
    corners_dispersion: float
    corners_sample_size: int
    cards_mean: float
    cards_dispersion: float
    cards_std: float
    cards_sample_size: int
    referee_card_boost: dict[str, float]


@dataclass
class SimilarityResidual:
    ratio_shift: float
    rho_shift: float
    strength: float


@dataclass
class WeightedHistoryProfile:
    mean: float
    variance: float
    ess: float
    sample_size: int


@dataclass
class RefereeDisciplineProfile:
    card_log_adjustment: float
    sample_size: int
    shrinkage: float


@dataclass
class CardsDistribution:
    total: float
    dispersion: float
    yellow_mean: float
    red_card_hazard: float
    referee_card_adjustment: float
    referee_sample_size: int


PRE_MATCH_ODDS_PHASES = {"closing", "preclose", "movement", "opening", "derived"}


def utc_comparable(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def is_in_play_snapshot(snapshot: OddsSnapshot, kickoff_dt: datetime | None) -> bool:
    phase = (snapshot.phase or "").strip().lower()
    if phase == "in_play":
        return True
    if kickoff_dt is not None:
        captured_dt = utc_comparable(parse_iso_datetime(snapshot.capturedAt))
        if captured_dt is not None:
            # The timestamp is authoritative. A delayed capture can still carry a
            # scheduled pre-match label such as "closing" after kickoff.
            return captured_dt >= kickoff_dt
    if phase in PRE_MATCH_ODDS_PHASES:
        return False
    return False


def sanitize_predict_request(request: InternalPredictRequest) -> dict[str, int]:
    """Strip inputs the model must never see: in-play odds and rows dated at/after kickoff.

    The worker filters these at assembly time; this is the model-side guarantee so no
    caller (replays, tests, future integrations) can leak post-kickoff information.
    """
    kickoff_dt = utc_comparable(parse_iso_datetime(request.match.kickoffAt))

    kept_snapshots: list[OddsSnapshot] = []
    in_play_dropped = 0
    for snapshot in request.odds.snapshots:
        if is_in_play_snapshot(snapshot, kickoff_dt):
            in_play_dropped += 1
            continue
        kept_snapshots.append(snapshot)
    request.odds.snapshots = kept_snapshots

    future_candidates_dropped = 0
    if kickoff_dt is not None:
        kept_candidates: list[HistoricalCandidate] = []
        for candidate in request.historicalCandidates:
            candidate_dt = utc_comparable(parse_iso_datetime(candidate.date))
            if candidate_dt is not None and candidate_dt >= kickoff_dt:
                future_candidates_dropped += 1
                continue
            kept_candidates.append(candidate)
        request.historicalCandidates = kept_candidates

    future_history_dropped = 0
    if kickoff_dt is not None:
        for side in ("home", "away"):
            kept_matches: list[TeamEventMatch] = []
            for history_match in getattr(request.teamHistories, side):
                match_dt = utc_comparable(parse_iso_datetime(history_match.date))
                if match_dt is not None and match_dt >= kickoff_dt:
                    future_history_dropped += 1
                    continue
                kept_matches.append(history_match)
            setattr(request.teamHistories, side, kept_matches)

    return {
        "in_play_odds_dropped": in_play_dropped,
        "future_candidates_dropped": future_candidates_dropped,
        "future_team_history_dropped": future_history_dropped,
    }


def run_prediction(request: InternalPredictRequest) -> InternalPredictResponse:
    sanitization = sanitize_predict_request(request)
    market_surprise = build_market_surprise_v2_features(request)
    # The worker supplies deep history for this slow-decay state. Preserve the
    # prior 24-match contract for every legacy feature so promotion cannot
    # silently change the contextual base model.
    request.teamHistories.home = request.teamHistories.home[:24]
    request.teamHistories.away = request.teamHistories.away[:24]
    home_form = get_form_snapshot(request, "home")
    away_form = get_form_snapshot(request, "away")
    home_form_score = time_decayed_form_score(home_form)
    away_form_score = time_decayed_form_score(away_form)
    calibration = get_league_calibration(request.historicalCandidates, request.match.league)
    home_lambda, away_lambda, market_home_lambda, market_away_lambda, market_blend_weight, contributions = calculate_lambdas(request, home_form_score, away_form_score, calibration.rho)
    base_matrix, base_mass = build_dixon_coles_matrix(home_lambda, away_lambda, calibration.rho)
    contextual_winner_prediction = derive_winner_prediction(base_matrix)
    historical_estimate = build_historical_odds_evidence(request, contextual_winner_prediction)
    ranked_matches = historical_estimate.ranked_matches
    historical_evidence = historical_estimate.evidence
    effective_sample_size = historical_evidence.uncertainty.effectiveSampleSize
    market_bundle = trusted_market_bundle(request)
    has_real_winner_odds = market_bundle_has_market(market_bundle, "winner")
    has_real_over25_odds = market_bundle_has_market(market_bundle, "over25")
    has_real_btts_odds = market_bundle_has_market(market_bundle, "btts")
    market_winner_prediction = market_winner_probabilities(market_bundle) if has_real_winner_odds else None
    winner_residual_groups = [
        "market_surprise_v2",
        "xg_form",
        "similar_odds_history",
        "team_market_residuals",
        "schedule_venue_referee",
        "injury_lineup",
        "odds_movement_sharpness",
        "full_residual_blend",
    ]
    over25_residual_groups = [
        "xg_form",
        "similar_odds_history",
        "team_market_residuals",
        "schedule_venue_referee",
        "injury_lineup",
        "odds_movement_sharpness",
        "full_residual_blend",
    ]
    btts_residual_groups = [
        "xg_form",
        "similar_odds_history",
        "team_market_residuals",
        "schedule_venue_referee",
        "injury_lineup",
        "odds_movement_sharpness",
        "full_residual_blend",
    ]
    winner_evidence_weight = residual_evidence_weight(
        "winner",
        winner_residual_groups,
        max(market_winner_prediction.values()) if market_winner_prediction else max(contextual_winner_prediction.values()),
        effective_sample_size,
        default_wmax=0.35,
    ) if market_winner_prediction else 0.0
    residual = SimilarityResidual(0.0, 0.0, 0.0)
    total_lambda = round(home_lambda + away_lambda, 4)
    score_matrix, matrix_mass = build_lineup_mixture_matrix(request, home_lambda, away_lambda, calibration.rho)
    score_matrix, score_shape_version = apply_market_score_shape(
        score_matrix,
        snapshots=request.odds.snapshots,
        kickoff_at=request.match.kickoffAt,
        home_lambda=home_lambda,
        away_lambda=away_lambda,
        rho=calibration.rho,
        complete_market_anchor=(
            has_real_winner_odds and has_real_over25_odds
            and market_home_lambda is not None and market_away_lambda is not None
            and abs(home_lambda - market_home_lambda) < 0.0002
            and abs(away_lambda - market_away_lambda) < 0.0002
        ),
    )
    # Full-scale retest (n=28,555) showed the odds-similarity kNN blend is
    # worse than its own inputs (-0.2%..-0.9% skill vs market), so it is
    # display-only now: with a market the pre-residual base IS the market
    # (residual models tilt from it); without one it is the contextual
    # Dixon-Coles prediction (ratings-blended lambdas + context adjustments).
    if market_winner_prediction is not None:
        raw_winner_prediction = dict(market_winner_prediction)
        winner_base_source = "market_direct"
    else:
        raw_winner_prediction = dict(contextual_winner_prediction)
        winner_base_source = "contextual_dc"
    raw_winner_prediction = blend_winner_around_market(
        raw_winner_prediction,
        market_winner_prediction,
        winner_evidence_weight,
        max_log_delta=0.35,
    )
    runtime_residual_features = build_runtime_residual_features(
        request,
        historical_evidence,
        effective_sample_size,
        home_form_score,
        away_form_score,
        home_lambda,
        away_lambda,
        market_home_lambda,
        market_away_lambda,
        market_bundle,
        market_surprise,
    )
    raw_winner_prediction, winner_residual_diagnostic = apply_winner_residual_models(
        market_winner_prediction,
        raw_winner_prediction,
        runtime_residual_features,
        winner_residual_groups,
    )
    winner_prediction = calibrate_winner_probabilities(raw_winner_prediction)
    preclose_calibration = preclose_winner_calibration(
        raw_winner_prediction,
        market_baseline=market_winner_prediction,
        snapshots=request.odds.snapshots,
        kickoff_at=request.match.kickoffAt,
        enabled_residual_groups=winner_residual_diagnostic["enabledResidualGroups"],
        external_prediction_present=request.externalPrediction is not None,
    )
    if preclose_calibration is not None:
        winner_prediction = preclose_calibration[0]
    external_adjustment = build_external_prediction_adjustment(request, winner_prediction)
    if external_adjustment["weight"] > 0:
        winner_prediction = external_adjustment["winner_prediction"]
    scoreline_prediction = derive_scoreline_prediction(
        score_matrix,
        ranked_matches,
        request.historicalCandidates,
        effective_sample_size,
    )
    over_market_probability = (market_bundle.get("over25", 0.0) or None) if has_real_over25_odds else None
    over_probability_for_gate = max(
        market_bundle.get("over25", 0.0),
        market_bundle.get("under25", 0.0),
    )
    over_evidence_weight = residual_evidence_weight(
        "over25",
        over25_residual_groups,
        over_probability_for_gate,
        effective_sample_size,
        default_wmax=0.35,
    ) if has_real_over25_odds and over_probability_for_gate > 0 else 0.0
    raw_over_2_5 = round(
        anchor_binary_to_market(
            sum_matrix(score_matrix, lambda x, y, _p: x + y >= 3),
            over_market_probability,
            over_evidence_weight,
            0.50,
        ),
        4,
    )
    over25_similarity_diagnostic = historical_estimate.binary_diagnostics.get("over25", {})
    if (
        over25_similarity_diagnostic.get("similarityModel") == "hybrid_similarity_v1"
        and over25_similarity_diagnostic.get("gateStatus") == "passed"
        and "over25" in historical_estimate.binary_probabilities
    ):
        raw_over_2_5 = historical_estimate.binary_probabilities["over25"]
    raw_over_2_5, over25_residual_diagnostic = apply_binary_residual_models(
        "over25",
        over_market_probability,
        raw_over_2_5,
        runtime_residual_features,
        over25_residual_groups,
    )
    btts_market_probability = (market_bundle.get("btts_yes", 0.0) or None) if has_real_btts_odds else None
    btts_probability_for_gate = max(
        market_bundle.get("btts_yes", 0.0),
        market_bundle.get("btts_no", 0.0),
    )
    btts_evidence_weight = residual_evidence_weight(
        "btts",
        btts_residual_groups,
        btts_probability_for_gate,
        effective_sample_size,
        default_wmax=0.25,
    ) if has_real_btts_odds and btts_probability_for_gate > 0 else 0.0
    raw_btts = round(
        anchor_binary_to_market(
            sum_matrix(score_matrix, lambda x, y, _p: x > 0 and y > 0),
            btts_market_probability,
            btts_evidence_weight,
            0.35,
        ),
        4,
    )
    if (
        not has_real_btts_odds
        and has_real_winner_odds
        and has_real_over25_odds
    ):
        fallback_home_lambda = market_home_lambda or home_lambda
        fallback_away_lambda = market_away_lambda or away_lambda
        raw_btts = distill_btts_fallback_probability(
            raw_btts,
            total_lambda=fallback_home_lambda + fallback_away_lambda,
            home_lambda=fallback_home_lambda,
            away_lambda=fallback_away_lambda,
            draw_probability=market_bundle["draw"],
        )
    btts_similarity_diagnostic = historical_estimate.binary_diagnostics.get("btts", {})
    if (
        btts_similarity_diagnostic.get("similarityModel") == "hybrid_similarity_v1"
        and btts_similarity_diagnostic.get("gateStatus") == "passed"
        and "btts" in historical_estimate.binary_probabilities
    ):
        raw_btts = historical_estimate.binary_probabilities["btts"]
    raw_btts, btts_residual_diagnostic = apply_binary_residual_models(
        "btts",
        btts_market_probability,
        raw_btts,
        runtime_residual_features,
        btts_residual_groups,
    )
    over_2_5 = calibrate_binary_probability(raw_over_2_5, "over25")
    btts = calibrate_binary_probability(raw_btts, "btts")
    historical_summary = summarize_historical_matches(ranked_matches)
    corners_total, corners_dispersion = calculate_corners_distribution(request, calibration, effective_sample_size)
    cards_distribution = calculate_cards_distribution(request, calibration)
    cards_total, cards_dispersion = cards_distribution.total, cards_distribution.dispersion
    data_quality = data_quality_score(request, effective_sample_size)
    odds_quality = market_odds_quality(request)
    calibration_diagnostics = build_calibration_diagnostics(
        raw_winner_prediction=raw_winner_prediction,
        winner_prediction=winner_prediction,
        raw_over_2_5=raw_over_2_5,
        over_2_5=over_2_5,
        raw_btts=raw_btts,
        btts=btts,
        effective_sample_size=effective_sample_size,
        market_baselines={
            "winner": max(market_winner_prediction.values()) if market_winner_prediction else None,
            "over25": (market_bundle.get("over25", 0.0) or None) if has_real_over25_odds else None,
            "btts": btts_market_probability,
        },
        evidence_caps={
            "winner": residual_confidence_cap(
                "winner",
                list(winner_residual_diagnostic.get("enabledResidualGroups", [])),
                market_confidence_cap(
                    "winner",
                    max(winner_prediction.values()),
                    market_available=market_winner_prediction is not None,
                    support_ess=effective_sample_size,
                    odds_quality=odds_quality,
                ),
            ),
            "over25": market_confidence_cap(
                "over25",
                max(over_2_5, 1 - over_2_5),
                market_available=has_real_over25_odds,
                support_ess=effective_sample_size,
                odds_quality=odds_quality,
            ),
            "btts": market_confidence_cap(
                "btts",
                max(btts, 1 - btts),
                market_available=has_real_btts_odds,
                support_ess=effective_sample_size,
                odds_quality=odds_quality,
            ),
        },
        copy_market_reasons={
            "winner": copy_market_reason("winner", market_winner_prediction is not None, winner_evidence_weight),
            "over25": copy_market_reason("over25", has_real_over25_odds, over_evidence_weight),
            "btts": copy_market_reason("btts", has_real_btts_odds, btts_evidence_weight),
        },
        residual_diagnostics={
            "winner": winner_residual_diagnostic,
            "over25": over25_residual_diagnostic,
            "btts": btts_residual_diagnostic,
        },
    )
    confidence_components = calculate_confidence_components(
        request,
        winner_prediction,
        data_quality,
        effective_sample_size,
        request.historicalCandidates,
        request.match.league,
        request.match.kickoffAt,
        calibration_diagnostics["winner"],
    )
    confidence_score = round(
        calculate_confidence_score(
            confidence_components,
            historical_evidence.uncertainty.stability,
            historical_evidence.uncertainty.marketFallbackWeight,
        ),
        2,
    )
    feature_summary = build_feature_summary(request=request, historical_summary=historical_summary, home_form_score=home_form_score, away_form_score=away_form_score, ranked_matches=ranked_matches, effective_sample_size=effective_sample_size, home_lambda=home_lambda, away_lambda=away_lambda, market_blend_weight=market_blend_weight, historical_correction_applied=False, historical_correction_strength=historical_evidence.uncertainty.stability, calibrated_reliability=confidence_components.calibratedReliability, data_quality_score=data_quality, historical_evidence_strength=historical_evidence.uncertainty.stability, historical_fallback_weight=historical_evidence.uncertainty.marketFallbackWeight, historical_devig_method=historical_evidence.devigMethod, historical_bandwidth=historical_evidence.uncertainty.bandwidth)
    feature_summary["sanitizedInPlayOddsDropped"] = sanitization["in_play_odds_dropped"]
    feature_summary["sanitizedFutureCandidatesDropped"] = sanitization["future_candidates_dropped"]
    feature_summary["sanitizedFutureTeamHistoryDropped"] = sanitization["future_team_history_dropped"]
    feature_summary["winnerBaseSource"] = winner_base_source
    feature_summary["noOddsWinnerBase"] = winner_base_source if market_winner_prediction is None else None
    if preclose_calibration is not None:
        feature_summary["winnerCalibrationMethod"] = preclose_calibration[1]["method"]
        feature_summary["winnerCalibrationTrainedBefore"] = preclose_calibration[1]["trainedBefore"]
        calibration_diagnostics["winner"].temperature = round(preclose_calibration[1]["temperature"], 4)
    ratings_prior_summary = build_ratings_prior(request) if market_blend_weight <= 0 else None
    feature_summary["ratingsPriorApplied"] = ratings_prior_summary is not None
    if ratings_prior_summary is not None:
        feature_summary["ratingsPriorWeight"] = ratings_prior_summary.weight
        feature_summary["ratingsPriorHomeLambda"] = round(ratings_prior_summary.home_lambda, 4)
        feature_summary["ratingsPriorAwayLambda"] = round(ratings_prior_summary.away_lambda, 4)
        feature_summary["ratingsPriorSupportMatches"] = min(
            ratings_prior_summary.home_matches, ratings_prior_summary.away_matches
        )
        feature_summary["ratingsPriorStalenessDays"] = ratings_prior_summary.max_staleness_days
        feature_summary["ratingsSnapshotVersion"] = ratings_prior_summary.version
    feature_summary["residualEnabledGroups"] = sorted(
        {
            str(group)
            for diagnostic in (
                winner_residual_diagnostic,
                over25_residual_diagnostic,
                btts_residual_diagnostic,
            )
            for group in diagnostic.get("enabledResidualGroups", [])
        }
    )
    residual_gate_reasons: dict[str, str] = {}
    residual_disabled_groups: set[str] = set()
    for diagnostic in (winner_residual_diagnostic, over25_residual_diagnostic, btts_residual_diagnostic):
        residual_disabled_groups.update(str(group) for group in diagnostic.get("disabledResidualGroups", []))
        for group, reason in dict(diagnostic.get("residualGateReasons", {})).items():
            residual_gate_reasons[str(group)] = str(reason)
    feature_summary["residualDisabledGroups"] = sorted(residual_disabled_groups)
    feature_summary["residualGateReasons"] = residual_gate_reasons
    feature_summary["residualGateStatus"] = {
        "winner": "passed" if winner_residual_diagnostic.get("enabledResidualGroups") else "failed",
        "over25": "passed" if over25_residual_diagnostic.get("enabledResidualGroups") else "failed",
        "btts": "passed" if btts_residual_diagnostic.get("enabledResidualGroups") else "failed",
    }
    feature_summary["refereeCardAdjustment"] = round(cards_distribution.referee_card_adjustment, 4)
    feature_summary["refereeSampleSize"] = cards_distribution.referee_sample_size
    feature_summary["disciplineRedCardHazard"] = round(cards_distribution.red_card_hazard, 4)
    feature_summary["disciplineYellowCardsTotal"] = round(cards_distribution.yellow_mean, 4)
    if external_adjustment["weight"] > 0:
        feature_summary["externalPredictionProvider"] = request.externalPrediction.provider if request.externalPrediction else None
        feature_summary["externalPredictionWeight"] = round(external_adjustment["weight"], 4)
        feature_summary["externalPredictionAgreement"] = round(external_adjustment["agreement"], 4)
        feature_summary["externalPredictionHome"] = round(external_adjustment["external"]["home"], 4)
        feature_summary["externalPredictionDraw"] = round(external_adjustment["external"]["draw"], 4)
        feature_summary["externalPredictionAway"] = round(external_adjustment["external"]["away"], 4)
        comparison_edges = external_prediction_comparison_edges(request)
        feature_summary["externalPredictionAttackEdge"] = comparison_edges.get("attack")
        feature_summary["externalPredictionDefenseEdge"] = comparison_edges.get("defense")
        feature_summary["externalPredictionFormEdge"] = comparison_edges.get("form")
        feature_summary["externalPredictionStrengthEdge"] = comparison_edges.get("strength")
    expected_goals = ExpectedGoals(home=round(home_lambda, 3), away=round(away_lambda, 3), total=round(total_lambda, 3))
    markets = {"over_2_5": over_2_5, "btts": btts, "goals_total": expected_goals.total, "corners_total": corners_total, "cards_total": cards_total, "yellow_cards_total": cards_distribution.yellow_mean, "red_card_hazard": cards_distribution.red_card_hazard}
    contributions.append(
        contribution(
            "historical_evidence",
            "Historical odds evidence blend",
            "shared",
            historical_evidence.uncertainty.stability,
            historical_evidence.blend.historicalWeight,
            note=(
                f"Kernel {historical_evidence.kernelWeightedProbabilities.home:.2f}/"
                f"{historical_evidence.kernelWeightedProbabilities.draw:.2f}/"
                f"{historical_evidence.kernelWeightedProbabilities.away:.2f}, "
                f"fallback {historical_evidence.uncertainty.marketFallbackWeight:.2f}."
            ),
        )
    )
    if external_adjustment["weight"] > 0:
        top_outcome, top_probability = max(external_adjustment["external"].items(), key=lambda item: item[1])
        contributions.append(
            contribution(
                "api_football_external_prediction",
                "API-Football external prediction recommendation",
                top_outcome,
                top_probability,
                external_adjustment["weight"],
                note=(
                    f"{request.externalPrediction.provider if request.externalPrediction else 'External'} advisory blend "
                    f"weight {external_adjustment['weight']:.2%}; agreement {external_adjustment['agreement']:.2f}."
                ),
            )
        )
    market_confidence = calculate_market_confidence(
        request=request,
        calibration=calibration,
        confidence_components=confidence_components,
        confidence_score=confidence_score,
        winner_prediction=winner_prediction,
        over_2_5=over_2_5,
        btts=btts,
        effective_sample_size=effective_sample_size,
        residual=residual,
        calibration_diagnostics=calibration_diagnostics,
    )
    handicap_report = build_handicap_report(request, score_matrix)
    for selection in handicap_report.selections:
        markets[f"asian_handicap_{selection.selection}"] = selection.modelProbability
    # Joint-market (copula) pricing: transfers the score-matrix covariance
    # onto the shipped marginals. None unless the offline joint gate passed.
    joint_market_report = build_joint_market_report(
        score_matrix,
        winner_home=winner_prediction["home"],
        over25=over_2_5,
        btts=btts,
        league=request.match.league,
    )
    prediction_provenance = build_prediction_provenance(
        request,
        market_winner_prediction,
        winner_prediction,
    )
    return InternalPredictResponse(
        modelVersion=MODEL_VERSION,
        calibrationVersion=artifact_version(),
        confidenceScore=confidence_score,
        dataQualityScore=round(data_quality, 4),
        winnerPrediction=winner_prediction,
        markets=markets,
        confidenceComponents=confidence_components,
        featureSummary=feature_summary,
        expectedGoals=expected_goals,
        marketConfidence=market_confidence,
        probabilityModel=ProbabilityModel(
            kind="dixon_coles",
            homeLambda=round(home_lambda, 4),
            awayLambda=round(away_lambda, 4),
            marketHomeLambda=round(market_home_lambda, 4) if market_home_lambda else None,
            marketAwayLambda=round(market_away_lambda, 4) if market_away_lambda else None,
            rho=round(calibration.rho, 4),
            matrixMass=round(matrix_mass if matrix_mass > 0 else base_mass, 4),
            effectiveSampleSize=round(effective_sample_size, 4),
            scoreShapeVersion=score_shape_version,
            scoreMatrix=score_matrix if score_shape_version is not None else None,
        ),
        predictionProvenance=prediction_provenance,
        historicalSummary=historical_summary,
        historicalEvidence=historical_evidence,
        breakdown=PredictionBreakdown(
            homePower=round(home_lambda, 4),
            awayPower=round(away_lambda, 4),
            drawScore=round(winner_prediction["draw"], 4),
            powerDiff=round(home_lambda - away_lambda, 4),
            contributions=contributions,
        ),
        scorelinePrediction=scoreline_prediction,
        marketReport=MarketReport(
            over25=over_2_5,
            btts=btts,
            totalGoals=expected_goals.total,
            totalCorners=corners_total,
            totalCards=cards_total,
        ),
        handicapReport=handicap_report,
        jointMarketReport=joint_market_report,
        calibrationDiagnostics=calibration_diagnostics,
        rankedHistoricalMatches=ranked_matches,
    )


def calculate_lambdas(request: InternalPredictRequest, home_form_score: float, away_form_score: float, rho: float) -> tuple[float, float, float | None, float | None, float, list[PredictionContribution]]:
    home_form = get_form_snapshot(request, "home")
    away_form = get_form_snapshot(request, "away")
    home_xg_for, home_xg_against = xg_pair(home_form)
    away_xg_for, away_xg_against = xg_pair(away_form)
    xg_home = max(0.3, 0.6 * home_xg_for + 0.4 * away_xg_against)
    xg_away = max(0.25, 0.58 * away_xg_for + 0.42 * home_xg_against)
    market_bundle = trusted_market_bundle(request)
    weather_features = build_weather_features(request)
    market_movement = build_market_movement_features(request.odds.snapshots)
    competition_features = build_competition_state_features(request)
    venue_features = build_venue_effect_features(request)
    set_piece_features = build_set_piece_penalty_features(request)
    xg_reversion_features = build_xg_results_reversion_features(request)
    referee_crowd_features = build_referee_crowd_penalty_features(request)
    travel_features = build_travel_load_features(request)
    tactical_features = build_tactical_matchup_features(request)
    regime_features = build_regime_state_features(request)
    h2h_features = build_h2h_continuity_features(request)
    open_play_features = build_open_play_set_piece_proxy_features(request)
    market_home_lambda = market_away_lambda = None
    market_blend_weight = 0.0
    real_market_odds = market_bundle_has_market(market_bundle, "winner")
    if real_market_odds:
        market_home_lambda, market_away_lambda = derive_market_lambdas(market_bundle, xg_home + xg_away, rho)
        if market_home_lambda is not None and market_away_lambda is not None and real_market_odds:
            market_blend_weight = 1.0
    home_lambda = market_home_lambda if market_blend_weight > 0 and market_home_lambda is not None else xg_home
    away_lambda = market_away_lambda if market_blend_weight > 0 and market_away_lambda is not None else xg_away
    ratings_prior = None
    if market_blend_weight <= 0:
        # No trustworthy market: blend the offline-fitted team-rating lambdas
        # into the base. At full-scale backtest the ratings-only model covers
        # ~80% of the climatology->market gap, far ahead of last-5 form.
        ratings_prior = build_ratings_prior(request)
        if ratings_prior is not None:
            weight = ratings_prior.weight
            home_lambda = exp((1 - weight) * log(max(home_lambda, 0.2)) + weight * log(ratings_prior.home_lambda))
            away_lambda = exp((1 - weight) * log(max(away_lambda, 0.15)) + weight * log(ratings_prior.away_lambda))
    home_log, away_log = log(max(home_lambda, 0.2)), log(max(away_lambda, 0.15))
    contributions = [
        contribution("home_form", "Home time-decayed xG form", "home", home_form_score, home_form_score),
        contribution("away_form", "Away time-decayed xG form", "away", away_form_score, away_form_score),
        contribution("home_xg_base", "Home xG base rate", "home", xg_home, xg_home),
        contribution("away_xg_base", "Away xG base rate", "away", xg_away, xg_away),
    ]
    if ratings_prior is not None:
        contributions.append(
            contribution(
                "team_ratings_prior",
                "Offline team-rating prior (no-odds fallback)",
                "shared",
                ratings_prior.home_lambda - ratings_prior.away_lambda,
                ratings_prior.weight,
                note=(
                    f"Rating lambdas {ratings_prior.home_lambda:.2f}-{ratings_prior.away_lambda:.2f}, "
                    f"weight {ratings_prior.weight:.2f}, support {ratings_prior.home_matches}/{ratings_prior.away_matches} matches, "
                    f"staleness {ratings_prior.max_staleness_days:.0f}d, league basis {ratings_prior.league_source}."
                ),
            )
        )
    if market_home_lambda is not None and market_away_lambda is not None:
        contributions.append(contribution("market_prior", "Closing or live market prior", "shared", market_blend_weight, market_blend_weight, note=f"Market-implied lambdas {market_home_lambda:.2f}-{market_away_lambda:.2f}."))
    if abs(market_movement.lambda_ratio_adjustment) > 0.0001:
        home_log += market_movement.lambda_ratio_adjustment
        away_log -= market_movement.lambda_ratio_adjustment
        contributions.append(
            contribution(
                "market_movement_residual",
                "Market movement residual",
                "shared",
                market_movement.lambda_ratio_adjustment,
                abs(market_movement.lambda_ratio_adjustment),
                note=(
                    f"Opening-to-current momentum H/D/A "
                    f"{market_movement.momentum_home:+.3f}/"
                    f"{market_movement.momentum_draw:+.3f}/"
                    f"{market_movement.momentum_away:+.3f}; disagreement "
                    f"{market_movement.bookmaker_disagreement:.3f}."
                ),
            )
        )
    if abs(weather_features.goal_log_adjustment) > 0.0001:
        home_log += 0.5 * weather_features.goal_log_adjustment
        away_log += 0.5 * weather_features.goal_log_adjustment
        contributions.append(
            contribution(
                "weather_tempo",
                "Weather tempo adjustment",
                "shared",
                weather_features.goal_log_adjustment,
                abs(weather_features.goal_log_adjustment),
                note=(
                    f"Heat {weather_features.heat_stress:.2f}, wind "
                    f"{weather_features.wind_disruption:.2f}, wetness "
                    f"{weather_features.pitch_wetness:.2f}."
                ),
            )
        )
    if abs(referee_crowd_features.home_bias_adjustment) > 0.0001:
        home_log += referee_crowd_features.home_bias_adjustment
        away_log -= referee_crowd_features.home_bias_adjustment
        contributions.append(
            contribution(
                "referee_home_bias",
                "Referee home-bias profile",
                "shared",
                referee_crowd_features.home_bias_adjustment,
                abs(referee_crowd_features.home_bias_adjustment),
                note="Sample-shrunk local foul, card, and penalty tendencies.",
            )
        )
    if (
        abs(referee_crowd_features.penalty_goal_adjustment) > 0.0001
        or abs(referee_crowd_features.var_penalty_adjustment) > 0.0001
    ):
        home_log += 0.5 * referee_crowd_features.penalty_goal_adjustment
        away_log += 0.5 * referee_crowd_features.penalty_goal_adjustment
        contributions.append(
            contribution(
                "referee_penalty_var_bias",
                "Referee penalty and VAR-era bias",
                "shared",
                referee_crowd_features.penalty_goal_adjustment,
                abs(referee_crowd_features.penalty_goal_adjustment),
                note=(
                    f"Penalty confidence {referee_crowd_features.penalty_confidence:.2f}; "
                    f"VAR residual {referee_crowd_features.var_penalty_adjustment:+.3f}."
                ),
            )
        )
    if (
        abs(xg_reversion_features.edge) > 0.0001
        or abs(xg_reversion_features.goal_log_adjustment) > 0.0001
    ):
        home_log += xg_reversion_features.home_log_adjustment
        away_log += xg_reversion_features.away_log_adjustment
        contributions.append(
            contribution(
                "xg_results_reversion",
                "xG-results reversion",
                "shared",
                xg_reversion_features.edge,
                abs(xg_reversion_features.edge)
                + abs(xg_reversion_features.goal_log_adjustment),
                note=f"Confidence {xg_reversion_features.confidence:.2f}; fades result/xG gaps.",
            )
        )
    if (
        abs(competition_features.state_edge) > 0.0001
        or abs(competition_features.goal_log_adjustment) > 0.0001
    ):
        home_log += competition_features.home_log_adjustment
        away_log += competition_features.away_log_adjustment
        contributions.append(
            contribution(
                "competition_state",
                "Competition state pressure",
                "shared",
                competition_features.state_edge,
                abs(competition_features.state_edge)
                + abs(competition_features.goal_log_adjustment),
                note=(
                    f"Direct edge {competition_features.state_edge:+.3f}; "
                    f"total-goals residual {competition_features.goal_log_adjustment:+.3f}."
                ),
            )
        )
    if abs(venue_features.home_edge) > 0.0001:
        home_log += venue_features.home_edge
        away_log -= venue_features.home_edge
        contributions.append(
            contribution(
                "venue_home_edge",
                "Empirical venue/home edge",
                "home" if venue_features.home_edge >= 0 else "away",
                venue_features.home_edge,
                abs(venue_features.home_edge),
                note=f"Sample-shrunk venue split support {venue_features.support:.2f}.",
            )
        )
    set_piece_goal_effect = (
        set_piece_features.goal_log_adjustment
        + set_piece_features.penalty_goal_adjustment
    )
    if abs(set_piece_goal_effect) > 0.0001 or abs(set_piece_features.penalty_home_bias) > 0.0001:
        home_log += 0.5 * set_piece_goal_effect + set_piece_features.penalty_home_bias
        away_log += 0.5 * set_piece_goal_effect - set_piece_features.penalty_home_bias
        contributions.append(
            contribution(
                "set_piece_penalty_proxy",
                "Set-piece and penalty proxy",
                "shared",
                set_piece_goal_effect,
                abs(set_piece_goal_effect) + abs(set_piece_features.penalty_home_bias),
                note=(
                    f"Set-piece goals {set_piece_features.goal_log_adjustment:+.3f}; "
                    f"penalty goals {set_piece_features.penalty_goal_adjustment:+.3f}."
                ),
            )
        )
    if (
        abs(travel_features.away_log_adjustment) > 0.0001
        or abs(travel_features.home_log_adjustment) > 0.0001
        or abs(travel_features.goal_log_adjustment) > 0.0001
    ):
        away_log += travel_features.away_log_adjustment + 0.5 * travel_features.goal_log_adjustment
        home_log += max(0.0, -travel_features.away_log_adjustment) * 0.35
        home_log += travel_features.home_log_adjustment + 0.5 * travel_features.goal_log_adjustment
        contributions.append(
            contribution(
                "travel_congestion",
                "Travel and congestion load",
                "away",
                travel_features.travel_stress_index,
                abs(travel_features.away_log_adjustment)
                + abs(travel_features.home_log_adjustment)
                + abs(travel_features.goal_log_adjustment),
                note=(
                    f"Fatigue index {travel_features.travel_stress_index:.3f}; "
                    f"congestion {travel_features.congestion_index:.3f}; "
                    f"kickoff hour {request.match.kickoffLocalHour if request.match.kickoffLocalHour is not None else 'n/a'}."
                ),
            )
        )
    if abs(tactical_features.style_edge) > 0.0001:
        home_log += tactical_features.style_edge
        away_log -= tactical_features.style_edge
        contributions.append(
            contribution(
                "tactical_matchup",
                "Tactical matchup style edge",
                "home" if tactical_features.style_edge >= 0 else "away",
                tactical_features.style_edge,
                abs(tactical_features.style_edge),
                note=(
                    f"Tempo mismatch {tactical_features.goal_log_adjustment:+.3f}; "
                    f"confidence {tactical_features.confidence:.2f}."
                ),
            )
        )
    if abs(regime_features.instability_index) > 0.0001:
        regime_lambda_adjustment = 0.5 * regime_features.goal_log_adjustment - regime_features.rotation_adjustment
        home_log += regime_lambda_adjustment
        away_log += regime_lambda_adjustment
        contributions.append(
            contribution(
                "regime_state",
                "Regime and squad continuity",
                "shared",
                regime_features.instability_index,
                abs(regime_features.rotation_adjustment) + abs(regime_features.goal_log_adjustment),
                note=f"Lineup instability index {regime_features.instability_index:.3f}.",
            )
        )
    if not h2h_features.skipped:
        home_log += h2h_features.h2h_winner_edge
        away_log -= h2h_features.h2h_winner_edge
        home_log += h2h_features.h2h_goal_adjustment * 0.5
        away_log += h2h_features.h2h_goal_adjustment * 0.5
        contributions.append(
            contribution(
                "h2h_continuity",
                "H2H continuity-gated residual",
                "shared",
                h2h_features.h2h_winner_edge,
                abs(h2h_features.h2h_goal_adjustment) + abs(h2h_features.h2h_winner_edge),
                note=f"H2H confidence {h2h_features.h2h_continuity_confidence:.3f}; goals {h2h_features.h2h_goal_adjustment:+.3f}; winner edge {h2h_features.h2h_winner_edge:+.3f}.",
            )
        )

    if not open_play_features.skipped:
        home_log += open_play_features.open_play_goal_adjustment * 0.5 + open_play_features.set_piece_proxy_goal_adjustment * 0.5
        away_log += open_play_features.open_play_goal_adjustment * 0.5 + open_play_features.set_piece_proxy_goal_adjustment * 0.5
        contributions.append(
            contribution(
                "open_play_set_piece_proxy",
                "Open-play vs set-piece proxy split",
                "shared",
                open_play_features.set_piece_proxy_goal_adjustment,
                abs(open_play_features.open_play_goal_adjustment) + abs(open_play_features.set_piece_proxy_goal_adjustment),
                note=f"Split confidence {open_play_features.split_confidence:.3f}; set-piece proxy {open_play_features.set_piece_proxy_goal_adjustment:+.3f}.",
            )
        )

    gk_features = build_goalkeeper_proxy_features(request)
    if not gk_features.skipped:
        home_log += gk_features.home_lambda_adjustment
        away_log += gk_features.away_lambda_adjustment
        gk_total_effect = (
            abs(gk_features.home_lambda_adjustment)
            + abs(gk_features.away_lambda_adjustment)
        )
        contributions.append(
            contribution(
                "goalkeeper_proxy",
                "Goalkeeper quality proxy residual",
                "shared",
                gk_features.home_quality_proxy - gk_features.away_quality_proxy,
                gk_total_effect,
                note=(
                    f"Home GK quality {gk_features.home_quality_proxy:.2f} (conf {gk_features.home_data_confidence:.2f}); "
                    f"Away GK quality {gk_features.away_quality_proxy:.2f} (conf {gk_features.away_data_confidence:.2f}); "
                    f"Home lambda adj {gk_features.home_lambda_adjustment:+.4f}; "
                    f"Away lambda adj {gk_features.away_lambda_adjustment:+.4f}."
                ),
            )
        )

    home_log += 0.14 + 0.12 * (request.intelligence.home.teamProfile.attackRating - 0.5) - 0.1 * (request.intelligence.away.teamProfile.defenseRating - 0.5)
    away_log += 0.1 * (request.intelligence.away.teamProfile.attackRating - 0.5) - 0.1 * (request.intelligence.home.teamProfile.defenseRating - 0.5)
    home_attack_absence, home_defense_absence = attacking_defensive_absence_adjustments(request.intelligence.home)
    away_attack_absence, away_defense_absence = attacking_defensive_absence_adjustments(request.intelligence.away)
    home_xi_delta = build_expected_xi_delta(request.intelligence.home)
    away_xi_delta = build_expected_xi_delta(request.intelligence.away)
    for key, side, effect in [("home_availability", "home", nonlinear_availability_adjustment(request.intelligence.home)), ("home_attack_absence", "home", home_attack_absence), ("home_rotation", "home", exponential_rotation_penalty(request.intelligence.home)), ("home_rest", "home", short_rest_penalty(request.intelligence.home)), ("home_motivation", "home", motivation_adjustment(request.intelligence.home)), ("home_lineup", "home", clamp((request.intelligence.home.lineupConfidence - 0.7) * 0.05, -0.04, 0.03))]:
        home_log += effect
        contributions.append(contribution(key, key.replace("_", " ").title(), side, effect, abs(effect)))
    for key, side, effect in [("away_availability", "away", nonlinear_availability_adjustment(request.intelligence.away)), ("away_attack_absence", "away", away_attack_absence), ("away_rotation", "away", exponential_rotation_penalty(request.intelligence.away)), ("away_rest", "away", short_rest_penalty(request.intelligence.away)), ("away_motivation", "away", motivation_adjustment(request.intelligence.away)), ("away_lineup", "away", clamp((request.intelligence.away.lineupConfidence - 0.7) * 0.05, -0.04, 0.03))]:
        away_log += effect
        contributions.append(contribution(key, key.replace("_", " ").title(), side, effect, abs(effect)))
    home_defense_opponent_boost = clamp(-home_defense_absence * 0.45, 0.0, 0.12)
    away_defense_opponent_boost = clamp(-away_defense_absence * 0.45, 0.0, 0.12)
    if home_defense_opponent_boost > 0:
        away_log += home_defense_opponent_boost
        contributions.append(contribution("home_xi_defense_gap", "Home XI defensive gap", "away", home_xi_delta.defense_delta, home_defense_opponent_boost))
    if away_defense_opponent_boost > 0:
        home_log += away_defense_opponent_boost
        contributions.append(contribution("away_xi_defense_gap", "Away XI defensive gap", "home", away_xi_delta.defense_delta, away_defense_opponent_boost))
    final_home_lambda = clamp(exp(home_log), 0.25, 4.2)
    final_away_lambda = clamp(exp(away_log), 0.2, 3.9)
    if (
        real_market_odds
        and market_home_lambda is not None
        and market_away_lambda is not None
    ):
        residual_weight = max(
            residual_evidence_weight(
                "winner",
                ["xg_form", "similar_odds_history", "team_market_residuals", "schedule_venue_referee", "injury_lineup", "odds_movement_sharpness", "full_residual_blend"],
                max(market_bundle["home"], market_bundle["draw"], market_bundle["away"]),
                0.0,
                default_wmax=0.35,
            ),
            residual_evidence_weight(
                "over25",
                ["xg_form", "similar_odds_history", "team_market_residuals", "schedule_venue_referee", "injury_lineup", "odds_movement_sharpness", "full_residual_blend"],
                max(market_bundle.get("over25", 0.0), market_bundle.get("under25", 0.0)),
                0.0,
                default_wmax=0.35,
            ) if market_bundle.get("over25", 0.0) > 0 else 0.0,
        )
        final_home_lambda = market_home_lambda * exp(
            residual_weight * (log(max(final_home_lambda, 0.25)) - log(max(market_home_lambda, 0.25)))
        )
        final_away_lambda = market_away_lambda * exp(
            residual_weight * (log(max(final_away_lambda, 0.2)) - log(max(market_away_lambda, 0.2)))
        )
        if residual_weight <= 0:
            contributions.append(
                contribution(
                    "market_residual_gate",
                    "Chronological market non-regression gate",
                    "shared",
                    0.0,
                    0.0,
                    note="Context residual movement suppressed because no positive chronological market edge gate is available.",
                )
            )

    return round(clamp(final_home_lambda, 0.25, 4.2), 4), round(clamp(final_away_lambda, 0.2, 3.9), 4), market_home_lambda, market_away_lambda, market_blend_weight, contributions


def derive_market_lambdas(market_bundle: dict[str, float], xg_total: float, rho: float) -> tuple[float | None, float | None]:
    total_lambda = market_total_lambda(market_bundle, xg_total)
    if total_lambda is None:
        return None, None
    if not (market_bundle["home"] > 0 and market_bundle["draw"] > 0 and market_bundle["away"] > 0):
        return distribute_total_by_xg(total_lambda, xg_total, xg_total / 2, xg_total / 2)

    def pair_from_log_ratio(log_ratio_value: float) -> tuple[float, float]:
        ratio = exp(log_ratio_value)
        return total_lambda * ratio / (1 + ratio), total_lambda / (1 + ratio)

    def objective(log_ratio_value: float) -> float:
        home_lambda, away_lambda = pair_from_log_ratio(log_ratio_value)
        matrix, _ = build_dixon_coles_matrix(home_lambda, away_lambda, rho)
        winner = derive_winner_prediction(matrix)
        over25 = over25_probability_from_total_lambda(total_lambda)
        return (
            3.0 * (winner["home"] - market_bundle["home"]) ** 2
            + 2.8 * (winner["draw"] - market_bundle["draw"]) ** 2
            + 3.0 * (winner["away"] - market_bundle["away"]) ** 2
            + (1.4 * (over25 - market_bundle["over25"]) ** 2 if market_bundle["over25"] > 0 else 0.0)
        )

    coarse_points = [(-2.4 + index * 0.03) for index in range(161)]
    best_log_ratio = min(coarse_points, key=objective)
    low = max(-2.4, best_log_ratio - 0.09)
    high = min(2.4, best_log_ratio + 0.09)
    for _ in range(80):
        left = low + (high - low) / 3
        right = high - (high - low) / 3
        if objective(left) < objective(right):
            high = right
        else:
            low = left
    home_lambda, away_lambda = pair_from_log_ratio((low + high) / 2)
    return round(clamp(home_lambda, 0.25, 4.2), 4), round(clamp(away_lambda, 0.2, 3.9), 4)


def market_total_lambda(market_bundle: dict[str, float], xg_total: float) -> float | None:
    if market_bundle.get("over25", 0.0) > 0:
        return round(clamp(total_lambda_from_over25_probability(market_bundle["over25"]), 0.8, 6.0), 4)
    if xg_total > 0:
        return round(clamp(xg_total, 1.1, 4.8), 4)
    return None


def distribute_total_by_xg(total_lambda: float, xg_total: float, xg_home: float, xg_away: float) -> tuple[float, float]:
    ratio = xg_home / max(xg_away, 0.2) if xg_total > 0 else 1.0
    return round(total_lambda * ratio / (1 + ratio), 4), round(total_lambda / (1 + ratio), 4)


def calibrate_winner_probabilities(prediction: dict[str, float]) -> dict[str, float]:
    normalized = normalize_outcome_probabilities(prediction)
    dirichlet_params = calibration_parameters("winnerDirichlet")
    temperature = market_temperature("winner")
    scores: dict[str, float] = {}
    for outcome in OUTCOME_ORDER:
        probability = clamp(normalized.get(outcome, 0.0), 0.001, 0.999)
        if dirichlet_params:
            slopes = dirichlet_params.get("slopes")
            intercepts = dirichlet_params.get("intercepts")
            slope = float(slopes.get(outcome, 1.0)) if isinstance(slopes, dict) else 1.0
            intercept = float(intercepts.get(outcome, 0.0)) if isinstance(intercepts, dict) else 0.0
            scores[outcome] = intercept + slope * log(probability)
        else:
            scores[outcome] = log(probability) / temperature

    calibrated = softmax_scores(scores)
    top_outcome, top_probability = max(calibrated.items(), key=lambda item: item[1])
    mix_weight = clamp(float(dirichlet_params.get("reliabilityMix", reliability_mix("winner"))) if dirichlet_params else reliability_mix("winner"), 0.0, 0.5)
    if mix_weight > 0:
        calibrated_top = (1 - mix_weight) * top_probability + mix_weight * reliability_from_probability(top_probability, "winner")
        calibrated = rescale_top_probability(calibrated, top_outcome, calibrated_top)
    return {outcome: round(calibrated[outcome], 4) for outcome in OUTCOME_ORDER}


def anchor_binary_to_market(model_probability: float, market_probability: float | None, evidence_weight: float = 0.0, max_logit_delta: float = 0.5) -> float:
    if market_probability is None or market_probability <= 0:
        return clamp(model_probability, 0.001, 0.999)
    weight = clamp(evidence_weight, 0.0, 1.0)
    if weight <= 0:
        return clamp(market_probability, 0.001, 0.999)
    delta = clamp(
        logit(model_probability) - logit(market_probability),
        -max_logit_delta * weight,
        max_logit_delta * weight,
    )
    return clamp(sigmoid(logit(market_probability) + delta), 0.001, 0.999)


def market_winner_probabilities(market_bundle: dict[str, float]) -> dict[str, float] | None:
    if not all(market_bundle.get(outcome, 0.0) > 0 for outcome in OUTCOME_ORDER):
        return None
    return normalize_outcome_probabilities({
        outcome: market_bundle[outcome]
        for outcome in OUTCOME_ORDER
    })


def trusted_market_bundle(request: InternalPredictRequest) -> dict[str, float]:
    """Return only complete market groups backed by direct pre-match snapshots.

    ``current_market_bundle`` validates completeness within a source/phase group.
    Filtering first prevents a real quote in an unrelated market from promoting
    derived 1x2, totals, or BTTS probabilities to a live market baseline.
    """

    return build_trusted_market_bundle(request.odds.snapshots)


def market_surprise_weekly_preclose_horizon(request: InternalPredictRequest) -> float:
    grouped: dict[tuple[str, str, str], dict[str, OddsSnapshot]] = {}
    for snapshot in request.odds.snapshots:
        source = snapshot.source.strip().lower()
        phase = (snapshot.phase or "unknown").strip().lower()
        if snapshot.market != "1x2" or source.startswith("derived") or phase == "derived":
            continue
        grouped.setdefault(
            (source, phase, snapshot.capturedAt or ""), {}
        )[snapshot.selection] = snapshot
    complete = [
        (source, phase, values)
        for (source, phase, _captured), values in grouped.items()
        if {"home", "draw", "away"}.issubset(values)
    ]
    if not complete:
        return 0.0
    best_rank = min(market_phase_rank(phase) for _source, phase, _values in complete)
    preferred = [
        item for item in complete if market_phase_rank(item[1]) == best_rank
    ]
    phase = preferred[0][1]
    if phase != "preclose":
        return 0.0
    metadata_marks_weekly = any(
        str(snapshot.metadata.get("informationHorizon") if snapshot.metadata else "")
        == "weekly_preclose"
        for _source, _phase, values in preferred
        for snapshot in values.values()
    )
    all_football_data = all(
        source.startswith("football-data-co-uk:")
        for source, _phase, _values in preferred
    )
    return 1.0 if metadata_marks_weekly or all_football_data else 0.0


def build_prediction_provenance(
    request: InternalPredictRequest,
    market_baseline: dict[str, float] | None,
    model_prediction: dict[str, float],
) -> PredictionProvenance:
    """Expose the actual information horizon and market anchor used."""

    kickoff = utc_comparable(parse_iso_datetime(request.match.kickoffAt))
    stale_pinnacle_cutoff = datetime(2025, 7, 23, tzinfo=timezone.utc)
    grouped: dict[tuple[str, str, str], dict[str, OddsSnapshot]] = {}
    for snapshot in request.odds.snapshots:
        source = snapshot.source.strip().lower()
        phase = (snapshot.phase or "unknown").strip().lower()
        captured = utc_comparable(parse_iso_datetime(snapshot.capturedAt))
        if snapshot.market != "1x2" or source.startswith("derived-") or phase == "derived":
            continue
        if (
            source.startswith("football-data-co-uk:pinnacle")
            and captured is not None
            and captured >= stale_pinnacle_cutoff
        ):
            continue
        key = (snapshot.source, phase, snapshot.capturedAt or "")
        grouped.setdefault(key, {})[snapshot.selection] = snapshot

    complete = [
        (source, phase, captured_at, values)
        for (source, phase, captured_at), values in grouped.items()
        if {"home", "draw", "away"}.issubset(values)
    ]
    if complete:
        best_rank = min(market_phase_rank(phase) for _source, phase, _captured, _values in complete)
        preferred = [item for item in complete if market_phase_rank(item[1]) == best_rank]
        phase = preferred[0][1]
        sources = sorted({item[0] for item in preferred})
        captured_values = [
            utc_comparable(parse_iso_datetime(item[2])) for item in preferred if item[2]
        ]
        captured_values = [value for value in captured_values if value is not None]
        snapshot_as_of = max(captured_values) if captured_values else None
        collected_at = utc_comparable(parse_iso_datetime(request.odds.collectedAt))
        if collected_at is not None and (kickoff is None or collected_at < kickoff):
            as_of = max([value for value in (snapshot_as_of, collected_at) if value is not None])
        else:
            as_of = snapshot_as_of
        weekly = any(
            str(snapshot.metadata.get("informationHorizon") if snapshot.metadata else "")
            == "weekly_preclose"
            for _source, _phase, _captured, values in preferred
            for snapshot in values.values()
        ) or (phase == "preclose" and all(source.startswith("football-data-co-uk:") for source in sources))
        horizon = "weekly_preclose" if weekly else phase
        baseline_source = sources[0] if len(sources) == 1 else f"consensus[{','.join(sources)}]"
    else:
        as_of = utc_comparable(parse_iso_datetime(request.odds.collectedAt))
        horizon = "no_market"
        baseline_source = "contextual_dc"

    lead_minutes = (
        (kickoff - as_of).total_seconds() / 60.0
        if kickoff is not None and as_of is not None
        else None
    )
    delta = (
        {
            outcome: round(model_prediction[outcome] - market_baseline[outcome], 6)
            for outcome in OUTCOME_ORDER
        }
        if market_baseline is not None
        else None
    )
    return PredictionProvenance(
        asOf=as_of.isoformat() if as_of is not None else None,
        horizon=horizon,
        leadMinutes=round(lead_minutes, 3) if lead_minutes is not None else None,
        baselineSource=baseline_source,
        baselineMethod="shin" if market_baseline is not None else None,
        baselineProbability=market_baseline,
        modelDelta=delta,
        modelVersion=MODEL_VERSION,
    )


def has_real_market_odds(request: InternalPredictRequest, market: str = "winner") -> bool:
    return market_bundle_has_market(trusted_market_bundle(request), market)


def blend_winner_around_market(
    model_prediction: dict[str, float],
    market_prediction: dict[str, float] | None,
    evidence_weight: float,
    *,
    max_log_delta: float = 0.35,
) -> dict[str, float]:
    normalized_model = normalize_outcome_probabilities(model_prediction)
    if market_prediction is None:
        return {outcome: round(normalized_model[outcome], 4) for outcome in OUTCOME_ORDER}

    normalized_market = normalize_outcome_probabilities(market_prediction)
    weight = clamp(evidence_weight, 0.0, 1.0)
    if weight <= 0:
        return {outcome: round(normalized_market[outcome], 4) for outcome in OUTCOME_ORDER}

    raw_deltas = {
        outcome: log(max(normalized_model[outcome], 0.001)) - log(max(normalized_market[outcome], 0.001))
        for outcome in OUTCOME_ORDER
    }
    center = sum(raw_deltas.values()) / len(OUTCOME_ORDER)
    cap = max_log_delta * weight
    scores = {
        outcome: log(max(normalized_market[outcome], 0.001)) + clamp(raw_deltas[outcome] - center, -cap, cap)
        for outcome in OUTCOME_ORDER
    }
    blended = softmax_scores(scores)
    return {outcome: round(blended[outcome], 4) for outcome in OUTCOME_ORDER}


def build_runtime_residual_features(
    request: InternalPredictRequest,
    historical_evidence,
    effective_sample_size: float,
    home_form_score: float,
    away_form_score: float,
    home_lambda: float,
    away_lambda: float,
    market_home_lambda: float | None,
    market_away_lambda: float | None,
    market_bundle: dict[str, float],
    market_surprise: MarketSurpriseV2Features | None = None,
) -> dict[str, float]:
    xg_reversion = build_xg_results_reversion_features(request)
    market_movement = build_market_movement_features(request.odds.snapshots)
    market_quality = build_market_quality_features(request.odds.snapshots)
    venue_features = build_venue_effect_features(request)
    referee_features = build_referee_crowd_penalty_features(request)
    travel_features = build_travel_load_features(request)
    home_xi_delta = build_expected_xi_delta(request.intelligence.home)
    away_xi_delta = build_expected_xi_delta(request.intelligence.away)
    market_surprise = market_surprise or build_market_surprise_v2_features(request)
    home_market_lambda = market_home_lambda if market_home_lambda is not None else home_lambda
    away_market_lambda = market_away_lambda if market_away_lambda is not None else away_lambda
    probabilities = [market_bundle.get("home", 0.0), market_bundle.get("draw", 0.0), market_bundle.get("away", 0.0)]
    market_entropy = -sum(probability * log(max(probability, 1e-9)) for probability in probabilities if probability > 0)
    return {
        "xg_form_edge": round(home_form_score - away_form_score, 4),
        "xg_reversion_edge": xg_reversion.edge,
        "xg_reversion_confidence": xg_reversion.confidence,
        "xg_source_quality": runtime_xg_source_quality(request, xg_reversion.confidence),
        "similar_odds_ess": round(effective_sample_size, 4),
        "historical_evidence_strength": historical_evidence.uncertainty.stability,
        "historical_fallback_weight": historical_evidence.uncertainty.marketFallbackWeight,
        "historical_edge": round(historical_evidence.blend.final.home - historical_evidence.blend.final.away, 4),
        "market_top_probability": max(probabilities) if probabilities else 0.0,
        "team_market_home_lambda_delta": round(log(max(home_lambda, 0.05) / max(home_market_lambda, 0.05)), 4),
        "team_market_away_lambda_delta": round(log(max(away_lambda, 0.05) / max(away_market_lambda, 0.05)), 4),
        "market_entropy": round(market_entropy, 4),
        "league_home_edge": round(market_bundle.get("home", 0.0) - market_bundle.get("away", 0.0), 4),
        "rest_edge": round(short_rest_penalty(request.intelligence.away) - short_rest_penalty(request.intelligence.home), 4),
        "motivation_edge": round(motivation_adjustment(request.intelligence.home) - motivation_adjustment(request.intelligence.away), 4),
        "venue_home_edge": venue_features.home_edge,
        "referee_home_bias": referee_features.home_bias_adjustment,
        "travel_stress_edge": travel_features.away_log_adjustment,
        "kickoff_home_adjustment": travel_features.kickoff_home_log_adjustment,
        "home_xi_delta": home_xi_delta.total_delta,
        "away_xi_delta": away_xi_delta.total_delta,
        "home_availability_penalty": request.intelligence.home.availabilityPenalty,
        "away_availability_penalty": request.intelligence.away.availabilityPenalty,
        "market_movement_strength": market_movement.movement_strength,
        "bookmaker_disagreement": market_movement.bookmaker_disagreement,
        "sharp_retail_disagreement": market_quality.sharp_retail_disagreement,
        "liquidity_proxy": market_quality.liquidity_proxy,
        "exchange_support": market_quality.exchange_support,
        "market_surprise_v2_home_win": market_surprise.home_win,
        "market_surprise_v2_away_win": market_surprise.away_win,
        "market_surprise_v2_home_draw": market_surprise.home_draw,
        "market_surprise_v2_away_draw": market_surprise.away_draw,
        "market_surprise_v2_support": market_surprise.support,
        "market_surprise_weekly_preclose_horizon": market_surprise_weekly_preclose_horizon(
            request
        ),
    }


def runtime_xg_source_quality(request: InternalPredictRequest, reversion_confidence: float) -> float:
    if reversion_confidence > 0:
        return round(reversion_confidence, 4)
    form_rows = [item for item in request.match.form if item.xgSource is not None]
    if not form_rows:
        return 0.0
    source_scores = {
        "provider": 1.0,
        "proxy-shots": 0.55,
        "derived-goals": 0.25,
    }
    return round(sum(source_scores.get(item.xgSource or "derived-goals", 0.25) for item in form_rows) / len(form_rows), 4)


def market_odds_quality(request: InternalPredictRequest) -> float:
    if not request.odds.snapshots:
        return 0.0
    non_derived_count = sum(
        1 for snapshot in request.odds.snapshots
        if not snapshot.source.startswith("derived-") and (snapshot.phase or "") != "derived"
    )
    if non_derived_count <= 0:
        return 0.25
    data_state_quality = {
        "fresh": 1.0,
        "partial": 0.55,
        "stale": 0.35,
        "missing": 0.0,
    }.get(request.odds.dataState, 0.45)
    quality = build_market_quality_features(request.odds.snapshots)
    source_support = clamp(non_derived_count / 6, 0.35, 1.0)
    microstructure = clamp(
        0.78
        + 0.12 * quality.exchange_support
        + 0.10 * quality.liquidity_proxy
        - 0.35 * quality.sharp_retail_disagreement,
        0.35,
        1.0,
    )
    return round(clamp(data_state_quality * source_support * microstructure, 0.0, 1.0), 4)


def copy_market_reason(market: str, market_available: bool, evidence_weight: float) -> str | None:
    if not market_available:
        return None
    if evidence_weight > 0:
        return None
    gate = market_gate_config(market)
    if gate.get("copyMarketWhenFailed") is not True:
        return None
    reason = str(gate.get("reason") or "No positive chronological market-edge gate is available.")
    return f"Held to fair market baseline: {reason}"


def build_calibration_diagnostics(
    *,
    raw_winner_prediction: dict[str, float],
    winner_prediction: dict[str, float],
    raw_over_2_5: float,
    over_2_5: float,
    raw_btts: float,
    btts: float,
    effective_sample_size: float,
    market_baselines: dict[str, float | None],
    evidence_caps: dict[str, float],
    copy_market_reasons: dict[str, str | None],
    residual_diagnostics: dict[str, dict[str, object]] | None = None,
) -> dict[str, CalibrationDiagnostic]:
    top_raw = max(normalize_outcome_probabilities(raw_winner_prediction).values())
    top_calibrated = max(normalize_outcome_probabilities(winner_prediction).values())
    return {
        "winner": calibration_diagnostic(
            "winner",
            top_raw,
            top_calibrated,
            effective_sample_size,
            market_baseline=market_baselines.get("winner"),
            evidence_cap=evidence_caps.get("winner"),
            copy_market_reason=copy_market_reasons.get("winner"),
            residual_diagnostic=(residual_diagnostics or {}).get("winner"),
        ),
        "over25": calibration_diagnostic(
            "over25",
            raw_over_2_5,
            over_2_5,
            effective_sample_size,
            market_baseline=market_baselines.get("over25"),
            evidence_cap=evidence_caps.get("over25"),
            copy_market_reason=copy_market_reasons.get("over25"),
            residual_diagnostic=(residual_diagnostics or {}).get("over25"),
        ),
        "btts": calibration_diagnostic(
            "btts",
            raw_btts,
            btts,
            effective_sample_size,
            market_baseline=market_baselines.get("btts"),
            evidence_cap=evidence_caps.get("btts"),
            copy_market_reason=copy_market_reasons.get("btts"),
            residual_diagnostic=(residual_diagnostics or {}).get("btts"),
        ),
    }


def build_external_prediction_adjustment(
    request: InternalPredictRequest,
    winner_prediction: dict[str, float],
) -> dict[str, object]:
    external_prediction = request.externalPrediction
    current = normalize_outcome_probabilities(winner_prediction)
    empty = {
        "weight": 0.0,
        "agreement": 0.0,
        "external": normalize_outcome_probabilities({}),
        "winner_prediction": current,
    }
    if external_prediction is None:
        return empty

    external = normalize_outcome_probabilities(
        {
            "home": external_prediction.probabilities.home,
            "draw": external_prediction.probabilities.draw,
            "away": external_prediction.probabilities.away,
        }
    )
    if any(external[outcome] <= 0 for outcome in OUTCOME_ORDER):
        return {**empty, "external": external}

    agreement = clamp(
        1 - 0.5 * sum(abs(current[outcome] - external[outcome]) for outcome in OUTCOME_ORDER),
        0.0,
        1.0,
    )
    weight = external_prediction_weight(request, agreement)
    if weight <= 0:
        return {**empty, "agreement": agreement, "external": external}

    blended = normalize_outcome_probabilities(
        {
            outcome: current[outcome] ** (1 - weight) * external[outcome] ** weight
            for outcome in OUTCOME_ORDER
        }
    )
    return {
        "weight": weight,
        "agreement": agreement,
        "external": external,
        "winner_prediction": {
            outcome: round(blended[outcome], 4)
            for outcome in OUTCOME_ORDER
        },
    }


def external_prediction_weight(request: InternalPredictRequest, agreement: float) -> float:
    if request.externalPrediction is None:
        return 0.0

    has_fresh_live_odds = request.odds.dataState == "fresh" and has_real_market_odds(
        request, "winner"
    )
    weight = 0.02 if has_fresh_live_odds else 0.04
    if not request.odds.snapshots:
        weight = 0.05
    if request.intelligence.dataState != "fresh":
        weight += 0.005
    if agreement < 0.55:
        weight *= 0.5
    elif agreement > 0.8 and not has_fresh_live_odds:
        weight += 0.005

    return round(clamp(weight, 0.0, 0.05), 4)


def external_prediction_comparison_edges(request: InternalPredictRequest) -> dict[str, float | None]:
    comparison = request.externalPrediction.comparison if request.externalPrediction else None
    if comparison is None:
        return {"attack": None, "defense": None, "form": None}

    return {
        "attack": nullable_edge(comparison.attackHome, comparison.attackAway),
        "defense": nullable_edge(comparison.defenseHome, comparison.defenseAway),
        "form": nullable_edge(comparison.formHome, comparison.formAway),
        "strength": nullable_edge(comparison.totalHome, comparison.totalAway),
    }


def nullable_edge(home: float | None, away: float | None) -> float | None:
    if home is None or away is None:
        return None
    return round(home - away, 4)


def calibration_diagnostic(
    market: str,
    raw_probability: float,
    calibrated_probability: float,
    support_ess: float,
    *,
    market_baseline: float | None = None,
    evidence_cap: float | None = None,
    copy_market_reason: str | None = None,
    residual_diagnostic: dict[str, object] | None = None,
) -> CalibrationDiagnostic:
    skill = market_skill_signal(market, max(calibrated_probability, 1 - calibrated_probability) if market != "winner" else calibrated_probability, support_ess)
    reliability_probability = reliability_from_probability(calibrated_probability, market)
    ece = expected_calibration_error(market)
    gate = market_gate_config(market)
    return CalibrationDiagnostic(
        market=market,  # type: ignore[arg-type]
        rawProbability=round(clamp(raw_probability, 0.0, 1.0), 4),
        calibratedProbability=round(clamp(calibrated_probability, 0.0, 1.0), 4),
        reliabilityProbability=round(reliability_probability, 4),
        calibrationError=round(abs(calibrated_probability - reliability_probability), 4),
        expectedCalibrationError=round(ece, 4),
        temperature=round(market_temperature(market), 4),
        forecastBrierSkill=float(skill["forecastBrierSkill"]),
        marketEdgeSkill=float(skill["marketEdgeSkill"]),
        sampleSize=int(skill["sampleSize"]),
        effectiveSampleSize=float(skill["effectiveSampleSize"]),
        shrinkageWeight=float(skill["shrinkageWeight"]),
        gateStatus=str(gate.get("status", "failed")),
        marketBaselineProbability=round(clamp(market_baseline, 0.0, 1.0), 4) if market_baseline is not None else None,
        evidenceCap=round(clamp(evidence_cap, 0.0, 1.0), 4) if evidence_cap is not None else None,
        copyMarketReason=copy_market_reason,
        enabledResidualGroups=list(residual_diagnostic.get("enabledResidualGroups", enabled_residual_groups(market))) if residual_diagnostic else enabled_residual_groups(market),
        disabledResidualGroups=list(residual_diagnostic.get("disabledResidualGroups", [])) if residual_diagnostic else None,
        residualGateReasons=dict(residual_diagnostic.get("residualGateReasons", {})) if residual_diagnostic else None,
        residualTilt=round(float(residual_diagnostic.get("residualTilt", 0.0)), 4) if residual_diagnostic else 0.0,
        residualGroupTilts=dict(residual_diagnostic.get("residualGroupTilts", {})) if residual_diagnostic else None,
    )


def normalize_outcome_probabilities(values: dict[str, float]) -> dict[str, float]:
    total = sum(max(values.get(outcome, 0.0), 0.0) for outcome in OUTCOME_ORDER)
    if total <= 0:
        return {outcome: 1 / len(OUTCOME_ORDER) for outcome in OUTCOME_ORDER}
    return {outcome: max(values.get(outcome, 0.0), 0.0) / total for outcome in OUTCOME_ORDER}


def softmax_scores(scores: dict[str, float]) -> dict[str, float]:
    maximum = max(scores.values()) if scores else 0.0
    exponentials = {outcome: exp(score - maximum) for outcome, score in scores.items()}
    total = sum(exponentials.values()) or 1.0
    return {outcome: exponentials.get(outcome, 0.0) / total for outcome in OUTCOME_ORDER}


def rescale_top_probability(probabilities: dict[str, float], top_outcome: str, target_top: float) -> dict[str, float]:
    bounded_top = clamp(target_top, 0.001, 0.999)
    remaining_total = sum(probability for outcome, probability in probabilities.items() if outcome != top_outcome)
    if remaining_total <= 0:
        return probabilities
    return {
        outcome: bounded_top if outcome == top_outcome else probability * (1 - bounded_top) / remaining_total
        for outcome, probability in probabilities.items()
    }


def apply_historical_ratio_correction(home_lambda: float, away_lambda: float, residual: SimilarityResidual) -> tuple[float, float, float]:
    total = home_lambda + away_lambda
    if total <= 0 or residual.strength <= 0:
        return home_lambda, away_lambda, total
    ratio = (home_lambda / max(away_lambda, 0.05)) * exp(residual.ratio_shift)
    return round(total * ratio / (1 + ratio), 4), round(total / (1 + ratio), 4), round(total, 4)


def build_lineup_mixture_matrix(request: InternalPredictRequest, home_lambda: float, away_lambda: float, rho: float) -> tuple[list[list[float]], float]:
    home_weights, away_weights = lineup_scenario_weights(request.intelligence.home), lineup_scenario_weights(request.intelligence.away)
    scenario_weights = {"best_expected": (home_weights["best_expected"] + away_weights["best_expected"]) / 2, "neutral": (home_weights["neutral"] + away_weights["neutral"]) / 2, "adverse": (home_weights["adverse"] + away_weights["adverse"]) / 2}
    total_weight = sum(scenario_weights.values()) or 1.0
    weighted_matrix, total_mass = None, 0.0
    for scenario_name, weight in scenario_weights.items():
        scenario_home, scenario_away = scenario_adjusted_lambdas(request, home_lambda, away_lambda, scenario_name)
        scenario_matrix, matrix_mass = build_dixon_coles_matrix(scenario_home, scenario_away, rho)
        total_mass = max(total_mass, matrix_mass)
        weighted_matrix = add_weighted_matrix(weighted_matrix, scenario_matrix, weight / total_weight)
    return normalize_matrix(weighted_matrix or [[1.0]]), total_mass


def scenario_adjusted_lambdas(request: InternalPredictRequest, home_lambda: float, away_lambda: float, scenario_name: str) -> tuple[float, float]:
    scale = {"best_expected": 0.7, "neutral": 1.0, "adverse": 1.3}.get(scenario_name, 1.0)
    home_attack_penalty, home_defense_penalty = attacking_defensive_absence_adjustments(request.intelligence.home)
    away_attack_penalty, away_defense_penalty = attacking_defensive_absence_adjustments(request.intelligence.away)
    home_log, away_log = log(max(home_lambda, 0.2)), log(max(away_lambda, 0.15))
    home_log += (-home_attack_penalty * 0.35 + -away_defense_penalty * 0.28) * (1 / scale)
    away_log += (-away_attack_penalty * 0.35 + -home_defense_penalty * 0.28) * (1 / scale)
    if scenario_name == "adverse":
        home_log -= (1 - request.intelligence.home.lineupConfidence) * 0.08
        away_log -= (1 - request.intelligence.away.lineupConfidence) * 0.08
    elif scenario_name == "best_expected":
        home_log += request.intelligence.home.lineupConfidence * 0.02
        away_log += request.intelligence.away.lineupConfidence * 0.02
    return clamp(exp(home_log), 0.2, 4.2), clamp(exp(away_log), 0.15, 3.9)


def calculate_confidence_components(request: InternalPredictRequest, winner_prediction: dict[str, float], data_quality_score_value: float, effective_sample_size: float, historical_candidates: list[HistoricalCandidate], league: str, kickoff_at: str | None, winner_diagnostic: CalibrationDiagnostic | None = None) -> ConfidenceComponents:
    entropy = sum(-max(probability, 1e-9) * log(max(probability, 1e-9)) for probability in winner_prediction.values())
    sharpness = clamp(1 - entropy / log(3), 0.0, 1.0)
    baseline_prior = winner_outcome_prior(historical_candidates, league, kickoff_at)
    expected_resolution = expected_skill_index(winner_prediction, baseline_prior)
    skill_signal = winner_diagnostic or calibration_diagnostic("winner", max(winner_prediction.values()), max(winner_prediction.values()), effective_sample_size)
    forecast_brier_skill = clamp(
        0.78 * skill_signal.forecastBrierSkill + 0.22 * expected_resolution,
        0.0,
        1.0,
    )
    market_edge_skill = clamp(skill_signal.marketEdgeSkill, 0.0, 1.0)
    historical_coverage = ess_support_signal(effective_sample_size, ESS_TARGET)
    calibrated_reliability = reliability_from_probability(max(winner_prediction.values()), "winner")
    reliability_signal = reliability_confidence("winner")
    calibration_error = clamp(skill_signal.calibrationError, 0.0, 1.0)
    lineup_context = lineup_context_coefficient(request)
    talm_margin = temperature_adjusted_logit_margin_confidence(winner_prediction)
    reliability_confidence_signal = clamp(
        0.72 * reliability_signal + 0.28 * calibrated_reliability - 0.25 * calibration_error,
        0.0,
        1.0,
    )
    information_integrity = clamp(sqrt(max(data_quality_score_value, 0.0) * max(reliability_confidence_signal, 0.0)), 0.0, 1.0)
    support_confidence = clamp(0.35 + 0.65 * historical_coverage, 0.0, 1.0)
    idqs = clamp(forecast_brier_skill * support_confidence * lineup_context, 0.0, 1.0)
    return ConfidenceComponents(calibratedReliability=round(calibrated_reliability, 4), sharpness=round(sharpness, 4), localBrierSkill=round(forecast_brier_skill, 4), forecastBrierSkill=round(forecast_brier_skill, 4), marketEdgeSkill=round(market_edge_skill, 4), expectedResolution=round(expected_resolution, 4), reliabilityConfidence=round(reliability_confidence_signal, 4), calibrationError=round(calibration_error, 4), dataQuality=round(data_quality_score_value, 4), historicalCoverage=round(historical_coverage, 4), idqs=round(idqs, 4), talmMargin=round(talm_margin, 4), lineupContext=round(lineup_context, 4), informationIntegrity=round(information_integrity, 4))


def calculate_confidence_score(
    confidence_components: ConfidenceComponents,
    historical_odds_stability: float = 0.0,
    historical_odds_fallback_weight: float = 1.0,
) -> float:
    idqs = confidence_components.idqs or 0.0
    talm_floor = CONFIDENCE_TALM_FLOOR_WEIGHT * (confidence_components.talmMargin or 0.0)
    reliability_signal = confidence_components.reliabilityConfidence if confidence_components.reliabilityConfidence is not None else confidence_components.calibratedReliability
    information_integrity = confidence_components.informationIntegrity or clamp(sqrt(max(confidence_components.dataQuality, 0.0) * max(reliability_signal, 0.0)), 0.0, 1.0)
    base_score = max(idqs, talm_floor) * information_integrity
    historical_odds_modifier = historical_odds_confidence_modifier(
        historical_odds_stability,
        historical_odds_fallback_weight,
    )
    return clamp(base_score * historical_odds_modifier, 0.0, 1.0)


def historical_odds_confidence_modifier(
    stability: float,
    fallback_weight: float,
) -> float:
    stability_signal = clamp(stability, 0.0, 1.0)
    fallback_penalty = clamp(fallback_weight, 0.0, 1.0)
    modifier = 1.0 + 0.08 * (stability_signal - 0.5) - 0.04 * (fallback_penalty - 0.5)
    return clamp(
        modifier,
        HISTORICAL_ODDS_CONFIDENCE_MIN,
        HISTORICAL_ODDS_CONFIDENCE_MAX,
    )


def calculate_market_confidence(request: InternalPredictRequest, calibration: LeagueCalibration, confidence_components: ConfidenceComponents, confidence_score: float, winner_prediction: dict[str, float], over_2_5: float, btts: float, effective_sample_size: float, residual: SimilarityResidual, calibration_diagnostics: dict[str, CalibrationDiagnostic] | None = None) -> MarketConfidence:
    market_bundle = trusted_market_bundle(request)
    has_real_winner_odds = market_bundle_has_market(market_bundle, "winner")
    has_real_over25_odds = market_bundle_has_market(market_bundle, "over25")
    has_real_btts_odds = market_bundle_has_market(market_bundle, "btts")
    market_movement = build_market_movement_features(request.odds.snapshots)
    market_quality = build_market_quality_features(request.odds.snapshots)
    kickoff_dt = parse_iso_datetime(request.match.kickoffAt)
    goal_home_profile = weighted_history_profile(request.teamHistories.home, lambda match: match.totalGoals, GOALS_HISTORY_DECAY_DAYS, kickoff_dt)
    goal_away_profile = weighted_history_profile(request.teamHistories.away, lambda match: match.totalGoals, GOALS_HISTORY_DECAY_DAYS, kickoff_dt)
    corner_home_profile = weighted_history_profile(request.teamHistories.home, lambda match: match.totalCorners, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    corner_away_profile = weighted_history_profile(request.teamHistories.away, lambda match: match.totalCorners, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    card_home_profile = weighted_history_profile(request.teamHistories.home, lambda match: match.totalCards, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)
    card_away_profile = weighted_history_profile(request.teamHistories.away, lambda match: match.totalCards, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)

    goal_ess = support_ess(goal_home_profile.ess, goal_away_profile.ess, effective_sample_size)
    corner_ess = support_ess(corner_home_profile.ess, corner_away_profile.ess, effective_sample_size * 0.85)
    discipline_ess = support_ess(card_home_profile.ess, card_away_profile.ess, effective_sample_size * 0.75)

    goal_prior = time_decayed_binary_rate(
        request.historicalCandidates,
        lambda candidate: candidate.totalGoals is not None,
        lambda candidate: 1.0 if (candidate.totalGoals or 0) >= 3 else 0.0,
        kickoff_at=request.match.kickoffAt,
        league=request.match.league,
        default_rate=0.51,
        pseudo_count=4.0,
        min_same_league=20,
    )
    goals_diagnostic = (calibration_diagnostics or {}).get("over25")
    local_goal_skill = binary_skill_score(over_2_5, goal_prior)
    artifact_goal_skill = goals_diagnostic.forecastBrierSkill if goals_diagnostic else market_skill_signal("over25", max(over_2_5, 1 - over_2_5), goal_ess)["forecastBrierSkill"]
    goal_reliability_confidence = reliability_confidence("over25")
    goals_bss_match = clamp(0.58 * float(artifact_goal_skill) + 0.22 * local_goal_skill + 0.2 * goal_reliability_confidence, 0.0, 1.0)
    goals_support = ess_support_signal(goal_ess, ESS_TARGET)
    lineup_coefficient = lineup_context_coefficient(request)
    goals_support_confidence = clamp(0.45 + 0.55 * sqrt(goals_support), 0.0, 1.0)
    goals_confidence = clamp(goals_bss_match * goals_support_confidence * lineup_coefficient, 0.0, 0.92)
    goals_evidence_cap = (
        goals_diagnostic.evidenceCap
        if goals_diagnostic and goals_diagnostic.evidenceCap is not None
        else market_confidence_cap(
            "over25",
            max(over_2_5, 1 - over_2_5),
            market_available=has_real_over25_odds,
            support_ess=goal_ess,
            odds_quality=market_odds_quality(request),
        )
    )
    goals_evidence_cap = residual_confidence_cap(
        "over25",
        list(goals_diagnostic.enabledResidualGroups or []) if goals_diagnostic else [],
        goals_evidence_cap,
    )
    goals_confidence = min(goals_confidence, goals_evidence_cap)

    rho = clamp(calibration.rho + residual.rho_shift, -0.2, 0.15)
    sarmanov_factor = sarmanov_kernel_stability(rho, calibration.goal_sample_size, goal_ess)
    expected_log_loss = binary_log_loss(btts, reliability_from_probability(btts, "btts"))
    market_gap = market_delta(btts, market_bundle["btts_yes"])
    btts_calibration_guard = clamp(0.9 + 0.1 * reliability_confidence("btts"), 0.0, 1.0)
    btts_confidence = clamp(sarmanov_factor * (1 / (1 + expected_log_loss)) * (1 - market_gap) * btts_calibration_guard, 0.0, 0.9)
    if market_bundle["btts_yes"] <= 0:
        btts_confidence = min(btts_confidence, 0.48)
    btts_diagnostic = (calibration_diagnostics or {}).get("btts")
    btts_evidence_cap = (
        btts_diagnostic.evidenceCap
        if btts_diagnostic and btts_diagnostic.evidenceCap is not None
        else market_confidence_cap(
            "btts",
            max(btts, 1 - btts),
            market_available=has_real_btts_odds,
            support_ess=goal_ess,
            odds_quality=market_odds_quality(request),
        )
    )
    btts_evidence_cap = residual_confidence_cap(
        "btts",
        list(btts_diagnostic.enabledResidualGroups or []) if btts_diagnostic else [],
        btts_evidence_cap,
    )
    btts_confidence = min(btts_confidence, btts_evidence_cap)

    baseline_corner_vmr = calibration.corners_dispersion / max(calibration.corners_mean, 0.1)
    home_corner_stability = rolling_vmr_stability_index(request.teamHistories.home, baseline_corner_vmr)
    away_corner_stability = rolling_vmr_stability_index(request.teamHistories.away, baseline_corner_vmr)
    corners_vmr = combined_vmr(corner_home_profile, corner_away_profile, calibration.corners_mean, calibration.corners_dispersion)
    combined_corner_stability = vmr_stability_index(corners_vmr, baseline_corner_vmr)
    corner_stability = clamp((home_corner_stability + away_corner_stability + combined_corner_stability) / 3, 0.12, 1.0)
    ah_balance = asian_handicap_balance(market_bundle, winner_prediction)
    corner_support = clamp(corner_ess / ESS_CORNERS_THRESHOLD, 0.0, 1.0)
    corners_confidence = clamp(corner_stability * ah_balance * corner_support, 0.0, 0.88)

    lasso_shrinkage = lasso_shrinkage_factor(request, calibration, card_home_profile, card_away_profile)
    referee_dispersion = referee_sigma(request.match.referee, request.historicalCandidates, calibration.cards_std)
    discipline_support = clamp(discipline_ess / ESS_DISCIPLINE_THRESHOLD, 0.0, 1.0)
    cards_confidence = clamp(lasso_shrinkage * (1 / (1 + referee_dispersion)) * discipline_support, 0.0, 0.88)

    winner_evidence_cap = clamp(
        0.18
        + 0.42 * (confidence_components.forecastBrierSkill or 0.0)
        + 0.18 * confidence_components.historicalCoverage
        + 0.14 * (confidence_components.reliabilityConfidence or 0.0)
        + 0.08 * confidence_components.dataQuality,
        0.12,
        0.88,
    )
    winner_confidence = min(winner_evidence_cap, clamp(
        confidence_score
        + market_movement.confidence_adjustment
        + market_quality.market_confidence_adjustment,
        0.0,
        1.0,
    ))
    winner_diagnostic = (calibration_diagnostics or {}).get("winner")
    confidence_evidence_cap = (
        winner_diagnostic.evidenceCap
        if winner_diagnostic and winner_diagnostic.evidenceCap is not None
        else market_confidence_cap(
            "winner",
            max(winner_prediction.values()),
            market_available=has_real_winner_odds,
            support_ess=effective_sample_size,
            odds_quality=market_odds_quality(request),
        )
    )
    confidence_evidence_cap = residual_confidence_cap(
        "winner",
        list(winner_diagnostic.enabledResidualGroups or []) if winner_diagnostic else [],
        confidence_evidence_cap,
    )
    winner_confidence = min(winner_confidence, confidence_evidence_cap)
    market_disagreement_penalty = clamp(1 - market_movement.bookmaker_disagreement * 0.9, 0.75, 1.0)
    handicap_confidence = 0.0
    if market_bundle["ah_home"] > 0 and market_bundle["ah_away"] > 0:
        handicap_confidence = round(
            min(
                winner_confidence,
                clamp(0.35 + 0.45 * market_odds_quality(request) + 0.2 * confidence_components.dataQuality, 0.0, 0.86),
            )
            * market_disagreement_penalty,
            2,
        )

    return MarketConfidence(
        winner=round(winner_confidence, 2),
        goals=round(goals_confidence * market_disagreement_penalty, 2),
        btts=round(btts_confidence * market_disagreement_penalty, 2),
        corners=round(corners_confidence, 2),
        cards=round(cards_confidence, 2),
        handicap=handicap_confidence,
    )


def weighted_history_profile(matches: list[TeamEventMatch], extractor, decay_days: float, reference_dt: datetime | None) -> WeightedHistoryProfile:
    weighted_values: list[tuple[float, float]] = []
    for match in sorted_history(matches):
        value = extractor(match)
        if value is None:
            continue
        weighted_values.append((float(value), dated_exponential_weight(match.date, reference_dt, decay_days)))
    if not weighted_values:
        return WeightedHistoryProfile(0.0, 0.0, 0.0, 0)
    total_weight = sum(weight for _value, weight in weighted_values) or 1.0
    mean = sum(value * weight for value, weight in weighted_values) / total_weight
    variance = sum(weight * (value - mean) ** 2 for value, weight in weighted_values) / total_weight
    ess = effective_weighted_sample_size([weight for _value, weight in weighted_values])
    return WeightedHistoryProfile(mean=mean, variance=variance, ess=ess, sample_size=len(weighted_values))


def sorted_history(matches: list[TeamEventMatch]) -> list[TeamEventMatch]:
    return sorted(matches, key=history_sort_key, reverse=True)


def history_sort_key(match: TeamEventMatch) -> float:
    parsed = parse_iso_datetime(match.date)
    return parsed.timestamp() if parsed else float("-inf")


def support_ess(home_ess: float, away_ess: float, fallback: float) -> float:
    harmonic = harmonic_mean_positive(home_ess, away_ess)
    if harmonic > 0:
        return harmonic
    if home_ess > 0 and away_ess <= 0:
        return home_ess
    if away_ess > 0 and home_ess <= 0:
        return away_ess
    return max(fallback, 0.0)


def ess_support_signal(effective_sample_size: float, target: float) -> float:
    if target <= 0:
        return 1.0
    return clamp(1 - exp(-max(effective_sample_size, 0.0) / target), 0.0, 1.0)


def harmonic_mean_positive(left: float, right: float) -> float:
    if left > 0 and right > 0:
        return 2 * left * right / (left + right)
    return 0.0


def time_decayed_binary_rate(
    candidates: list[HistoricalCandidate],
    include_candidate,
    event_value,
    *,
    kickoff_at: str | None,
    league: str,
    default_rate: float,
    pseudo_count: float = 4.0,
    min_same_league: int = 20,
) -> float:
    usable = select_historical_candidates(
        candidates,
        league,
        include_candidate,
        min_same_league=min_same_league,
    )
    kickoff_dt = parse_iso_datetime(kickoff_at)
    prior_hits = clamp(default_rate, 0.01, 0.99) * pseudo_count
    weighted_hits = prior_hits
    total_weight = pseudo_count
    for candidate in usable:
        weight = historical_context_weight(candidate, kickoff_dt, league)
        weighted_hits += weight * clamp(float(event_value(candidate)), 0.0, 1.0)
        total_weight += weight
    return clamp(weighted_hits / max(total_weight, 1.0), 0.01, 0.99)


def binary_skill_score(probability: float, baseline_rate: float) -> float:
    baseline_brier = expected_binary_brier(baseline_rate, baseline_rate)
    if baseline_brier <= 1e-9:
        return 0.0
    model_brier = expected_binary_brier(probability, baseline_rate)
    return clamp(1 - model_brier / baseline_brier, 0.0, 1.0)


def expected_binary_brier(probability: float, event_rate: float) -> float:
    bounded_probability = clamp(probability, 0.001, 0.999)
    bounded_rate = clamp(event_rate, 0.001, 0.999)
    return bounded_rate * (1 - bounded_probability) ** 2 + (1 - bounded_rate) * bounded_probability**2


def lineup_context_coefficient(request: InternalPredictRequest) -> float:
    home_attack_penalty, _ = attacking_defensive_absence_adjustments(request.intelligence.home)
    away_attack_penalty, _ = attacking_defensive_absence_adjustments(request.intelligence.away)
    lineup_certainty = (request.intelligence.home.lineupConfidence + request.intelligence.away.lineupConfidence) / 2
    rotation_risk = (request.intelligence.home.rotationRisk + request.intelligence.away.rotationRisk) / 2
    attack_absence_penalty = max(-home_attack_penalty, 0.0) + max(-away_attack_penalty, 0.0)
    return clamp(0.68 + 0.34 * lineup_certainty - 0.16 * rotation_risk - 0.18 * attack_absence_penalty, 0.55, 1.05)


def temperature_adjusted_logit_margin_confidence(winner_prediction: dict[str, float]) -> float:
    probabilities = sorted((clamp(probability, 1e-4, 0.9999) for probability in winner_prediction.values()), reverse=True)
    if len(probabilities) < 2:
        return 0.0
    top_probability, second_probability = probabilities[0], probabilities[1]
    logit_margin = max(log(top_probability / second_probability), 0.0)
    temperature = market_temperature("winner")
    calibration_error = clamp(expected_calibration_error("winner"), 0.0, 0.35)
    margin_signal = clamp(1 - exp(-(logit_margin / temperature)), 0.0, 1.0)
    return clamp(margin_signal * (1 - calibration_error), 0.0, 1.0)


def sarmanov_kernel_stability(rho: float, goal_sample_size: int, ess_total: float) -> float:
    support = 1 - exp(-0.05 * max(goal_sample_size + ess_total, 0.0))
    dependence_penalty = clamp(1 - abs(rho) * 2.4, 0.35, 1.0)
    return clamp(support * dependence_penalty, 0.15, 0.95)


def binary_log_loss(probability: float, event_rate: float) -> float:
    bounded_probability = clamp(probability, 0.001, 0.999)
    bounded_rate = clamp(event_rate, 0.001, 0.999)
    return -(bounded_rate * log(bounded_probability) + (1 - bounded_rate) * log(1 - bounded_probability))


def market_delta(model_probability: float, market_probability: float) -> float:
    if market_probability <= 0:
        return 0.08
    return clamp(abs(model_probability - market_probability), 0.0, 0.6)


def combined_vmr(home_profile: WeightedHistoryProfile, away_profile: WeightedHistoryProfile, default_mean: float, default_variance: float) -> float:
    means = [profile.mean for profile in (home_profile, away_profile) if profile.sample_size > 0]
    variances = [profile.variance for profile in (home_profile, away_profile) if profile.sample_size > 0]
    mean = sum(means) / len(means) if means else default_mean
    variance = sum(variances) / len(variances) if variances else default_variance
    return variance / max(mean, 0.2)


def vmr_stability_index(vmr: float, baseline_vmr: float) -> float:
    if vmr <= 0 or baseline_vmr <= 0:
        return 0.25
    return clamp(exp(-abs(log(vmr / baseline_vmr))), 0.12, 1.0)


def rolling_vmr_stability_index(matches: list[TeamEventMatch], baseline_vmr: float) -> float:
    values = [float(match.totalCorners) for match in sorted_history(matches) if match.totalCorners is not None]
    if len(values) < 2 or baseline_vmr <= 0:
        return 0.25
    rolling_vmrs: list[float] = []
    for window_size in (4, 6, 8):
        rolling_vmrs.extend(rolling_window_vmrs(values, window_size))
    if not rolling_vmrs:
        rolling_vmrs = [single_series_vmr(values)]
    mean_vmr = sum(rolling_vmrs) / len(rolling_vmrs)
    deviation = sum(abs(log(max(vmr, 0.05) / baseline_vmr)) for vmr in rolling_vmrs) / len(rolling_vmrs)
    internal_volatility = sqrt(max(variance_numeric(rolling_vmrs, mean_vmr), 0.0)) / max(mean_vmr, 0.1) if len(rolling_vmrs) >= 2 else 0.0
    return clamp(exp(-(deviation + 0.75 * internal_volatility)), 0.12, 1.0)


def rolling_window_vmrs(values: list[float], window_size: int) -> list[float]:
    if len(values) < window_size:
        return []
    vmrs: list[float] = []
    for start in range(0, len(values) - window_size + 1):
        window = values[start : start + window_size]
        vmrs.append(single_series_vmr(window))
    return [vmr for vmr in vmrs if vmr > 0]


def single_series_vmr(values: list[float]) -> float:
    if not values:
        return 0.0
    mean = sum(values) / len(values)
    variance = variance_numeric(values, mean) if len(values) >= 2 else 0.0
    return variance / max(mean, 0.2)


def asian_handicap_balance(market_bundle: dict[str, float], winner_prediction: dict[str, float]) -> float:
    if market_bundle["ah_home"] > 0 and market_bundle["ah_away"] > 0:
        probability_balance = clamp(1 - abs(market_bundle["ah_home"] - market_bundle["ah_away"]), 0.2, 1.0)
    else:
        probability_balance = clamp(1 - abs(winner_prediction["home"] - winner_prediction["away"]) * 1.4, 0.2, 1.0)
    if market_bundle["ah_line"] != 0:
        line_balance = clamp(1 - abs(market_bundle["ah_line"]) / 1.5, 0.15, 1.0)
    else:
        line_balance = clamp(1 - abs(winner_prediction["home"] - winner_prediction["away"]) * 1.1, 0.2, 0.95)
    warning_penalty = 0.72 if abs(market_bundle["ah_line"]) >= 1.5 else 1.0
    return clamp((0.55 * probability_balance + 0.45 * line_balance) * warning_penalty, 0.12, 1.0)


def lasso_shrinkage_factor(request: InternalPredictRequest, calibration: LeagueCalibration, home_profile: WeightedHistoryProfile, away_profile: WeightedHistoryProfile) -> float:
    design_matrix, targets = build_cards_design_matrix(request)
    if len(targets) < 6 or not design_matrix:
        return fallback_shrinkage_factor(request, calibration, home_profile, away_profile)
    standardized_matrix = standardize_design_matrix(design_matrix)
    centered_targets = center_values(targets)
    ols_coefficients = fit_linear_coefficients(standardized_matrix, centered_targets)
    lasso_coefficients = fit_lasso_coefficients(standardized_matrix, centered_targets)
    ols_magnitude = sum(abs(value) for value in ols_coefficients)
    if ols_magnitude <= 1e-8:
        return fallback_shrinkage_factor(request, calibration, home_profile, away_profile)
    shrinkage = sum(abs(value) for value in lasso_coefficients) / ols_magnitude
    return clamp(shrinkage, 0.08, 1.0)


def build_cards_design_matrix(request: InternalPredictRequest) -> tuple[list[list[float]], list[float]]:
    rows: list[list[float]] = []
    targets: list[float] = []
    for matches, aggression in [
        (request.teamHistories.home, request.intelligence.home.teamProfile.aggressionRating),
        (request.teamHistories.away, request.intelligence.away.teamProfile.aggressionRating),
    ]:
        for match in sorted_history(matches):
            if match.cardsFor is None:
                continue
            parsed = parse_iso_datetime(match.date)
            seasonal_sin, seasonal_cos = seasonal_terms(parsed)
            rows.append(
                [
                    1.0 if match.venueSide == "home" else -1.0,
                    float(aggression),
                    float(match.cardsAgainst or 0.0),
                    float(match.shotsAgainst or 0.0),
                    float(match.goalsAgainst or 0.0),
                    seasonal_sin,
                    seasonal_cos,
                ]
            )
            targets.append(float(match.cardsFor))
    return rows, targets


def seasonal_terms(parsed: datetime | None) -> tuple[float, float]:
    if parsed is None:
        return 0.0, 0.0
    day_of_year = max(parsed.timetuple().tm_yday, 1)
    angle = 2 * 3.141592653589793 * day_of_year / 365.25
    return round(sin(angle), 6), round(cos(angle), 6)


def standardize_design_matrix(rows: list[list[float]]) -> list[list[float]]:
    if not rows:
        return []
    columns = list(zip(*rows))
    means = [sum(column) / len(column) for column in columns]
    stds = [sqrt(max(sum((value - means[index]) ** 2 for value in column) / max(len(column) - 1, 1), 1e-8)) for index, column in enumerate(columns)]
    standardized_rows: list[list[float]] = []
    for row in rows:
        standardized_rows.append(
            [
                (value - means[index]) / stds[index]
                for index, value in enumerate(row)
            ]
        )
    return standardized_rows


def center_values(values: list[float]) -> list[float]:
    if not values:
        return []
    mean = sum(values) / len(values)
    return [value - mean for value in values]


def fit_linear_coefficients(rows: list[list[float]], targets: list[float]) -> list[float]:
    if not rows or not targets:
        return []
    feature_count = len(rows[0])
    xtx = [[0.0 for _ in range(feature_count)] for _ in range(feature_count)]
    xty = [0.0 for _ in range(feature_count)]
    for row, target in zip(rows, targets):
        for left in range(feature_count):
            xty[left] += row[left] * target
            for right in range(feature_count):
                xtx[left][right] += row[left] * row[right]
    for index in range(feature_count):
        xtx[index][index] += 1e-4
    inverse = invert_matrix(xtx)
    return [sum(inverse[row][column] * xty[column] for column in range(feature_count)) for row in range(feature_count)]


def fit_lasso_coefficients(rows: list[list[float]], targets: list[float]) -> list[float]:
    if not rows or not targets:
        return []
    sample_count = len(rows)
    feature_count = len(rows[0])
    coefficients = [0.0 for _ in range(feature_count)]
    correlations = [abs(sum(rows[row][feature] * targets[row] for row in range(sample_count))) for feature in range(feature_count)]
    alpha = 0.35 * (sum(correlations) / max(len(correlations), 1))
    for _ in range(80):
        for feature in range(feature_count):
            residual_projection = 0.0
            squared_norm = 0.0
            for row_index in range(sample_count):
                partial_prediction = sum(rows[row_index][other] * coefficients[other] for other in range(feature_count) if other != feature)
                residual = targets[row_index] - partial_prediction
                residual_projection += rows[row_index][feature] * residual
                squared_norm += rows[row_index][feature] ** 2
            if squared_norm <= 1e-8:
                coefficients[feature] = 0.0
            else:
                coefficients[feature] = soft_threshold(residual_projection, alpha) / squared_norm
    return coefficients


def soft_threshold(value: float, alpha: float) -> float:
    if value > alpha:
        return value - alpha
    if value < -alpha:
        return value + alpha
    return 0.0


def fallback_shrinkage_factor(request: InternalPredictRequest, calibration: LeagueCalibration, home_profile: WeightedHistoryProfile, away_profile: WeightedHistoryProfile) -> float:
    aggression = (request.intelligence.home.teamProfile.aggressionRating + request.intelligence.away.teamProfile.aggressionRating) / 2
    base_mean = calibration.cards_mean / 2
    intensity = sum(profile.mean for profile in (home_profile, away_profile) if profile.sample_size > 0)
    if intensity <= 0:
        intensity = base_mean
    volatility = sqrt(max(home_profile.variance, 0.0)) + sqrt(max(away_profile.variance, 0.0))
    signal_to_noise = intensity / max(intensity + volatility, 0.5)
    return clamp((0.62 + 0.42 * aggression) * signal_to_noise, 0.18, 0.96)


def referee_sigma(referee: str | None, historical_candidates: list[HistoricalCandidate], default_std: float) -> float:
    if not referee:
        return clamp(default_std / 3.0, 0.2, 1.5)
    matching_cards = [float(candidate.totalCards) for candidate in historical_candidates if candidate.totalCards is not None and candidate.referee == referee]
    if len(matching_cards) < 2:
        return clamp(default_std / 3.0, 0.2, 1.5)
    mean = sum(matching_cards) / len(matching_cards)
    std = sqrt(max(variance_numeric(matching_cards, mean), 0.0))
    return clamp(std / max(default_std, 0.3), 0.1, 2.2)


def winner_outcome_prior(candidates: list[HistoricalCandidate], league: str, kickoff_at: str | None) -> dict[str, float]:
    usable = select_historical_candidates(
        candidates,
        league,
        lambda candidate: candidate.result in OUTCOME_ORDER,
        min_same_league=40,
    )
    baseline = league_baseline(league)
    prior = baseline.get("winnerPrior", DEFAULT_WINNER_PRIOR)
    kickoff_dt = parse_iso_datetime(kickoff_at)
    pseudo_count = 24.0
    counts = {outcome: float(prior.get(outcome, DEFAULT_WINNER_PRIOR[outcome])) * pseudo_count for outcome in OUTCOME_ORDER}
    for candidate in usable:
        if candidate.result in counts:
            counts[str(candidate.result)] += historical_context_weight(candidate, kickoff_dt, league)
    total = sum(counts.values()) or 1.0
    return {outcome: counts[outcome] / total for outcome in OUTCOME_ORDER}


def expected_skill_index(prediction: dict[str, float], baseline_prior: dict[str, float]) -> float:
    expected_model_brier = expected_brier_score(prediction, prediction)
    expected_baseline_brier = expected_brier_score(baseline_prior, prediction)
    if expected_baseline_brier <= 1e-9:
        return 0.0
    return clamp(1 - expected_model_brier / expected_baseline_brier, 0.0, 1.0)


def expected_brier_score(prediction: dict[str, float], outcome_distribution: dict[str, float]) -> float:
    return sum(max(outcome_distribution.get(outcome, 0.0), 0.0) * brier_score_for_outcome(prediction, outcome) for outcome in OUTCOME_ORDER)


def brier_score_for_outcome(prediction: dict[str, float], outcome: str) -> float:
    return sum((max(prediction.get(candidate_outcome, 0.0), 0.0) - (1.0 if candidate_outcome == outcome else 0.0)) ** 2 for candidate_outcome in OUTCOME_ORDER)


def get_league_calibration(candidates: list[HistoricalCandidate], league: str) -> LeagueCalibration:
    # Always computed from this request's own (pre-kickoff) candidate set. A cross-request
    # cache here would let one match's calibration window bleed into another match whose
    # kickoff predates it, which breaks chronological replays.
    return compute_league_calibration(candidates, league)


def compute_league_calibration(candidates: list[HistoricalCandidate], league: str) -> LeagueCalibration:
    baseline = league_baseline(league)
    goal_sample = [candidate for candidate in candidates if candidate.homeGoals is not None and candidate.awayGoals is not None and (candidate.league == league or len([item for item in candidates if item.league == league]) < 8)]
    corner_values = [float(candidate.totalCorners) for candidate in candidates if candidate.totalCorners is not None and (candidate.league == league or len([item for item in candidates if item.league == league and item.totalCorners is not None]) < 8)]
    card_values = [float(candidate.totalCards) for candidate in candidates if candidate.totalCards is not None and (candidate.league == league or len([item for item in candidates if item.league == league and item.totalCards is not None]) < 8)]
    corners_mean, corners_dispersion = distribution_profile(corner_values, float(baseline.get("cornersMean", 9.2)), float(baseline.get("cornersDispersion", 11.8)))
    cards_mean, cards_dispersion = distribution_profile(card_values, float(baseline.get("cardsMean", 4.4)), float(baseline.get("cardsDispersion", 6.0)))
    rho = estimate_rho_from_sample(goal_sample) if goal_sample else float(baseline.get("rho", -0.06))
    cards_std = sqrt(max(variance_numeric(card_values, cards_mean) if len(card_values) >= 2 else float(baseline.get("cardsStd", 1.4)), 0.2))
    return LeagueCalibration(rho=round(rho, 4), goal_sample_size=len(goal_sample), corners_mean=round(corners_mean, 4), corners_dispersion=round(corners_dispersion, 4), corners_sample_size=len(corner_values), cards_mean=round(cards_mean, 4), cards_dispersion=round(cards_dispersion, 4), cards_std=round(cards_std, 4), cards_sample_size=len(card_values), referee_card_boost={str(key): float(value) for key, value in baseline.get("refereeCardBoost", {}).items()})


def estimate_rho_from_sample(sample: list[HistoricalCandidate]) -> float:
    if len(sample) < 12:
        return -0.06
    home_mean, away_mean = sum(float(candidate.homeGoals) for candidate in sample) / len(sample), sum(float(candidate.awayGoals) for candidate in sample) / len(sample)
    if home_mean <= 0 or away_mean <= 0:
        return -0.06
    cells = {(0, 0): 0, (0, 1): 0, (1, 0): 0, (1, 1): 0}
    for candidate in sample:
        key = (int(candidate.homeGoals or 0), int(candidate.awayGoals or 0))
        if key in cells:
            cells[key] += 1
    observed = {key: count / len(sample) for key, count in cells.items()}
    independent = {(0, 0): poisson_probability(home_mean, 0) * poisson_probability(away_mean, 0), (0, 1): poisson_probability(home_mean, 0) * poisson_probability(away_mean, 1), (1, 0): poisson_probability(home_mean, 1) * poisson_probability(away_mean, 0), (1, 1): poisson_probability(home_mean, 1) * poisson_probability(away_mean, 1)}
    estimates = []
    if independent[(0, 0)] > 0 and home_mean * away_mean > 0:
        estimates.append((1 - observed[(0, 0)] / independent[(0, 0)]) / (home_mean * away_mean))
    if independent[(0, 1)] > 0 and home_mean > 0:
        estimates.append((observed[(0, 1)] / independent[(0, 1)] - 1) / home_mean)
    if independent[(1, 0)] > 0 and away_mean > 0:
        estimates.append((observed[(1, 0)] / independent[(1, 0)] - 1) / away_mean)
    if independent[(1, 1)] > 0:
        estimates.append(1 - observed[(1, 1)] / independent[(1, 1)])
    usable = [estimate for estimate in estimates if -0.3 <= estimate <= 0.3]
    return clamp(sum(usable) / len(usable), -0.18, 0.12) if usable else -0.06


def build_dixon_coles_matrix(home_lambda: float, away_lambda: float, rho: float) -> tuple[list[list[float]], float]:
    matrix, total_mass, max_home, max_away = [], 0.0, dynamic_goal_cap(home_lambda), dynamic_goal_cap(away_lambda)
    for home_goals in range(max_home + 1):
        row = []
        for away_goals in range(max_away + 1):
            probability = max(dixon_coles_tau(home_goals, away_goals, home_lambda, away_lambda, rho) * poisson_probability(home_lambda, home_goals) * poisson_probability(away_lambda, away_goals), 0.0)
            row.append(probability)
            total_mass += probability
        matrix.append(row)
    return ([[1.0]], 1.0) if total_mass <= 0 else (normalize_matrix(matrix), total_mass)


def dynamic_goal_cap(mean: float) -> int:
    cumulative, goals = 0.0, 0
    while cumulative < 0.999 and goals < 12:
        cumulative += poisson_probability(mean, goals)
        goals += 1
    return max(goals, 6)


def dixon_coles_tau(home_goals: int, away_goals: int, home_lambda: float, away_lambda: float, rho: float) -> float:
    if home_goals == 0 and away_goals == 0:
        return max(0.01, 1 - home_lambda * away_lambda * rho)
    if home_goals == 0 and away_goals == 1:
        return max(0.01, 1 + home_lambda * rho)
    if home_goals == 1 and away_goals == 0:
        return max(0.01, 1 + away_lambda * rho)
    if home_goals == 1 and away_goals == 1:
        return max(0.01, 1 - rho)
    return 1.0


def derive_winner_prediction(score_matrix: list[list[float]]) -> dict[str, float]:
    home = draw = away = 0.0
    for home_goals, row in enumerate(score_matrix):
        for away_goals, probability in enumerate(row):
            home += probability if home_goals > away_goals else 0.0
            draw += probability if home_goals == away_goals else 0.0
            away += probability if home_goals < away_goals else 0.0
    total = home + draw + away
    return {"home": round(home / total, 4), "draw": round(draw / total, 4), "away": round(away / total, 4)} if total > 0 else {"home": 0.3333, "draw": 0.3333, "away": 0.3334}


def derive_scoreline_prediction(
    score_matrix: list[list[float]],
    ranked_matches: list[SimilarMatch],
    historical_candidates: list[HistoricalCandidate],
    effective_sample_size: float,
) -> ScorelinePrediction:
    best = max(((probability, home_goals, away_goals) for home_goals, row in enumerate(score_matrix) for away_goals, probability in enumerate(row)), default=(1.0, 0, 0))
    calibrated_probability = calibrate_scoreline_probability(
        raw_probability=best[0],
        home_goals=best[1],
        away_goals=best[2],
        ranked_matches=ranked_matches,
        historical_candidates=historical_candidates,
        effective_sample_size=effective_sample_size,
    )
    return ScorelinePrediction(
        homeGoals=best[1],
        awayGoals=best[2],
        probability=round(calibrated_probability, 4),
    )


def calibrate_scoreline_probability(
    raw_probability: float,
    home_goals: int,
    away_goals: int,
    ranked_matches: list[SimilarMatch],
    historical_candidates: list[HistoricalCandidate],
    effective_sample_size: float,
) -> float:
    if not ranked_matches and not historical_candidates:
        return clamp(raw_probability, 0.001, 0.6)

    baseline_rate = exact_score_climatology_rate(
        historical_candidates,
        home_goals,
        away_goals,
        raw_probability,
    )
    # Keep the match-specific matrix mode as the anchor, then use historical exact-score
    # evidence to calibrate it rather than replacing it outright.
    baseline_anchor = raw_probability + 0.3 * (baseline_rate - raw_probability)
    local_rate, local_weight = similarity_weighted_exact_score_rate(
        ranked_matches,
        home_goals,
        away_goals,
        baseline_anchor,
    )
    ess_support = 1 - exp(-0.05 * max(effective_sample_size, 0.0))
    local_support = 1 - exp(-0.35 * max(local_weight, 0.0))
    calibration_weight = clamp(
        0.16 + 0.38 * ess_support + 0.24 * local_support,
        0.12,
        0.72,
    )
    calibrated = raw_probability + calibration_weight * (local_rate - raw_probability)
    return clamp(calibrated, 0.001, 0.6)


def exact_score_climatology_rate(
    historical_candidates: list[HistoricalCandidate],
    home_goals: int,
    away_goals: int,
    fallback_rate: float,
) -> float:
    observed = [
        candidate
        for candidate in historical_candidates
        if candidate.homeGoals is not None and candidate.awayGoals is not None
    ]
    if not observed:
        return clamp(fallback_rate, 0.001, 0.6)

    hits = sum(
        1.0
        for candidate in observed
        if int(candidate.homeGoals) == home_goals and int(candidate.awayGoals) == away_goals
    )
    pseudo_count = 8.0
    prior_rate = clamp(fallback_rate, 0.02, 0.2)
    rate = (hits + pseudo_count * prior_rate) / (len(observed) + pseudo_count)
    return clamp(rate, 0.001, 0.4)


def similarity_weighted_exact_score_rate(
    ranked_matches: list[SimilarMatch],
    home_goals: int,
    away_goals: int,
    fallback_rate: float,
) -> tuple[float, float]:
    if not ranked_matches:
        return clamp(fallback_rate, 0.001, 0.6), 0.0

    weighted_hits = 0.0
    total_weight = 0.0
    for match in ranked_matches:
        if match.homeGoals is None or match.awayGoals is None:
            continue
        weight = clamp(match.similarity, 0.0, 1.0) ** 1.35
        if weight <= 0:
            continue
        total_weight += weight
        if int(match.homeGoals) == home_goals and int(match.awayGoals) == away_goals:
            weighted_hits += weight

    if total_weight <= 0:
        return clamp(fallback_rate, 0.001, 0.6), 0.0

    prior_weight = 6.0
    rate = (weighted_hits + prior_weight * fallback_rate) / (total_weight + prior_weight)
    return clamp(rate, 0.001, 0.4), total_weight


def sum_matrix(score_matrix: list[list[float]], predicate) -> float:
    return sum(probability for home_goals, row in enumerate(score_matrix) for away_goals, probability in enumerate(row) if predicate(home_goals, away_goals, probability))


def build_handicap_report(request: InternalPredictRequest, score_matrix: list[list[float]]) -> HandicapReport:
    pair = preferred_handicap_pair(request.odds.snapshots)
    if pair is None:
        return HandicapReport(
            lineValue=None,
            marketAvailable=False,
            selections=[],
            note="No complete Asian handicap or spread market was available.",
        )

    home_line = pair["homeLine"]
    away_line = pair["awayLine"]
    home_probability, home_ev = handicap_probability_and_ev(score_matrix, "home", home_line, pair["homeOdds"])
    away_probability, away_ev = handicap_probability_and_ev(score_matrix, "away", away_line, pair["awayOdds"])
    home_edge = home_probability - pair["homeFair"] if pair["homeFair"] is not None else None
    away_edge = away_probability - pair["awayFair"] if pair["awayFair"] is not None else None
    return HandicapReport(
        lineValue=round(home_line, 2),
        marketAvailable=True,
        selections=[
            HandicapSelectionReport(
                selection="home",
                label=f"{request.match.homeTeam.name} {format_handicap_line(home_line)}",
                lineValue=round(home_line, 2),
                modelProbability=round(home_probability, 4),
                averageOdds=round_or_none(pair["homeOdds"], 4),
                marketFairProbability=round_or_none(pair["homeFair"], 4),
                edge=round_or_none(home_edge, 4),
                expectedValue=round_or_none(home_ev, 4),
            ),
            HandicapSelectionReport(
                selection="away",
                label=f"{request.match.awayTeam.name} {format_handicap_line(away_line)}",
                lineValue=round(away_line, 2),
                modelProbability=round(away_probability, 4),
                averageOdds=round_or_none(pair["awayOdds"], 4),
                marketFairProbability=round_or_none(pair["awayFair"], 4),
                edge=round_or_none(away_edge, 4),
                expectedValue=round_or_none(away_ev, 4),
            ),
        ],
        note="Asian handicap probabilities include push and split-line settlement effects.",
    )


def preferred_handicap_pair(snapshots) -> dict[str, float | None] | None:
    groups: dict[float, dict[str, list]] = {}
    for snapshot in snapshots:
        if snapshot.market not in {"asian_handicap", "spreads"}:
            continue
        if snapshot.selection not in {"home", "away"} or snapshot.lineValue is None:
            continue
        if not is_valid_odds(snapshot.oddsValue):
            continue
        key = round(abs(float(snapshot.lineValue)), 2)
        groups.setdefault(key, {"home": [], "away": []})[snapshot.selection].append(snapshot)

    complete = [
        (line_key, values)
        for line_key, values in groups.items()
        if values["home"] and values["away"]
    ]
    if not complete:
        return None

    line_key, values = min(complete, key=lambda item: (abs(item[0]), item[0]))
    home_line = average_numeric([float(item.lineValue) for item in values["home"] if item.lineValue is not None])
    away_line = average_numeric([float(item.lineValue) for item in values["away"] if item.lineValue is not None])
    if home_line is None:
        home_line = -line_key if line_key != 0 else 0.0
    if away_line is None:
        away_line = -home_line
    if home_line * away_line > 0 or abs(home_line - away_line) < 0.001:
        away_line = -home_line

    home_odds = average_numeric([float(item.oddsValue) for item in values["home"] if is_valid_odds(item.oddsValue)])
    away_odds = average_numeric([float(item.oddsValue) for item in values["away"] if is_valid_odds(item.oddsValue)])
    home_fair_values = [
        float(item.fairProbability)
        for item in values["home"]
        if item.fairProbability is not None and 0 <= float(item.fairProbability) <= 1
    ]
    away_fair_values = [
        float(item.fairProbability)
        for item in values["away"]
        if item.fairProbability is not None and 0 <= float(item.fairProbability) <= 1
    ]
    home_fair = average_numeric(home_fair_values)
    away_fair = average_numeric(away_fair_values)
    if home_fair is None or away_fair is None:
        fair_home, fair_away = normalize_probabilities_from_odds(home_odds, away_odds)
        home_fair = home_fair if home_fair is not None else fair_home
        away_fair = away_fair if away_fair is not None else fair_away

    return {
        "homeLine": home_line,
        "awayLine": away_line,
        "homeOdds": home_odds,
        "awayOdds": away_odds,
        "homeFair": home_fair,
        "awayFair": away_fair,
    }


def handicap_probability_and_ev(
    score_matrix: list[list[float]],
    selection: str,
    line_value: float,
    odds_value: float | None,
) -> tuple[float, float | None]:
    components = handicap_line_components(line_value)
    win_probability = 0.0
    expected_value = 0.0
    component_weight = 1 / len(components)
    for home_goals, row in enumerate(score_matrix):
        for away_goals, probability in enumerate(row):
            margin = home_goals - away_goals if selection == "home" else away_goals - home_goals
            for line in components:
                result = margin + line
                if result > 0:
                    win_probability += probability * component_weight
                    if odds_value is not None:
                        expected_value += probability * component_weight * (odds_value - 1)
                elif result == 0:
                    continue
                elif odds_value is not None:
                    expected_value -= probability * component_weight
    return clamp(win_probability, 0.0, 1.0), round(expected_value, 6) if odds_value is not None else None


def handicap_line_components(line_value: float) -> list[float]:
    doubled = line_value * 2
    if abs(doubled - round(doubled)) < 0.001:
        return [round(line_value, 2)]
    return [round(line_value - 0.25, 2), round(line_value + 0.25, 2)]


def normalize_probabilities_from_odds(home_odds: float | None, away_odds: float | None) -> tuple[float | None, float | None]:
    if not is_valid_odds(home_odds) or not is_valid_odds(away_odds):
        return None, None
    home_implied = 1 / float(home_odds)
    away_implied = 1 / float(away_odds)
    total = home_implied + away_implied
    if total <= 0:
        return None, None
    return home_implied / total, away_implied / total


def average_numeric(values: list[float]) -> float | None:
    finite = [value for value in values if isinstance(value, (int, float))]
    return sum(finite) / len(finite) if finite else None


def is_valid_odds(value: float | None) -> bool:
    return value is not None and value > 1


def round_or_none(value: float | None, digits: int) -> float | None:
    return round(value, digits) if value is not None else None


def format_handicap_line(line_value: float) -> str:
    return f"{line_value:+.2f}".rstrip("0").rstrip(".")


def calculate_corners_distribution(request: InternalPredictRequest, calibration: LeagueCalibration, effective_sample_size: float) -> tuple[float, float]:
    kickoff_dt = parse_iso_datetime(request.match.kickoffAt)
    market_bundle = current_market_bundle(request.odds.snapshots)
    weather_features = build_weather_features(request)
    set_piece_features = build_set_piece_penalty_features(request)
    tactical_features = build_tactical_matchup_features(request)
    h2h_features = build_h2h_continuity_features(request)
    open_play_features = build_open_play_set_piece_proxy_features(request)
    home_corner_for = weighted_history_profile(request.teamHistories.home, lambda match: match.cornersFor, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    home_corner_against = weighted_history_profile(request.teamHistories.home, lambda match: match.cornersAgainst, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    away_corner_for = weighted_history_profile(request.teamHistories.away, lambda match: match.cornersFor, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    away_corner_against = weighted_history_profile(request.teamHistories.away, lambda match: match.cornersAgainst, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    home_shots = weighted_history_profile(request.teamHistories.home, lambda match: match.shotsFor, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    away_shots = weighted_history_profile(request.teamHistories.away, lambda match: match.shotsFor, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    home_shots_on_target = weighted_history_profile(request.teamHistories.home, lambda match: match.shotsOnTargetFor, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)
    away_shots_on_target = weighted_history_profile(request.teamHistories.away, lambda match: match.shotsOnTargetFor, CORNERS_HISTORY_DECAY_DAYS, kickoff_dt)

    baseline_team_corners = calibration.corners_mean / 2
    home_intensity = decayed_corner_team_intensity(home_corner_for, away_corner_against, baseline_team_corners)
    away_intensity = decayed_corner_team_intensity(away_corner_for, home_corner_against, baseline_team_corners)
    recent_mean = home_intensity + away_intensity

    historical_corner_mean = time_decayed_numeric_rate(
        request.historicalCandidates,
        lambda candidate: candidate.totalCorners,
        kickoff_at=request.match.kickoffAt,
        league=request.match.league,
        default_rate=calibration.corners_mean,
        pseudo_count=8.0,
        min_same_league=20,
    )
    recent_corner_support = ess_support_signal(
        support_ess(
            home_corner_for.ess + home_corner_against.ess,
            away_corner_for.ess + away_corner_against.ess,
            effective_sample_size,
        ),
        ESS_CORNERS_THRESHOLD,
    )
    pressure_modifier = corner_pressure_modifier(home_shots, away_shots, home_shots_on_target, away_shots_on_target)
    profile_modifier = corner_profile_modifier(request)
    handicap_modifier = corner_handicap_modifier(market_bundle)
    track_one_mean = recent_mean * pressure_modifier * profile_modifier * handicap_modifier
    anchored_mean = 0.62 * historical_corner_mean + 0.38 * calibration.corners_mean
    mean = clamp(recent_corner_support * track_one_mean + (1 - recent_corner_support) * anchored_mean, 5.2, 16.5)
    mean = clamp(
        mean
        * exp(weather_features.corner_log_adjustment + set_piece_features.corner_log_adjustment + tactical_features.corner_log_adjustment
              + (0 if h2h_features.skipped else h2h_features.h2h_corner_adjustment)
              + (0 if open_play_features.skipped else open_play_features.set_piece_proxy_corner_adjustment)),
        5.2,
        16.5,
    )

    baseline_vmr = calibration.corners_dispersion / max(calibration.corners_mean, 0.1)
    empirical_vmr = mean_corner_vmr([
        home_corner_for,
        home_corner_against,
        away_corner_for,
        away_corner_against,
    ], baseline_vmr)
    historical_vmr = historical_corner_vmr(
        request.historicalCandidates,
        request.match.kickoffAt,
        request.match.league,
        baseline_vmr,
    )
    combined_vmr_signal = clamp(0.5 * empirical_vmr + 0.3 * historical_vmr + 0.2 * baseline_vmr, 1.02, 3.2)
    variance = max(mean * combined_vmr_signal, mean + 0.25)
    return round(mean, 2), round(variance, 4)


def calculate_cards_distribution(request: InternalPredictRequest, calibration: LeagueCalibration) -> CardsDistribution:
    kickoff_dt = parse_iso_datetime(request.match.kickoffAt)
    weather_features = build_weather_features(request)
    referee_profile = referee_discipline_profile(request, calibration)
    competition_features = build_competition_state_features(request)
    venue_features = build_venue_effect_features(request)
    referee_crowd_features = build_referee_crowd_penalty_features(request)
    travel_features = build_travel_load_features(request)
    tactical_features = build_tactical_matchup_features(request)
    regime_features = build_regime_state_features(request)
    h2h_features = build_h2h_continuity_features(request)
    open_play_features = build_open_play_set_piece_proxy_features(request)
    home_cards_for = weighted_history_profile(request.teamHistories.home, card_for_value, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)
    home_cards_against = weighted_history_profile(request.teamHistories.home, card_against_value, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)
    away_cards_for = weighted_history_profile(request.teamHistories.away, card_for_value, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)
    away_cards_against = weighted_history_profile(request.teamHistories.away, card_against_value, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)

    aggression = request.intelligence.home.teamProfile.aggressionRating + request.intelligence.away.teamProfile.aggressionRating
    baseline_mean = calibration.cards_mean + 1.1 * (aggression - 1.0) + 0.18 * (request.intelligence.home.rotationRisk + request.intelligence.away.rotationRisk)
    home_intensity = decayed_card_team_intensity(home_cards_for, away_cards_against, calibration.cards_mean / 2)
    away_intensity = decayed_card_team_intensity(away_cards_for, home_cards_against, calibration.cards_mean / 2)
    recent_mean = home_intensity + away_intensity
    discipline_support = ess_support_signal(
        support_ess(
            home_cards_for.ess + home_cards_against.ess,
            away_cards_for.ess + away_cards_against.ess,
            0.0,
        ),
        ESS_DISCIPLINE_THRESHOLD,
    )
    yellow_mean = discipline_support * recent_mean + (1 - discipline_support) * baseline_mean
    yellow_mean *= exp(
        referee_profile.card_log_adjustment
        + weather_features.card_log_adjustment
        + competition_features.card_log_adjustment
        + venue_features.card_log_adjustment
        + referee_crowd_features.card_log_adjustment
        + travel_features.card_log_adjustment
        + tactical_features.card_log_adjustment
        + regime_features.rotation_adjustment
        + (0 if h2h_features.skipped else h2h_features.h2h_card_adjustment)
    )
    red_card_hazard = calculate_red_card_hazard(request, calibration, referee_profile, kickoff_dt)
    total_mean = yellow_mean + 0.35 * red_card_hazard
    dispersion = calibration.cards_dispersion * (1 + clamp(red_card_hazard - 0.14, -0.05, 0.08))
    return CardsDistribution(
        total=round(clamp(total_mean, 2.0, 9.5), 2),
        dispersion=round(dispersion, 4),
        yellow_mean=round(clamp(yellow_mean, 1.8, 9.2), 2),
        red_card_hazard=round(clamp(red_card_hazard, 0.05, 0.32), 4),
        referee_card_adjustment=round(referee_profile.card_log_adjustment, 4),
        referee_sample_size=referee_profile.sample_size,
    )


def referee_discipline_profile(request: InternalPredictRequest, calibration: LeagueCalibration) -> RefereeDisciplineProfile:
    profile = request.refereeProfile
    if profile is not None and profile.sampleSize >= 5 and profile.shrinkageWeight > 0:
        card_rate = profile.cardsPerMatch
        if card_rate is None and (
            profile.yellowCardsPerMatch is not None or profile.redCardsPerMatch is not None
        ):
            card_rate = (profile.yellowCardsPerMatch or 0.0) + (profile.redCardsPerMatch or 0.0)
        if card_rate is not None:
            z_score = (card_rate - calibration.cards_mean) / max(calibration.cards_std, 0.35)
            foul_term = 0.0
            if profile.foulsPerMatch is not None:
                foul_term = clamp((profile.foulsPerMatch - 24.0) / 18.0, -0.7, 0.7)
            red_term = 0.0
            if profile.redCardsPerMatch is not None:
                red_term = clamp((profile.redCardsPerMatch - 0.16) / 0.35, -0.5, 0.8)
            shrinkage = clamp(profile.shrinkageWeight, 0.0, 0.8)
            adjustment = clamp((0.05 * z_score + 0.015 * foul_term + 0.012 * red_term) * shrinkage, -0.12, 0.12)
            return RefereeDisciplineProfile(round(adjustment, 4), profile.sampleSize, round(shrinkage, 4))

    referee = request.match.referee
    if not referee:
        return RefereeDisciplineProfile(0.0, 0, 0.0)
    matching_cards = [
        float(candidate.totalCards)
        for candidate in request.historicalCandidates
        if candidate.totalCards is not None and candidate.referee == referee
    ]
    sample_size = len(matching_cards)
    if sample_size < 2:
        return RefereeDisciplineProfile(0.0, sample_size, 0.0)
    ref_mean = sum(matching_cards) / sample_size
    z_score = (ref_mean - calibration.cards_mean) / max(calibration.cards_std, 0.35)
    shrinkage = sample_size / (sample_size + 25.0)
    if sample_size < 12:
        shrinkage *= 0.5
    adjustment = clamp(0.05 * z_score * shrinkage, -0.12, 0.12)
    return RefereeDisciplineProfile(round(adjustment, 4), sample_size, round(shrinkage, 4))


def calculate_red_card_hazard(
    request: InternalPredictRequest,
    calibration: LeagueCalibration,
    referee_profile: RefereeDisciplineProfile,
    kickoff_dt: datetime | None,
) -> float:
    baseline = 0.14
    home_red = weighted_history_profile(request.teamHistories.home, lambda match: match.redCardsFor, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)
    away_red = weighted_history_profile(request.teamHistories.away, lambda match: match.redCardsFor, CARDS_HISTORY_DECAY_DAYS, kickoff_dt)
    red_support = ess_support_signal(support_ess(home_red.ess, away_red.ess, 0.0), ESS_DISCIPLINE_THRESHOLD)
    observed_rate = 0.0
    observed_profiles = [profile for profile in (home_red, away_red) if profile.sample_size > 0]
    if observed_profiles:
        observed_rate = clamp(sum(profile.mean for profile in observed_profiles), 0.0, 0.5)
    aggression = (request.intelligence.home.teamProfile.aggressionRating + request.intelligence.away.teamProfile.aggressionRating) / 2
    ref_term = 0.24 * referee_profile.card_log_adjustment
    profile = request.refereeProfile
    if profile is not None and profile.redCardsPerMatch is not None and profile.sampleSize >= 5:
        ref_term += clamp(profile.redCardsPerMatch - baseline, -0.08, 0.12) * clamp(profile.shrinkageWeight, 0.0, 0.8)
    team_term = red_support * (observed_rate - baseline)
    aggression_term = 0.16 * (aggression - 0.5)
    return inv_logit(logit(baseline) + team_term + ref_term + aggression_term)


def decayed_card_team_intensity(cards_for: WeightedHistoryProfile, opponent_cards_against: WeightedHistoryProfile, fallback: float) -> float:
    weighted_sum = 0.0
    total_weight = 0.0
    if cards_for.sample_size > 0:
        weighted_sum += cards_for.mean * max(cards_for.ess, 1.0)
        total_weight += max(cards_for.ess, 1.0)
    if opponent_cards_against.sample_size > 0:
        weighted_sum += opponent_cards_against.mean * max(opponent_cards_against.ess, 1.0)
        total_weight += max(opponent_cards_against.ess, 1.0)
    if total_weight <= 0:
        return fallback
    return weighted_sum / total_weight


def card_for_value(match: TeamEventMatch) -> float | None:
    if match.yellowCardsFor is not None or match.redCardsFor is not None:
        return float(match.yellowCardsFor or 0.0) + float(match.redCardsFor or 0.0)
    return match.cardsFor


def card_against_value(match: TeamEventMatch) -> float | None:
    if match.yellowCardsAgainst is not None or match.redCardsAgainst is not None:
        return float(match.yellowCardsAgainst or 0.0) + float(match.redCardsAgainst or 0.0)
    return match.cardsAgainst


def logit(probability: float) -> float:
    bounded = clamp(probability, 0.001, 0.999)
    return log(bounded / (1 - bounded))


def inv_logit(value: float) -> float:
    return 1 / (1 + exp(-value))


def decayed_corner_team_intensity(corners_for: WeightedHistoryProfile, opponent_corners_against: WeightedHistoryProfile, fallback: float) -> float:
    weighted_sum = 0.0
    total_weight = 0.0
    if corners_for.sample_size > 0:
        weighted_sum += corners_for.mean * max(corners_for.ess, 1.0)
        total_weight += max(corners_for.ess, 1.0)
    if opponent_corners_against.sample_size > 0:
        weighted_sum += opponent_corners_against.mean * max(opponent_corners_against.ess, 1.0)
        total_weight += max(opponent_corners_against.ess, 1.0)
    if total_weight <= 0:
        return fallback
    return weighted_sum / total_weight


def corner_pressure_modifier(home_shots: WeightedHistoryProfile, away_shots: WeightedHistoryProfile, home_shots_on_target: WeightedHistoryProfile, away_shots_on_target: WeightedHistoryProfile) -> float:
    total_shots = sum(profile.mean for profile in (home_shots, away_shots) if profile.sample_size > 0)
    total_shots_on_target = sum(profile.mean for profile in (home_shots_on_target, away_shots_on_target) if profile.sample_size > 0)
    return clamp(0.86 + 0.015 * (total_shots - 24.0) + 0.03 * (total_shots_on_target - 8.0), 0.82, 1.2)


def corner_profile_modifier(request: InternalPredictRequest) -> float:
    profile, away_profile = request.intelligence.home.teamProfile, request.intelligence.away.teamProfile
    return clamp(
        0.92
        + 0.1 * (profile.tempoRating + away_profile.tempoRating - 1.0)
        + 0.08 * (profile.setPieceRating + away_profile.setPieceRating - 1.0)
        + 0.12 * (profile.crossingReliance + away_profile.crossingReliance - 1.0)
        + 0.04 * (profile.aerialReliance + away_profile.aerialReliance - 1.0),
        0.84,
        1.18,
    )


def corner_handicap_modifier(market_bundle: dict[str, float]) -> float:
    handicap_penalty = 0.0
    if market_bundle["ah_line"] != 0:
        handicap_penalty += min(abs(market_bundle["ah_line"]) * 0.06, 0.18)
    if market_bundle["home"] > 0 and market_bundle["away"] > 0:
        handicap_penalty += min(abs(market_bundle["home"] - market_bundle["away"]) * 0.28, 0.12)
    return clamp(1.03 - handicap_penalty, 0.82, 1.06)


def mean_corner_vmr(profiles: list[WeightedHistoryProfile], fallback: float) -> float:
    vmrs = [
        profile.variance / max(profile.mean, 0.2)
        for profile in profiles
        if profile.sample_size > 1 and profile.mean > 0
    ]
    if not vmrs:
        return fallback
    return sum(vmrs) / len(vmrs)


def historical_corner_vmr(candidates: list[HistoricalCandidate], kickoff_at: str | None, league: str, fallback: float) -> float:
    usable = select_historical_candidates(
        candidates,
        league,
        lambda candidate: candidate.totalCorners is not None,
        min_same_league=20,
    )
    kickoff_dt = parse_iso_datetime(kickoff_at)
    weighted_values: list[tuple[float, float]] = []
    for candidate in usable:
        weighted_values.append((float(candidate.totalCorners), historical_context_weight(candidate, kickoff_dt, league)))
    if len(weighted_values) < 2:
        return fallback
    total_weight = sum(weight for _value, weight in weighted_values) or 1.0
    mean = sum(value * weight for value, weight in weighted_values) / total_weight
    variance = sum(weight * (value - mean) ** 2 for value, weight in weighted_values) / total_weight
    return variance / max(mean, 0.2)


def time_decayed_numeric_rate(
    candidates: list[HistoricalCandidate],
    value_getter,
    *,
    kickoff_at: str | None,
    league: str,
    default_rate: float,
    pseudo_count: float = 4.0,
    min_same_league: int = 20,
) -> float:
    usable = select_historical_candidates(
        candidates,
        league,
        lambda candidate: value_getter(candidate) is not None,
        min_same_league=min_same_league,
    )
    kickoff_dt = parse_iso_datetime(kickoff_at)
    weighted_sum = default_rate * pseudo_count
    total_weight = pseudo_count
    for candidate in usable:
        value = value_getter(candidate)
        if value is None:
            continue
        weight = historical_context_weight(candidate, kickoff_dt, league)
        weighted_sum += weight * float(value)
        total_weight += weight
    return weighted_sum / max(total_weight, 1.0)


def rank_historical_candidates(request: InternalPredictRequest, fallback_probabilities: dict[str, float], home_form_score: float, away_form_score: float, base_home_lambda: float, base_away_lambda: float) -> tuple[list[SimilarMatch], float, SimilarityResidual]:
    estimate = build_historical_odds_evidence(request, fallback_probabilities)
    return (
        estimate.ranked_matches,
        estimate.evidence.uncertainty.effectiveSampleSize,
        SimilarityResidual(0.0, 0.0, 0.0),
    )


def compute_similarity_residual(weighted_candidates: list[tuple[float, float, float, HistoricalCandidate]], base_home_lambda: float, base_away_lambda: float, base_draw_probability: float, effective_sample_size: float) -> SimilarityResidual:
    if effective_sample_size < 20 or not weighted_candidates:
        return SimilarityResidual(0.0, 0.0, 0.0)
    total_weight = sum(weight for _ranking_distance, weight, _raw_distance, _candidate in weighted_candidates) or 1.0
    base_ratio = log((base_home_lambda + 0.2) / (base_away_lambda + 0.2))
    weighted_ratio_residual = weighted_draw_rate = 0.0
    for _ranking_distance, weight, _raw_distance, candidate in weighted_candidates:
        normalized_weight = weight / total_weight
        if candidate.homeGoals is not None and candidate.awayGoals is not None:
            weighted_ratio_residual += normalized_weight * (log((candidate.homeGoals + 0.35) / (candidate.awayGoals + 0.35)) - base_ratio)
        weighted_draw_rate += normalized_weight if candidate.result == "draw" else 0.0
    return SimilarityResidual(ratio_shift=round(clamp(weighted_ratio_residual * 0.18, -0.12, 0.12), 4), rho_shift=round(clamp((weighted_draw_rate - base_draw_probability) * 0.22, -0.06, 0.06), 4), strength=round(clamp(log(1 + effective_sample_size) / log(51), 0.0, 1.0), 4))


def contribution(key: str, label: str, side: str, value: float, effect: float, note: str | None = None) -> PredictionContribution:
    return PredictionContribution(key=key, label=label, side=side, value=round(value, 4), effect=round(effect, 4), note=note)


def distribution_profile(values: list[float], default_mean: float, default_variance: float) -> tuple[float, float]:
    if not values:
        return default_mean, default_variance
    mean = sum(values) / len(values)
    variance = variance_numeric(values, mean) if len(values) >= 2 else default_variance
    return mean, max(variance, 0.2)


def variance_numeric(values: list[float], mean: float) -> float:
    return 0.0 if len(values) < 2 else sum((value - mean) ** 2 for value in values) / (len(values) - 1)


def standardize_vectors(rows: list[list[float]], current_vector: list[float], feature_weights: list[float] | None = None) -> tuple[list[list[float]], list[float]]:
    means = [sum(column) / len(column) for column in zip(*rows)]
    stds = [sqrt(max(sum((value - mean) ** 2 for value in column) / max(len(column) - 1, 1), 1e-8)) for column, mean in zip(zip(*rows), means)]
    weights = feature_weights or [1.0 for _ in means]
    standardized_rows = [
        [((value - means[index]) / stds[index]) * weights[index] for index, value in enumerate(row)]
        for row in rows
    ]
    standardized_current = [
        ((value - means[index]) / stds[index]) * weights[index]
        for index, value in enumerate(current_vector)
    ]
    return standardized_rows, standardized_current


def inverse_covariance_matrix(rows: list[list[float]]) -> list[list[float]]:
    if not rows:
        return [[1.0]]
    dimension = len(rows[0])
    if len(rows) == 1:
        return [[1.0 if i == j else 0.0 for j in range(dimension)] for i in range(dimension)]
    covariance = [[0.0 for _ in range(dimension)] for _ in range(dimension)]
    for row in rows:
        for left in range(dimension):
            for right in range(dimension):
                covariance[left][right] += row[left] * row[right]
    denominator = max(len(rows) - 1, 1)
    avg_var = max(sum(covariance[index][index] / denominator for index in range(dimension)) / dimension, 1e-3)
    for left in range(dimension):
        for right in range(dimension):
            covariance[left][right] = covariance[left][right] / denominator
            covariance[left][right] = 0.8 * covariance[left][right] + (0.2 * avg_var if left == right else 0.0)
    return invert_matrix(covariance)


def invert_matrix(matrix: list[list[float]]) -> list[list[float]]:
    size = len(matrix)
    augmented = [[float(value) for value in row] + [1.0 if row_index == column_index else 0.0 for column_index in range(size)] for row_index, row in enumerate(matrix)]
    for pivot_index in range(size):
        pivot = augmented[pivot_index][pivot_index]
        if abs(pivot) < 1e-10:
            swap_index = next((candidate for candidate in range(pivot_index + 1, size) if abs(augmented[candidate][pivot_index]) > 1e-10), None)
            if swap_index is None:
                return [[1.0 if i == j else 0.0 for j in range(size)] for i in range(size)]
            augmented[pivot_index], augmented[swap_index] = augmented[swap_index], augmented[pivot_index]
            pivot = augmented[pivot_index][pivot_index]
        augmented[pivot_index] = [value / pivot for value in augmented[pivot_index]]
        for row_index in range(size):
            if row_index != pivot_index:
                multiplier = augmented[row_index][pivot_index]
                augmented[row_index] = [value - multiplier * pivot_value for value, pivot_value in zip(augmented[row_index], augmented[pivot_index])]
    return [row[size:] for row in augmented]


def mahalanobis_distance(current_vector: list[float], candidate_vector: list[float], inverse_covariance: list[list[float]]) -> float:
    diff = [left - right for left, right in zip(current_vector, candidate_vector)]
    transformed = [sum(inverse_covariance[row][column] * diff[column] for column in range(len(diff))) for row in range(len(diff))]
    return sqrt(max(sum(diff[index] * transformed[index] for index in range(len(diff))), 0.0))


def effective_weighted_sample_size(weights: list[float]) -> float:
    positive = [weight for weight in weights if weight > 0]
    return 0.0 if not positive else (sum(positive) ** 2) / sum(weight * weight for weight in positive)


def recency_decay(candidate_date: str | None, current_kickoff: datetime | None) -> float:
    candidate_dt = utc_comparable(parse_iso_datetime(candidate_date))
    kickoff_dt = utc_comparable(current_kickoff)
    if candidate_dt is None or kickoff_dt is None:
        return 0.68
    if candidate_dt > kickoff_dt:
        return 0.0
    return clamp(exp(-max((kickoff_dt - candidate_dt).days, 0) / 540), 0.02, 1.0)


def dated_exponential_weight(candidate_date: str | None, reference_dt: datetime | None, decay_days: float, fallback: float = 0.75) -> float:
    candidate_dt = utc_comparable(parse_iso_datetime(candidate_date))
    reference = utc_comparable(reference_dt)
    if candidate_dt is None or reference is None or decay_days <= 0:
        return fallback
    if candidate_dt > reference:
        return 0.0
    days_elapsed = max((reference - candidate_dt).total_seconds() / 86400, 0.0)
    return clamp(exp(-(days_elapsed / decay_days)), 0.02, 1.0)


def select_historical_candidates(
    candidates: list[HistoricalCandidate],
    league: str,
    include_candidate,
    *,
    min_same_league: int,
) -> list[HistoricalCandidate]:
    same_league = [
        candidate
        for candidate in candidates
        if include_candidate(candidate) and candidate.league == league
    ]
    cross_league = [
        candidate
        for candidate in candidates
        if include_candidate(candidate) and candidate.league != league
    ]
    return same_league + cross_league


def time_decay_weight(candidate_date: str | None, kickoff_dt: datetime | None) -> float:
    candidate_dt = utc_comparable(parse_iso_datetime(candidate_date))
    reference = utc_comparable(kickoff_dt)
    if candidate_dt is None or reference is None:
        return 0.75
    if candidate_dt > reference:
        return 0.0
    return exp(-max((reference - candidate_dt).days, 0) / 540)


def historical_context_weight(candidate: HistoricalCandidate, kickoff_dt: datetime | None, league: str) -> float:
    return time_decay_weight(candidate.date, kickoff_dt) * league_priority_multiplier(candidate.league, league)


def league_priority_multiplier(candidate_league: str, target_league: str) -> float:
    return 1.32 if candidate_league == target_league else 1.0


def parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def add_weighted_matrix(base_matrix: list[list[float]] | None, add_matrix: list[list[float]], weight: float) -> list[list[float]]:
    if base_matrix is None:
        return [[value * weight for value in row] for row in add_matrix]
    max_rows = max(len(base_matrix), len(add_matrix))
    max_cols = max(max((len(row) for row in base_matrix), default=0), max((len(row) for row in add_matrix), default=0))
    result = [[0.0 for _ in range(max_cols)] for _ in range(max_rows)]
    for row_index in range(max_rows):
        for column_index in range(max_cols):
            result[row_index][column_index] = (base_matrix[row_index][column_index] if row_index < len(base_matrix) and column_index < len(base_matrix[row_index]) else 0.0) + (add_matrix[row_index][column_index] if row_index < len(add_matrix) and column_index < len(add_matrix[row_index]) else 0.0) * weight
    return result


def normalize_matrix(matrix: list[list[float]]) -> list[list[float]]:
    total = sum(sum(row) for row in matrix)
    return [[1.0]] if total <= 0 else [[value / total for value in row] for row in matrix]


def poisson_probability(mean: float, goals: int) -> float:
    return (1.0 if goals == 0 else 0.0) if mean <= 0 else exp(goals * log(mean) - mean - lgamma(goals + 1))

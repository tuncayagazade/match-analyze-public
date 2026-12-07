from dataclasses import dataclass
from datetime import datetime, timezone
from math import exp, log, log1p, sqrt

from ml_app.models import (
    H2HContext,
    HistoricalSummary,
    InternalPredictRequest,
    OddsSnapshot,
    SimilarMatch,
    TeamEventMatch,
    TeamFormSnapshot,
    TeamIntelligenceSnapshot,
)
from ml_app.services.artifacts import market_evidence_weight
from ml_app.services.market_math import consensus_devig_from_implied

ATTACK_POSITIONS = {"ST", "Winger", "CM", "AM"}
SHORT_REST_THRESHOLD_DAYS = 2
LEAGUE_AVG_HOME_XG = 1.45
LEAGUE_AVG_AWAY_XG = 1.15
EARLY_KICKOFF_HOUR = 13.0
LATE_KICKOFF_HOUR = 19.5
EARLY_KICKOFF_GOAL_LOG = log(0.975)
LATE_KICKOFF_HOME_LOG = log(1.03)
EASTWARD_CARD_LOG = log(1.05)


@dataclass(frozen=True)
class WeatherFeatures:
    confidence: float = 0.0
    heat_stress: float = 0.0
    cold_stress: float = 0.0
    wind_disruption: float = 0.0
    pitch_wetness: float = 0.0
    altitude_stress: float = 0.0
    goal_log_adjustment: float = 0.0
    corner_log_adjustment: float = 0.0
    card_log_adjustment: float = 0.0


@dataclass(frozen=True)
class MarketMovementFeatures:
    movement_strength: float = 0.0
    bookmaker_disagreement: float = 0.0
    momentum_home: float = 0.0
    momentum_draw: float = 0.0
    momentum_away: float = 0.0
    lambda_ratio_adjustment: float = 0.0
    confidence_adjustment: float = 0.0


@dataclass(frozen=True)
class MarketQualityFeatures:
    sharp_home: float | None = None
    sharp_draw: float | None = None
    sharp_away: float | None = None
    retail_home: float | None = None
    retail_draw: float | None = None
    retail_away: float | None = None
    sharp_retail_disagreement: float = 0.0
    exchange_support: float = 0.0
    liquidity_proxy: float = 0.0
    market_confidence_adjustment: float = 0.0


@dataclass(frozen=True)
class MarketSurpriseV2Features:
    home_win: float = 0.0
    away_win: float = 0.0
    home_draw: float = 0.0
    away_draw: float = 0.0
    support: float = 0.0


@dataclass(frozen=True)
class CrowdPressureFeatures:
    home_edge_multiplier: float = 1.0
    occupancy_pct: float | None = None
    attendance: int | None = None
    neutralized: bool = False
    restriction: str | None = None
    skipped: bool = True


@dataclass(frozen=True)
class ExpectedXiDelta:
    attack_delta: float = 0.0
    defense_delta: float = 0.0
    goalkeeper_delta: float = 0.0
    total_delta: float = 0.0
    confidence: float = 0.0


@dataclass(frozen=True)
class CompetitionStateFeatures:
    state_edge: float = 0.0
    goal_log_adjustment: float = 0.0
    card_log_adjustment: float = 0.0
    home_log_adjustment: float = 0.0
    away_log_adjustment: float = 0.0


@dataclass(frozen=True)
class VenueEffectFeatures:
    home_edge: float = 0.0
    card_log_adjustment: float = 0.0
    support: float = 0.0
    crowd_home_edge_multiplier: float = 1.0
    crowd_neutralized: bool = False


@dataclass(frozen=True)
class SetPiecePenaltyFeatures:
    goal_log_adjustment: float = 0.0
    corner_log_adjustment: float = 0.0
    penalty_goal_adjustment: float = 0.0
    penalty_home_bias: float = 0.0


@dataclass(frozen=True)
class XgResultsReversionFeatures:
    edge: float = 0.0
    goal_log_adjustment: float = 0.0
    confidence: float = 0.0
    home_log_adjustment: float = 0.0
    away_log_adjustment: float = 0.0


@dataclass(frozen=True)
class RefereeCrowdPenaltyFeatures:
    penalty_goal_adjustment: float = 0.0
    home_bias_adjustment: float = 0.0
    card_log_adjustment: float = 0.0
    crowd_bias_adjustment: float = 0.0
    var_penalty_adjustment: float = 0.0
    penalty_confidence: float = 0.0


@dataclass(frozen=True)
class TravelLoadFeatures:
    travel_stress_index: float = 0.0
    congestion_index: float = 0.0
    time_zones_crossed: float | None = None
    eastward_hours: float | None = None
    away_log_adjustment: float = 0.0
    home_log_adjustment: float = 0.0
    goal_log_adjustment: float = 0.0
    card_log_adjustment: float = 0.0
    kickoff_goal_log_adjustment: float = 0.0
    kickoff_home_log_adjustment: float = 0.0
    eastward_card_log_adjustment: float = 0.0


@dataclass(frozen=True)
class TacticalMatchupFeatures:
    style_edge: float = 0.0
    goal_log_adjustment: float = 0.0
    corner_log_adjustment: float = 0.0
    card_log_adjustment: float = 0.0
    confidence: float = 0.0


@dataclass(frozen=True)
class RegimeStateFeatures:
    instability_index: float = 0.0
    goal_log_adjustment: float = 0.0
    rotation_adjustment: float = 0.0


@dataclass(frozen=True)
class H2HContinuityFeatures:
    h2h_continuity_confidence: float = 0.0
    h2h_goal_adjustment: float = 0.0
    h2h_corner_adjustment: float = 0.0
    h2h_card_adjustment: float = 0.0
    h2h_winner_edge: float = 0.0
    skipped: bool = True


@dataclass(frozen=True)
class OpenPlaySetPieceFeatures:
    open_play_goal_adjustment: float = 0.0
    set_piece_proxy_goal_adjustment: float = 0.0
    set_piece_proxy_corner_adjustment: float = 0.0
    set_piece_proxy_confidence: float = 0.0
    split_confidence: float = 0.0
    skipped: bool = True


@dataclass(frozen=True)
class GoalkeeperProxyFeatures:
    home_quality_proxy: float = 0.5
    away_quality_proxy: float = 0.5
    home_data_confidence: float = 0.0
    away_data_confidence: float = 0.0
    home_lambda_adjustment: float = 0.0
    away_lambda_adjustment: float = 0.0
    skipped: bool = True


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def average(values: list[float]) -> float:
    if not values:
        return 0.0
    return round(sum(values) / len(values), 4)


def dedupe(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))


def get_form_snapshot(
    request: InternalPredictRequest, side: str
) -> TeamFormSnapshot | None:
    for form in request.match.form:
        if form.homeAwayFlag == side:
            return form
    return None


def summarize_historical_matches(matches: list[SimilarMatch]) -> HistoricalSummary:
    sample_size = len(matches)
    if sample_size == 0:
        return HistoricalSummary(
            sampleSize=0,
            homeWinRate=0.0,
            drawRate=0.0,
            awayWinRate=0.0,
            avgTotalGoals=0.0,
            avgTotalCorners=0.0,
            avgTotalCards=0.0,
        )

    home_wins = sum(1 for match in matches if match.result == "home")
    draws = sum(1 for match in matches if match.result == "draw")
    away_wins = sum(1 for match in matches if match.result == "away")

    total_goals = [match.totalGoals for match in matches if match.totalGoals is not None]
    total_corners = [match.totalCorners for match in matches if match.totalCorners is not None]
    total_cards = [match.totalCards for match in matches if match.totalCards is not None]

    return HistoricalSummary(
        sampleSize=sample_size,
        homeWinRate=round(home_wins / sample_size, 4),
        drawRate=round(draws / sample_size, 4),
        awayWinRate=round(away_wins / sample_size, 4),
        avgTotalGoals=average(total_goals),
        avgTotalCorners=average(total_corners),
        avgTotalCards=average(total_cards),
    )


def determine_odds_basis(request: InternalPredictRequest) -> str:
    if not request.odds.snapshots:
        return "live"
    market_bundle = trusted_market_bundle(request.odds.snapshots)
    return (
        "live"
        if any(
            market_bundle_has_market(market_bundle, market)
            for market in ("winner", "over25", "btts", "handicap")
        )
        else "derived"
    )


def detect_derived_blocks(request: InternalPredictRequest) -> list[str]:
    derived_blocks: list[str] = []
    if request.match.form and any(
        (item.xgSource or "derived-goals") != "provider" for item in request.match.form
    ):
        derived_blocks.append("form")
    if any(
        snapshot.source.startswith("derived-") or (snapshot.phase or "") == "derived"
        for snapshot in request.odds.snapshots
    ):
        derived_blocks.append("odds")
    return dedupe(derived_blocks)


def build_h2h_continuity_features(request: InternalPredictRequest) -> H2HContinuityFeatures:
    h2h = request.h2hContext
    if h2h is None or h2h.sampleSize < 4 or h2h.overallConfidence < 0.35:
        return H2HContinuityFeatures(skipped=True)

    gate = build_market_residual_gate(request)
    if gate < 0.05:
        return H2HContinuityFeatures(skipped=True)

    h2h_confidence = clamp(h2h.overallConfidence * gate, 0.0, 0.7)
    if h2h_confidence < 0.2:
        return H2HContinuityFeatures(skipped=True)

    if h2h.recencyDays is not None and h2h.recencyDays > 365:
        h2h_confidence *= 0.5
    if h2h.sameCompetitionSupport < 0.5:
        h2h_confidence *= 0.65
    if h2h.teamIdentityConfidence < 0.65:
        h2h_confidence *= 0.7
    if h2h.squadRegimeContinuityConfidence < 0.4:
        h2h_confidence *= 0.6

    total_matches = h2h.homeWins + h2h.awayWins + h2h.draws
    if total_matches <= 0:
        return H2HContinuityFeatures(skipped=True)

    avg_home = h2h.avgHomeGoals if h2h.avgHomeGoals is not None else 1.4
    avg_away = h2h.avgAwayGoals if h2h.avgAwayGoals is not None else 1.1
    h2h_goal_adjustment = clamp((avg_home + avg_away - 2.5) * 0.06 * h2h_confidence, -0.03, 0.03)
    h2h_corner_adjustment = clamp(
        ((h2h.avgTotalCorners or 10.0) - 10.0) * 0.04 * h2h_confidence, -0.04, 0.04
    )
    h2h_card_adjustment = clamp(
        ((h2h.avgTotalCards or 4.5) - 4.5) * 0.04 * h2h_confidence, -0.03, 0.03
    )
    h2h_winner_edge = 0.0
    home_share = h2h.homeH2hGoalShare if h2h.homeH2hGoalShare is not None else 0.5
    if h2h_confidence >= 0.35:
        h2h_winner_edge = clamp((home_share - 0.5) * 0.04 * h2h_confidence, -0.015, 0.015)

    has_nonzero = any(
        abs(value) > 0.0001
        for value in [h2h_goal_adjustment, h2h_corner_adjustment, h2h_card_adjustment, h2h_winner_edge]
    )
    return H2HContinuityFeatures(
        h2h_continuity_confidence=round(h2h_confidence, 4),
        h2h_goal_adjustment=round(h2h_goal_adjustment, 4),
        h2h_corner_adjustment=round(h2h_corner_adjustment, 4),
        h2h_card_adjustment=round(h2h_card_adjustment, 4),
        h2h_winner_edge=round(h2h_winner_edge, 4),
        skipped=not has_nonzero,
    )


def build_open_play_set_piece_proxy_features(request: InternalPredictRequest) -> OpenPlaySetPieceFeatures:
    gate = build_market_residual_gate(request)
    home_profile = request.intelligence.home.teamProfile
    away_profile = request.intelligence.away.teamProfile

    set_piece_strength = (
        home_profile.setPieceRating + away_profile.setPieceRating
        + 0.3 * (home_profile.aerialReliance + away_profile.aerialReliance)
        + 0.2 * (home_profile.crossingReliance + away_profile.crossingReliance)
    ) / 2.6

    open_play_ratio = clamp(0.75 - 0.15 * (set_piece_strength - 0.5), 0.55, 0.85)
    set_piece_ratio = 1 - open_play_ratio

    confidence = clamp(
        0.50
        + 0.25 * (home_profile.setPieceRating - 0.5)
        + 0.25 * (away_profile.setPieceRating - 0.5),
        0.0,
        0.8,
    )

    total_samples = 0
    for history in [request.teamHistories.home, request.teamHistories.away]:
        for match in history:
            if match.shotsFor is not None and match.shotsOnTargetFor is not None:
                total_samples += 1
    event_confidence = clamp(total_samples / 16, 0.0, 1.0)
    split_confidence = clamp(confidence * event_confidence * gate, 0.0, 0.65)

    if split_confidence < 0.1:
        return OpenPlaySetPieceFeatures(skipped=True)

    set_piece_goal = clamp((set_piece_strength - 0.5) * 0.035 * split_confidence, -0.02, 0.03)
    open_play_goal = clamp(-set_piece_goal * 0.4, -0.015, 0.015)
    set_piece_corner = clamp(
        (home_profile.crossingReliance + away_profile.crossingReliance - 1.0) * 0.04 * split_confidence,
        -0.03,
        0.04,
    )
    set_piece_confidence = round(confidence, 4)

    return OpenPlaySetPieceFeatures(
        open_play_goal_adjustment=round(open_play_goal, 4),
        set_piece_proxy_goal_adjustment=round(set_piece_goal, 4),
        set_piece_proxy_corner_adjustment=round(set_piece_corner, 4),
        set_piece_proxy_confidence=set_piece_confidence,
        split_confidence=round(split_confidence, 4),
        skipped=False,
    )


def build_feature_summary(
    request: InternalPredictRequest,
    *,
    historical_summary: HistoricalSummary,
    home_form_score: float,
    away_form_score: float,
    ranked_matches: list[SimilarMatch],
    effective_sample_size: float,
    home_lambda: float,
    away_lambda: float,
    market_blend_weight: float = 0.0,
    historical_correction_applied: bool = False,
    historical_correction_strength: float = 0.0,
    calibrated_reliability: float = 0.5,
    data_quality_score: float = 0.5,
    historical_evidence_strength: float = 0.0,
    historical_fallback_weight: float = 1.0,
    historical_devig_method: str | None = None,
    historical_bandwidth: float = 0.0,
) -> dict[str, float | int | str | list[str] | bool]:
    odds_basis = determine_odds_basis(request)
    similarity_basis = "live_odds" if odds_basis == "live" else "derived_odds"
    market_bundle = current_market_bundle(request.odds.snapshots)
    home_fair = market_bundle["home"]
    draw_fair = market_bundle["draw"]
    away_fair = market_bundle["away"]
    missing_blocks = detect_missing_blocks(
        request=request,
        market_triplet=(home_fair, draw_fair, away_fair),
        historical_summary=historical_summary,
    )
    derived_blocks = detect_derived_blocks(request)
    historical_edge = round(
        0.12 * (historical_summary.homeWinRate - historical_summary.awayWinRate), 4
    )
    agreement_signals = determine_agreement_signals(
        home_form_score=home_form_score,
        away_form_score=away_form_score,
        historical_edge=historical_edge,
        market_triplet=(home_fair, draw_fair, away_fair),
    )

    short_rest_home = (
        request.intelligence.home.restDays is not None
        and request.intelligence.home.restDays <= SHORT_REST_THRESHOLD_DAYS
    )
    short_rest_away = (
        request.intelligence.away.restDays is not None
        and request.intelligence.away.restDays <= SHORT_REST_THRESHOLD_DAYS
    )
    rest_edge = (
        -0.06
        if short_rest_home and not short_rest_away
        else 0.06
        if short_rest_away and not short_rest_home
        else 0.0
    )
    motivation_edge = round(
        clamp(
            (request.intelligence.home.motivation - request.intelligence.away.motivation)
            * 0.04,
            -0.08,
            0.08,
        ),
        4,
    )
    weather_features = build_weather_features(request)
    market_movement = build_market_movement_features(request.odds.snapshots)
    market_quality = build_market_quality_features(request.odds.snapshots)
    market_gate = build_market_residual_gate(request)
    competition_features = build_competition_state_features(request)
    venue_features = build_venue_effect_features(request)
    crowd_features = build_crowd_pressure_features(request)
    set_piece_features = build_set_piece_penalty_features(request)
    xg_reversion_features = build_xg_results_reversion_features(request)
    referee_crowd_features = build_referee_crowd_penalty_features(request)
    home_xi_delta = build_expected_xi_delta(request.intelligence.home)
    away_xi_delta = build_expected_xi_delta(request.intelligence.away)
    referee_profile = request.refereeProfile
    travel_features = build_travel_load_features(request)
    tactical_features = build_tactical_matchup_features(request)
    regime_features = build_regime_state_features(request)
    h2h_features = build_h2h_continuity_features(request)
    open_play_features = build_open_play_set_piece_proxy_features(request)
    gk_features = build_goalkeeper_proxy_features(request)
    skipped_signals: list[str] = []
    if h2h_features.skipped and request.h2hContext is None:
        skipped_signals.append("h2h_no_data")
    elif h2h_features.skipped:
        skipped_signals.append("h2h_low_confidence")
    if open_play_features.skipped:
        skipped_signals.append("open_play_set_piece_low_confidence")
    if request.match.weather is None or request.match.weather.venueCapacity is None:
        skipped_signals.append("venue_capacity_missing")
    if request.match.weather is None or request.match.weather.venueSurface is None:
        skipped_signals.append("venue_surface_missing")
    if request.match.weather is None or request.match.weather.attendance is None:
        skipped_signals.append("crowd_attendance_missing")
    if request.match.weather is None or request.match.weather.venueCapacity is None:
        skipped_signals.append("crowd_capacity_missing")
    if request.match.kickoffLocalHour is None:
        skipped_signals.append("kickoff_local_hour_missing")
    if travel_features.time_zones_crossed is None or travel_features.eastward_hours is None:
        skipped_signals.append("timezone_travel_missing")

    return {
        "historicalMatchCount": historical_summary.sampleSize,
        "missingBlocks": missing_blocks,
        "derivedBlocks": derived_blocks,
        "agreementSignals": agreement_signals,
        "sourceState": request.match.source.dataState,
        "oddsBasis": odds_basis,
        "similarityBasis": similarity_basis,
        "homeFormScore": round(home_form_score, 4),
        "awayFormScore": round(away_form_score, 4),
        "homeAvailabilityPenalty": request.intelligence.home.availabilityPenalty,
        "awayAvailabilityPenalty": request.intelligence.away.availabilityPenalty,
        "homeRotationRisk": request.intelligence.home.rotationRisk,
        "awayRotationRisk": request.intelligence.away.rotationRisk,
        "restEdge": round(rest_edge, 4),
        "motivationEdge": motivation_edge,
        "competitionStateEdge": round(competition_features.state_edge, 4),
        "competitionGoalsAdjustment": round(competition_features.goal_log_adjustment, 4),
        "historicalEdge": historical_edge,
        "oddsEdge": round(home_fair - away_fair, 4),
        "avgHomeImpliedProbability": home_fair,
        "avgDrawImpliedProbability": draw_fair,
        "avgAwayImpliedProbability": away_fair,
        "effectiveSampleSize": round(effective_sample_size, 4),
        "homeLambda": round(home_lambda, 4),
        "awayLambda": round(away_lambda, 4),
        "topHistoricalCount": len(ranked_matches),
        "marketBlendWeight": round(market_blend_weight, 4),
        "historicalCorrectionApplied": historical_correction_applied,
        "historicalCorrectionStrength": round(historical_correction_strength, 4),
        "calibratedReliability": round(calibrated_reliability, 4),
        "dataQualityScore": round(data_quality_score, 4),
        "historicalEvidenceStrength": round(historical_evidence_strength, 4),
        "historicalFallbackWeight": round(historical_fallback_weight, 4),
        "historicalDevigMethod": historical_devig_method,
        "historicalBandwidth": round(historical_bandwidth, 4),
        "weatherConfidence": round(weather_features.confidence, 4),
        "weatherGoalAdjustment": round(weather_features.goal_log_adjustment, 4),
        "weatherCornerAdjustment": round(weather_features.corner_log_adjustment, 4),
        "weatherCardAdjustment": round(weather_features.card_log_adjustment, 4),
        "venueHomeEdge": round(venue_features.home_edge, 4),
        "venueCardsAdjustment": round(venue_features.card_log_adjustment, 4),
        "attendance": crowd_features.attendance,
        "occupancyPct": round(crowd_features.occupancy_pct, 4)
        if crowd_features.occupancy_pct is not None
        else None,
        "crowdHomeEdgeMultiplier": round(crowd_features.home_edge_multiplier, 4),
        "crowdNeutralized": crowd_features.neutralized,
        "kickoffLocalHour": round(request.match.kickoffLocalHour, 2)
        if request.match.kickoffLocalHour is not None
        else None,
        "kickoffGoalsAdjustment": round(travel_features.kickoff_goal_log_adjustment, 4),
        "kickoffHomeAdjustment": round(travel_features.kickoff_home_log_adjustment, 4),
        "setPieceGoalAdjustment": round(set_piece_features.goal_log_adjustment, 4),
        "setPieceCornerAdjustment": round(set_piece_features.corner_log_adjustment, 4),
        "penaltyGoalAdjustment": round(set_piece_features.penalty_goal_adjustment, 4),
        "marketResidualGate": round(market_gate, 4),
        "refereeFoulsPerMatch": round(referee_profile.foulsPerMatch, 4)
        if referee_profile and referee_profile.foulsPerMatch is not None
        else None,
        "refereePenaltiesPerMatch": round(referee_profile.penaltiesPerMatch, 4)
        if referee_profile and referee_profile.penaltiesPerMatch is not None
        else None,
        "refereeHomeBiasAdjustment": round(referee_crowd_features.home_bias_adjustment, 4),
        "xgResultsReversionEdge": round(xg_reversion_features.edge, 4),
        "xgResultsGoalsAdjustment": round(xg_reversion_features.goal_log_adjustment, 4),
        "xgResultsConfidence": round(xg_reversion_features.confidence, 4),
        "refereeCrowdBiasAdjustment": round(referee_crowd_features.crowd_bias_adjustment, 4),
        "varPenaltyAdjustment": round(referee_crowd_features.var_penalty_adjustment, 4),
        "refereePenaltyConfidence": round(referee_crowd_features.penalty_confidence, 4),
        "marketMovementStrength": round(market_movement.movement_strength, 4),
        "bookmakerDisagreement": round(market_movement.bookmaker_disagreement, 4),
        "sharpConsensusHome": market_quality.sharp_home,
        "sharpConsensusDraw": market_quality.sharp_draw,
        "sharpConsensusAway": market_quality.sharp_away,
        "retailConsensusHome": market_quality.retail_home,
        "retailConsensusDraw": market_quality.retail_draw,
        "retailConsensusAway": market_quality.retail_away,
        "sharpRetailDisagreement": round(market_quality.sharp_retail_disagreement, 4),
        "exchangeSupport": round(market_quality.exchange_support, 4),
        "liquidityProxy": round(market_quality.liquidity_proxy, 4),
        "marketMomentumHome": round(market_movement.momentum_home, 4),
        "marketMomentumDraw": round(market_movement.momentum_draw, 4),
        "marketMomentumAway": round(market_movement.momentum_away, 4),
        "homeXiStrengthDelta": round(home_xi_delta.total_delta, 4),
        "awayXiStrengthDelta": round(away_xi_delta.total_delta, 4),
        "travelStressEdge": round(travel_features.away_log_adjustment, 4),
        "travelGoalsAdjustment": round(travel_features.goal_log_adjustment, 4),
        "travelCardsAdjustment": round(travel_features.card_log_adjustment, 4),
        "congestionLoadAdjustment": round(travel_features.congestion_index, 4),
        "timeZonesCrossed": round(travel_features.time_zones_crossed, 4)
        if travel_features.time_zones_crossed is not None
        else None,
        "eastwardHours": round(travel_features.eastward_hours, 4)
        if travel_features.eastward_hours is not None
        else None,
        "eastwardCardAdjustment": round(travel_features.eastward_card_log_adjustment, 4),
        "tacticalMatchupEdge": round(tactical_features.style_edge, 4),
        "tacticalGoalsAdjustment": round(tactical_features.goal_log_adjustment, 4),
        "tacticalCornerAdjustment": round(tactical_features.corner_log_adjustment, 4),
        "tacticalCardsAdjustment": round(tactical_features.card_log_adjustment, 4),
        "regimeInstabilityIndex": round(regime_features.instability_index, 4),
        "regimeGoalsAdjustment": round(regime_features.goal_log_adjustment, 4),
        "regimeRotationAdjustment": round(regime_features.rotation_adjustment, 4),
        "h2hContinuityConfidence": round(h2h_features.h2h_continuity_confidence, 4),
        "h2hGoalAdjustment": round(h2h_features.h2h_goal_adjustment, 4),
        "h2hCornerAdjustment": round(h2h_features.h2h_corner_adjustment, 4),
        "h2hCardAdjustment": round(h2h_features.h2h_card_adjustment, 4),
        "h2hWinnerEdge": round(h2h_features.h2h_winner_edge, 4),
        "openPlayGoalAdjustment": round(open_play_features.open_play_goal_adjustment, 4),
        "setPieceProxyGoalAdjustment": round(open_play_features.set_piece_proxy_goal_adjustment, 4),
        "setPieceProxyCornerAdjustment": round(open_play_features.set_piece_proxy_corner_adjustment, 4),
        "setPieceProxyConfidence": open_play_features.set_piece_proxy_confidence,
        "openPlaySetPieceSplitConfidence": round(open_play_features.split_confidence, 4),
        "phase3SkippedSignals": skipped_signals if skipped_signals else None,
        "venueCapacity": request.match.weather.venueCapacity if request.match.weather else None,
        "venueSurface": request.match.weather.venueSurface if request.match.weather else None,
        "homeGoalkeeperQualityProxy": round(gk_features.home_quality_proxy, 4) if not gk_features.skipped else None,
        "awayGoalkeeperQualityProxy": round(gk_features.away_quality_proxy, 4) if not gk_features.skipped else None,
        "homeGoalkeeperConfidence": round(gk_features.home_data_confidence, 4) if not gk_features.skipped else None,
        "awayGoalkeeperConfidence": round(gk_features.away_data_confidence, 4) if not gk_features.skipped else None,
        "homeGoalkeeperLambdaAdjustment": round(gk_features.home_lambda_adjustment, 4) if not gk_features.skipped else None,
        "awayGoalkeeperLambdaAdjustment": round(gk_features.away_lambda_adjustment, 4) if not gk_features.skipped else None,
    }


def detect_missing_blocks(
    request: InternalPredictRequest,
    market_triplet: tuple[float, float, float],
    historical_summary: HistoricalSummary,
) -> list[str]:
    missing_blocks: list[str] = []
    home_form = get_form_snapshot(request, "home")
    away_form = get_form_snapshot(request, "away")
    if home_form is None or away_form is None:
        missing_blocks.append("form")
    if request.intelligence.dataState != "fresh":
        missing_blocks.append("intelligence")
    if sum(market_triplet) <= 0:
        missing_blocks.append("odds")
    if historical_summary.sampleSize == 0:
        missing_blocks.append("historical")
    return missing_blocks


def determine_agreement_signals(
    home_form_score: float,
    away_form_score: float,
    historical_edge: float,
    market_triplet: tuple[float, float, float],
) -> list[str]:
    signals: list[str] = []
    form_signal = edge_to_signal(home_form_score - away_form_score)
    historical_signal = edge_to_signal(historical_edge)
    market_signal = edge_to_signal(market_triplet[0] - market_triplet[2])

    if form_signal:
        signals.append(f"form:{form_signal}")
    if historical_signal:
        signals.append(f"historical:{historical_signal}")
    if market_signal:
        signals.append(f"odds:{market_signal}")
    return signals


def edge_to_signal(value: float) -> str | None:
    if abs(value) < 0.01:
        return None
    return "home" if value > 0 else "away"


def current_market_probabilities(snapshots: list[OddsSnapshot]) -> tuple[float, float, float]:
    bundle = current_market_bundle(snapshots)
    return bundle["home"], bundle["draw"], bundle["away"]


def is_trusted_market_snapshot(snapshot: OddsSnapshot) -> bool:
    source = snapshot.source.strip().lower()
    phase = (snapshot.phase or "").strip().lower()
    return not source.startswith("derived-") and phase != "derived"


def trusted_market_bundle(snapshots: list[OddsSnapshot]) -> dict[str, float]:
    """Build a market view from direct snapshots only.

    Completeness is still enforced by ``current_market_bundle`` within each
    source/phase group, so a lone direct quote cannot promote derived prices in
    another market.
    """

    return current_market_bundle(
        [snapshot for snapshot in snapshots if is_trusted_market_snapshot(snapshot)]
    )


def market_bundle_has_market(market_bundle: dict[str, float], market: str) -> bool:
    required = {
        "winner": ("home", "draw", "away"),
        "over25": ("over25", "under25"),
        "btts": ("btts_yes", "btts_no"),
        "handicap": ("ah_home", "ah_away"),
    }.get(market)
    return required is not None and all(market_bundle.get(key, 0.0) > 0 for key in required)


def current_market_bundle(snapshots: list[OddsSnapshot]) -> dict[str, float]:
    group_map: dict[tuple[str, str, str | None, float | None], dict[str, OddsSnapshot]] = {}
    for snapshot in snapshots:
        line_key = (
            abs(snapshot.lineValue)
            if snapshot.market in {"asian_handicap", "spreads"} and snapshot.lineValue is not None
            else snapshot.lineValue
        )
        key = (
            snapshot.source,
            snapshot.market,
            snapshot.phase,
            line_key,
        )
        entry = group_map.setdefault(key, {})
        entry[snapshot.selection] = snapshot

    weighted_home: list[tuple[float, float, int]] = []
    weighted_draw: list[tuple[float, float, int]] = []
    weighted_away: list[tuple[float, float, int]] = []
    weighted_over: list[tuple[float, float, int]] = []
    weighted_under: list[tuple[float, float, int]] = []
    weighted_btts_yes: list[tuple[float, float, int]] = []
    weighted_btts_no: list[tuple[float, float, int]] = []
    weighted_ah_home: list[tuple[float, float, int]] = []
    weighted_ah_away: list[tuple[float, float, int]] = []
    weighted_ah_line: list[tuple[float, float, int]] = []

    for (source, market, phase, line_value), values in group_map.items():
        weight = source_phase_weight(source, phase)
        rank = market_phase_rank(phase)
        if market == "1x2" and {"home", "draw", "away"}.issubset(values):
            home = values["home"]
            draw = values["draw"]
            away = values["away"]
            fair_home, fair_draw, fair_away = fair_probabilities_from_odds(
                home.oddsValue, draw.oddsValue, away.oddsValue
            )
            baseline = normalize_probabilities(
                [
                    home.fairProbability if home.fairProbability is not None else fair_home,
                    draw.fairProbability if draw.fairProbability is not None else fair_draw,
                    away.fairProbability if away.fairProbability is not None else fair_away,
                ]
            )
            weighted_home.append((baseline[0], weight, rank))
            weighted_draw.append((baseline[1], weight, rank))
            weighted_away.append((baseline[2], weight, rank))
        elif market in {"ou_2_5", "totals"} and line_value in {None, 2.5}:
            over = values.get("over") or values.get("over_2_5")
            under = values.get("under") or values.get("under_2_5")
            if over and under:
                if over.fairProbability is not None and under.fairProbability is not None:
                    fair_over = clamp(over.fairProbability, 0.001, 0.999)
                    fair_under = clamp(under.fairProbability, 0.001, 0.999)
                elif over.fairProbability is None and under.fairProbability is None:
                    fair_over, fair_under = consensus_devig_from_implied(
                        [implied_from_odds(over.oddsValue), implied_from_odds(under.oddsValue)]
                    )
                else:
                    fair_over, fair_under = normalize_probabilities(
                        [
                            over.fairProbability
                            if over.fairProbability is not None
                            else implied_from_odds(over.oddsValue),
                            under.fairProbability
                            if under.fairProbability is not None
                            else implied_from_odds(under.oddsValue),
                        ]
                    )
                weighted_over.append((fair_over, weight, rank))
                weighted_under.append((fair_under, weight, rank))
        elif market == "btts":
            yes = values.get("yes")
            no = values.get("no")
            if yes and no:
                if yes.fairProbability is not None and no.fairProbability is not None:
                    fair_yes = clamp(yes.fairProbability, 0.001, 0.999)
                    fair_no = clamp(no.fairProbability, 0.001, 0.999)
                elif yes.fairProbability is None and no.fairProbability is None:
                    fair_yes, fair_no = consensus_devig_from_implied(
                        [implied_from_odds(yes.oddsValue), implied_from_odds(no.oddsValue)]
                    )
                else:
                    fair_yes, fair_no = normalize_probabilities(
                        [
                            yes.fairProbability
                            if yes.fairProbability is not None
                            else implied_from_odds(yes.oddsValue),
                            no.fairProbability
                            if no.fairProbability is not None
                            else implied_from_odds(no.oddsValue),
                        ]
                    )
                weighted_btts_yes.append((fair_yes, weight, rank))
                weighted_btts_no.append((fair_no, weight, rank))
        elif market in {"asian_handicap", "spreads"} and {"home", "away"}.issubset(values):
            home = values["home"]
            away = values["away"]
            if home.fairProbability is None and away.fairProbability is None:
                fair_home, fair_away = consensus_devig_from_implied(
                    [implied_from_odds(home.oddsValue), implied_from_odds(away.oddsValue)]
                )
            else:
                fair_home, fair_away = normalize_probabilities(
                    [
                        home.fairProbability
                        if home.fairProbability is not None
                        else implied_from_odds(home.oddsValue),
                        away.fairProbability
                        if away.fairProbability is not None
                        else implied_from_odds(away.oddsValue),
                    ]
                )
            weighted_ah_home.append((fair_home, weight, rank))
            weighted_ah_away.append((fair_away, weight, rank))
            home_line = home.lineValue if home.lineValue is not None else line_value
            if home_line is not None:
                weighted_ah_line.append((home_line, weight, rank))

    return {
        "home": preferred_weighted_average(weighted_home),
        "draw": preferred_weighted_average(weighted_draw),
        "away": preferred_weighted_average(weighted_away),
        "over25": preferred_weighted_average(weighted_over),
        "under25": preferred_weighted_average(weighted_under),
        "btts_yes": preferred_weighted_average(weighted_btts_yes),
        "btts_no": preferred_weighted_average(weighted_btts_no),
        "ah_home": preferred_weighted_average(weighted_ah_home),
        "ah_away": preferred_weighted_average(weighted_ah_away),
        "ah_line": preferred_weighted_average(weighted_ah_line),
    }


def build_weather_features(request: InternalPredictRequest) -> WeatherFeatures:
    weather = request.match.weather
    if weather is None:
        return WeatherFeatures()

    temp = weather.temperatureC
    wind_speed = weather.windSpeedMps
    humidity = weather.humidityPct
    precipitation = weather.precipitationMm
    altitude = weather.venueAltitudeM
    available_fields = [
        temp is not None,
        wind_speed is not None,
        humidity is not None,
        precipitation is not None,
    ]
    completeness = sum(1 for item in available_fields if item) / len(available_fields)
    altitude_confidence = venue_altitude_confidence(request)
    altitude_stress = (
        clamp((float(altitude or 0.0) - 700.0) / 1300.0, 0.0, 1.0)
        if altitude is not None
        else 0.0
    )
    altitude_goal_adj = clamp(-0.025 * altitude_stress, -0.025, 0.0) * altitude_confidence
    altitude_card_adj = clamp(0.010 * altitude_stress, 0.0, 0.010) * altitude_confidence
    if completeness <= 0 and altitude_confidence <= 0:
        return WeatherFeatures()
    if completeness <= 0:
        return WeatherFeatures(
            confidence=round(0.2 * altitude_confidence, 4),
            altitude_stress=round(altitude_stress, 4),
            goal_log_adjustment=round(altitude_goal_adj, 4),
            card_log_adjustment=round(altitude_card_adj, 4),
        )

    humidity_value = clamp(float(humidity), 0.0, 100.0) if humidity is not None else 60.0
    temp_value = float(temp) if temp is not None else 15.0
    precipitation_value = max(float(precipitation or 0.0), 0.0)
    heat = max(temp_value - 22.0, 0.0) * (1 + 0.012 * max(humidity_value - 60.0, 0.0)) if temp is not None else 0.0
    cold = max(5.0 - temp_value, 0.0) if temp is not None else 0.0
    wind = max(float(wind_speed or 0.0) - 6.0, 0.0) if wind_speed is not None else 0.0
    wetness = 0.0
    if precipitation_value > 0 or humidity_value >= 85:
        wetness = sigmoid(
            -1.2
            + 0.55 * log1p(precipitation_value)
            + 0.015 * humidity_value
            - 0.08 * temp_value
        )

    confidence = clamp(0.85 * completeness + 0.15 * altitude_confidence, 0.0, 1.0)
    goal_adj = clamp(
        -0.006 * heat - 0.004 * cold - 0.010 * wind - 0.012 * wetness,
        -0.12,
        0.03,
    ) * confidence + altitude_goal_adj
    corner_adj = clamp(
        -0.004 * heat + 0.006 * wind + 0.004 * wetness,
        -0.08,
        0.08,
    ) * confidence
    card_adj = clamp(
        0.010 * wind + 0.008 * heat + 0.006 * wetness,
        -0.05,
        0.10,
    ) * confidence + altitude_card_adj
    return WeatherFeatures(
        confidence=round(confidence, 4),
        heat_stress=round(heat, 4),
        cold_stress=round(cold, 4),
        wind_disruption=round(wind, 4),
        pitch_wetness=round(wetness, 4),
        altitude_stress=round(altitude_stress, 4),
        goal_log_adjustment=round(goal_adj, 4),
        corner_log_adjustment=round(corner_adj, 4),
        card_log_adjustment=round(card_adj, 4),
    )


def venue_altitude_confidence(request: InternalPredictRequest) -> float:
    weather = request.match.weather
    if weather is None or weather.venueAltitudeM is None:
        return 0.0
    if weather.venueLatitude is None or weather.venueLongitude is None:
        return 0.0
    source = (weather.venueAltitudeSource or "").strip().lower()
    if source not in {"open-topo-data", "opentopodata"}:
        return 0.0
    if weather.venueAltitudeM < -100 or weather.venueAltitudeM > 4500:
        return 0.0
    return 1.0


def build_market_movement_features(snapshots: list[OddsSnapshot]) -> MarketMovementFeatures:
    phase_triplets = market_phase_triplets(snapshots)
    opening = phase_triplets.get("opening")
    current_phase = next(
        (phase for phase in ("closing", "preclose", "live", "movement", "unknown") if phase in phase_triplets),
        None,
    )
    current = phase_triplets.get(current_phase or "")
    current_groups = current_market_triplets_by_book(snapshots, current_phase)
    disagreement = triplet_disagreement(current_groups)

    if opening is None or current is None:
        return MarketMovementFeatures(
            bookmaker_disagreement=round(disagreement, 4),
            confidence_adjustment=round(clamp(-0.08 * disagreement, -0.08, 0.0), 4),
        )

    momentum_home = current[0] - opening[0]
    momentum_draw = current[1] - opening[1]
    momentum_away = current[2] - opening[2]
    raw_strength = (abs(momentum_home) + abs(momentum_draw) + abs(momentum_away)) / 2
    support = clamp(min(len(current_groups), market_phase_group_count(snapshots, "opening")) / 3, 0.35, 1.0)
    movement_strength = clamp(raw_strength * support * 4.0, 0.0, 1.0)
    ratio_adjustment = clamp(0.10 * (momentum_home - momentum_away) * support, -0.035, 0.035)
    confidence_adjustment = clamp(0.03 * movement_strength - 0.08 * disagreement, -0.08, 0.03)
    return MarketMovementFeatures(
        movement_strength=round(movement_strength, 4),
        bookmaker_disagreement=round(disagreement, 4),
        momentum_home=round(momentum_home, 4),
        momentum_draw=round(momentum_draw, 4),
        momentum_away=round(momentum_away, 4),
        lambda_ratio_adjustment=round(ratio_adjustment, 4),
        confidence_adjustment=round(confidence_adjustment, 4),
    )


def build_market_quality_features(snapshots: list[OddsSnapshot]) -> MarketQualityFeatures:
    phase_triplets = market_triplets_by_group_with_metadata(snapshots)
    current_phase = next(
        (phase for phase in ("closing", "preclose", "live", "movement", "unknown") if any(item[0] == phase for item in phase_triplets)),
        None,
    )
    if current_phase is None:
        return MarketQualityFeatures()

    sharp_values: list[tuple[float, float, float]] = []
    retail_values: list[tuple[float, float, float]] = []
    exchange_count = 0
    bet_limits: list[float] = []
    for phase, triplet, metadata in phase_triplets:
        if phase != current_phase:
            continue
        tier = str(metadata.get("bookmakerTier") or "").lower()
        is_exchange = metadata.get("isExchange") is True
        if is_exchange:
            exchange_count += 1
        bet_limit = metadata_number(metadata, "betLimit")
        if bet_limit is not None:
            bet_limits.append(bet_limit)
        if tier in {"sharp", "exchange"} or is_exchange:
            sharp_values.append(triplet)
        elif tier == "retail":
            retail_values.append(triplet)

    sharp = average_triplets(sharp_values) if sharp_values else None
    retail = average_triplets(retail_values) if retail_values else None
    disagreement = 0.0
    if sharp is not None and retail is not None:
        disagreement = clamp(sum(abs(sharp[index] - retail[index]) for index in range(3)) / 3, 0.0, 0.35)

    liquidity_proxy = 0.0
    if bet_limits:
        liquidity_proxy = clamp(log1p(sum(bet_limits) / len(bet_limits)) / log1p(10000), 0.0, 1.0)

    exchange_support = clamp(exchange_count / 2, 0.0, 1.0)
    positive_signal = 0.015 * exchange_support + 0.01 * liquidity_proxy
    penalty = 0.08 * disagreement
    adjustment = clamp(positive_signal - penalty, -0.08, 0.03)

    return MarketQualityFeatures(
        sharp_home=round(sharp[0], 4) if sharp is not None else None,
        sharp_draw=round(sharp[1], 4) if sharp is not None else None,
        sharp_away=round(sharp[2], 4) if sharp is not None else None,
        retail_home=round(retail[0], 4) if retail is not None else None,
        retail_draw=round(retail[1], 4) if retail is not None else None,
        retail_away=round(retail[2], 4) if retail is not None else None,
        sharp_retail_disagreement=round(disagreement, 4),
        exchange_support=round(exchange_support, 4),
        liquidity_proxy=round(liquidity_proxy, 4),
        market_confidence_adjustment=round(adjustment, 4),
    )


def build_market_residual_gate(request: InternalPredictRequest) -> float:
    if not request.odds.snapshots:
        return 1.0
    if determine_odds_basis(request) == "derived":
        return 1.0
    market_bundle = trusted_market_bundle(request.odds.snapshots)
    winner_probability = max(
        market_bundle.get("home", 0.0),
        market_bundle.get("draw", 0.0),
        market_bundle.get("away", 0.0),
    )
    goals_probability = max(
        market_bundle.get("over25", 0.0),
        market_bundle.get("under25", 0.0),
    )
    gate = max(
        market_evidence_weight("winner", winner_probability, 0.0, wmax=0.35)
        if winner_probability > 0
        else 0.0,
        market_evidence_weight("over25", goals_probability, 0.0, wmax=0.35)
        if goals_probability > 0
        else 0.0,
    )
    if gate <= 0:
        return 0.0
    data_state_multiplier = {"stale": 0.75, "partial": 0.55}.get(request.odds.dataState, 1.0)
    return round(clamp(gate * data_state_multiplier, 0.0, 0.35), 4)


def build_competition_state_features(request: InternalPredictRequest) -> CompetitionStateFeatures:
    home_state = request.intelligence.home.competitionState
    away_state = request.intelligence.away.competitionState
    if home_state is None and away_state is None:
        return CompetitionStateFeatures()

    gate = build_market_residual_gate(request)
    home_pressure = competition_pressure_signal(request.intelligence.home)
    away_pressure = competition_pressure_signal(request.intelligence.away)
    home_must_win = competition_must_win(request.intelligence.home)
    away_must_win = competition_must_win(request.intelligence.away)
    rotation_load = (
        competition_rotation(request.intelligence.home)
        + competition_rotation(request.intelligence.away)
    ) / 2
    dead_rubber_load = (
        (1.0 if home_state and home_state.deadRubber else 0.0)
        + (1.0 if away_state and away_state.deadRubber else 0.0)
    ) / 2

    state_edge = clamp((home_pressure - away_pressure) * 0.045 * gate, -0.035, 0.035)
    goal_adjustment = clamp(
        (0.052 * ((home_must_win + away_must_win) / 2) - 0.038 * rotation_load - 0.02 * dead_rubber_load)
        * gate,
        -0.045,
        0.065,
    )
    card_adjustment = clamp(
        (0.045 * ((home_must_win + away_must_win) / 2) - 0.018 * dead_rubber_load)
        * gate,
        -0.015,
        0.055,
    )
    return CompetitionStateFeatures(
        state_edge=round(state_edge, 4),
        goal_log_adjustment=round(goal_adjustment, 4),
        card_log_adjustment=round(card_adjustment, 4),
        home_log_adjustment=round(state_edge + 0.5 * goal_adjustment, 4),
        away_log_adjustment=round(-state_edge + 0.5 * goal_adjustment, 4),
    )


def build_venue_effect_features(request: InternalPredictRequest) -> VenueEffectFeatures:
    gate = build_market_residual_gate(request)
    crowd_features = build_crowd_pressure_features(request)
    home_split, home_sample = venue_points_split(request.teamHistories.home)
    away_split, away_sample = venue_points_split(request.teamHistories.away)
    support = clamp(1 - exp(-(home_sample + away_sample) / 18.0), 0.0, 1.0)
    if support <= 0:
        return VenueEffectFeatures(
            crowd_home_edge_multiplier=round(crowd_features.home_edge_multiplier, 4),
            crowd_neutralized=crowd_features.neutralized,
        )

    edge = clamp(
        (home_split + away_split)
        * 0.035
        * support
        * gate
        * crowd_features.home_edge_multiplier,
        -0.04,
        0.04,
    )
    home_cards, home_card_sample = venue_card_average(request.teamHistories.home, "home")
    away_cards, away_card_sample = venue_card_average(request.teamHistories.away, "away")
    card_support = clamp(1 - exp(-(home_card_sample + away_card_sample) / 14.0), 0.0, 1.0)
    card_mean = average([value for value in (home_cards, away_cards) if value > 0])
    card_adjustment = clamp((card_mean - 4.2) * 0.018 * card_support * gate, -0.04, 0.06)
    return VenueEffectFeatures(
        home_edge=round(edge, 4),
        card_log_adjustment=round(card_adjustment, 4),
        support=round(support, 4),
        crowd_home_edge_multiplier=round(crowd_features.home_edge_multiplier, 4),
        crowd_neutralized=crowd_features.neutralized,
    )


def build_crowd_pressure_features(request: InternalPredictRequest) -> CrowdPressureFeatures:
    weather = request.match.weather
    if weather is None:
        return CrowdPressureFeatures()

    restriction = (weather.crowdRestriction or "").strip().lower() if weather.crowdRestriction else None
    neutralized = bool(weather.isBehindClosedDoors or weather.isSameStadiumDerby)
    if restriction and any(term in restriction for term in ("closed", "behind closed", "fan ban", "no fans")):
        neutralized = True

    if neutralized:
        return CrowdPressureFeatures(
            home_edge_multiplier=0.0,
            occupancy_pct=weather.occupancyPct,
            attendance=weather.attendance,
            neutralized=True,
            restriction=weather.crowdRestriction,
            skipped=False,
        )

    if restriction and any(term in restriction for term in ("partial", "limited", "restricted", "capacity cap")):
        return CrowdPressureFeatures(
            home_edge_multiplier=0.6,
            occupancy_pct=weather.occupancyPct,
            attendance=weather.attendance,
            neutralized=False,
            restriction=weather.crowdRestriction,
            skipped=False,
        )

    occupancy = weather.occupancyPct
    if occupancy is None and weather.attendance is not None and weather.venueCapacity:
        occupancy = clamp(weather.attendance / max(weather.venueCapacity, 1), 0.0, 1.0)

    if occupancy is None:
        return CrowdPressureFeatures(
            attendance=weather.attendance,
            restriction=weather.crowdRestriction,
        )

    multiplier = clamp(0.72 + 0.36 * occupancy, 0.72, 1.08)
    return CrowdPressureFeatures(
        home_edge_multiplier=round(multiplier, 4),
        occupancy_pct=round(occupancy, 4),
        attendance=weather.attendance,
        neutralized=False,
        restriction=weather.crowdRestriction,
        skipped=False,
    )


def build_set_piece_penalty_features(request: InternalPredictRequest) -> SetPiecePenaltyFeatures:
    gate = build_market_residual_gate(request)
    home_profile = request.intelligence.home.teamProfile
    away_profile = request.intelligence.away.teamProfile
    set_piece_total = (
        home_profile.setPieceRating
        + away_profile.setPieceRating
        + 0.45 * (home_profile.crossingReliance + away_profile.crossingReliance - 1.0)
        + 0.35 * (home_profile.aerialReliance + away_profile.aerialReliance - 1.0)
        - 1.0
    )
    goal_adjustment = clamp(set_piece_total * 0.044 * gate, -0.035, 0.055)
    corner_adjustment = clamp(
        (
            home_profile.setPieceRating
            + away_profile.setPieceRating
            + home_profile.crossingReliance
            + away_profile.crossingReliance
            - 2.0
        )
        * 0.07
        * gate,
        -0.075,
        0.095,
    )

    penalty_goal_adjustment = 0.0
    penalty_home_bias = 0.0
    profile = request.refereeProfile
    if profile is not None and profile.sampleSize >= 5 and profile.shrinkageWeight > 0:
        shrinkage = clamp(profile.shrinkageWeight, 0.0, 0.8)
        penalty_rate = profile.penaltiesPerMatch if profile.penaltiesPerMatch is not None else 0.22
        penalty_goal_adjustment = clamp((penalty_rate - 0.22) * 0.12 * shrinkage * gate, -0.025, 0.045)
        home_share = profile.homePenaltyShare if profile.homePenaltyShare is not None else 0.5
        penalty_home_bias = clamp((home_share - 0.5) * clamp(penalty_rate / 0.22, 0.5, 1.8) * 0.028 * shrinkage * gate, -0.012, 0.012)

    return SetPiecePenaltyFeatures(
        goal_log_adjustment=round(goal_adjustment, 4),
        corner_log_adjustment=round(corner_adjustment, 4),
        penalty_goal_adjustment=round(penalty_goal_adjustment, 4),
        penalty_home_bias=round(penalty_home_bias, 4),
    )


def build_xg_results_reversion_features(request: InternalPredictRequest) -> XgResultsReversionFeatures:
    gate = build_market_residual_gate(request)
    home_signal, home_goal_signal, home_confidence = team_xg_reversion_signal(
        request,
        "home",
        request.intelligence.home,
        get_form_snapshot(request, "home"),
        request.teamHistories.home,
    )
    away_signal, away_goal_signal, away_confidence = team_xg_reversion_signal(
        request,
        "away",
        request.intelligence.away,
        get_form_snapshot(request, "away"),
        request.teamHistories.away,
    )
    confidence = (home_confidence + away_confidence) / 2
    if confidence <= 0:
        return XgResultsReversionFeatures()

    home_log = clamp(home_signal * gate, -0.035, 0.035)
    away_log = clamp(away_signal * gate, -0.035, 0.035)
    goal_adjustment = clamp(0.5 * (home_goal_signal + away_goal_signal) * gate, -0.035, 0.035)
    edge = clamp(home_log - away_log, -0.05, 0.05)

    return XgResultsReversionFeatures(
        edge=round(edge, 4),
        goal_log_adjustment=round(goal_adjustment, 4),
        confidence=round(confidence, 4),
        home_log_adjustment=round(home_log + 0.5 * goal_adjustment, 4),
        away_log_adjustment=round(away_log + 0.5 * goal_adjustment, 4),
    )


def team_xg_reversion_signal(
    request: InternalPredictRequest,
    side: str,
    snapshot: TeamIntelligenceSnapshot,
    form: TeamFormSnapshot | None,
    history: list[TeamEventMatch],
) -> tuple[float, float, float]:
    xg_for, xg_against, xg_confidence = resolve_recent_xg_inputs(snapshot, form)
    if form is None or xg_confidence <= 0 or not form.last5Results:
        return 0.0, 0.0, 0.0

    actual_points = recent_points_per_match(form.last5Results)
    expected_points = expected_points_from_xg_diff(xg_for - xg_against)
    points_gap = actual_points - expected_points
    goals_gap = form.avgGoalsScored - xg_for
    weak_xg = xg_for < (LEAGUE_AVG_HOME_XG if side == "home" else LEAGUE_AVG_AWAY_XG)
    strong_xg = xg_for > (LEAGUE_AVG_HOME_XG if side == "home" else LEAGUE_AVG_AWAY_XG)

    result_pressure = clamp(-0.018 * points_gap, -0.05, 0.05)
    goal_pressure = clamp(-0.014 * goals_gap, -0.035, 0.035)
    if points_gap > 0.35 and goals_gap > 0.15 and weak_xg:
        result_pressure -= 0.01
    elif points_gap < -0.35 and goals_gap < -0.15 and strong_xg:
        result_pressure += 0.008

    history_confidence = history_xg_proxy_confidence(history)
    confidence = clamp(
        0.65 * xg_confidence
        + 0.25 * clamp(len(form.last5Results) / 5, 0.0, 1.0)
        + 0.10 * history_confidence,
        0.0,
        1.0,
    )
    signal = clamp((result_pressure + goal_pressure) * confidence, -0.045, 0.045)
    goal_signal = clamp(goal_pressure * confidence, -0.03, 0.03)
    return signal, goal_signal, confidence


def resolve_recent_xg_inputs(
    snapshot: TeamIntelligenceSnapshot,
    form: TeamFormSnapshot | None,
) -> tuple[float, float, float]:
    xg_for = form.xgFor if form and form.xgFor is not None else snapshot.xgFor
    xg_against = form.xgAgainst if form and form.xgAgainst is not None else snapshot.xgAgainst
    if xg_for is None or xg_against is None:
        return 0.0, 0.0, 0.0

    sample_size = form.xgSampleSize if form and form.xgSampleSize is not None else None
    sample_confidence = clamp((sample_size or 4) / 8, 0.35, 1.0)
    source = form.xgSource if form and form.xgSource is not None else snapshot.xgSource
    source_confidence = 1.0 if source == "provider" else 0.72 if source == "proxy-shots" else 0.0
    return float(xg_for), float(xg_against), round(sample_confidence * source_confidence, 4)


def recent_points_per_match(results: list[str]) -> float:
    if not results:
        return 0.0
    mapping = {"W": 3.0, "D": 1.0, "L": 0.0}
    values = [mapping.get(item, 0.0) for item in results[-5:]]
    return sum(values) / len(values)


def expected_points_from_xg_diff(xg_diff: float) -> float:
    win_expectation = 1 / (1 + exp(-1.35 * xg_diff))
    draw_share = clamp(0.27 - 0.06 * abs(xg_diff), 0.16, 0.30)
    return clamp(3 * win_expectation * (1 - draw_share) + draw_share, 0.35, 2.65)


def history_xg_proxy_confidence(history: list[TeamEventMatch]) -> float:
    usable = sum(
        1
        for match in history[:8]
        if match.shotsFor is not None or match.shotsOnTargetFor is not None
    )
    return clamp(usable / 6, 0.0, 1.0)


def build_referee_crowd_penalty_features(request: InternalPredictRequest) -> RefereeCrowdPenaltyFeatures:
    profile = request.refereeProfile
    if profile is None or profile.sampleSize < 5 or profile.shrinkageWeight <= 0:
        return RefereeCrowdPenaltyFeatures()

    gate = build_market_residual_gate(request)
    shrinkage = clamp(profile.shrinkageWeight, 0.0, 0.8)
    sample_confidence = clamp(profile.sampleSize / 24, 0.0, 1.0)
    var_weight = referee_var_era_weight(request)
    confidence = clamp(shrinkage * sample_confidence * var_weight, 0.0, 0.9)
    if confidence <= 0:
        return RefereeCrowdPenaltyFeatures()

    penalty_rate = profile.penaltiesPerMatch if profile.penaltiesPerMatch is not None else 0.22
    home_share = profile.homePenaltyShare if profile.homePenaltyShare is not None else 0.5
    foul_diff = profile.homeFoulDifferential if profile.homeFoulDifferential is not None else 0.0
    card_diff = profile.homeCardDifferential if profile.homeCardDifferential is not None else 0.0
    card_rate = profile.cardsPerMatch if profile.cardsPerMatch is not None else 4.4
    crowd_features = build_crowd_pressure_features(request)

    base_home_bias = referee_home_bias_adjustment(request)
    home_bias = clamp(base_home_bias * crowd_features.home_edge_multiplier, -0.03, 0.03)
    crowd_bias = clamp(home_bias - base_home_bias, -0.012, 0.012)
    var_rate = profile.varMomentsPerMatch if profile.varMomentsPerMatch is not None else None
    var_signal = max(var_weight - 1.0, 0.0)
    if var_rate is not None:
        var_signal += clamp((var_rate - 0.18) / 1.2, 0.0, 0.8)
    var_penalty = clamp(var_signal * max(penalty_rate - 0.22, 0.0) * 0.05 * confidence * gate, 0.0, 0.018)
    penalty_goal = clamp((penalty_rate - 0.22) * 0.08 * confidence * gate + var_penalty, -0.018, 0.035)
    discipline_bias = (
        (card_rate - 4.4) * 0.012
        - clamp(card_diff, -2.5, 2.5) * 0.004
        - clamp(foul_diff, -6.0, 6.0) * 0.001
    )
    card_adjustment = clamp(discipline_bias * confidence * gate, -0.035, 0.055)

    return RefereeCrowdPenaltyFeatures(
        penalty_goal_adjustment=round(penalty_goal, 4),
        home_bias_adjustment=round(home_bias, 4),
        card_log_adjustment=round(card_adjustment, 4),
        crowd_bias_adjustment=round(crowd_bias, 4),
        var_penalty_adjustment=round(var_penalty, 4),
        penalty_confidence=round(confidence, 4),
    )


def referee_var_era_weight(request: InternalPredictRequest) -> float:
    kickoff = parse_iso_datetime(request.match.kickoffAt)
    if kickoff is None:
        return 1.0
    return 1.15 if kickoff.year >= 2019 else 0.9


def parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def build_market_surprise_v2_features(
    request: InternalPredictRequest,
    *,
    half_life_days: float = 390.0,
    prior_matches: float = 8.0,
) -> MarketSurpriseV2Features:
    """Reconstruct the causal team market-error state used by training.

    Historical rows carry raw prices from the same source-order contract as
    the training export. Power de-vigging happens here so runtime does not
    trust provider-authored fair probabilities. Rows without a complete
    grounded triplet are ignored rather than imputed.
    """

    kickoff = parse_iso_datetime(request.match.kickoffAt)
    if kickoff is None or half_life_days <= 0 or prior_matches < 0:
        return MarketSurpriseV2Features()
    if kickoff.tzinfo is None:
        kickoff = kickoff.replace(tzinfo=timezone.utc)
    home_win, home_draw, home_support = _market_surprise_team_state(
        request.teamHistories.home,
        kickoff,
        half_life_days=half_life_days,
        prior_matches=prior_matches,
    )
    away_win, away_draw, away_support = _market_surprise_team_state(
        request.teamHistories.away,
        kickoff,
        half_life_days=half_life_days,
        prior_matches=prior_matches,
    )
    return MarketSurpriseV2Features(
        home_win=round(home_win, 8),
        away_win=round(away_win, 8),
        home_draw=round(home_draw, 8),
        away_draw=round(away_draw, 8),
        support=round(log1p(min(home_support, away_support)), 8),
    )


def _market_surprise_team_state(
    history: list[TeamEventMatch],
    as_of: datetime,
    *,
    half_life_days: float,
    prior_matches: float,
) -> tuple[float, float, float]:
    win_sum = 0.0
    draw_sum = 0.0
    weight = 0.0
    last_date: datetime | None = None
    dated = []
    for event in history:
        event_date = parse_iso_datetime(event.date)
        if event_date is None:
            continue
        if event_date.tzinfo is None:
            event_date = event_date.replace(tzinfo=timezone.utc)
        if event_date >= as_of:
            continue
        dated.append((event_date, event))

    for event_date, event in sorted(dated, key=lambda item: item[0]):
        probabilities = power_devig_triplet(
            event.marketHomeOdds,
            event.marketDrawOdds,
            event.marketAwayOdds,
        )
        if (
            probabilities is None
            or event.goalsFor is None
            or event.goalsAgainst is None
        ):
            continue
        if last_date is not None:
            elapsed_days = max((event_date - last_date).total_seconds() / 86400.0, 0.0)
            decay = 0.5 ** (elapsed_days / half_life_days)
            win_sum *= decay
            draw_sum *= decay
            weight *= decay
        home_probability, draw_probability, away_probability = probabilities
        own_win_probability = (
            home_probability if event.venueSide == "home" else away_probability
        )
        won = 1.0 if event.goalsFor > event.goalsAgainst else 0.0
        drew = 1.0 if event.goalsFor == event.goalsAgainst else 0.0
        win_scale = max(sqrt(own_win_probability * (1.0 - own_win_probability)), 0.12)
        draw_scale = max(sqrt(draw_probability * (1.0 - draw_probability)), 0.12)
        win_sum += max(min((won - own_win_probability) / win_scale, 3.0), -3.0)
        draw_sum += max(min((drew - draw_probability) / draw_scale, 3.0), -3.0)
        weight += 1.0
        last_date = event_date

    if last_date is None:
        return 0.0, 0.0, 0.0
    elapsed_days = max((as_of - last_date).total_seconds() / 86400.0, 0.0)
    decay = 0.5 ** (elapsed_days / half_life_days)
    decayed_weight = weight * decay
    denominator = prior_matches + decayed_weight
    if denominator <= 0:
        return 0.0, 0.0, 0.0
    return win_sum * decay / denominator, draw_sum * decay / denominator, decayed_weight


def power_devig_triplet(
    home_odds: float | None,
    draw_odds: float | None,
    away_odds: float | None,
) -> tuple[float, float, float] | None:
    odds = (home_odds, draw_odds, away_odds)
    if any(value is None or not value > 1.0 for value in odds):
        return None
    implied = tuple(1.0 / float(value) for value in odds if value is not None)
    low = 0.01
    high = 20.0
    for _ in range(80):
        exponent = (low + high) / 2.0
        total = sum(value**exponent for value in implied)
        if total > 1.0:
            low = exponent
        else:
            high = exponent
    powered = tuple(value ** ((low + high) / 2.0) for value in implied)
    total = sum(powered)
    if total <= 0:
        return None
    return powered[0] / total, powered[1] / total, powered[2] / total


def crowd_pressure_modifier(request: InternalPredictRequest) -> float:
    return build_crowd_pressure_features(request).home_edge_multiplier


def build_travel_load_features(request: InternalPredictRequest) -> TravelLoadFeatures:
    gate = build_market_residual_gate(request)
    home_travel = request.intelligence.home.travelLoad
    away_travel = request.intelligence.away.travelLoad
    kickoff_hour = request.match.kickoffLocalHour
    if home_travel is None and away_travel is None and kickoff_hour is None:
        return TravelLoadFeatures()

    home_stress = home_travel.travelStressIndex if home_travel else 0.0
    away_stress = away_travel.travelStressIndex if away_travel else 0.0
    home_congestion = home_travel.congestionIndex if home_travel else 0.0
    away_congestion = away_travel.congestionIndex if away_travel else 0.0
    time_zones_crossed = away_travel.timeZonesCrossed if away_travel else None
    eastward_hours = away_travel.eastwardHours if away_travel else None

    stress_index = max(home_stress, away_stress) * 0.65 + min(home_stress, away_stress) * 0.35
    congestion_index = max(home_congestion, away_congestion) * 0.65 + min(home_congestion, away_congestion) * 0.35

    away_log = clamp(-conf_gate(gate, 0.055) * away_stress, -0.08, 0.0)
    kickoff_goal_adj = EARLY_KICKOFF_GOAL_LOG * gate if kickoff_hour is not None and kickoff_hour < EARLY_KICKOFF_HOUR else 0.0
    kickoff_home_adj = LATE_KICKOFF_HOME_LOG * gate if kickoff_hour is not None and kickoff_hour > LATE_KICKOFF_HOUR else 0.0
    eastward_card_adj = EASTWARD_CARD_LOG * gate if eastward_hours is not None and eastward_hours > 2.0 else 0.0
    goal_adj = clamp(
        -conf_gate(gate, 0.04) * congestion_index * 0.4 + kickoff_goal_adj,
        -0.05,
        0.01,
    )
    card_adj = clamp(
        conf_gate(gate, 0.045)
        * (stress_index * 0.3 + congestion_index * 0.2),
        -0.03,
        0.06,
    ) + eastward_card_adj
    card_adj = clamp(card_adj, -0.03, 0.06)

    return TravelLoadFeatures(
        travel_stress_index=round(stress_index, 4),
        congestion_index=round(congestion_index, 4),
        time_zones_crossed=round(time_zones_crossed, 4) if time_zones_crossed is not None else None,
        eastward_hours=round(eastward_hours, 4) if eastward_hours is not None else None,
        away_log_adjustment=round(away_log, 4),
        home_log_adjustment=round(kickoff_home_adj, 4),
        goal_log_adjustment=round(goal_adj, 4),
        card_log_adjustment=round(card_adj, 4),
        kickoff_goal_log_adjustment=round(kickoff_goal_adj, 4),
        kickoff_home_log_adjustment=round(kickoff_home_adj, 4),
        eastward_card_log_adjustment=round(eastward_card_adj, 4),
    )


def build_tactical_matchup_features(request: InternalPredictRequest) -> TacticalMatchupFeatures:
    gate = build_market_residual_gate(request)
    home_profile = request.intelligence.home.teamProfile
    away_profile = request.intelligence.away.teamProfile
    matchup = request.intelligence.home.tacticalMatchup

    if matchup is None:
        return TacticalMatchupFeatures()

    matchup_confidence = matchup.matchupConfidence
    if matchup_confidence <= 0:
        return TacticalMatchupFeatures()

    tempo_edge = clamp(
        (home_profile.tempoRating - away_profile.tempoRating) * matchup.tempoMismatch,
        -1.0,
        1.0,
    )
    aggression_edge = clamp(
        home_profile.aggressionRating - away_profile.aggressionRating,
        -1.0,
        1.0,
    )

    style_edge = clamp(
        (
            0.30 * tempo_edge
            + 0.28 * matchup.crossingAerialEdge
            + 0.22 * aggression_edge
            + 0.10 * matchup.shortPassingTempoFit
            + 0.10 * matchup.setPieceAerialEdge
        )
        * matchup_confidence,
        -0.06,
        0.06,
    )
    goal_adj = clamp(
        conf_gate(gate, 0.05)
        * (0.35 * tempo_edge + 0.45 * matchup.crossingAerialEdge + 0.20 * matchup.setPieceAerialEdge)
        * matchup_confidence,
        -0.04,
        0.05,
    )
    corner_adj = clamp(
        conf_gate(gate, 0.06)
        * (0.50 * matchup.crossingAerialEdge + 0.35 * matchup.setPieceAerialEdge + 0.15 * tempo_corner_interaction(home_profile, away_profile))
        * matchup_confidence,
        -0.06,
        0.08,
    )
    card_adj = clamp(
        conf_gate(gate, 0.05)
        * (0.60 * abs(aggression_edge) + 0.25 * matchup.tempoMismatch + 0.15 * abs(matchup.shortPassingTempoFit))
        * matchup_confidence,
        -0.03,
        0.06,
    )

    return TacticalMatchupFeatures(
        style_edge=round(style_edge, 4),
        goal_log_adjustment=round(goal_adj, 4),
        corner_log_adjustment=round(corner_adj, 4),
        card_log_adjustment=round(card_adj, 4),
        confidence=round(matchup_confidence, 4),
    )


def build_regime_state_features(request: InternalPredictRequest) -> RegimeStateFeatures:
    gate = build_market_residual_gate(request)
    home_regime = request.intelligence.home.regimeState
    away_regime = request.intelligence.away.regimeState
    if home_regime is None and away_regime is None:
        return RegimeStateFeatures()

    home_instability = home_regime.regimeInstabilityIndex if home_regime else 0.0
    away_instability = away_regime.regimeInstabilityIndex if away_regime else 0.0
    home_decay = home_regime.decayWeight if home_regime else 1.0
    away_decay = away_regime.decayWeight if away_regime else 1.0
    home_reversion = home_regime.xgResultsReversion if home_regime else 0.0
    away_reversion = away_regime.xgResultsReversion if away_regime else 0.0

    instability = (home_instability * home_decay + away_instability * away_decay) / max(
        home_decay + away_decay, 0.01
    )
    volatility_factor = (abs(home_reversion) + abs(away_reversion)) / 2

    goal_adj = clamp(
        conf_gate(gate, 0.035) * instability * (1 + 0.4 * volatility_factor),
        -0.04,
        0.04,
    )
    rotation_adj = clamp(
        conf_gate(gate, 0.04) * instability * 0.5,
        -0.03,
        0.03,
    )

    return RegimeStateFeatures(
        instability_index=round(instability, 4),
        goal_log_adjustment=round(goal_adj, 4),
        rotation_adjustment=round(rotation_adj, 4),
    )


def conf_gate(gate: float, cap_value: float) -> float:
    return clamp(gate, 0.0, cap_value)


def tempo_corner_interaction(home_profile, away_profile) -> float:
    tempo_diff = abs(home_profile.tempoRating - away_profile.tempoRating)
    crossing_avg = (home_profile.crossingReliance + away_profile.crossingReliance) / 2
    return tempo_diff * crossing_avg * 0.6


def competition_must_win(snapshot: TeamIntelligenceSnapshot) -> float:
    state = snapshot.competitionState
    if state is None or state.mustWinIndex is None:
        return 0.0
    return clamp(float(state.mustWinIndex), 0.0, 1.0)


def competition_rotation(snapshot: TeamIntelligenceSnapshot) -> float:
    state = snapshot.competitionState
    if state is None or state.rotationIncentive is None:
        return 0.0
    return clamp(float(state.rotationIncentive), 0.0, 1.0)


def competition_pressure_signal(snapshot: TeamIntelligenceSnapshot) -> float:
    return clamp(competition_must_win(snapshot) - 0.45 * competition_rotation(snapshot), -0.4, 1.0)


def venue_points_split(matches: list[TeamEventMatch]) -> tuple[float, int]:
    home_points: list[float] = []
    away_points: list[float] = []
    for match in matches:
        points = match_points(match)
        if points is None:
            continue
        if match.venueSide == "home":
            home_points.append(points)
        elif match.venueSide == "away":
            away_points.append(points)

    sample_size = len(home_points) + len(away_points)
    if len(home_points) < 2 or len(away_points) < 2:
        return 0.0, sample_size
    return clamp((average(home_points) - average(away_points)) / 3.0, -1.0, 1.0), sample_size


def venue_card_average(matches: list[TeamEventMatch], venue_side: str) -> tuple[float, int]:
    values = [
        float(match.totalCards)
        for match in matches
        if match.venueSide == venue_side and match.totalCards is not None
    ]
    return average(values), len(values)


def match_points(match: TeamEventMatch) -> float | None:
    if match.goalsFor is None or match.goalsAgainst is None:
        return None
    if match.goalsFor > match.goalsAgainst:
        return 3.0
    if match.goalsFor == match.goalsAgainst:
        return 1.0
    return 0.0


def build_expected_xi_delta(snapshot: TeamIntelligenceSnapshot) -> ExpectedXiDelta:
    attack_pressure = 0.0
    defense_pressure = 0.0
    goalkeeper_pressure = 0.0
    supported = 0
    for absence in snapshot.absences:
        status_weight = availability_status_weight(absence.status)
        starter_weight = starter_probability_weight(absence.starterProbability)
        replacement_gap = replacement_quality_gap(absence.replacementQuality)
        impact = clamp(absence.impactScore, 0.0, 1.0) * status_weight * starter_weight * (0.55 + 0.45 * replacement_gap)
        attack_share = absence.attackImpact if absence.attackImpact is not None else default_attack_share(absence.position)
        defense_share = absence.defenseImpact if absence.defenseImpact is not None else default_defense_share(absence.position)
        attack_pressure += impact * clamp(attack_share, 0.0, 1.0)
        defense_pressure += impact * clamp(defense_share, 0.0, 1.0)
        if normalized_position(absence.position) == "GK":
            goalkeeper_pressure += impact
        if absence.starterProbability is not None or absence.replacementQuality is not None:
            supported += 1

    attack_delta = -clamp(attack_pressure * 0.18, 0.0, 0.18)
    defense_delta = -clamp(defense_pressure * 0.16 + goalkeeper_pressure * 0.04, 0.0, 0.2)
    confidence = clamp(supported / max(len(snapshot.absences), 1), 0.0, 1.0) if snapshot.absences else 0.0
    return ExpectedXiDelta(
        attack_delta=round(attack_delta, 4),
        defense_delta=round(defense_delta, 4),
        goalkeeper_delta=round(-clamp(goalkeeper_pressure * 0.08, 0.0, 0.12), 4),
        total_delta=round(attack_delta + defense_delta, 4),
        confidence=round(confidence, 4),
    )


def referee_home_bias_adjustment(request: InternalPredictRequest) -> float:
    profile = request.refereeProfile
    if profile is None or profile.sampleSize < 5 or profile.shrinkageWeight <= 0:
        return 0.0

    shrinkage = clamp(profile.shrinkageWeight, 0.0, 0.8)
    penalty_share = profile.homePenaltyShare if profile.homePenaltyShare is not None else 0.5
    penalty_rate = profile.penaltiesPerMatch if profile.penaltiesPerMatch is not None else 0.22
    foul_diff = profile.homeFoulDifferential if profile.homeFoulDifferential is not None else 0.0
    card_diff = profile.homeCardDifferential if profile.homeCardDifferential is not None else 0.0

    penalty_term = (penalty_share - 0.5) * clamp(penalty_rate / 0.22, 0.4, 1.8) * 0.06
    discipline_term = -0.0015 * clamp(foul_diff, -6.0, 6.0) - 0.006 * clamp(card_diff, -2.5, 2.5)
    return clamp(shrinkage * (penalty_term + discipline_term), -0.025, 0.025)


def market_phase_triplets(snapshots: list[OddsSnapshot]) -> dict[str, tuple[float, float, float]]:
    by_phase: dict[str, list[tuple[float, float, float]]] = {}
    for triplet in market_triplets_by_group(snapshots):
        by_phase.setdefault(triplet[0], []).append(triplet[1])
    return {
        phase: average_triplets(values)
        for phase, values in by_phase.items()
        if values
    }


def market_triplets_by_group(snapshots: list[OddsSnapshot]) -> list[tuple[str, tuple[float, float, float]]]:
    grouped: dict[tuple[str, str, str], dict[str, OddsSnapshot]] = {}
    for snapshot in snapshots:
        if snapshot.market != "1x2":
            continue
        key = (
            snapshot.phase or "unknown",
            snapshot.source,
            snapshot.capturedAt or "",
        )
        grouped.setdefault(key, {})[snapshot.selection] = snapshot

    triplets: list[tuple[str, tuple[float, float, float]]] = []
    for (phase, _source, _captured_at), values in grouped.items():
        if not {"home", "draw", "away"}.issubset(values):
            continue
        home, draw, away = values["home"], values["draw"], values["away"]
        if (
            home.fairProbability is not None
            and draw.fairProbability is not None
            and away.fairProbability is not None
        ):
            fair = normalize_probabilities(
                [
                    home.fairProbability,
                    draw.fairProbability,
                    away.fairProbability,
                ]
            )
        else:
            fair_home, fair_draw, fair_away = fair_probabilities_from_odds(home.oddsValue, draw.oddsValue, away.oddsValue)
            fair = normalize_probabilities([fair_home, fair_draw, fair_away])
        if sum(fair) > 0:
            triplets.append((phase, (fair[0], fair[1], fair[2])))
    return triplets


def market_triplets_by_group_with_metadata(
    snapshots: list[OddsSnapshot],
) -> list[tuple[str, tuple[float, float, float], dict[str, object]]]:
    grouped: dict[tuple[str, str, str], dict[str, OddsSnapshot]] = {}
    metadata_by_group: dict[tuple[str, str, str], dict[str, object]] = {}
    for snapshot in snapshots:
        if snapshot.market != "1x2":
            continue
        key = (
            snapshot.phase or "unknown",
            snapshot.source,
            snapshot.capturedAt or "",
        )
        grouped.setdefault(key, {})[snapshot.selection] = snapshot
        if snapshot.metadata:
            metadata_by_group[key] = snapshot.metadata

    triplets: list[tuple[str, tuple[float, float, float], dict[str, object]]] = []
    for (phase, source, captured_at), values in grouped.items():
        if not {"home", "draw", "away"}.issubset(values):
            continue
        home, draw, away = values["home"], values["draw"], values["away"]
        if (
            home.fairProbability is not None
            and draw.fairProbability is not None
            and away.fairProbability is not None
        ):
            fair = normalize_probabilities([home.fairProbability, draw.fairProbability, away.fairProbability])
        else:
            fair_home, fair_draw, fair_away = fair_probabilities_from_odds(home.oddsValue, draw.oddsValue, away.oddsValue)
            fair = normalize_probabilities([fair_home, fair_draw, fair_away])
        if sum(fair) > 0:
            triplets.append((phase, (fair[0], fair[1], fair[2]), metadata_by_group.get((phase, source, captured_at), {})))
    return triplets


def current_market_triplets_by_book(snapshots: list[OddsSnapshot], phase: str | None) -> list[tuple[float, float, float]]:
    if not phase:
        return []
    return [
        triplet
        for item_phase, triplet in market_triplets_by_group(snapshots)
        if item_phase == phase
    ]


def market_phase_group_count(snapshots: list[OddsSnapshot], phase: str) -> int:
    return sum(1 for item_phase, _triplet in market_triplets_by_group(snapshots) if item_phase == phase)


def average_triplets(values: list[tuple[float, float, float]]) -> tuple[float, float, float]:
    if not values:
        return 0.0, 0.0, 0.0
    return (
        sum(value[0] for value in values) / len(values),
        sum(value[1] for value in values) / len(values),
        sum(value[2] for value in values) / len(values),
    )


def triplet_disagreement(values: list[tuple[float, float, float]]) -> float:
    if len(values) < 2:
        return 0.0
    means = average_triplets(values)
    variances = [
        sum((value[index] - means[index]) ** 2 for value in values) / len(values)
        for index in range(3)
    ]
    return clamp(sum(sqrt(variance) for variance in variances) / 3, 0.0, 0.35)


def source_phase_weight(source: str, phase: str | None) -> float:
    phase_weight = {
        "closing": 1.0,
        "live": 1.0,
        # In-play prices are conditioned on the score so far; they must never count
        # as pre-match market evidence.
        "in_play": 0.0,
        "preclose": 0.92,
        "movement": 0.88,
        "opening": 0.82,
        "derived": 0.35,
        None: 0.95,
    }.get(phase, 0.9)
    if source.startswith("derived-"):
        return phase_weight * 0.35
    return phase_weight


# Canonical phase preference for choosing the single "current market" view.
# Freshest usable pre-match information first; unknown phases sit between the
# analysis-time capture ("live") and older scheduled captures. Must stay aligned
# with filter_preferred_market_groups in odds_conditioned.
MARKET_PHASE_RANKS = {
    "closing": 0,
    "preclose": 1,
    "live": 2,
    "movement": 4,
    "opening": 5,
    "derived": 7,
    "in_play": 8,
}
UNKNOWN_MARKET_PHASE_RANK = 3


def market_phase_rank(phase: str | None) -> int:
    normalized = (phase or "").strip().lower()
    if not normalized:
        return UNKNOWN_MARKET_PHASE_RANK
    return MARKET_PHASE_RANKS.get(normalized, UNKNOWN_MARKET_PHASE_RANK)


def preferred_weighted_average(entries: list[tuple[float, float, int]]) -> float:
    """Average only the most-preferred phase present instead of mixing stale and
    fresh prices (e.g. opening odds must not dilute closing odds)."""
    if not entries:
        return 0.0
    best_rank = min(rank for _value, _weight, rank in entries)
    return weighted_average(
        [(value, weight) for value, weight, rank in entries if rank == best_rank]
    )


def weighted_average(values: list[tuple[float, float]]) -> float:
    numerator = sum(value * weight for value, weight in values)
    denominator = sum(weight for _value, weight in values)
    if denominator <= 0:
        return 0.0
    return round(numerator / denominator, 4)


def metadata_number(metadata: dict[str, object], key: str) -> float | None:
    value = metadata.get(key)
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return None
    return None


def normalize_probabilities(values: list[float | None]) -> tuple[float, ...]:
    positive = [max(float(value or 0.0), 0.0001) for value in values]
    total = sum(positive)
    if total <= 0:
        return tuple(0.0 for _ in positive)
    normalized = [value / total for value in positive]
    return tuple(round(value, 4) for value in normalized)


def fair_probabilities_from_odds(
    home_odds: float | None, draw_odds: float | None, away_odds: float | None
) -> tuple[float | None, float | None, float | None]:
    if not home_odds or not draw_odds or not away_odds:
        return None, None, None

    return shin_fair_probabilities([home_odds, draw_odds, away_odds])


def shin_fair_probabilities(odds: list[float]) -> tuple[float | None, float | None, float | None]:
    inverse_odds = [1 / price for price in odds if price and price > 1.0]
    if len(inverse_odds) != len(odds):
        return None, None, None

    overround = sum(inverse_odds)
    if overround <= 1.0:
        normalized = normalize_probabilities(inverse_odds)
        return normalized[0], normalized[1], normalized[2]

    z_low = 0.0
    z_high = 0.999
    best: tuple[float, float, float] | None = None

    for _ in range(60):
        z_mid = (z_low + z_high) / 2
        probabilities = [
            max(
                0.0,
                (
                    sqrt(
                        z_mid * z_mid
                        + (4 * (1 - z_mid) * (implied * implied)) / overround
                    )
                    - z_mid
                )
                / (2 * (1 - z_mid)),
            )
            for implied in inverse_odds
        ]
        total = sum(probabilities)
        if total <= 0:
            break

        normalized = normalize_probabilities(probabilities)
        best = (normalized[0], normalized[1], normalized[2])
        if abs(total - 1.0) < 1e-7:
            break
        if total > 1.0:
            z_low = z_mid
        else:
            z_high = z_mid

    if best is not None:
        return best

    normalized = normalize_probabilities(inverse_odds)
    return normalized[0], normalized[1], normalized[2]


def implied_from_odds(odds: float | None) -> float:
    if odds is None or odds <= 1:
        return 0.0
    return round(1 / odds, 4)


def time_decayed_form_score(form: TeamFormSnapshot | None) -> float:
    if form is None:
        return 0.0

    xg_diff = form.xgDiff
    if xg_diff is None:
        xg_for = form.xgFor if form.xgFor is not None else form.avgGoalsScored
        xg_against = form.xgAgainst if form.xgAgainst is not None else form.avgGoalsConceded
        xg_diff = xg_for - xg_against

    strength = form.strengthRating or 0.0
    sample_scale = clamp((form.xgSampleSize or 3) / 5, 0.45, 1.0)
    result_signal = recent_result_signal(form.last5Results)
    return round((0.72 * xg_diff + 0.2 * strength + 0.08 * result_signal) * sample_scale, 4)


def recent_result_signal(results: list[str]) -> float:
    if not results:
        return 0.0
    mapping = {"W": 1.0, "D": 0.0, "L": -1.0}
    weights = [exp(-0.35 * index) for index, _item in enumerate(reversed(results[-5:]))]
    values = [mapping.get(item, 0.0) for item in reversed(results[-5:])]
    total = sum(weights)
    return 0.0 if total <= 0 else round(sum(value * weight for value, weight in zip(values, weights)) / total, 4)


def xg_pair(form: TeamFormSnapshot | None) -> tuple[float, float]:
    if form is None:
        return LEAGUE_AVG_HOME_XG, LEAGUE_AVG_AWAY_XG

    raw_for = form.xgFor if form.xgFor is not None else max(0.25, form.avgGoalsScored * 0.95)
    raw_against = (
        form.xgAgainst
        if form.xgAgainst is not None
        else max(0.2, form.avgGoalsConceded * 0.97)
    )
    sample_scale = clamp((form.xgSampleSize or 3) / 5, 0.35, 1.0)
    xg_for = LEAGUE_AVG_HOME_XG * (1 - sample_scale) + raw_for * sample_scale
    xg_against = LEAGUE_AVG_AWAY_XG * (1 - sample_scale) + raw_against * sample_scale
    return float(round(xg_for, 4)), float(round(xg_against, 4))


def short_rest_penalty(snapshot: TeamIntelligenceSnapshot) -> float:
    rest_days = snapshot.restDays
    if rest_days is None or rest_days > SHORT_REST_THRESHOLD_DAYS:
        return 0.0
    return round(-0.065 - max(SHORT_REST_THRESHOLD_DAYS - rest_days, 0) * 0.02, 4)


def motivation_adjustment(snapshot: TeamIntelligenceSnapshot) -> float:
    return clamp(snapshot.motivation * 0.025, -0.05, 0.05)


def nonlinear_availability_adjustment(snapshot: TeamIntelligenceSnapshot) -> float:
    attack_penalty, defense_penalty = attacking_defensive_absence_adjustments(snapshot)
    stability_penalty = clamp((snapshot.squadStability - 1.0) * 0.18, -0.11, 0.0)
    base = snapshot.availabilityPenalty * 0.28 + attack_penalty * 0.44 + defense_penalty * 0.22 + stability_penalty
    return clamp(base, -0.36, 0.04)


def attacking_defensive_absence_adjustments(
    snapshot: TeamIntelligenceSnapshot,
) -> tuple[float, float]:
    attack_penalty = snapshot.attackAvailabilityPenalty
    defense_penalty = snapshot.defenseAvailabilityPenalty
    if attack_penalty == 0 and defense_penalty == 0 and snapshot.absences:
        total_impact = 0.0
        attack_impact = 0.0
        defense_impact = 0.0
        for absence in snapshot.absences:
            replacement_modifier = 0.8 + 0.35 * replacement_quality_gap(absence.replacementQuality)
            weighted_impact = (
                absence.impactScore
                * availability_status_weight(absence.status)
                * starter_probability_weight(absence.starterProbability)
                * replacement_modifier
            )
            total_impact += weighted_impact
            attack_impact += weighted_impact * (
                absence.attackImpact
                if absence.attackImpact is not None
                else 0.75
                if absence.position in ATTACK_POSITIONS
                else 0.25
            )
            defense_impact += weighted_impact * (
                absence.defenseImpact
                if absence.defenseImpact is not None
                else 0.75
                if absence.position in {"GK", "CB", "FB", "DM"}
                else 0.25
            )
        attack_penalty = -clamp(attack_impact + total_impact * 0.1, 0.0, 0.35)
        defense_penalty = -clamp(defense_impact + total_impact * 0.08, 0.0, 0.35)
    return attack_penalty, defense_penalty


def availability_status_weight(status: str | None) -> float:
    if status == "suspended":
        return 1.0
    if status == "out":
        return 0.92
    if status == "doubtful":
        return 0.55
    return 0.7


def starter_probability_weight(probability: float | None) -> float:
    if probability is None:
        return 0.72
    return clamp(0.35 + 0.65 * probability, 0.35, 1.0)


def replacement_quality_gap(replacement_quality: float | None) -> float:
    if replacement_quality is None:
        return 0.35
    return clamp(1 - replacement_quality, 0.0, 1.0)


def normalized_position(position: str | None) -> str:
    value = (position or "").strip().upper()
    if value in {"GK", "CB", "FB", "DM", "CM", "AM", "ST"}:
        return value
    if "GOAL" in value:
        return "GK"
    if "BACK" in value or "DEF" in value:
        return "CB"
    if "WING" in value:
        return "Winger"
    if "MID" in value:
        return "CM"
    if "FORWARD" in value or "STRIKER" in value:
        return "ST"
    return position or "Unknown"


def default_attack_share(position: str | None) -> float:
    normalized = normalized_position(position)
    if normalized in {"ST", "Winger", "AM"}:
        return 0.78
    if normalized in {"CM", "DM"}:
        return 0.45
    if normalized == "FB":
        return 0.35
    if normalized in {"GK", "CB"}:
        return 0.15
    return 0.5


def default_defense_share(position: str | None) -> float:
    normalized = normalized_position(position)
    if normalized == "GK":
        return 0.92
    if normalized in {"CB", "FB", "DM"}:
        return 0.78
    if normalized == "CM":
        return 0.48
    if normalized in {"AM", "Winger"}:
        return 0.28
    if normalized == "ST":
        return 0.18
    return 0.5


def sigmoid(value: float) -> float:
    return 1 / (1 + exp(-value))


def exponential_rotation_penalty(snapshot: TeamIntelligenceSnapshot) -> float:
    rotation = clamp(snapshot.rotationRisk, 0.0, 1.0)
    stability_factor = clamp(1.12 - snapshot.squadStability, 0.72, 1.2)
    penalty = -0.16 * (rotation**1.85) * stability_factor
    return round(penalty, 4)


def safe_logit(probability: float | None) -> float:
    if probability is None:
        return 0.0
    bounded = clamp(probability, 0.01, 0.99)
    return log(bounded / (1 - bounded))


def clr_triplet(
    home_probability: float, draw_probability: float, away_probability: float
) -> tuple[float, float, float]:
    home = clamp(home_probability, 1e-4, 0.9999)
    draw = clamp(draw_probability, 1e-4, 0.9999)
    away = clamp(away_probability, 1e-4, 0.9999)
    geometric_mean = exp((log(home) + log(draw) + log(away)) / 3)
    return (
        round(log(home / geometric_mean), 6),
        round(log(draw / geometric_mean), 6),
        round(log(away / geometric_mean), 6),
    )


def data_quality_score(
    request: InternalPredictRequest,
    effective_sample_size: float,
) -> float:
    coverage = 1.0
    if request.match.coverage.form != "fresh":
        coverage -= 0.14
    if request.intelligence.dataState != "fresh":
        coverage -= 0.12
    if request.odds.dataState != "fresh":
        coverage -= 0.08
    if determine_odds_basis(request) == "derived":
        coverage -= 0.16
    historical_support = clamp(log(1 + effective_sample_size) / log(31), 0.0, 1.0)
    weather_context_bonus = 0.03 * build_weather_features(request).confidence
    return round(clamp(0.55 * coverage + 0.45 * historical_support + weather_context_bonus, 0.18, 0.98), 4)


def lineup_scenario_weights(snapshot: TeamIntelligenceSnapshot) -> dict[str, float]:
    certainty = clamp(snapshot.lineupConfidence, 0.1, 0.98)
    adverse = clamp((1 - certainty) * (0.65 + snapshot.rotationRisk * 0.4), 0.08, 0.38)
    best = clamp(certainty * 0.35, 0.18, 0.46)
    neutral = max(1 - best - adverse, 0.24)
    total = best + neutral + adverse
    return {
        "best_expected": round(best / total, 4),
        "neutral": round(neutral / total, 4),
        "adverse": round(adverse / total, 4),
    }


GOALKEEPER_QUALITY_NEUTRAL = 0.5
GOALKEEPER_LAMBDA_CAP = 0.025
GOALKEEPER_LAMBDA_SENSITIVITY = 0.08


def build_goalkeeper_proxy_features(request: InternalPredictRequest) -> GoalkeeperProxyFeatures:
    gate = build_market_residual_gate(request)
    home_gk = request.intelligence.home.goalkeeperContext
    away_gk = request.intelligence.away.goalkeeperContext

    if home_gk is None and away_gk is None:
        return GoalkeeperProxyFeatures(skipped=True)

    home_quality = home_gk.qualityProxy if home_gk else GOALKEEPER_QUALITY_NEUTRAL
    away_quality = away_gk.qualityProxy if away_gk else GOALKEEPER_QUALITY_NEUTRAL
    home_confidence = home_gk.dataConfidence if home_gk else 0.0
    away_confidence = away_gk.dataConfidence if away_gk else 0.0

    home_deviation = home_quality - GOALKEEPER_QUALITY_NEUTRAL
    away_deviation = away_quality - GOALKEEPER_QUALITY_NEUTRAL

    home_lambda_adj = clamp(
        -away_deviation * GOALKEEPER_LAMBDA_SENSITIVITY * away_confidence * gate,
        -GOALKEEPER_LAMBDA_CAP,
        GOALKEEPER_LAMBDA_CAP,
    )
    away_lambda_adj = clamp(
        -home_deviation * GOALKEEPER_LAMBDA_SENSITIVITY * home_confidence * gate,
        -GOALKEEPER_LAMBDA_CAP,
        GOALKEEPER_LAMBDA_CAP,
    )

    has_signal = any(
        abs(adj) > 0.0001
        for adj in (home_lambda_adj, away_lambda_adj)
    )

    return GoalkeeperProxyFeatures(
        home_quality_proxy=round(home_quality, 4),
        away_quality_proxy=round(away_quality, 4),
        home_data_confidence=round(home_confidence, 4),
        away_data_confidence=round(away_confidence, 4),
        home_lambda_adjustment=round(home_lambda_adj, 4),
        away_lambda_adjustment=round(away_lambda_adj, 4),
        skipped=not has_signal,
    )

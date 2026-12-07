import copy
import json
import sys
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from ml_app.main import app
from ml_app.models import InternalExplainRequest, InternalPredictRequest
from ml_app.services.artifacts import calibrate_binary_probability, enabled_residual_groups, market_confidence_cap, market_skill_signal, residual_evidence_weight
from ml_app.services.explanation import build_deterministic_explanation, build_explanation
from ml_app.services.feature_engineering import fair_probabilities_from_odds
import ml_app.services.prediction as prediction_service
from ml_app.services.prediction import (
    anchor_binary_to_market,
    blend_winner_around_market,
    build_dixon_coles_matrix,
    calibrate_winner_probabilities,
    calculate_confidence_score,
    calculate_market_confidence,
    derive_market_lambdas,
    derive_scoreline_prediction,
    expected_skill_index,
    has_real_market_odds,
    historical_odds_confidence_modifier,
    run_prediction,
    sum_matrix,
    time_decayed_binary_rate,
    winner_outcome_prior,
)
from ml_app.services.market_math import over25_probability_from_total_lambda, total_lambda_from_over25_probability
from ml_app.services.odds_conditioned import build_historical_odds_evidence
from ml_app.models import HistoricalCandidate, SimilarMatch


client = TestClient(app)


def install_fake_deepseek(monkeypatch, response_payload=None):
    calls: list[dict] = []
    clients: list[dict] = []
    payload = response_payload or {
        "summary": "DeepSeek analysis summary.",
        "reasons": [
            "Historical similar-odds evidence used in the deterministic prediction.",
            "The calibrated model probabilities remain the source of truth.",
            "Market uncertainty was retained in the final explanation.",
        ],
        "detailedAnalysis": {
            "verdict": "DeepSeek explained the deterministic model output.",
            "keySignals": ["Signal one.", "Signal two."],
            "marketRead": ["Market one.", "Market two."],
            "uncertaintyNotes": ["Uncertainty one.", "Uncertainty two."],
        },
        "betRecommendation": {
            "id": None,
            "status": "no_play",
            "market": None,
            "selection": None,
            "label": "No bet",
            "lineValue": None,
            "averageOdds": None,
            "bestOdds": None,
            "bestOddsBookmaker": None,
            "bestPriceExpectedValue": None,
            "expectedClvPercent": None,
            "modelProbability": None,
            "marketFairProbability": None,
            "edge": None,
            "expectedValue": None,
            "confidence": 0,
            "rationale": ["No candidate cleared the gates."],
            "riskNotes": ["Wait for better odds."],
        },
        "betRecommendations": [],
    }

    class FakeResponses:
        def create(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(output_text=json.dumps(payload))

    class FakeOpenAI:
        def __init__(self, **kwargs):
            clients.append(kwargs)
            self.responses = FakeResponses()

    monkeypatch.setenv("DEEPSEEK_API_KEY", "deepseek-key")
    monkeypatch.setitem(sys.modules, "openai", SimpleNamespace(OpenAI=FakeOpenAI))
    return calls, clients


def test_predict_endpoint_returns_expanded_payload() -> None:
    response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["modelVersion"] == "JJ-forecast v1.0 preview"
    assert 0 <= payload["confidenceScore"] <= 1
    assert payload["dataQualityScore"] > 0
    assert payload["calibrationVersion"]
    assert 0 <= payload["confidenceComponents"]["localBrierSkill"] <= 1
    assert payload["confidenceComponents"]["localBrierSkill"] == payload["confidenceComponents"]["forecastBrierSkill"]
    assert 0 <= payload["confidenceComponents"]["marketEdgeSkill"] <= 1
    assert 0 <= payload["confidenceComponents"]["expectedResolution"] <= 1
    assert 0 <= payload["confidenceComponents"]["reliabilityConfidence"] <= 1
    assert 0 <= payload["confidenceComponents"]["calibrationError"] <= 1
    assert 0 <= payload["confidenceComponents"]["idqs"] <= 1
    assert 0 <= payload["confidenceComponents"]["talmMargin"] <= 1
    assert set(payload["calibrationDiagnostics"].keys()) == {"winner", "over25", "btts"}
    assert payload["calibrationDiagnostics"]["winner"]["forecastBrierSkill"] > 0
    assert payload["expectedGoals"]["total"] > 0
    assert payload["historicalSummary"]["sampleSize"] >= 1
    assert payload["historicalEvidence"]["devigMethod"] == "shin"
    assert payload["historicalEvidence"]["knnSupport"]["k"] >= 1
    assert payload["historicalEvidence"]["uncertainty"]["effectiveSampleSize"] >= 1
    assert 0 <= payload["historicalEvidence"]["blend"]["historicalWeight"] <= 0.55
    assert payload["scorelinePrediction"]["probability"] > 0
    assert payload["marketReport"]["totalGoals"] == payload["expectedGoals"]["total"]
    assert len(payload["breakdown"]["contributions"]) >= 6
    assert payload["probabilityModel"]["kind"] == "dixon_coles"
    assert payload["probabilityModel"]["matrixMass"] > 0.99
    provenance = payload["predictionProvenance"]
    assert provenance["asOf"] == "2026-03-26T10:05:00+00:00"
    assert provenance["horizon"] == "closing"
    assert provenance["baselineSource"] == "bet365"
    assert provenance["baselineMethod"] == "shin"
    assert provenance["baselineProbability"]
    assert abs(sum(provenance["modelDelta"].values())) < 1e-5


def test_predict_probabilities_are_normalized_and_home_favored() -> None:
    prediction = run_prediction(
        InternalPredictRequest.model_validate(prediction_request_payload())
    )
    total = sum(prediction.winnerPrediction.values())
    assert abs(total - 1.0) < 0.001
    assert prediction.winnerPrediction["home"] > prediction.winnerPrediction["away"]
    assert prediction.probabilityModel.kind == "dixon_coles"
    assert 0 <= prediction.marketConfidence.winner <= prediction.confidenceScore
    assert 0 <= prediction.marketConfidence.goals <= 1
    assert 0 <= prediction.marketConfidence.btts <= 1
    assert 0 <= prediction.marketConfidence.corners <= 1
    assert 0 <= prediction.marketConfidence.cards <= 1


def test_api_football_external_prediction_is_advisory_only() -> None:
    baseline = run_prediction(
        InternalPredictRequest.model_validate(prediction_request_payload())
    )
    payload = prediction_request_payload()
    payload["externalPrediction"] = {
        "provider": "api-football",
        "fixtureId": "12345",
        "probabilities": {"home": 0.7, "draw": 0.2, "away": 0.1},
        "comparison": {
            "attackHome": 0.7,
            "attackAway": 0.3,
            "defenseHome": 0.6,
            "defenseAway": 0.4,
            "formHome": 0.65,
            "formAway": 0.35,
            "totalHome": 0.62,
            "totalAway": 0.38,
        },
        "impactMode": "advisory",
    }

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))

    assert prediction.winnerPrediction["home"] > baseline.winnerPrediction["home"]
    assert prediction.winnerPrediction["home"] - baseline.winnerPrediction["home"] < 0.03
    assert prediction.featureSummary.externalPredictionProvider == "api-football"
    assert 0 < prediction.featureSummary.externalPredictionWeight <= 0.05
    assert prediction.featureSummary.externalPredictionHome == 0.7
    assert prediction.featureSummary.externalPredictionAttackEdge == 0.4
    assert prediction.featureSummary.externalPredictionDefenseEdge == 0.2
    assert prediction.featureSummary.externalPredictionFormEdge == 0.3
    assert prediction.featureSummary.externalPredictionStrengthEdge == 0.24
    assert "api_football_external_prediction" in {
        item.key for item in prediction.breakdown.contributions
    }


def test_market_bundle_supports_btts_and_team_histories() -> None:
    prediction = run_prediction(
        InternalPredictRequest.model_validate(prediction_request_payload())
    )

    assert prediction.marketReport.btts > 0
    assert prediction.marketConfidence.btts > 0
    assert prediction.marketConfidence.goals > 0
    assert prediction.marketConfidence.corners > 0
    assert prediction.marketConfidence.cards > 0


def test_corner_prediction_responds_to_recent_corner_pressure() -> None:
    high_pressure = prediction_request_payload()
    low_pressure = prediction_request_payload()

    for match in high_pressure["teamHistories"]["home"] + high_pressure["teamHistories"]["away"]:
        match["cornersFor"] = 8
        match["cornersAgainst"] = 6
        match["totalCorners"] = 14
        match["shotsFor"] = 17
        match["shotsOnTargetFor"] = 7

    for match in low_pressure["teamHistories"]["home"] + low_pressure["teamHistories"]["away"]:
        match["cornersFor"] = 3
        match["cornersAgainst"] = 3
        match["totalCorners"] = 6
        match["shotsFor"] = 8
        match["shotsOnTargetFor"] = 2

    high_prediction = run_prediction(
        InternalPredictRequest.model_validate(high_pressure)
    )
    low_prediction = run_prediction(
        InternalPredictRequest.model_validate(low_pressure)
    )

    assert high_prediction.marketReport.totalCorners > low_prediction.marketReport.totalCorners
    assert high_prediction.marketReport.totalCorners - low_prediction.marketReport.totalCorners >= 1.5


def test_weather_context_conservatively_adjusts_side_markets() -> None:
    baseline_payload = prediction_request_payload()
    mark_odds_as_derived(baseline_payload)
    baseline = run_prediction(
        InternalPredictRequest.model_validate(baseline_payload)
    )
    extreme_weather_payload = prediction_request_payload()
    mark_odds_as_derived(extreme_weather_payload)
    extreme_weather_payload["match"]["weather"] = {
        "summary": "hot, windy, humid",
        "temperatureC": 34,
        "windSpeedMps": 10,
        "humidityPct": 70,
        "precipitationMm": 2,
        "venueLatitude": 51.555,
        "venueLongitude": -0.1086,
        "capturedAt": "2026-03-26T10:00:00Z",
    }

    adjusted = run_prediction(
        InternalPredictRequest.model_validate(extreme_weather_payload)
    )

    assert adjusted.featureSummary.weatherConfidence > 0
    assert adjusted.featureSummary.weatherGoalAdjustment < 0
    assert adjusted.featureSummary.weatherCardAdjustment > 0
    assert adjusted.expectedGoals.total < baseline.expectedGoals.total
    assert adjusted.marketReport.totalCards > baseline.marketReport.totalCards


def test_altitude_context_is_neutral_without_trusted_source_and_capped_when_valid() -> None:
    from ml_app.services.feature_engineering import build_weather_features

    payload = prediction_request_payload()
    payload["match"]["weather"] = {
        "summary": None,
        "venueLatitude": 39.743,
        "venueLongitude": -105.02,
        "venueAltitudeM": 1609,
        "venueAltitudeSource": "manual-note",
        "venueSourceUrls": [],
    }
    untrusted = build_weather_features(InternalPredictRequest.model_validate(payload))

    payload["match"]["weather"]["venueAltitudeSource"] = "open-topo-data"
    payload["match"]["weather"]["venueSourceUrls"] = [
        "https://api.opentopodata.org/v1/aster30m?locations=39.743000%2C-105.020000"
    ]
    trusted = build_weather_features(InternalPredictRequest.model_validate(payload))

    assert untrusted.goal_log_adjustment == 0
    assert trusted.confidence == 0.2
    assert -0.025 <= trusted.goal_log_adjustment < 0
    assert 0 < trusted.card_log_adjustment <= 0.01


def test_market_movement_is_exposed_as_capped_residual() -> None:
    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = [
        {
            "source": "bet365",
            "market": "1x2",
            "selection": "home",
            "oddsValue": 2.35,
            "impliedProbability": 0.4255,
            "fairProbability": 0.401,
            "phase": "opening",
            "capturedAt": "2026-03-25T09:00:00Z",
        },
        {
            "source": "bet365",
            "market": "1x2",
            "selection": "draw",
            "oddsValue": 3.35,
            "impliedProbability": 0.2985,
            "fairProbability": 0.281,
            "phase": "opening",
            "capturedAt": "2026-03-25T09:00:00Z",
        },
        {
            "source": "bet365",
            "market": "1x2",
            "selection": "away",
            "oddsValue": 3.15,
            "impliedProbability": 0.3175,
            "fairProbability": 0.318,
            "phase": "opening",
            "capturedAt": "2026-03-25T09:00:00Z",
        },
        *payload["odds"]["snapshots"],
    ]

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))
    contribution_keys = {item.key for item in prediction.breakdown.contributions}

    assert prediction.featureSummary.marketMovementStrength > 0
    assert prediction.featureSummary.marketMomentumHome > 0
    assert "market_movement_residual" in contribution_keys
    assert abs(
        next(item for item in prediction.breakdown.contributions if item.key == "market_movement_residual").value
    ) <= 0.035


def test_referee_discipline_and_red_hazard_are_reported_with_shrinkage() -> None:
    prediction = run_prediction(
        InternalPredictRequest.model_validate(prediction_request_payload())
    )

    assert prediction.featureSummary.refereeSampleSize >= 2
    assert 0.05 <= prediction.markets["red_card_hazard"] <= 0.32
    assert prediction.markets["yellow_cards_total"] > 0
    assert prediction.featureSummary.disciplineYellowCardsTotal == prediction.markets["yellow_cards_total"]


def test_referee_profile_adds_foul_penalty_and_home_bias_context() -> None:
    baseline = run_prediction(
        InternalPredictRequest.model_validate(prediction_request_payload())
    )
    payload = prediction_request_payload()
    payload["refereeProfile"] = {
        "referee": "Michael Oliver",
        "sampleSize": 16,
        "foulsPerMatch": 31.2,
        "cardsPerMatch": 6.1,
        "penaltiesPerMatch": 0.42,
        "homePenaltyShare": 0.78,
        "homeFoulDifferential": -1.4,
        "homeCardDifferential": -0.6,
        "shrinkageWeight": 0.44,
        "source": "local-match-stats",
        "computedAt": "2026-03-26T10:04:00Z",
    }

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))
    contribution_keys = {item.key for item in prediction.breakdown.contributions}

    assert prediction.featureSummary.refereeFoulsPerMatch == 31.2
    assert prediction.featureSummary.refereePenaltiesPerMatch == 0.42
    assert prediction.featureSummary.refereeHomeBiasAdjustment > 0
    assert prediction.featureSummary.refereeSampleSize == 16
    assert prediction.marketReport.totalCards > baseline.marketReport.totalCards
    assert "referee_home_bias" in contribution_keys


def test_goalkeeper_or_defensive_xi_gap_lifts_opponent_lambda() -> None:
    baseline_payload = prediction_request_payload()
    mark_odds_as_derived(baseline_payload)
    baseline = run_prediction(
        InternalPredictRequest.model_validate(baseline_payload)
    )
    payload = prediction_request_payload()
    mark_odds_as_derived(payload)
    payload["intelligence"]["away"]["absences"] = [
        {
            "playerName": "Alisson Becker",
            "position": "GK",
            "status": "out",
            "impactScore": 0.82,
            "defenseImpact": 1.0,
            "replacementQuality": 0.25,
            "starterProbability": 0.95,
            "note": "Unexpected goalkeeper absence.",
        }
    ]

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))
    contribution_keys = {item.key for item in prediction.breakdown.contributions}

    assert prediction.featureSummary.awayXiStrengthDelta < baseline.featureSummary.awayXiStrengthDelta
    assert prediction.expectedGoals.home > baseline.expectedGoals.home
    assert "away_xi_defense_gap" in contribution_keys


def test_winner_confidence_uses_idqs_and_talm_floor() -> None:
    prediction = run_prediction(
        InternalPredictRequest.model_validate(prediction_request_payload())
    )

    assert prediction.confidenceComponents.idqs is not None
    assert prediction.confidenceComponents.talmMargin is not None
    assert prediction.confidenceComponents.informationIntegrity is not None
    base_score = calculate_confidence_score(prediction.confidenceComponents, 0.5, 0.5)
    expected_modifier = historical_odds_confidence_modifier(
        prediction.historicalEvidence.uncertainty.stability if prediction.historicalEvidence else 0.0,
        prediction.historicalEvidence.uncertainty.marketFallbackWeight if prediction.historicalEvidence else 1.0,
    )

    assert prediction.confidenceScore > 0
    assert abs(prediction.confidenceScore - round(base_score * expected_modifier, 2)) <= 0.01


def test_historical_odds_cluster_quality_gently_modifies_confidence() -> None:
    strong_modifier = historical_odds_confidence_modifier(0.92, 0.08)
    weak_modifier = historical_odds_confidence_modifier(0.08, 0.92)

    assert strong_modifier > weak_modifier
    assert 0.94 <= weak_modifier <= 1.06
    assert 0.94 <= strong_modifier <= 1.06


def test_confidence_penalizes_missing_blocks() -> None:
    payload = prediction_request_payload()
    payload["match"]["form"] = []
    payload["historicalCandidates"] = []
    payload["odds"]["snapshots"] = []
    payload["intelligence"]["dataState"] = "partial"
    response = client.post("/internal/predict", json=payload)

    assert response.status_code == 200
    prediction = response.json()
    assert prediction["confidenceScore"] <= 0.3
    assert "form" in prediction["featureSummary"]["missingBlocks"]
    assert "historical" in prediction["featureSummary"]["missingBlocks"]
    assert "odds" in prediction["featureSummary"]["missingBlocks"]


def test_far_historical_odds_fallbacks_toward_market_when_neighbors_are_sparse() -> None:
    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = [
        {
            "source": "bet365",
            "market": "1x2",
            "selection": "home",
            "oddsValue": 1.44,
            "impliedProbability": 0.6944,
            "fairProbability": 0.637,
        },
        {
            "source": "bet365",
            "market": "1x2",
            "selection": "draw",
            "oddsValue": 4.8,
            "impliedProbability": 0.2083,
            "fairProbability": 0.191,
        },
        {
            "source": "bet365",
            "market": "1x2",
            "selection": "away",
            "oddsValue": 7.5,
            "impliedProbability": 0.1333,
            "fairProbability": 0.122,
        },
    ]

    response = client.post("/internal/predict", json=payload)

    assert response.status_code == 200
    prediction = response.json()
    evidence = prediction["historicalEvidence"]
    market = evidence["marketBaseline"]
    shrunk = evidence["shrunkProbabilities"]
    assert evidence["uncertainty"]["marketFallbackWeight"] > 0.5
    assert (
        abs(shrunk["home"] - market["home"])
        + abs(shrunk["draw"] - market["draw"])
        + abs(shrunk["away"] - market["away"])
    ) < 0.15


def test_similarity_lookup_prefers_strict_shin_cluster_radius() -> None:
    payload = prediction_request_payload()
    payload["historicalCandidates"] = [
        {
            "id": "near-cluster",
            "date": "2026-03-20T12:00:00Z",
            "league": "Premier League",
            "homeTeam": "Arsenal",
            "awayTeam": "Manchester United",
            "result": "home",
            "homeGoals": 2,
            "awayGoals": 1,
            "totalGoals": 3,
            "totalCorners": 10,
            "totalCards": 4,
            "homeOdds": 2.08,
            "drawOdds": 3.26,
            "awayOdds": 3.58,
        },
        {
            "id": "far-price-1",
            "date": "2026-03-19T12:00:00Z",
            "league": "Premier League",
            "homeTeam": "Chelsea",
            "awayTeam": "Everton",
            "result": "away",
            "homeGoals": 0,
            "awayGoals": 1,
            "totalGoals": 1,
            "totalCorners": 8,
            "totalCards": 5,
            "homeOdds": 1.44,
            "drawOdds": 4.8,
            "awayOdds": 7.5,
        },
        {
            "id": "far-price-2",
            "date": "2026-03-18T12:00:00Z",
            "league": "La Liga",
            "homeTeam": "Barcelona",
            "awayTeam": "Getafe",
            "result": "home",
            "homeGoals": 3,
            "awayGoals": 0,
            "totalGoals": 3,
            "totalCorners": 12,
            "totalCards": 3,
            "homeOdds": 1.38,
            "drawOdds": 5.1,
            "awayOdds": 8.4,
        },
    ]

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))

    ranked_ids = [match.id for match in prediction.rankedHistoricalMatches]
    assert ranked_ids == ["near-cluster"]
    assert prediction.historicalEvidence is not None
    assert prediction.historicalEvidence.devigMethod == "shin"


def test_sanitizer_drops_in_play_odds_and_future_rows() -> None:
    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = [
        *payload["odds"]["snapshots"],
        {
            "source": "the-odds-api:pinnacle",
            "market": "1x2",
            "selection": "home",
            "oddsValue": 12.0,
            "impliedProbability": 0.0833,
            "fairProbability": 0.08,
            "phase": "in_play",
        },
        {
            "source": "the-odds-api:pinnacle",
            "market": "1x2",
            "selection": "home",
            "oddsValue": 11.0,
            "impliedProbability": 0.0909,
            "fairProbability": 0.09,
            "phase": "live",
            "capturedAt": "2026-03-26T12:45:00Z",
        },
    ]
    payload["historicalCandidates"] = [
        *payload["historicalCandidates"],
        {
            "id": "future-candidate",
            "date": "2026-04-02T12:00:00Z",
            "league": "Premier League",
            "homeTeam": "Arsenal",
            "awayTeam": "Liverpool",
            "result": "away",
            "homeGoals": 0,
            "awayGoals": 4,
            "totalGoals": 4,
            "homeOdds": 2.1,
            "drawOdds": 3.25,
            "awayOdds": 3.55,
        },
    ]

    request = InternalPredictRequest.model_validate(payload)
    prediction = run_prediction(request)

    assert prediction.featureSummary.sanitizedInPlayOddsDropped == 2
    assert prediction.featureSummary.sanitizedFutureCandidatesDropped == 1
    assert all((snapshot.phase or "").lower() != "in_play" for snapshot in request.odds.snapshots)
    assert all(match.id != "future-candidate" for match in prediction.rankedHistoricalMatches)
    # The absurd in-play prices must not leak into the market baseline.
    assert prediction.featureSummary.avgHomeImpliedProbability > 0.3


def test_sanitizer_drops_post_kickoff_odds_mislabeled_as_closing() -> None:
    baseline = run_prediction(
        InternalPredictRequest.model_validate(prediction_request_payload())
    )
    payload = prediction_request_payload()
    payload["odds"]["snapshots"].extend(
        {
            "source": "post-kickoff-mislabeled",
            "market": "1x2",
            "selection": selection,
            "oddsValue": 1 / probability,
            "impliedProbability": probability,
            "fairProbability": probability,
            "phase": "closing",
            "capturedAt": "2026-03-26T12:45:00Z",
        }
        for selection, probability in (("home", 0.05), ("draw", 0.10), ("away", 0.85))
    )

    request = InternalPredictRequest.model_validate(payload)
    prediction = run_prediction(request)

    assert prediction.featureSummary.sanitizedInPlayOddsDropped == 3
    assert all(snapshot.source != "post-kickoff-mislabeled" for snapshot in request.odds.snapshots)
    assert prediction.winnerPrediction == baseline.winnerPrediction
    assert prediction.expectedGoals == baseline.expectedGoals


def test_unrelated_real_market_does_not_promote_derived_core_markets() -> None:
    derived_payload = mark_odds_as_derived(prediction_request_payload())
    baseline = run_prediction(InternalPredictRequest.model_validate(derived_payload))

    mixed_payload = mark_odds_as_derived(prediction_request_payload())
    mixed_payload["odds"]["snapshots"].append(
        {
            "source": "the-odds-api:pinnacle",
            "market": "corners_total",
            "selection": "over",
            "lineValue": 9.5,
            "oddsValue": 1.9,
            "impliedProbability": 1 / 1.9,
            "phase": "closing",
            "capturedAt": "2026-03-26T11:30:00Z",
        }
    )
    request = InternalPredictRequest.model_validate(mixed_payload)

    assert not has_real_market_odds(request, "winner")
    assert not has_real_market_odds(request, "over25")
    assert not has_real_market_odds(request, "btts")

    prediction = run_prediction(request)
    assert prediction.featureSummary.winnerBaseSource == "contextual_dc"
    assert prediction.featureSummary.marketBlendWeight == 0
    assert prediction.winnerPrediction == baseline.winnerPrediction
    assert prediction.expectedGoals == baseline.expectedGoals
    assert prediction.marketReport.over25 == baseline.marketReport.over25
    assert prediction.marketReport.btts == baseline.marketReport.btts


def test_real_winner_market_does_not_promote_derived_binary_fallbacks() -> None:
    mixed_payload = mark_odds_as_derived(prediction_request_payload())
    for snapshot in mixed_payload["odds"]["snapshots"]:
        if snapshot["market"] == "1x2":
            snapshot["source"] = "bet365"
            snapshot["phase"] = "closing"

    without_binary_payload = copy.deepcopy(mixed_payload)
    without_binary_payload["odds"]["snapshots"] = [
        snapshot
        for snapshot in without_binary_payload["odds"]["snapshots"]
        if snapshot["market"] == "1x2"
    ]

    request = InternalPredictRequest.model_validate(mixed_payload)
    assert has_real_market_odds(request, "winner")
    assert not has_real_market_odds(request, "over25")
    assert not has_real_market_odds(request, "btts")

    mixed = run_prediction(request)
    without_binary = run_prediction(
        InternalPredictRequest.model_validate(without_binary_payload)
    )

    assert mixed.featureSummary.winnerBaseSource == "market_direct"
    assert mixed.featureSummary.marketBlendWeight == 1
    assert mixed.winnerPrediction == without_binary.winnerPrediction
    assert mixed.expectedGoals == without_binary.expectedGoals
    assert mixed.marketReport.over25 == without_binary.marketReport.over25
    assert mixed.marketReport.btts == without_binary.marketReport.btts


def test_explain_endpoint_uses_breakdown_and_gaps(monkeypatch) -> None:
    install_fake_deepseek(monkeypatch)
    prediction_response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert prediction_response.status_code == 200

    explain_response = client.post(
        "/internal/explain",
        json={
            "jobId": "job-2",
            "matchId": "api-football:1",
            "match": prediction_request_payload()["match"],
            "prediction": prediction_response.json(),
            "intelligence": prediction_request_payload()["intelligence"],
            "odds": prediction_request_payload()["odds"],
        },
    )
    assert explain_response.status_code == 200
    payload = explain_response.json()
    assert payload["summary"]
    assert any("Historical similar-odds evidence used" in reason for reason in payload["reasons"])
    assert payload["detailedAnalysis"]["verdict"]
    assert payload["betRecommendation"]["status"] == "no_play"
    assert payload["betRecommendation"]["label"] == "No bet"
    assert payload["betRecommendations"]


def test_explanation_uses_deepseek_responses_api(monkeypatch) -> None:
    prediction = run_prediction(InternalPredictRequest.model_validate(prediction_request_payload()))
    request_payload = prediction_request_payload()
    response_payload = {
        "summary": "DeepSeek summary.",
        "reasons": ["DeepSeek reason one.", "DeepSeek reason two.", "DeepSeek reason three."],
        "detailedAnalysis": {
            "verdict": "DeepSeek verdict.",
            "keySignals": ["Signal one.", "Signal two."],
            "marketRead": ["Market one.", "Market two."],
            "uncertaintyNotes": ["Uncertainty one.", "Uncertainty two."],
        },
        "betRecommendation": {
            "id": None,
            "status": "no_play",
            "market": None,
            "selection": None,
            "label": "No bet",
            "lineValue": None,
            "averageOdds": None,
            "modelProbability": None,
            "marketFairProbability": None,
            "edge": None,
            "expectedValue": None,
            "confidence": 0,
            "rationale": ["No candidate cleared the gates."],
            "riskNotes": ["Wait for better odds."],
        },
        "betRecommendations": [],
    }
    calls, clients = install_fake_deepseek(monkeypatch, response_payload)

    explanation = build_explanation(
        InternalExplainRequest.model_validate(
            {
                "jobId": "job-2",
                "matchId": "api-football:1",
                "match": request_payload["match"],
                "prediction": prediction.model_dump(mode="json"),
                "intelligence": request_payload["intelligence"],
                "odds": request_payload["odds"],
            }
        )
    )

    assert explanation.summary == "DeepSeek summary."
    assert clients == [
        {
            "api_key": "deepseek-key",
            "base_url": "https://api.deepseek.com",
        }
    ]
    assert calls
    assert calls[0]["model"] == "deepseek-v4-pro"
    assert calls[0]["reasoning"] == {"effort": "high"}
    assert calls[0]["text"]["format"]["type"] == "json_schema"
    assert "final explanation layer" in calls[0]["input"]


def test_explanation_fails_when_deepseek_responses_call_fails(monkeypatch) -> None:
    prediction = run_prediction(InternalPredictRequest.model_validate(prediction_request_payload()))
    request_payload = prediction_request_payload()

    class FakeResponses:
        def create(self, **_kwargs):
            raise RuntimeError("deepseek unavailable")

    class FakeOpenAI:
        def __init__(self, **_kwargs):
            self.responses = FakeResponses()

    monkeypatch.setenv("DEEPSEEK_API_KEY", "deepseek-key")
    monkeypatch.setitem(sys.modules, "openai", SimpleNamespace(OpenAI=FakeOpenAI))

    with pytest.raises(RuntimeError, match="deepseek unavailable"):
        build_explanation(
            InternalExplainRequest.model_validate(
                {
                    "jobId": "job-2",
                    "matchId": "api-football:1",
                    "match": request_payload["match"],
                    "prediction": prediction.model_dump(mode="json"),
                    "intelligence": request_payload["intelligence"],
                    "odds": request_payload["odds"],
                }
            )
        )


def test_explanation_requires_deepseek_api_key(monkeypatch) -> None:
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    prediction = run_prediction(InternalPredictRequest.model_validate(prediction_request_payload()))
    request_payload = prediction_request_payload()

    with pytest.raises(RuntimeError, match="DEEPSEEK_API_KEY is required"):
        build_explanation(
            InternalExplainRequest.model_validate(
                {
                    "jobId": "job-2",
                    "matchId": "api-football:1",
                    "match": request_payload["match"],
                    "prediction": prediction.model_dump(mode="json"),
                    "intelligence": request_payload["intelligence"],
                    "odds": request_payload["odds"],
                }
            )
        )


def test_explain_endpoint_can_surface_conservative_value_play(monkeypatch) -> None:
    install_fake_deepseek(monkeypatch)
    prediction_response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert prediction_response.status_code == 200
    prediction = prediction_response.json()
    prediction["dataQualityScore"] = 0.8
    prediction["marketReport"]["over25"] = 0.68
    prediction["marketConfidence"]["goals"] = 0.7

    request_payload = prediction_request_payload()
    request_payload["odds"]["dataState"] = "fresh"
    for snapshot in request_payload["odds"]["snapshots"]:
        snapshot["source"] = "the-odds-api:bet365"
        if snapshot["market"] == "totals" and snapshot["selection"] == "over":
            snapshot["oddsValue"] = 2.2
            snapshot["fairProbability"] = 0.44
        if snapshot["market"] == "totals" and snapshot["selection"] == "under":
            snapshot["oddsValue"] = 1.75
            snapshot["fairProbability"] = 0.56

    explain_response = client.post(
        "/internal/explain",
        json={
            "jobId": "job-2",
            "matchId": "api-football:1",
            "match": request_payload["match"],
            "prediction": prediction,
            "intelligence": request_payload["intelligence"],
            "odds": request_payload["odds"],
        },
    )
    assert explain_response.status_code == 200
    payload = explain_response.json()
    assert payload["betRecommendation"]["status"] == "play"
    assert payload["betRecommendation"]["market"] == "goals_total"
    assert payload["betRecommendation"]["selection"] == "over"
    assert payload["betRecommendation"]["expectedValue"] > 0.03
    assert payload["betRecommendations"][0]["id"] == payload["betRecommendation"]["id"]


def test_predict_endpoint_returns_handicap_report_from_spread_odds() -> None:
    request_payload = prediction_request_payload()
    request_payload["odds"]["dataState"] = "fresh"
    request_payload["odds"]["snapshots"].extend([
        {
            "source": "the-odds-api:pinnacle",
            "bookmaker": "pinnacle",
            "market": "spreads",
            "selection": "home",
            "lineValue": -0.5,
            "oddsValue": 2.05,
            "impliedProbability": 0.4878,
            "fairProbability": 0.47,
            "phase": "closing",
        },
        {
            "source": "the-odds-api:pinnacle",
            "bookmaker": "pinnacle",
            "market": "spreads",
            "selection": "away",
            "lineValue": 0.5,
            "oddsValue": 1.82,
            "impliedProbability": 0.5495,
            "fairProbability": 0.53,
            "phase": "closing",
        },
    ])

    response = client.post("/internal/predict", json=request_payload)

    assert response.status_code == 200, response.json()
    payload = response.json()
    assert payload["handicapReport"]["marketAvailable"] is True
    assert payload["handicapReport"]["lineValue"] == -0.5
    assert {item["selection"] for item in payload["handicapReport"]["selections"]} == {"home", "away"}
    assert payload["marketConfidence"]["handicap"] is not None


def test_handicap_value_candidate_is_no_play_until_probability_base_gate_opens(monkeypatch) -> None:
    install_fake_deepseek(monkeypatch)
    request_payload = prediction_request_payload()
    request_payload["odds"]["dataState"] = "fresh"
    request_payload["odds"]["warnings"] = []
    request_payload["odds"]["snapshots"].extend([
        {
            "source": "the-odds-api:pinnacle",
            "bookmaker": "pinnacle",
            "market": "spreads",
            "selection": "home",
            "lineValue": -0.5,
            "oddsValue": 2.4,
            "impliedProbability": 0.4167,
            "fairProbability": 0.42,
            "phase": "closing",
        },
        {
            "source": "the-odds-api:pinnacle",
            "bookmaker": "pinnacle",
            "market": "spreads",
            "selection": "away",
            "lineValue": 0.5,
            "oddsValue": 1.65,
            "impliedProbability": 0.6061,
            "fairProbability": 0.58,
            "phase": "closing",
        },
    ])
    prediction_response = client.post("/internal/predict", json=request_payload)
    assert prediction_response.status_code == 200, prediction_response.json()
    prediction = prediction_response.json()
    prediction["dataQualityScore"] = 0.9
    prediction["marketConfidence"]["winner"] = 0
    prediction["marketConfidence"]["goals"] = 0
    prediction["marketConfidence"]["btts"] = 0
    prediction["marketConfidence"]["handicap"] = 0.8
    prediction["handicapReport"]["selections"][0].update({
        "modelProbability": 0.72,
        "averageOdds": 2.4,
        "marketFairProbability": 0.42,
        "edge": 0.3,
        "expectedValue": 0.55,
    })

    explain_response = client.post(
        "/internal/explain",
        json={
            "jobId": request_payload["jobId"],
            "matchId": request_payload["matchId"],
            "match": request_payload["match"],
            "prediction": prediction,
            "intelligence": request_payload["intelligence"],
            "odds": request_payload["odds"],
        },
    )

    payload = explain_response.json()
    assert explain_response.status_code == 200, payload
    assert payload["betRecommendation"]["status"] == "no_play"
    assert payload["betRecommendation"]["market"] == "asian_handicap"
    assert "probability_base_not_ready_for_handicap" in payload["betRecommendation"]["riskNotes"]


def test_explain_endpoint_uses_market_specific_confidence_gate_for_1x2_value(monkeypatch) -> None:
    install_fake_deepseek(monkeypatch)
    prediction_response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert prediction_response.status_code == 200
    prediction = prediction_response.json()
    prediction["dataQualityScore"] = 0.9
    prediction["winnerPrediction"] = {"home": 0.6048, "draw": 0.2085, "away": 0.1868}
    prediction["marketConfidence"]["winner"] = 0.36
    prediction["marketConfidence"]["goals"] = 0.24
    prediction["marketConfidence"]["btts"] = 0.36

    request_payload = prediction_request_payload()
    request_payload["odds"]["dataState"] = "fresh"
    for snapshot in request_payload["odds"]["snapshots"]:
        snapshot["source"] = "the-odds-api:bet365"
        if snapshot["market"] == "1x2" and snapshot["selection"] == "home":
            snapshot["oddsValue"] = 1.28
            snapshot["fairProbability"] = 0.7607
        if snapshot["market"] == "1x2" and snapshot["selection"] == "draw":
            snapshot["oddsValue"] = 6.34
            snapshot["fairProbability"] = 0.1449
        if snapshot["market"] == "1x2" and snapshot["selection"] == "away":
            snapshot["oddsValue"] = 9.42
            snapshot["fairProbability"] = 0.0943

    explain_response = client.post(
        "/internal/explain",
        json={
            "jobId": "job-2",
            "matchId": "api-football:1",
            "match": request_payload["match"],
            "prediction": prediction,
            "intelligence": request_payload["intelligence"],
            "odds": request_payload["odds"],
        },
    )
    assert explain_response.status_code == 200
    payload = explain_response.json()
    assert payload["betRecommendation"]["status"] == "play"
    assert payload["betRecommendation"]["market"] == "1x2"
    assert payload["betRecommendation"]["selection"] == "away"
    assert payload["betRecommendation"]["confidence"] == 0.36
    assert payload["betRecommendation"]["edge"] >= 0.05
    assert payload["betRecommendation"]["expectedValue"] >= 0.08


def test_value_recommendation_blocks_high_market_disagreement(monkeypatch) -> None:
    install_fake_deepseek(monkeypatch)
    prediction_response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert prediction_response.status_code == 200
    prediction = prediction_response.json()
    prediction["marketConfidence"]["goals"] = 0.7
    prediction["dataQualityScore"] = 0.9
    prediction["featureSummary"]["bookmakerDisagreement"] = 0.11
    request_payload = prediction_request_payload()
    request_payload["odds"]["dataState"] = "fresh"
    request_payload["odds"]["warnings"] = []
    for snapshot in request_payload["odds"]["snapshots"]:
        snapshot["source"] = "the-odds-api:pinnacle"
        if snapshot["market"] == "totals" and snapshot["selection"] == "over":
            snapshot["oddsValue"] = 2.25
            snapshot["fairProbability"] = 0.44
        elif snapshot["market"] == "totals" and snapshot["selection"] == "under":
            snapshot["oddsValue"] = 1.72
            snapshot["fairProbability"] = 0.56

    response = client.post(
        "/internal/explain",
        json={
            "jobId": request_payload["jobId"],
            "matchId": request_payload["matchId"],
            "match": request_payload["match"],
            "prediction": prediction,
            "intelligence": request_payload["intelligence"],
            "odds": request_payload["odds"],
        },
    )

    payload = response.json()
    assert response.status_code == 200, payload
    assert payload["betRecommendation"]["status"] == "no_play"
    assert "market_disagreement_high" in payload["betRecommendation"]["riskNotes"]


def test_value_recommendation_blocks_when_clv_sample_metadata_is_immature(monkeypatch) -> None:
    install_fake_deepseek(monkeypatch)
    prediction_response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert prediction_response.status_code == 200
    prediction = prediction_response.json()
    prediction["marketConfidence"]["goals"] = 0.7
    prediction["dataQualityScore"] = 0.9
    request_payload = prediction_request_payload()
    request_payload["odds"]["dataState"] = "fresh"
    request_payload["odds"]["warnings"] = []
    for snapshot in request_payload["odds"]["snapshots"]:
        snapshot["source"] = "the-odds-api:pinnacle"
        snapshot["metadata"] = {"clvSampleSize": 12, "globalClvSampleSize": 40}
        if snapshot["market"] == "totals" and snapshot["selection"] == "over":
            snapshot["oddsValue"] = 2.25
            snapshot["fairProbability"] = 0.44
        elif snapshot["market"] == "totals" and snapshot["selection"] == "under":
            snapshot["oddsValue"] = 1.72
            snapshot["fairProbability"] = 0.56

    response = client.post(
        "/internal/explain",
        json={
            "jobId": request_payload["jobId"],
            "matchId": request_payload["matchId"],
            "match": request_payload["match"],
            "prediction": prediction,
            "intelligence": request_payload["intelligence"],
            "odds": request_payload["odds"],
        },
    )

    payload = response.json()
    assert response.status_code == 200, payload
    assert payload["betRecommendation"]["status"] == "no_play"
    assert "clv_sample_too_small_goals_total" in payload["betRecommendation"]["riskNotes"]


def test_value_recommendation_uses_market_specific_clv_sample_metadata(monkeypatch) -> None:
    install_fake_deepseek(monkeypatch)
    prediction_response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert prediction_response.status_code == 200
    prediction = prediction_response.json()
    prediction["marketConfidence"]["goals"] = 0.7
    prediction["dataQualityScore"] = 0.9
    request_payload = prediction_request_payload()
    request_payload["odds"]["dataState"] = "fresh"
    request_payload["odds"]["warnings"] = []
    for snapshot in request_payload["odds"]["snapshots"]:
        snapshot["source"] = "the-odds-api:pinnacle"
        if snapshot["market"] == "1x2":
            snapshot["metadata"] = {"clvSampleSize": 55, "globalClvSampleSize": 140}
        else:
            snapshot["metadata"] = {"clvSampleSize": 12, "globalClvSampleSize": 40}
        if snapshot["market"] == "totals" and snapshot["selection"] == "over":
            snapshot["oddsValue"] = 2.25
            snapshot["fairProbability"] = 0.44
        elif snapshot["market"] == "totals" and snapshot["selection"] == "under":
            snapshot["oddsValue"] = 1.72
            snapshot["fairProbability"] = 0.56

    response = client.post(
        "/internal/explain",
        json={
            "jobId": request_payload["jobId"],
            "matchId": request_payload["matchId"],
            "match": request_payload["match"],
            "prediction": prediction,
            "intelligence": request_payload["intelligence"],
            "odds": request_payload["odds"],
        },
    )

    payload = response.json()
    assert response.status_code == 200, payload
    assert payload["betRecommendation"]["status"] == "no_play"
    assert "clv_sample_too_small_goals_total" in payload["betRecommendation"]["riskNotes"]


def test_explanation_ignores_non_positive_placeholder_odds() -> None:
    prediction_response = client.post(
        "/internal/predict",
        json=prediction_request_payload(),
    )
    assert prediction_response.status_code == 200

    request_payload = prediction_request_payload()
    for snapshot in request_payload["odds"]["snapshots"]:
        snapshot["source"] = "manual-user"
        snapshot["oddsValue"] = 0
        snapshot["impliedProbability"] = 0
        snapshot["fairProbability"] = None

    explanation = build_deterministic_explanation(
        InternalExplainRequest.model_validate(
            {
                "jobId": "job-2",
                "matchId": "api-football:1",
                "match": request_payload["match"],
                "prediction": prediction_response.json(),
                "intelligence": request_payload["intelligence"],
                "odds": request_payload["odds"],
            }
        )
    )

    assert explanation.betRecommendation is not None
    assert explanation.betRecommendation.status == "no_play"
    assert explanation.betRecommendation.averageOdds is None
    assert all(item.averageOdds is None or item.averageOdds > 0 for item in explanation.betRecommendations)


def test_exact_over25_matches_poisson_when_rho_is_zero() -> None:
    score_matrix, _mass = build_dixon_coles_matrix(1.4, 1.1, 0.0)
    over_25 = sum_matrix(score_matrix, lambda x, y, _p: x + y >= 3)
    under_or_equal_2 = sum_matrix(score_matrix, lambda x, y, _p: x + y <= 2)

    assert abs((over_25 + under_or_equal_2) - 1.0) < 1e-6
    assert round(over_25, 4) == 0.4560


def test_exact_btts_matches_matrix_aggregation() -> None:
    score_matrix, _mass = build_dixon_coles_matrix(1.6, 0.9, 0.0)
    btts = sum_matrix(score_matrix, lambda x, y, _p: x > 0 and y > 0)

    assert round(btts, 4) == 0.4736


def test_scoreline_probability_is_calibrated_by_similar_match_history() -> None:
    score_matrix = [
        [0.08, 0.18, 0.03],
        [0.14, 0.16, 0.07],
        [0.09, 0.11, 0.14],
    ]
    ranked_matches = [
        SimilarMatch(
            id="sim-1",
            league="Premier League",
            homeTeam="A",
            awayTeam="B",
            similarity=0.92,
            homeGoals=1,
            awayGoals=0,
        ),
        SimilarMatch(
            id="sim-2",
            league="Premier League",
            homeTeam="A",
            awayTeam="B",
            similarity=0.84,
            homeGoals=1,
            awayGoals=0,
        ),
        SimilarMatch(
            id="sim-3",
            league="Premier League",
            homeTeam="A",
            awayTeam="B",
            similarity=0.78,
            homeGoals=2,
            awayGoals=0,
        ),
    ]
    historical_candidates = [
        HistoricalCandidate(id="hist-1", league="Premier League", homeTeam="A", awayTeam="B", homeGoals=1, awayGoals=0),
        HistoricalCandidate(id="hist-2", league="Premier League", homeTeam="A", awayTeam="B", homeGoals=1, awayGoals=0),
        HistoricalCandidate(id="hist-3", league="Premier League", homeTeam="A", awayTeam="B", homeGoals=2, awayGoals=1),
        HistoricalCandidate(id="hist-4", league="Premier League", homeTeam="A", awayTeam="B", homeGoals=0, awayGoals=1),
        HistoricalCandidate(id="hist-5", league="Premier League", homeTeam="A", awayTeam="B", homeGoals=1, awayGoals=1),
    ]

    prediction = derive_scoreline_prediction(
        score_matrix,
        ranked_matches,
        historical_candidates,
        effective_sample_size=18.0,
    )

    assert prediction.homeGoals == 0
    assert prediction.awayGoals == 1
    assert prediction.probability < 0.18
    assert prediction.probability > 0


def test_short_rest_only_penalizes_two_days_or_less() -> None:
    base_payload = prediction_request_payload()
    mark_odds_as_derived(base_payload)
    base_payload["intelligence"]["home"]["restDays"] = 3
    base_payload["intelligence"]["away"]["restDays"] = 4
    baseline = run_prediction(InternalPredictRequest.model_validate(base_payload))

    short_rest_payload = prediction_request_payload()
    mark_odds_as_derived(short_rest_payload)
    short_rest_payload["intelligence"]["home"]["restDays"] = 2
    short_rest_payload["intelligence"]["away"]["restDays"] = 4
    short_rest = run_prediction(InternalPredictRequest.model_validate(short_rest_payload))

    assert baseline.featureSummary.restEdge == 0
    assert short_rest.featureSummary.restEdge < 0
    assert short_rest.expectedGoals.home < baseline.expectedGoals.home


def test_medium_gap_missing_context_produces_zero_optional_effects() -> None:
    payload = prediction_request_payload()
    payload["teamHistories"] = {"home": [], "away": []}
    payload["refereeProfile"] = None
    payload["odds"]["snapshots"] = []
    payload["odds"]["dataState"] = "partial"
    for side in ("home", "away"):
        payload["intelligence"][side]["motivation"] = 0
        payload["intelligence"][side]["competitionState"] = None
        payload["intelligence"][side]["teamProfile"] = neutral_team_profile()

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))

    assert prediction.featureSummary.competitionStateEdge == 0
    assert prediction.featureSummary.competitionGoalsAdjustment == 0
    assert prediction.featureSummary.venueHomeEdge == 0
    assert prediction.featureSummary.venueCardsAdjustment == 0
    assert prediction.featureSummary.setPieceGoalAdjustment == 0
    assert prediction.featureSummary.setPieceCornerAdjustment == 0
    assert prediction.featureSummary.penaltyGoalAdjustment == 0
    assert prediction.featureSummary.marketResidualGate == 1


def test_live_odds_dampen_competition_state_residuals() -> None:
    live_payload = prediction_request_payload()
    derived_payload = copy.deepcopy(live_payload)
    for payload in (live_payload, derived_payload):
        payload["teamHistories"] = {"home": [], "away": []}
        payload["refereeProfile"] = None
        payload["intelligence"]["home"]["competitionState"] = {
            "pressureType": "title",
            "mustWinIndex": 1.0,
            "deadRubber": False,
            "rotationIncentive": 0.0,
        }
        payload["intelligence"]["away"]["competitionState"] = {
            "pressureType": "dead_rubber",
            "mustWinIndex": 0.0,
            "deadRubber": True,
            "rotationIncentive": 0.7,
        }

    live_payload["odds"]["dataState"] = "fresh"
    for snapshot in derived_payload["odds"]["snapshots"]:
        snapshot["source"] = "derived-consensus"
        snapshot["phase"] = "derived"
    derived_payload["odds"]["dataState"] = "partial"

    live_prediction = run_prediction(InternalPredictRequest.model_validate(live_payload))
    derived_prediction = run_prediction(InternalPredictRequest.model_validate(derived_payload))

    assert live_prediction.featureSummary.marketResidualGate == 0.0
    assert derived_prediction.featureSummary.marketResidualGate == 1
    assert abs(derived_prediction.featureSummary.competitionStateEdge) > abs(
        live_prediction.featureSummary.competitionStateEdge
    )


def test_venue_home_edge_is_sample_shrunk_and_capped() -> None:
    payload = prediction_request_payload()
    mark_odds_as_derived(payload)
    payload["teamHistories"] = {
        "home": venue_split_history("arsenal"),
        "away": venue_split_history("liverpool"),
    }

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))

    assert prediction.featureSummary.venueHomeEdge > 0
    assert prediction.featureSummary.venueHomeEdge <= 0.04


def test_set_piece_and_penalty_proxies_adjust_goals_and_corners_within_caps() -> None:
    baseline_payload = prediction_request_payload()
    high_payload = copy.deepcopy(baseline_payload)
    mark_odds_as_derived(baseline_payload)
    mark_odds_as_derived(high_payload)
    for payload in (baseline_payload, high_payload):
        payload["teamHistories"] = {"home": [], "away": []}
        payload["intelligence"]["home"]["competitionState"] = None
        payload["intelligence"]["away"]["competitionState"] = None

    for side in ("home", "away"):
        baseline_payload["intelligence"][side]["teamProfile"] = neutral_team_profile()
        high_payload["intelligence"][side]["teamProfile"] = {
            **neutral_team_profile(),
            "setPieceRating": 0.95,
            "crossingReliance": 0.9,
            "aerialReliance": 0.85,
        }
    baseline_payload["refereeProfile"] = None
    high_payload["refereeProfile"] = {
        "referee": "Penalty Ref",
        "sampleSize": 20,
        "foulsPerMatch": 26.0,
        "cardsPerMatch": 4.9,
        "penaltiesPerMatch": 0.6,
        "homePenaltyShare": 0.7,
        "homeFoulDifferential": 0.0,
        "homeCardDifferential": 0.0,
        "shrinkageWeight": 0.7,
        "source": "test",
        "computedAt": "2026-03-26T10:00:00Z",
    }

    baseline = run_prediction(InternalPredictRequest.model_validate(baseline_payload))
    adjusted = run_prediction(InternalPredictRequest.model_validate(high_payload))

    assert 0 < adjusted.featureSummary.setPieceGoalAdjustment <= 0.055
    assert 0 < adjusted.featureSummary.setPieceCornerAdjustment <= 0.095
    assert 0 < adjusted.featureSummary.penaltyGoalAdjustment <= 0.045
    assert adjusted.expectedGoals.total > baseline.expectedGoals.total
    assert adjusted.marketReport.totalCorners > baseline.marketReport.totalCorners


def strip_xg_inputs(payload: dict) -> None:
    for form in payload["match"]["form"]:
        form["xgFor"] = None
        form["xgAgainst"] = None
        form["xgDiff"] = None
        form["xgSampleSize"] = None
        form["xgSource"] = None
    for side in ("home", "away"):
        payload["intelligence"][side]["xgFor"] = None
        payload["intelligence"][side]["xgAgainst"] = None
        payload["intelligence"][side]["xgDiff"] = None
        payload["intelligence"][side]["xgSource"] = None


def make_provider_xg_form(
    payload: dict,
    *,
    side: str,
    results: list[str],
    avg_goals: float,
    xg_for: float,
    xg_against: float,
) -> None:
    for form in payload["match"]["form"]:
        if form["homeAwayFlag"] != side:
            continue
        form["last5Results"] = results
        form["avgGoalsScored"] = avg_goals
        form["xgFor"] = xg_for
        form["xgAgainst"] = xg_against
        form["xgDiff"] = round(xg_for - xg_against, 4)
        form["xgSampleSize"] = 5
        form["xgSource"] = "provider"


def high_penalty_referee_profile() -> dict:
    return {
        "referee": "Penalty Ref",
        "sampleSize": 24,
        "foulsPerMatch": 28.0,
        "cardsPerMatch": 5.4,
        "penaltiesPerMatch": 0.58,
        "homePenaltyShare": 0.7,
        "homeFoulDifferential": -1.0,
        "homeCardDifferential": -0.4,
        "shrinkageWeight": 0.7,
        "source": "test",
        "computedAt": "2026-03-26T10:00:00Z",
    }


def test_xg_results_reversion_missing_xg_is_neutral() -> None:
    from ml_app.services.feature_engineering import build_xg_results_reversion_features

    payload = prediction_request_payload()
    strip_xg_inputs(payload)
    features = build_xg_results_reversion_features(InternalPredictRequest.model_validate(payload))

    assert features.edge == 0
    assert features.goal_log_adjustment == 0
    assert features.confidence == 0


def test_xg_results_reversion_fades_overperforming_weak_xg_team() -> None:
    from ml_app.services.feature_engineering import build_xg_results_reversion_features

    payload = prediction_request_payload()
    mark_odds_as_derived(payload)
    make_provider_xg_form(
        payload,
        side="home",
        results=["W", "W", "W", "W", "D"],
        avg_goals=2.4,
        xg_for=0.95,
        xg_against=1.45,
    )
    make_provider_xg_form(
        payload,
        side="away",
        results=["D", "D", "L", "D", "L"],
        avg_goals=1.0,
        xg_for=1.15,
        xg_against=1.15,
    )

    features = build_xg_results_reversion_features(InternalPredictRequest.model_validate(payload))

    assert features.home_log_adjustment < 0
    assert features.edge < 0
    assert -0.05 <= features.edge <= 0.05


def test_xg_results_reversion_rewards_underperforming_strong_xg_team() -> None:
    from ml_app.services.feature_engineering import build_xg_results_reversion_features

    payload = prediction_request_payload()
    mark_odds_as_derived(payload)
    make_provider_xg_form(
        payload,
        side="home",
        results=["L", "D", "L", "D", "L"],
        avg_goals=0.8,
        xg_for=2.0,
        xg_against=0.9,
    )
    make_provider_xg_form(
        payload,
        side="away",
        results=["D", "D", "D", "L", "D"],
        avg_goals=1.1,
        xg_for=1.1,
        xg_against=1.1,
    )

    features = build_xg_results_reversion_features(InternalPredictRequest.model_validate(payload))

    assert features.home_log_adjustment > 0
    assert features.edge > 0
    assert features.confidence > 0


def test_live_odds_dampen_xg_reversion_residual() -> None:
    from ml_app.services.feature_engineering import build_xg_results_reversion_features

    live_payload = prediction_request_payload()
    derived_payload = copy.deepcopy(live_payload)
    for payload in (live_payload, derived_payload):
        make_provider_xg_form(
            payload,
            side="home",
            results=["W", "W", "W", "W", "W"],
            avg_goals=2.7,
            xg_for=0.9,
            xg_against=1.4,
        )
    for snapshot in derived_payload["odds"]["snapshots"]:
        snapshot["source"] = "derived-consensus"
        snapshot["phase"] = "derived"
    derived_payload["odds"]["dataState"] = "partial"

    live = build_xg_results_reversion_features(InternalPredictRequest.model_validate(live_payload))
    derived = build_xg_results_reversion_features(InternalPredictRequest.model_validate(derived_payload))

    assert abs(live.home_log_adjustment) < abs(derived.home_log_adjustment)


def test_referee_crowd_penalty_features_use_var_within_caps_and_neutral_crowd() -> None:
    from ml_app.services.feature_engineering import build_referee_crowd_penalty_features

    payload = prediction_request_payload()
    mark_odds_as_derived(payload)
    payload["refereeProfile"] = high_penalty_referee_profile()

    features = build_referee_crowd_penalty_features(InternalPredictRequest.model_validate(payload))

    assert 0 < features.penalty_goal_adjustment <= 0.035
    assert 0 < features.var_penalty_adjustment <= 0.018
    assert features.crowd_bias_adjustment == 0
    assert 0 < features.penalty_confidence <= 0.9


def test_closed_doors_neutralizes_referee_and_venue_home_bias() -> None:
    from ml_app.services.feature_engineering import build_referee_crowd_penalty_features, build_venue_effect_features

    payload = prediction_request_payload()
    payload["refereeProfile"] = high_penalty_referee_profile()
    baseline = build_referee_crowd_penalty_features(InternalPredictRequest.model_validate(payload))

    payload["match"]["weather"] = {
        "summary": "clear",
        "venueCapacity": 60000,
        "attendance": 0,
        "occupancyPct": 0.0,
        "isBehindClosedDoors": True,
    }
    req = InternalPredictRequest.model_validate(payload)
    referee_features = build_referee_crowd_penalty_features(req)
    venue_features = build_venue_effect_features(req)

    assert baseline.home_bias_adjustment > 0
    assert referee_features.home_bias_adjustment == 0
    assert referee_features.crowd_bias_adjustment < 0
    assert venue_features.home_edge == 0
    assert venue_features.crowd_neutralized is True


def test_known_occupancy_scales_crowd_multiplier_without_new_data_sources() -> None:
    from ml_app.services.feature_engineering import build_crowd_pressure_features

    payload = prediction_request_payload()
    payload["match"]["weather"] = {
        "summary": "clear",
        "venueCapacity": 60000,
        "attendance": 57000,
        "occupancyPct": 0.95,
    }

    features = build_crowd_pressure_features(InternalPredictRequest.model_validate(payload))

    assert features.skipped is False
    assert features.occupancy_pct == 0.95
    assert 1.0 < features.home_edge_multiplier <= 1.08


def test_live_odds_dampen_referee_penalty_residual() -> None:
    from ml_app.services.feature_engineering import build_referee_crowd_penalty_features

    live_payload = prediction_request_payload()
    live_payload["refereeProfile"] = high_penalty_referee_profile()
    derived_payload = copy.deepcopy(live_payload)
    for snapshot in derived_payload["odds"]["snapshots"]:
        snapshot["source"] = "derived-consensus"
        snapshot["phase"] = "derived"
    derived_payload["odds"]["dataState"] = "partial"

    live = build_referee_crowd_penalty_features(InternalPredictRequest.model_validate(live_payload))
    derived = build_referee_crowd_penalty_features(InternalPredictRequest.model_validate(derived_payload))

    assert live.penalty_goal_adjustment < derived.penalty_goal_adjustment


def test_remaining_phase1_direct_1x2_effect_stays_small() -> None:
    phase1_payload = prediction_request_payload()
    make_provider_xg_form(
        phase1_payload,
        side="home",
        results=["W", "W", "W", "W", "W"],
        avg_goals=2.8,
        xg_for=0.95,
        xg_against=1.35,
    )
    phase1_payload["refereeProfile"] = high_penalty_referee_profile()
    baseline_payload = copy.deepcopy(phase1_payload)
    baseline_payload["refereeProfile"] = None
    for form in baseline_payload["match"]["form"]:
        form["xgSource"] = "derived-goals"

    baseline = run_prediction(InternalPredictRequest.model_validate(baseline_payload))
    phase1 = run_prediction(InternalPredictRequest.model_validate(phase1_payload))

    assert abs(phase1.winnerPrediction["home"] - baseline.winnerPrediction["home"]) < 0.04
    assert phase1.featureSummary.xgResultsConfidence > 0
    assert phase1.featureSummary.refereePenaltyConfidence > 0


def test_fair_probabilities_from_odds_are_normalized() -> None:
    fair_home, fair_draw, fair_away = fair_probabilities_from_odds(2.1, 3.25, 3.55)

    assert fair_home is not None
    assert fair_draw is not None
    assert fair_away is not None
    assert abs((fair_home + fair_draw + fair_away) - 1.0) < 0.001


def test_local_brier_skill_is_near_zero_when_prediction_matches_baseline_prior() -> None:
    baseline_prior = {"home": 0.52, "draw": 0.24, "away": 0.24}

    skill = expected_skill_index(baseline_prior, baseline_prior)

    assert skill == 0.0


def test_local_brier_skill_increases_when_prediction_improves_on_baseline() -> None:
    baseline_prior = {"home": 0.52, "draw": 0.24, "away": 0.24}
    improved_prediction = {"home": 0.7, "draw": 0.15, "away": 0.15}

    baseline_skill = expected_skill_index(baseline_prior, baseline_prior)
    improved_skill = expected_skill_index(improved_prediction, baseline_prior)

    assert baseline_skill == 0.0
    assert improved_skill > baseline_skill


def test_winner_calibration_preserves_normalization_and_sharpens_top_probability() -> None:
    raw = {"home": 0.52, "draw": 0.25, "away": 0.23}

    calibrated = calibrate_winner_probabilities(raw)

    assert abs(sum(calibrated.values()) - 1.0) < 0.001
    assert calibrated["home"] > raw["home"]
    assert calibrated["home"] > calibrated["draw"] > calibrated["away"]


def test_binary_calibration_and_skill_signal_are_artifact_backed() -> None:
    calibrated_over = calibrate_binary_probability(0.62, "over25")
    sparse_skill = market_skill_signal("winner", 0.5, support_ess=0.0)
    supported_skill = market_skill_signal("winner", 0.5, support_ess=60.0)

    assert 0.62 < calibrated_over < 1.0
    assert 0 < sparse_skill["forecastBrierSkill"] <= 1
    assert sparse_skill["marketEdgeSkill"] == 0
    assert sparse_skill["evidenceScale"] < 0.5
    assert supported_skill["forecastBrierSkill"] > sparse_skill["forecastBrierSkill"]
    assert supported_skill["shrinkageWeight"] > sparse_skill["shrinkageWeight"]


def test_btts_fallback_distillation_is_gate_backed_and_fails_closed(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    raw_probability = 0.54
    arguments = {
        "total_lambda": 2.8,
        "home_lambda": 1.7,
        "away_lambda": 1.1,
        "draw_probability": 0.25,
    }
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)

    assert artifacts.distill_btts_fallback_probability(raw_probability, **arguments) == raw_probability

    artifact["bttsFallbackDistillation"] = {
        "passed": True,
        "means": [0.0, 0.0, 0.0, 0.0],
        "scales": [1.0, 1.0, 1.0, 1.0],
        "coefficients": [1.0, 0.0, 0.0, 0.0, 0.0],
        "blendWeight": 0.25,
    }
    distilled = artifacts.distill_btts_fallback_probability(raw_probability, **arguments)

    assert raw_probability < distilled < 0.7311


def test_btts_fallback_distillation_never_overrides_direct_btts(monkeypatch) -> None:
    calls = 0

    def fake_distillation(probability, **_kwargs):
        nonlocal calls
        calls += 1
        return 0.8

    monkeypatch.setattr(prediction_service, "distill_btts_fallback_probability", fake_distillation)
    direct_payload = prediction_request_payload()
    direct = run_prediction(InternalPredictRequest.model_validate(direct_payload))

    assert calls == 0

    fallback_payload = prediction_request_payload()
    fallback_payload["odds"]["snapshots"] = [
        snapshot
        for snapshot in fallback_payload["odds"]["snapshots"]
        if snapshot["market"] != "btts"
    ]
    fallback = run_prediction(InternalPredictRequest.model_validate(fallback_payload))

    assert calls == 1
    assert fallback.marketReport.btts > direct.marketReport.btts


def test_binary_reliability_mix_fails_closed_for_legacy_curve_metadata(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    artifact["marketGates"]["over25"] = {
        "status": "passed",
        "passed": True,
        "copyMarketWhenFailed": True,
        "reason": "test",
    }
    artifact["over25Temperature"] = 1.0
    artifact["over25ReliabilityMix"] = 0.5
    artifact["over25Reliability"] = [[0.0, 0.9], [1.0, 0.9]]
    artifact["reliabilityCurveMetadata"] = {
        "schemaVersion": 1,
        "over25": {"basis": "top_class_confidence", "bins": "confidence_correctness"},
    }
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)

    assert artifacts.reliability_mix("over25") == 0.0
    assert artifacts.reliability_from_probability(0.1, "over25") == 0.1
    assert artifacts.calibrate_binary_probability(0.1, "over25") == 0.1

    artifact["reliabilityCurveMetadata"] = {
        "schemaVersion": 2,
        "over25": {"basis": "event_probability", "bins": "event_probability_outcome"},
    }

    assert artifacts.reliability_mix("over25") == 0.5
    assert artifacts.reliability_from_probability(0.1, "over25") == 0.9
    assert artifacts.calibrate_binary_probability(0.1, "over25") == 0.5


def test_market_anchored_over25_copies_market_without_gate_and_only_tilts_when_backed() -> None:
    model_probability = 0.71
    market_probability = 0.43

    copied = anchor_binary_to_market(model_probability, market_probability, 0.0)
    tilted = anchor_binary_to_market(model_probability, market_probability, 0.35, 0.5)

    assert copied == market_probability
    assert market_probability < tilted < model_probability
    assert abs(tilted - market_probability) <= 0.05


def test_only_accepted_residual_gate_enables_market_residual_movement() -> None:
    assert enabled_residual_groups("winner") == ["market_surprise_v2"]
    assert enabled_residual_groups("over25") == []
    assert residual_evidence_weight("winner", ["xg_form"], 0.56, 5000, default_wmax=0.35) == 0.0


def test_accepted_market_surprise_residual_applies_only_to_weekly_preclose() -> None:
    payload = prediction_request_payload()
    for snapshot in payload["odds"]["snapshots"]:
        if snapshot["market"] == "1x2":
            snapshot["phase"] = "preclose"
            snapshot["source"] = "football-data-co-uk:bet365"
    for side in ("home", "away"):
        template = payload["teamHistories"][side][0]
        payload["teamHistories"][side] = [
            {
                **copy.deepcopy(template),
                "matchId": f"{side}-market-{index}",
                "date": f"2026-03-{20 - index:02d}T12:00:00Z",
            }
            for index in range(10)
        ]
        for event in payload["teamHistories"][side]:
            event.update(
                {
                    "marketHomeOdds": 2.1,
                    "marketDrawOdds": 3.25,
                    "marketAwayOdds": 3.55,
                    "marketPhase": "closing",
                    "marketSource": "football-data-co-uk:bet365",
                }
            )

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))
    diagnostic = prediction.calibrationDiagnostics["winner"]

    assert diagnostic.enabledResidualGroups == ["market_surprise_v2"]
    assert diagnostic.residualTilt is not None and diagnostic.residualTilt > 0
    assert diagnostic.evidenceCap == 0.55

    for snapshot in payload["odds"]["snapshots"]:
        if snapshot["market"] == "1x2":
            snapshot["source"] = "derived:real-book-consensus"
            snapshot["metadata"] = {"informationHorizon": "weekly_preclose"}
    derived_prediction = run_prediction(InternalPredictRequest.model_validate(payload))
    assert derived_prediction.calibrationDiagnostics["winner"].enabledResidualGroups == []


def test_deep_market_history_does_not_change_legacy_base_features() -> None:
    payload = mark_odds_as_derived(prediction_request_payload())
    for side in ("home", "away"):
        template = payload["teamHistories"][side][0]
        payload["teamHistories"][side] = [
            {
                **copy.deepcopy(template),
                "matchId": f"{side}-recent-{index}",
                "date": f"2026-03-{24 - index:02d}T12:00:00Z",
            }
            for index in range(24)
        ]
    extended_payload = copy.deepcopy(payload)
    for side in ("home", "away"):
        template = extended_payload["teamHistories"][side][-1]
        extended_payload["teamHistories"][side].extend(
            {
                **copy.deepcopy(template),
                "matchId": f"{side}-old-{index}",
                "date": f"2025-{12 - index // 28:02d}-{28 - index % 28:02d}T12:00:00Z",
                "goalsFor": 5,
                "goalsAgainst": 0,
                "totalCorners": 20,
                "totalCards": 12,
            }
            for index in range(40)
        )

    baseline = run_prediction(InternalPredictRequest.model_validate(payload))
    extended = run_prediction(InternalPredictRequest.model_validate(extended_payload))

    assert extended.winnerPrediction == baseline.winnerPrediction
    assert extended.expectedGoals == baseline.expectedGoals
    assert extended.marketReport == baseline.marketReport
    assert extended.confidenceScore == baseline.confidenceScore


def test_legacy_schema_residual_model_cannot_enable_movement(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    artifact["residualGates"] = {
        "over25": {
            "xg_form": {
                "status": "passed",
                "passed": True,
                "maxAllowedTilt": 0.12,
                "confidenceCap": 0.3,
                "reason": "legacy test",
            }
        }
    }
    artifact["residualModels"] = {
        "over25": {
            "xg_form": {
                "schemaVersion": 1,
                "status": "passed",
                "maxAllowedTilt": 0.12,
                "features": ["edge"],
                "coefficients": {"yes": {"intercept": 0.1, "weights": {"edge": 0.1}}},
                "normalization": {"edge": {"mean": 0, "std": 1, "missingValue": 0}},
            }
        }
    }
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)

    assert artifacts.enabled_residual_groups("over25") == []
    assert artifacts.residual_model_config("over25", "xg_form") is None
    assert artifacts.residual_evidence_weight("over25", ["xg_form"], 0.56, 5000) == 0.0


def test_model_tilt_ignores_non_finite_artifact_and_feature_values() -> None:
    import ml_app.services.artifacts as artifacts

    model = {
        "coefficients": {"yes": {"intercept": float("nan"), "weights": {"edge": float("inf")}}},
        "normalization": {
            "edge": {"mean": float("nan"), "std": float("inf"), "missingValue": float("-inf")}
        },
    }

    assert artifacts.model_tilt(model, "yes", {"edge": float("nan")}) == 0.0


def test_passed_residual_gate_bounds_market_tilt(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    artifact["marketGates"]["winner"] = {
        "status": "passed",
        "passed": True,
        "copyMarketWhenFailed": True,
        "reason": "test",
    }
    artifact["residualGates"] = {
        "winner": {
            "xg_form": {
                "status": "passed",
                "passed": True,
                "sampleSize": 800,
                "brierDelta": 0.02,
                "logLossDelta": 0.01,
                "eceDelta": 0.0,
                "maxAllowedTilt": 0.12,
                "confidenceCap": 0.38,
                "reason": "test",
            }
        }
    }
    artifact["residualModels"] = {
        "winner": {
            "xg_form": {
                "schemaVersion": 2,
                "status": "passed",
                "maxAllowedTilt": 0.12,
                "features": ["edge"],
                "coefficients": {
                    "home": {"intercept": 0.08, "weights": {"edge": 0.02}},
                    "draw": {"intercept": -0.02, "weights": {"edge": 0}},
                    "away": {"intercept": -0.06, "weights": {"edge": -0.02}},
                },
                "normalization": {"edge": {"mean": 0, "std": 1, "missingValue": 0}},
            }
        }
    }
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)

    weight = artifacts.residual_evidence_weight("winner", ["xg_form"], 0.56, 5000, default_wmax=0.35)

    assert 0 < weight <= 0.12


def test_winner_residual_requires_validated_horizon_and_probability_blends(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    gate = {
        "status": "passed",
        "passed": True,
        "sampleSize": 76000,
        "maxAllowedTilt": 0.2,
        "confidenceCap": 0.55,
    }
    model = {
        "schemaVersion": 2,
        "status": "passed",
        "maxAllowedTilt": 0.2,
        "probabilityBlendWeight": 0.25,
        "requiredRuntimeFeatures": {
            "market_surprise_weekly_preclose_horizon": 1.0,
            "market_surprise_v2_support": 2.0,
        },
        "features": ["edge"],
        "coefficients": {
            "home": {"intercept": 0.12, "weights": {"edge": 0.0}},
            "draw": {"intercept": -0.04, "weights": {"edge": 0.0}},
            "away": {"intercept": -0.08, "weights": {"edge": 0.0}},
        },
        "normalization": {"edge": {"mean": 0, "std": 1, "missingValue": 0}},
    }
    artifact["residualGates"] = {"winner": {"market_surprise_v2": gate}}
    artifact["residualModels"] = {"winner": {"market_surprise_v2": model}}
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)
    market = {"home": 0.45, "draw": 0.29, "away": 0.26}
    fallback = {"home": 0.50, "draw": 0.27, "away": 0.23}

    blocked, blocked_diagnostic = artifacts.apply_winner_residual_models(
        market,
        fallback,
        {
            "edge": 0.0,
            "market_surprise_weekly_preclose_horizon": 0.0,
            "market_surprise_v2_support": 3.0,
        },
        ["market_surprise_v2"],
    )
    blended, _ = artifacts.apply_winner_residual_models(
        market,
        fallback,
        {
            "edge": 0.0,
            "market_surprise_weekly_preclose_horizon": 1.0,
            "market_surprise_v2_support": 3.0,
        },
        ["market_surprise_v2"],
    )
    model["probabilityBlendWeight"] = 1.0
    full, _ = artifacts.apply_winner_residual_models(
        market,
        fallback,
        {
            "edge": 0.0,
            "market_surprise_weekly_preclose_horizon": 1.0,
            "market_surprise_v2_support": 3.0,
        },
        ["market_surprise_v2"],
    )

    assert blocked == fallback
    assert blocked_diagnostic["enabledResidualGroups"] == []
    assert artifacts.residual_confidence_cap("winner", [], 0.2) == 0.2
    assert artifacts.residual_confidence_cap("winner", ["market_surprise_v2"], 0.2) == 0.55
    assert artifacts.residual_confidence_cap("winner", ["market_surprise_v2"], 0.6) == 0.55
    for outcome in ("home", "draw", "away"):
        expected = market[outcome] + 0.25 * (full[outcome] - market[outcome])
        assert abs(blended[outcome] - expected) < 0.0002


def test_passed_gate_without_residual_model_still_disables_movement(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    artifact["marketGates"]["winner"] = {
        "status": "passed",
        "passed": True,
        "copyMarketWhenFailed": True,
        "reason": "test",
    }
    artifact["residualGates"] = {
        "winner": {
            "xg_form": {
                "status": "passed",
                "passed": True,
                "sampleSize": 800,
                "brierDelta": 0.02,
                "logLossDelta": 0.01,
                "eceDelta": 0.0,
                "maxAllowedTilt": 0.12,
                "confidenceCap": 0.38,
                "reason": "test",
            }
        }
    }
    artifact["residualModels"] = {}
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)

    assert artifacts.enabled_residual_groups("winner") == []
    assert artifacts.residual_evidence_weight("winner", ["xg_form"], 0.56, 5000, default_wmax=0.35) == 0.0


def test_total_goals_lambda_inversion_roundtrips_market_over25_probability() -> None:
    market_probability = 0.526

    total_lambda = total_lambda_from_over25_probability(market_probability)
    reconstructed = over25_probability_from_total_lambda(total_lambda)

    assert abs(reconstructed - market_probability) < 0.0001


def test_market_lambdas_preserve_total_goals_anchor() -> None:
    market_bundle = {
        "home": 0.4481,
        "draw": 0.2896,
        "away": 0.2623,
        "over25": 0.526,
        "under25": 0.474,
    }

    home_lambda, away_lambda = derive_market_lambdas(market_bundle, 2.75, -0.06)
    assert home_lambda is not None
    assert away_lambda is not None
    expected_total = total_lambda_from_over25_probability(market_bundle["over25"])

    assert abs((home_lambda + away_lambda) - expected_total) < 0.01


def test_winner_tilt_is_market_centered_and_bounded() -> None:
    model = {"home": 0.62, "draw": 0.2, "away": 0.18}
    market = {"home": 0.45, "draw": 0.29, "away": 0.26}

    copied = blend_winner_around_market(model, market, 0.0)
    tilted = blend_winner_around_market(model, market, 0.35, max_log_delta=0.35)

    assert copied == market
    assert abs(sum(tilted.values()) - 1.0) < 0.001
    assert market["home"] < tilted["home"] < model["home"]
    assert tilted["home"] - market["home"] < 0.07


def test_btts_confidence_cap_blocks_unproven_market_edge() -> None:
    cap = market_confidence_cap(
        "btts",
        0.62,
        market_available=True,
        support_ess=5000,
        odds_quality=1.0,
    )

    assert cap <= 0.2


def test_btts_confidence_stays_capped_without_market_support() -> None:
    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = [
        snapshot
        for snapshot in payload["odds"]["snapshots"]
        if snapshot["market"] != "btts"
    ]
    prediction = run_prediction(InternalPredictRequest.model_validate(payload))

    assert prediction.marketConfidence.btts <= 0.48


def test_recent_same_league_matches_drive_winner_prior_more_than_old_or_cross_league() -> None:
    candidates = [
        HistoricalCandidate(
            id="recent-home-1",
            date="2026-03-20T12:00:00Z",
            league="Premier League",
            homeTeam="A",
            awayTeam="B",
            result="home",
        ),
        HistoricalCandidate(
            id="recent-home-2",
            date="2026-02-28T12:00:00Z",
            league="Premier League",
            homeTeam="C",
            awayTeam="D",
            result="home",
        ),
        HistoricalCandidate(
            id="old-away",
            date="2023-03-26T12:00:00Z",
            league="Premier League",
            homeTeam="E",
            awayTeam="F",
            result="away",
        ),
        HistoricalCandidate(
            id="cross-league-away",
            date="2026-03-22T12:00:00Z",
            league="La Liga",
            homeTeam="G",
            awayTeam="H",
            result="away",
        ),
    ]

    prior = winner_outcome_prior(candidates, "Premier League", "2026-03-26T12:00:00Z")

    assert prior["home"] > prior["away"]


def test_recent_same_league_matches_drive_goal_prior_more_than_old_or_cross_league() -> None:
    candidates = [
        HistoricalCandidate(
            id="recent-over-1",
            date="2026-03-23T12:00:00Z",
            league="Premier League",
            homeTeam="A",
            awayTeam="B",
            totalGoals=4,
        ),
        HistoricalCandidate(
            id="recent-over-2",
            date="2026-03-10T12:00:00Z",
            league="Premier League",
            homeTeam="C",
            awayTeam="D",
            totalGoals=3,
        ),
        HistoricalCandidate(
            id="old-under",
            date="2022-03-26T12:00:00Z",
            league="Premier League",
            homeTeam="E",
            awayTeam="F",
            totalGoals=1,
        ),
        HistoricalCandidate(
            id="cross-league-under",
            date="2026-03-24T12:00:00Z",
            league="Serie A",
            homeTeam="G",
            awayTeam="H",
            totalGoals=1,
        ),
    ]

    goal_prior = time_decayed_binary_rate(
        candidates,
        lambda candidate: candidate.totalGoals is not None,
        lambda candidate: 1.0 if (candidate.totalGoals or 0) >= 3 else 0.0,
        kickoff_at="2026-03-26T12:00:00Z",
        league="Premier League",
        default_rate=0.51,
        pseudo_count=4.0,
        min_same_league=2,
    )

    assert goal_prior > 0.51


def test_cross_league_history_is_still_counted_when_same_league_sample_is_large() -> None:
    candidates = [
        HistoricalCandidate(
            id=f"same-{index}",
            date="2006-03-26T12:00:00Z",
            league="Premier League",
            homeTeam="A",
            awayTeam="B",
            result="home",
        )
        for index in range(45)
    ] + [
        HistoricalCandidate(
            id="cross-recent-1",
            date="2026-03-24T12:00:00Z",
            league="La Liga",
            homeTeam="C",
            awayTeam="D",
            result="draw",
        ),
        HistoricalCandidate(
            id="cross-recent-2",
            date="2026-03-22T12:00:00Z",
            league="Serie A",
            homeTeam="E",
            awayTeam="F",
            result="draw",
        ),
    ]

    prior = winner_outcome_prior(candidates, "Premier League", "2026-03-26T12:00:00Z")

    assert prior["draw"] > 0


def test_historical_ranking_retains_cross_league_price_peers_when_odds_match() -> None:
    payload = prediction_request_payload()
    payload["historicalCandidates"] = payload["historicalCandidates"] + [
        {
            "id": "cross-league",
            "date": "2026-03-20T12:00:00Z",
            "league": "La Liga",
            "homeTeam": "Barcelona",
            "awayTeam": "Atletico Madrid",
            "result": "home",
            "homeGoals": 2,
            "awayGoals": 1,
            "totalGoals": 3,
            "totalCorners": 10,
            "totalCards": 4,
            "homeOdds": 2.05,
            "drawOdds": 3.25,
            "awayOdds": 3.75,
            "fairHomeProbability": 0.4576,
            "fairDrawProbability": 0.2885,
            "fairAwayProbability": 0.2499,
            "fairOver25Probability": 0.544,
            "homeFormXgDiff": 0.88,
            "awayFormXgDiff": 0.31,
            "homeStrengthRating": 0.81,
            "awayStrengthRating": 0.67,
            "homeAvgGoalsScored": 1.96,
            "awayAvgGoalsScored": 1.44,
            "homeAvgGoalsConceded": 0.98,
            "awayAvgGoalsConceded": 1.13,
            "referee": "Michael Oliver",
            "weatherSummary": "clear",
        },
    ]

    prediction = run_prediction(InternalPredictRequest.model_validate(payload))
    ranked_matches = prediction.rankedHistoricalMatches
    ranked_ids = [match.id for match in ranked_matches]

    assert ranked_matches
    assert "cross-league" in ranked_ids
    cross_league_match = next(match for match in ranked_matches if match.id == "cross-league")
    assert cross_league_match.oddsDistance is not None
    assert cross_league_match.oddsDistance < 0.03


def test_hybrid_similarity_keeps_odds_anchor_with_missing_context(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts
    import ml_app.services.odds_conditioned as odds_conditioned

    payload = prediction_request_payload()
    payload["historicalCandidates"].append(
        {
            "id": "odds-close-context-missing",
            "date": "2026-03-19T12:00:00Z",
            "league": "La Liga",
            "homeTeam": "A",
            "awayTeam": "B",
            "result": "away",
            "homeGoals": 0,
            "awayGoals": 1,
            "totalGoals": 1,
            "totalCorners": None,
            "totalCards": None,
            "homeOdds": 2.11,
            "drawOdds": 3.25,
            "awayOdds": 3.52,
            "fairHomeProbability": 0.447,
            "fairDrawProbability": 0.29,
            "fairAwayProbability": 0.263,
            "fairOver25Probability": None,
            "homeFormXgDiff": None,
            "awayFormXgDiff": None,
            "homeStrengthRating": None,
            "awayStrengthRating": None,
            "homeAvgGoalsScored": None,
            "awayAvgGoalsScored": None,
            "homeAvgGoalsConceded": None,
            "awayAvgGoalsConceded": None,
            "referee": None,
            "weatherSummary": None,
        }
    )
    request = InternalPredictRequest.model_validate(payload)
    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    artifact["historicalSimilarityV1"]["winner"] = {
        "status": "passed",
        "passed": True,
        "model": "hybrid_similarity_v1",
        "sampleSize": 500,
        "reason": "test",
    }
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)
    monkeypatch.setattr(odds_conditioned, "load_calibration_artifact", lambda: artifact, raising=False)

    estimate = build_historical_odds_evidence(request, {"home": 0.4481, "draw": 0.2896, "away": 0.2623})
    ranked_ids = [match.id for match in estimate.ranked_matches]
    close_match = next(match for match in estimate.ranked_matches if match.id == "odds-close-context-missing")

    assert estimate.evidence.similarityModel == "hybrid_similarity_v1"
    assert "odds-close-context-missing" in ranked_ids[:3]
    assert close_match.featureDistance is not None
    assert close_match.oddsDistance is not None
    assert close_match.featureDistance >= close_match.oddsDistance


def test_historical_similarity_gate_failure_keeps_runtime_odds_only(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    payload = prediction_request_payload()
    request = InternalPredictRequest.model_validate(payload)
    artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    artifact["historicalSimilarityV1"]["winner"] = {
        "status": "failed",
        "passed": False,
        "model": "hybrid_similarity_v1",
        "sampleSize": 500,
        "reason": "test failed gate",
    }
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: artifact)

    prediction = run_prediction(request)

    assert prediction.historicalEvidence is not None
    assert prediction.historicalEvidence.similarityModel == "odds_only_current"
    assert prediction.historicalEvidence.gateStatus == "failed"


def test_historical_similarity_gate_pass_enables_only_passed_binary_market(monkeypatch) -> None:
    import ml_app.services.artifacts as artifacts

    payload = prediction_request_payload()
    request = InternalPredictRequest.model_validate(payload)
    failed_artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    passed_artifact = copy.deepcopy(artifacts.DEFAULT_CALIBRATION)
    passed_artifact["historicalSimilarityV1"]["over25"] = {
        "status": "passed",
        "passed": True,
        "model": "hybrid_similarity_v1",
        "sampleSize": 500,
        "reason": "test",
    }
    passed_artifact["historicalSimilarityV1"]["btts"] = {
        "status": "failed",
        "passed": False,
        "model": "hybrid_similarity_v1",
        "sampleSize": 500,
        "reason": "test",
    }

    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: failed_artifact)
    baseline = run_prediction(request)
    monkeypatch.setattr(artifacts, "load_calibration_artifact", lambda: passed_artifact)
    promoted = run_prediction(request)

    assert promoted.marketReport.over25 != baseline.marketReport.over25
    assert promoted.marketReport.btts == baseline.marketReport.btts


def test_recency_weight_prefers_2022_history_over_2006_history() -> None:
    kickoff = prediction_service.parse_iso_datetime("2026-03-26T12:00:00Z")

    assert prediction_service.time_decay_weight("2022-03-26T12:00:00Z", kickoff) > prediction_service.time_decay_weight("2006-03-26T12:00:00Z", kickoff)


def test_btts_confidence_responds_to_calibration_curve_not_raw_prevalence(monkeypatch) -> None:
    request = InternalPredictRequest.model_validate(prediction_request_payload())
    base_prediction = run_prediction(request)
    calibration = prediction_service.get_league_calibration(
        request.historicalCandidates, request.match.league
    )
    ranked_matches, effective_sample_size, residual = prediction_service.rank_historical_candidates(
        request,
        base_prediction.winnerPrediction,
        prediction_service.time_decayed_form_score(
            prediction_service.get_form_snapshot(request, "home")
        ),
        prediction_service.time_decayed_form_score(
            prediction_service.get_form_snapshot(request, "away")
        ),
        base_prediction.expectedGoals.home,
        base_prediction.expectedGoals.away,
    )

    btts_probability = base_prediction.marketReport.btts

    def calibrated_reliability(probability: float, market: str = "winner") -> float:
        if market == "btts":
            return 0.99
        return 0.75

    def degraded_reliability(probability: float, market: str = "winner") -> float:
        if market == "btts":
            return 0.001
        return 0.75

    monkeypatch.setattr(prediction_service, "reliability_from_probability", calibrated_reliability)
    calibrated_confidence = calculate_market_confidence(
        request=request,
        calibration=calibration,
        confidence_components=base_prediction.confidenceComponents,
        confidence_score=base_prediction.confidenceScore,
        winner_prediction=base_prediction.winnerPrediction,
        over_2_5=base_prediction.marketReport.over25,
        btts=btts_probability,
        effective_sample_size=effective_sample_size,
        residual=residual,
    ).btts

    monkeypatch.setattr(prediction_service, "reliability_from_probability", degraded_reliability)
    degraded_confidence = calculate_market_confidence(
        request=request,
        calibration=calibration,
        confidence_components=base_prediction.confidenceComponents,
        confidence_score=base_prediction.confidenceScore,
        winner_prediction=base_prediction.winnerPrediction,
        over_2_5=base_prediction.marketReport.over25,
        btts=btts_probability,
        effective_sample_size=effective_sample_size,
        residual=residual,
    ).btts

    assert calibrated_confidence > degraded_confidence


def neutral_team_profile() -> dict:
    return {
        "attackRating": 0.5,
        "defenseRating": 0.5,
        "tempoRating": 0.5,
        "aggressionRating": 0.5,
        "setPieceRating": 0.5,
        "crossingReliance": 0.5,
        "aerialReliance": 0.5,
        "shortPassingReliance": 0.5,
    }


def mark_odds_as_derived(payload: dict) -> dict:
    for snapshot in payload["odds"]["snapshots"]:
        snapshot["source"] = "derived-consensus"
        snapshot["phase"] = "derived"
    payload["odds"]["dataState"] = "partial"
    return payload


def venue_split_history(team_id: str) -> list[dict]:
    home_matches = [
        {
            "matchId": f"{team_id}-home-{index}",
            "date": f"2026-03-{20 - index:02d}T15:00:00Z",
            "venueSide": "home",
            "goalsFor": 2,
            "goalsAgainst": 0,
            "totalCards": 5,
        }
        for index in range(6)
    ]
    away_matches = [
        {
            "matchId": f"{team_id}-away-{index}",
            "date": f"2026-02-{20 - index:02d}T15:00:00Z",
            "venueSide": "away",
            "goalsFor": 0,
            "goalsAgainst": 2,
            "totalCards": 5,
        }
        for index in range(6)
    ]
    return home_matches + away_matches


def prediction_request_payload() -> dict:
    return {
        "jobId": "job-1",
        "matchId": "api-football:1",
        "match": {
            "matchId": "api-football:1",
            "kickoffAt": "2026-03-26T12:00:00Z",
            "kickoffTimezone": "UTC",
            "league": "Premier League",
            "leagueId": "39",
            "country": "England",
            "season": 2026,
            "status": "NS",
            "venue": "Example Ground",
            "venueCity": "London",
            "venueCountry": "England",
            "referee": "Michael Oliver",
            "homeTeam": {"id": "arsenal", "name": "Arsenal"},
            "awayTeam": {"id": "liverpool", "name": "Liverpool"},
            "source": {
                "provider": "demo-local",
                "externalMatchId": "1",
                "lastSyncedAt": "2026-03-26T10:00:00Z",
                "dataState": "fresh"
            },
            "coverage": {
                "baseData": "fresh",
                "form": "fresh"
            },
            "form": [
                {
                    "teamId": "arsenal",
                    "teamName": "Arsenal",
                    "homeAwayFlag": "home",
                    "last5Results": ["W", "W", "D", "W", "L"],
                    "avgGoalsScored": 2.0,
                    "avgGoalsConceded": 0.8,
                    "strengthRating": 0.8,
                    "xgFor": 1.91,
                    "xgAgainst": 0.84,
                    "xgDiff": 1.07,
                    "xgSource": "proxy-shots",
                    "syncedAt": "2026-03-26T10:00:00Z",
                    "provider": "demo-local",
                    "dataState": "fresh"
                },
                {
                    "teamId": "liverpool",
                    "teamName": "Liverpool",
                    "homeAwayFlag": "away",
                    "last5Results": ["W", "D", "W", "W", "D"],
                    "avgGoalsScored": 2.2,
                    "avgGoalsConceded": 0.9,
                    "strengthRating": 0.87,
                    "xgFor": 1.83,
                    "xgAgainst": 0.96,
                    "xgDiff": 0.87,
                    "xgSource": "proxy-shots",
                    "syncedAt": "2026-03-26T10:00:00Z",
                    "provider": "demo-local",
                    "dataState": "fresh"
                }
            ]
        },
        "historicalCandidates": [
            {
                "id": "historic-1",
                "league": "Premier League",
                "homeTeam": "Arsenal",
                "awayTeam": "Manchester United",
                "result": "home",
                "homeGoals": 2,
                "awayGoals": 1,
                "totalGoals": 3,
                "totalCorners": 10,
                "totalCards": 4,
                "homeOdds": 2.05,
                "drawOdds": 3.25,
                "awayOdds": 3.75,
                "fairHomeProbability": 0.4576,
                "fairDrawProbability": 0.2885,
                "fairAwayProbability": 0.2499,
                "fairOver25Probability": 0.544,
                "homeFormXgDiff": 0.88,
                "awayFormXgDiff": 0.31,
                "homeStrengthRating": 0.81,
                "awayStrengthRating": 0.67,
                "homeAvgGoalsScored": 1.96,
                "awayAvgGoalsScored": 1.44,
                "homeAvgGoalsConceded": 0.98,
                "awayAvgGoalsConceded": 1.13,
                "referee": "Michael Oliver",
                "weatherSummary": "clear",
                "oddsDistance": 0.04
            },
            {
                "id": "historic-2",
                "league": "Premier League",
                "homeTeam": "Arsenal",
                "awayTeam": "Tottenham",
                "result": "home",
                "homeGoals": 3,
                "awayGoals": 1,
                "totalGoals": 4,
                "totalCorners": 11,
                "totalCards": 6,
                "homeOdds": 2.18,
                "drawOdds": 3.4,
                "awayOdds": 3.5,
                "fairHomeProbability": 0.4361,
                "fairDrawProbability": 0.2796,
                "fairAwayProbability": 0.2843,
                "fairOver25Probability": 0.571,
                "homeFormXgDiff": 0.74,
                "awayFormXgDiff": 0.22,
                "homeStrengthRating": 0.79,
                "awayStrengthRating": 0.71,
                "homeAvgGoalsScored": 1.82,
                "awayAvgGoalsScored": 1.53,
                "homeAvgGoalsConceded": 0.92,
                "awayAvgGoalsConceded": 1.18,
                "referee": "Michael Oliver",
                "weatherSummary": "light rain",
                "oddsDistance": 0.06
            },
            {
                "id": "historic-3",
                "league": "Premier League",
                "homeTeam": "Arsenal",
                "awayTeam": "Liverpool",
                "result": "draw",
                "homeGoals": 1,
                "awayGoals": 1,
                "totalGoals": 2,
                "totalCorners": 9,
                "totalCards": 5,
                "homeOdds": 2.22,
                "drawOdds": 3.22,
                "awayOdds": 3.45,
                "fairHomeProbability": 0.4272,
                "fairDrawProbability": 0.2945,
                "fairAwayProbability": 0.2783,
                "fairOver25Probability": 0.487,
                "homeFormXgDiff": 0.69,
                "awayFormXgDiff": 0.56,
                "homeStrengthRating": 0.77,
                "awayStrengthRating": 0.75,
                "homeAvgGoalsScored": 1.71,
                "awayAvgGoalsScored": 1.67,
                "homeAvgGoalsConceded": 1.02,
                "awayAvgGoalsConceded": 1.11,
                "referee": "Anthony Taylor",
                "weatherSummary": "cloudy",
                "oddsDistance": 0.03
            }
        ],
        "teamHistories": {
            "home": [
                {
                    "matchId": "arsenal-h1",
                    "date": "2026-03-18T12:00:00Z",
                    "venueSide": "home",
                    "goalsFor": 2,
                    "goalsAgainst": 1,
                    "totalGoals": 3,
                    "cornersFor": 7,
                    "cornersAgainst": 4,
                    "totalCorners": 11,
                    "cardsFor": 2,
                    "cardsAgainst": 2,
                    "totalCards": 4,
                    "shotsFor": 14,
                    "shotsAgainst": 9,
                    "shotsOnTargetFor": 6,
                    "shotsOnTargetAgainst": 3,
                    "referee": "Michael Oliver"
                },
                {
                    "matchId": "arsenal-h2",
                    "date": "2026-03-10T12:00:00Z",
                    "venueSide": "away",
                    "goalsFor": 1,
                    "goalsAgainst": 0,
                    "totalGoals": 1,
                    "cornersFor": 5,
                    "cornersAgainst": 6,
                    "totalCorners": 11,
                    "cardsFor": 1,
                    "cardsAgainst": 3,
                    "totalCards": 4,
                    "shotsFor": 11,
                    "shotsAgainst": 12,
                    "shotsOnTargetFor": 4,
                    "shotsOnTargetAgainst": 4,
                    "referee": "Anthony Taylor"
                },
                {
                    "matchId": "arsenal-h3",
                    "date": "2026-03-02T12:00:00Z",
                    "venueSide": "home",
                    "goalsFor": 3,
                    "goalsAgainst": 2,
                    "totalGoals": 5,
                    "cornersFor": 8,
                    "cornersAgainst": 5,
                    "totalCorners": 13,
                    "cardsFor": 2,
                    "cardsAgainst": 3,
                    "totalCards": 5,
                    "shotsFor": 16,
                    "shotsAgainst": 10,
                    "shotsOnTargetFor": 7,
                    "shotsOnTargetAgainst": 4,
                    "referee": "Michael Oliver"
                }
            ],
            "away": [
                {
                    "matchId": "liverpool-a1",
                    "date": "2026-03-17T12:00:00Z",
                    "venueSide": "away",
                    "goalsFor": 2,
                    "goalsAgainst": 2,
                    "totalGoals": 4,
                    "cornersFor": 6,
                    "cornersAgainst": 5,
                    "totalCorners": 11,
                    "cardsFor": 3,
                    "cardsAgainst": 2,
                    "totalCards": 5,
                    "shotsFor": 15,
                    "shotsAgainst": 11,
                    "shotsOnTargetFor": 5,
                    "shotsOnTargetAgainst": 4,
                    "referee": "Michael Oliver"
                },
                {
                    "matchId": "liverpool-a2",
                    "date": "2026-03-09T12:00:00Z",
                    "venueSide": "home",
                    "goalsFor": 1,
                    "goalsAgainst": 1,
                    "totalGoals": 2,
                    "cornersFor": 7,
                    "cornersAgainst": 3,
                    "totalCorners": 10,
                    "cardsFor": 2,
                    "cardsAgainst": 1,
                    "totalCards": 3,
                    "shotsFor": 13,
                    "shotsAgainst": 7,
                    "shotsOnTargetFor": 4,
                    "shotsOnTargetAgainst": 2,
                    "referee": "Michael Oliver"
                },
                {
                    "matchId": "liverpool-a3",
                    "date": "2026-03-01T12:00:00Z",
                    "venueSide": "away",
                    "goalsFor": 2,
                    "goalsAgainst": 0,
                    "totalGoals": 2,
                    "cornersFor": 5,
                    "cornersAgainst": 7,
                    "totalCorners": 12,
                    "cardsFor": 4,
                    "cardsAgainst": 2,
                    "totalCards": 6,
                    "shotsFor": 12,
                    "shotsAgainst": 14,
                    "shotsOnTargetFor": 5,
                    "shotsOnTargetAgainst": 5,
                    "referee": "Anthony Taylor"
                }
            ]
        },
        "intelligence": {
            "injuries": ["Liverpool: Ibrahima Konate doubtful [CB, impact 0.42]"],
            "suspensions": [],
            "lineups": [
                "Arsenal: lineup confidence 81%, rotation risk 18%.",
                "Liverpool: lineup confidence 73%, rotation risk 27%."
            ],
            "formNotes": ["Arsenal: 6 rest days before kickoff."],
            "home": {
                "teamId": "arsenal",
                "teamName": "Arsenal",
                "absences": [
                    {
                        "playerName": "Oleksandr Zinchenko",
                        "position": "FB",
                        "status": "doubtful",
                        "impactScore": 0.35,
                        "note": "Fitness managed."
                    }
                ],
                "rotationRisk": 0.18,
                "restDays": 6,
                "motivation": 1.2,
                "lineupConfidence": 0.81,
                "tacticalNotes": ["Arsenal should control territory early."],
                "teamProfile": {
                    "attackRating": 0.82,
                    "defenseRating": 0.79,
                    "tempoRating": 0.73,
                    "aggressionRating": 0.48,
                    "setPieceRating": 0.69,
                    "crossingReliance": 0.54,
                    "aerialReliance": 0.49,
                    "shortPassingReliance": 0.74
                },
                "availabilityPenalty": -0.175
            },
            "away": {
                "teamId": "liverpool",
                "teamName": "Liverpool",
                "absences": [
                    {
                        "playerName": "Ibrahima Konate",
                        "position": "CB",
                        "status": "doubtful",
                        "impactScore": 0.42,
                        "note": "Late decision expected."
                    }
                ],
                "rotationRisk": 0.27,
                "restDays": 4,
                "motivation": 1.0,
                "lineupConfidence": 0.73,
                "tacticalNotes": ["Liverpool may rotate one attacking spot."],
                "teamProfile": {
                    "attackRating": 0.84,
                    "defenseRating": 0.77,
                    "tempoRating": 0.81,
                    "aggressionRating": 0.56,
                    "setPieceRating": 0.71,
                    "crossingReliance": 0.61,
                    "aerialReliance": 0.57,
                    "shortPassingReliance": 0.68
                },
                "availabilityPenalty": -0.231
            },
            "provider": "scraper-service",
            "dataState": "fresh",
            "collectedAt": "2026-03-26T10:05:00Z",
            "warnings": []
        },
        "odds": {
            "snapshots": [
                {
                    "source": "bet365",
                    "market": "1x2",
                    "selection": "home",
                    "oddsValue": 2.1,
                    "impliedProbability": 0.4762,
                    "fairProbability": 0.4481,
                    "phase": "closing"
                },
                {
                    "source": "bet365",
                    "market": "1x2",
                    "selection": "draw",
                    "oddsValue": 3.25,
                    "impliedProbability": 0.3077,
                    "fairProbability": 0.2896,
                    "phase": "closing"
                },
                {
                    "source": "bet365",
                    "market": "1x2",
                    "selection": "away",
                    "oddsValue": 3.55,
                    "impliedProbability": 0.2817,
                    "fairProbability": 0.2623,
                    "phase": "closing"
                },
                {
                    "source": "bet365",
                    "market": "totals",
                    "selection": "over",
                    "lineValue": 2.5,
                    "oddsValue": 1.83,
                    "impliedProbability": 0.5464,
                    "fairProbability": 0.526,
                    "phase": "closing"
                },
                {
                    "source": "bet365",
                    "market": "totals",
                    "selection": "under",
                    "lineValue": 2.5,
                    "oddsValue": 2.02,
                    "impliedProbability": 0.495,
                    "fairProbability": 0.474,
                    "phase": "closing"
                },
                {
                    "source": "bet365",
                    "market": "btts",
                    "selection": "yes",
                    "oddsValue": 1.72,
                    "impliedProbability": 0.5814,
                    "fairProbability": 0.558,
                    "phase": "closing"
                },
                {
                    "source": "bet365",
                    "market": "btts",
                    "selection": "no",
                    "oddsValue": 2.08,
                    "impliedProbability": 0.4808,
                    "fairProbability": 0.442,
                    "phase": "closing"
                }
            ],
            "provider": "scraper-service",
            "dataState": "partial",
            "collectedAt": "2026-03-26T10:05:00Z",
            "warnings": []
        }
    }


def prediction_request_with_travel_payload() -> dict:
    payload = prediction_request_payload()
    travel = {
        "distanceKm": 0.0,
        "awayStreak": 0,
        "matchesLast7Days": 1,
        "matchesLast14Days": 2,
        "midweekLoad": 0.0,
        "continentalLoad": 0.0,
        "travelStressIndex": 0.0,
        "congestionIndex": 0.0,
    }
    high_travel = {
        "distanceKm": 1200.0,
        "awayStreak": 2,
        "matchesLast7Days": 3,
        "matchesLast14Days": 5,
        "midweekLoad": 1.0,
        "continentalLoad": 0.0,
        "travelStressIndex": 0.38,
        "congestionIndex": 0.7,
    }
    matchup = {
        "tempoMismatch": 0.45,
        "crossingAerialEdge": 0.18,
        "aggressionEdge": 0.35,
        "shortPassingTempoFit": -0.1,
        "setPieceAerialEdge": 0.22,
        "matchupConfidence": 0.72,
    }
    regime = {
        "lineupContinuity": 0.78,
        "rotationShift": 0.22,
        "xgResultsReversion": 0.05,
        "regimeInstabilityIndex": 0.28,
        "decayWeight": 0.85,
    }
    payload["intelligence"]["home"]["travelLoad"] = travel
    payload["intelligence"]["away"]["travelLoad"] = high_travel
    payload["intelligence"]["home"]["tacticalMatchup"] = matchup
    payload["intelligence"]["away"]["tacticalMatchup"] = {**matchup, "crossingAerialEdge": -0.18, "setPieceAerialEdge": -0.22}
    payload["intelligence"]["home"]["regimeState"] = regime
    payload["intelligence"]["away"]["regimeState"] = {**regime, "regimeInstabilityIndex": 0.15, "rotationShift": 0.1}
    return payload


def test_travel_features_missing_data_is_neutral() -> None:
    from ml_app.services.feature_engineering import build_travel_load_features

    payload = prediction_request_payload()
    req = InternalPredictRequest.model_validate(payload)
    features = build_travel_load_features(req)
    assert features.travel_stress_index == 0.0
    assert features.away_log_adjustment == 0.0
    assert features.goal_log_adjustment == 0.0
    assert features.card_log_adjustment == 0.0


def test_travel_features_with_high_away_load_applies_conservative_caps() -> None:
    from ml_app.services.feature_engineering import build_travel_load_features

    payload = prediction_request_with_travel_payload()
    req = InternalPredictRequest.model_validate(payload)
    features = build_travel_load_features(req)
    assert features.travel_stress_index >= 0
    assert -0.08 <= features.away_log_adjustment <= 0.0
    assert -0.05 <= features.goal_log_adjustment <= 0.01
    assert -0.03 <= features.card_log_adjustment <= 0.06


def test_travel_features_apply_kickoff_and_eastward_thresholds() -> None:
    from ml_app.services.feature_engineering import build_travel_load_features

    payload = prediction_request_with_travel_payload()
    mark_odds_as_derived(payload)
    payload["match"]["kickoffLocalHour"] = 12.5
    payload["intelligence"]["away"]["travelLoad"]["timeZonesCrossed"] = 2.4
    payload["intelligence"]["away"]["travelLoad"]["eastwardHours"] = 2.4

    features = build_travel_load_features(InternalPredictRequest.model_validate(payload))

    assert features.kickoff_goal_log_adjustment < 0
    assert features.goal_log_adjustment < 0
    assert features.time_zones_crossed == 2.4
    assert features.eastward_hours == 2.4
    assert features.eastward_card_log_adjustment > 0
    assert features.card_log_adjustment > 0


def test_late_local_kickoff_adds_small_home_log_adjustment() -> None:
    from ml_app.services.feature_engineering import build_travel_load_features

    payload = prediction_request_payload()
    mark_odds_as_derived(payload)
    payload["match"]["kickoffLocalHour"] = 20.0

    features = build_travel_load_features(InternalPredictRequest.model_validate(payload))

    assert features.home_log_adjustment > 0
    assert features.kickoff_home_log_adjustment == features.home_log_adjustment
    assert features.away_log_adjustment == 0


def test_away_travel_load_reduces_away_strength() -> None:
    neutral_travel = {
        "distanceKm": 0.0,
        "awayStreak": 0,
        "matchesLast7Days": 1,
        "matchesLast14Days": 2,
        "midweekLoad": 0.0,
        "continentalLoad": 0.0,
        "travelStressIndex": 0.0,
        "congestionIndex": 0.0,
    }
    high_away_travel = {
        **neutral_travel,
        "distanceKm": 1200.0,
        "awayStreak": 2,
        "matchesLast7Days": 3,
        "matchesLast14Days": 5,
        "midweekLoad": 1.0,
        "travelStressIndex": 0.38,
        "congestionIndex": 0.7,
    }
    baseline_payload = prediction_request_payload()
    travel_payload = copy.deepcopy(baseline_payload)
    mark_odds_as_derived(baseline_payload)
    mark_odds_as_derived(travel_payload)
    travel_payload["intelligence"]["home"]["travelLoad"] = neutral_travel
    travel_payload["intelligence"]["away"]["travelLoad"] = high_away_travel

    baseline = run_prediction(InternalPredictRequest.model_validate(baseline_payload))
    travel_prediction = run_prediction(InternalPredictRequest.model_validate(travel_payload))

    assert travel_prediction.expectedGoals.away < baseline.expectedGoals.away
    assert travel_prediction.winnerPrediction["away"] < baseline.winnerPrediction["away"]


def test_tactical_features_missing_data_is_neutral() -> None:
    from ml_app.services.feature_engineering import build_tactical_matchup_features

    payload = prediction_request_payload()
    req = InternalPredictRequest.model_validate(payload)
    features = build_tactical_matchup_features(req)
    assert features.style_edge == 0.0
    assert features.goal_log_adjustment == 0.0
    assert features.corner_log_adjustment == 0.0
    assert features.card_log_adjustment == 0.0


def test_tactical_features_with_matchup_are_capped() -> None:
    from ml_app.services.feature_engineering import build_tactical_matchup_features

    payload = prediction_request_with_travel_payload()
    req = InternalPredictRequest.model_validate(payload)
    features = build_tactical_matchup_features(req)
    assert -0.06 <= features.style_edge <= 0.06
    assert -0.04 <= features.goal_log_adjustment <= 0.05
    assert -0.06 <= features.corner_log_adjustment <= 0.08
    assert -0.03 <= features.card_log_adjustment <= 0.06


def test_tactical_tempo_and_aggression_mismatch_are_directional() -> None:
    from ml_app.services.feature_engineering import build_tactical_matchup_features

    payload = prediction_request_payload()
    shared_profile = {
        **neutral_team_profile(),
        "tempoRating": 0.72,
        "aggressionRating": 0.76,
    }
    payload["intelligence"]["home"]["teamProfile"] = shared_profile
    payload["intelligence"]["away"]["teamProfile"] = shared_profile
    payload["intelligence"]["home"]["tacticalMatchup"] = {
        "tempoMismatch": 0.9,
        "crossingAerialEdge": 0.0,
        "aggressionEdge": 1.0,
        "shortPassingTempoFit": 0.0,
        "setPieceAerialEdge": 0.0,
        "matchupConfidence": 1.0,
    }

    features = build_tactical_matchup_features(InternalPredictRequest.model_validate(payload))

    assert features.style_edge == 0.0
    assert features.goal_log_adjustment == 0.0


def test_regime_features_missing_data_is_neutral() -> None:
    from ml_app.services.feature_engineering import build_regime_state_features

    payload = prediction_request_payload()
    req = InternalPredictRequest.model_validate(payload)
    features = build_regime_state_features(req)
    assert features.instability_index == 0.0
    assert features.goal_log_adjustment == 0.0
    assert features.rotation_adjustment == 0.0


def test_regime_features_with_instability_are_capped() -> None:
    from ml_app.services.feature_engineering import build_regime_state_features

    payload = prediction_request_with_travel_payload()
    req = InternalPredictRequest.model_validate(payload)
    features = build_regime_state_features(req)
    assert 0.0 <= features.instability_index <= 1.0
    assert -0.04 <= features.goal_log_adjustment <= 0.04
    assert -0.03 <= features.rotation_adjustment <= 0.03


def test_regime_state_changes_model_outputs() -> None:
    baseline_payload = prediction_request_payload()
    regime_payload = copy.deepcopy(baseline_payload)
    mark_odds_as_derived(baseline_payload)
    mark_odds_as_derived(regime_payload)
    high_instability = {
        "lineupContinuity": 0.35,
        "rotationShift": 0.75,
        "xgResultsReversion": 0.25,
        "regimeInstabilityIndex": 0.82,
        "decayWeight": 1.0,
    }
    regime_payload["intelligence"]["home"]["regimeState"] = high_instability
    regime_payload["intelligence"]["away"]["regimeState"] = high_instability

    baseline = run_prediction(InternalPredictRequest.model_validate(baseline_payload))
    regime_prediction = run_prediction(InternalPredictRequest.model_validate(regime_payload))

    assert regime_prediction.featureSummary.regimeInstabilityIndex > 0
    assert regime_prediction.marketReport.totalCards > baseline.marketReport.totalCards


def test_live_odds_dampen_travel_residual() -> None:
    from ml_app.services.feature_engineering import build_market_residual_gate, build_travel_load_features

    payload = prediction_request_with_travel_payload()
    req = InternalPredictRequest.model_validate(payload)
    gate = build_market_residual_gate(req)
    assert gate <= 0.55

    stale_payload = prediction_request_with_travel_payload()
    stale_payload["odds"]["dataState"] = "stale"
    stale_payload["odds"]["snapshots"] = [
        {**snap, "source": f"derived-{snap['source']}", "phase": "derived"}
        for snap in stale_payload["odds"]["snapshots"]
    ]
    stale_req = InternalPredictRequest.model_validate(stale_payload)
    stale_gate = build_market_residual_gate(stale_req)
    assert stale_gate >= 0.75


def test_phase2_features_appear_in_prediction_contributions() -> None:
    payload = prediction_request_with_travel_payload()
    req = InternalPredictRequest.model_validate(payload)
    prediction = run_prediction(req)
    keys = [c.key for c in prediction.breakdown.contributions]
    assert "travel_congestion" in keys or "tactical_matchup" in keys or "regime_state" in keys
    for c in prediction.breakdown.contributions:
        assert abs(c.effect) <= 2.0


def test_direct_1X2_impact_from_phase2_remains_small() -> None:
    payload_no = prediction_request_payload()
    payload_phase2 = prediction_request_with_travel_payload()
    req_no = InternalPredictRequest.model_validate(payload_no)
    req_p2 = InternalPredictRequest.model_validate(payload_phase2)
    pred_no = run_prediction(req_no)
    pred_p2 = run_prediction(req_p2)
    home_diff = abs(pred_no.winnerPrediction["home"] - pred_p2.winnerPrediction["home"])
    assert home_diff < 0.04, f"1X2 shift {home_diff:.4f} exceeds allowed bound"


def test_feature_summary_carries_phase2_fields() -> None:
    payload = prediction_request_with_travel_payload()
    req = InternalPredictRequest.model_validate(payload)
    prediction = run_prediction(req)
    summary = prediction.featureSummary
    assert summary.travelStressEdge is not None
    assert summary.travelGoalsAdjustment is not None
    assert summary.tacticalMatchupEdge is not None
    assert summary.tacticalCornerAdjustment is not None
    assert summary.regimeInstabilityIndex is not None

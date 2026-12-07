import json
import os
from copy import copy
from math import isfinite
from typing import Any

from ml_app.models import BetRecommendation, DetailedAnalysis, InternalExplainRequest, InternalExplainResponse
from ml_app.services.market_math import consensus_devig_from_implied
from ml_app.services.steam import predict_closing_probability

DEFAULT_DEEPSEEK_ANALYSIS_MODEL = "deepseek-v4-pro"
DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com"
DEFAULT_DEEPSEEK_ANALYSIS_REASONING_EFFORT = "high"
DEFAULT_DEEPSEEK_ANALYSIS_MAX_OUTPUT_TOKENS = 25000
MIN_BET_EDGE = 0.035
MIN_BET_EXPECTED_VALUE = 0.03
BET_MARKET_POLICY = {
    "1x2": {"edge": 0.05, "expected_value": 0.08, "market_confidence": 0.35},
    "goals_total": {"edge": 0.04, "expected_value": 0.05, "market_confidence": 0.25},
    "btts": {"edge": 0.035, "expected_value": 0.03, "market_confidence": 0.50},
    "asian_handicap": {"edge": 0.05, "expected_value": 0.06, "market_confidence": 0.50},
    # Joint (same-match conjunction): the model joint IS the fair (marginals
    # are market-anchored; the dependence is what no marginal price encodes),
    # so the edge-vs-fair gate is neutral and the binding gates are the
    # best-price EV and expected-CLV ones — exactly the research bet rule
    # P_DC(A∩B)·d − 1 > threshold.
    "joint": {"edge": -1.0, "expected_value": 0.05, "market_confidence": 0.50},
}
MIN_BET_DATA_QUALITY = 0.55
# Full-scale backtest (offline-report.json, 104k matches): betting the BEST
# captured price at a >=5% best-price EV gave +2.7% flat ROI and 56% CLV hit
# rate, while average-price betting was -3% ROI. These gates only engage when
# line shopping is actually possible (>=2 distinct bettable books captured);
# single-source flows (e.g. manual odds reruns) keep the legacy gates.
BEST_PRICE_POLICY = {
    "1x2": 0.05,
    "goals_total": 0.05,
    "btts": 0.04,
    "asian_handicap": 0.06,
    # Parlay quotes carry more vig; demand more edge before flagging value.
    "joint": 0.08,
}
MIN_BET_BEST_PRICE_EV = 0.05
MANUAL_MARKET_ODDS_WARNING = "Manual 1X2, totals, and BTTS odds were supplied for this analysis rerun."
HANDICAP_VALUE_OUTPUTS_ENABLED = os.getenv("ENABLE_HANDICAP_VALUE_OUTPUTS", "").strip().lower() in {"1", "true", "yes"}


def build_explanation(request: InternalExplainRequest) -> InternalExplainResponse:
    return build_deepseek_explanation(request)


def build_deepseek_explanation(
    request: InternalExplainRequest,
) -> InternalExplainResponse:
    api_key = os.getenv("DEEPSEEK_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("DEEPSEEK_API_KEY is required for the final analysis explanation.")

    try:
        from openai import OpenAI
    except Exception as error:
        raise RuntimeError("The OpenAI-compatible SDK is required for DeepSeek Responses API calls.") from error

    client = OpenAI(
        api_key=api_key,
        base_url=os.getenv("DEEPSEEK_BASE_URL", DEFAULT_DEEPSEEK_BASE_URL).strip()
        or DEFAULT_DEEPSEEK_BASE_URL,
    )
    candidates = build_bet_candidates(request)
    response = client.responses.create(
        model=os.getenv(
            "DEEPSEEK_ANALYSIS_MODEL",
            DEFAULT_DEEPSEEK_ANALYSIS_MODEL,
        ).strip()
        or DEFAULT_DEEPSEEK_ANALYSIS_MODEL,
        reasoning={"effort": read_reasoning_effort()},
        max_output_tokens=read_max_output_tokens(),
        text={"format": build_response_format_schema()},
        input=build_prompt(request, candidates),
    )
    payload = extract_json_object(getattr(response, "output_text", "") or "")
    parsed = InternalExplainResponse.model_validate(payload)
    return enforce_bet_policy(parsed, candidates)


def build_prompt(request: InternalExplainRequest, bet_candidates: list[dict[str, Any]]) -> str:
    context = {
        "match": {
            "homeTeam": request.match.homeTeam.name,
            "awayTeam": request.match.awayTeam.name,
            "league": request.match.league,
            "referee": request.match.referee,
        },
        "prediction": {
            "modelVersion": request.prediction.modelVersion,
            "confidenceScore": request.prediction.confidenceScore,
            "winnerPrediction": request.prediction.winnerPrediction,
            "expectedGoals": request.prediction.expectedGoals.model_dump(),
            "scorelinePrediction": request.prediction.scorelinePrediction.model_dump(),
            "marketReport": request.prediction.marketReport.model_dump(),
            "probabilityModel": request.prediction.probabilityModel.model_dump(),
            "historicalSummary": request.prediction.historicalSummary.model_dump(),
            "featureSummary": request.prediction.featureSummary.model_dump(),
            "topContributions": [
                item.model_dump()
                for item in sorted(
                    request.prediction.breakdown.contributions,
                    key=lambda contribution: contribution.effect,
                    reverse=True,
                )[:5]
            ],
        },
        "intelligence": {
            "home": request.intelligence.home.model_dump(),
            "away": request.intelligence.away.model_dump(),
            "warnings": request.intelligence.warnings,
        },
        "odds": {
            "provider": request.odds.provider,
            "dataState": request.odds.dataState,
            "snapshots": [item.model_dump() for item in request.odds.snapshots[:12]],
            "warnings": request.odds.warnings,
        },
        "betCandidates": bet_candidates,
        "betPolicy": {
            "mode": "value_or_no_play",
            "eligibleCandidateIds": [
                candidate["id"] for candidate in bet_candidates if candidate["eligible"]
            ],
            "rules": [
                "Play requires market-specific edge/expectedValue/confidence thresholds.",
                "1X2 requires edge >= 0.050, expectedValue >= 0.080, market confidence >= 0.35.",
                "Goals total requires edge >= 0.040, expectedValue >= 0.050, market confidence >= 0.25.",
                "BTTS requires edge >= 0.035, expectedValue >= 0.030, market confidence >= 0.50.",
                "Asian handicap requires the explicit handicap readiness flag plus edge >= 0.050, expectedValue >= 0.060, market confidence >= 0.50.",
                f"Play requires data quality >= {MIN_BET_DATA_QUALITY:.2f}.",
                "Play requires fresh odds and no severe odds warnings.",
            ],
        },
    }

    return (
        "You are writing the final explanation layer for a football match-analysis service.\n"
        "You must explain the deterministic model output only.\n"
        "Do not change, reinterpret, or invent probabilities.\n"
        "Keep the tone detailed, analytical, and clear for a bettor reading a final match desk report.\n"
        "Return raw JSON only with this exact schema:\n"
        '{"summary":"string","reasons":["string"],"detailedAnalysis":{"verdict":"string","keySignals":["string"],"marketRead":["string"],"uncertaintyNotes":["string"]},"betRecommendation":{"id":"string|null","status":"play|no_play","market":"1x2|goals_total|btts|asian_handicap|joint|null","selection":"string|null","label":"string","lineValue":null,"averageOdds":null,"bestOdds":null,"bestOddsBookmaker":null,"bestPriceExpectedValue":null,"expectedClvPercent":null,"modelProbability":null,"marketFairProbability":null,"edge":null,"expectedValue":null,"confidence":0.0,"rationale":["string"],"riskNotes":["string"]},"betRecommendations":[{"id":"string|null","status":"play|no_play","market":"1x2|goals_total|btts|asian_handicap|joint|null","selection":"string|null","label":"string","lineValue":0.0,"averageOdds":2.0,"bestOdds":2.05,"bestOddsBookmaker":"string|null","bestPriceExpectedValue":0.0,"expectedClvPercent":0.0,"modelProbability":0.0,"marketFairProbability":0.0,"edge":0.0,"expectedValue":0.0,"confidence":0.0,"rationale":["string"],"riskNotes":["string"]}]}\n'
        "Rules:\n"
        "- summary must be 1-2 sentences.\n"
        "- reasons must contain 3 to 5 short items.\n"
        "- detailedAnalysis.verdict must be 2-4 sentences.\n"
        "- detailedAnalysis keySignals, marketRead, and uncertaintyNotes must each contain 2 to 5 items.\n"
        "- mention uncertainty when the confidence score is modest or inputs are partial.\n"
        "- betRecommendation.status may be play only if choosing one eligible candidate from betCandidates.\n"
        "- betRecommendations should list up to 3 eligible candidates, ranked by expected value, using only betCandidates.\n"
        "- if no candidate is eligible, betRecommendation.status must be no_play.\n"
        "- for no_play recommendations, use null for lineValue, averageOdds, modelProbability, marketFairProbability, edge, and expectedValue unless copying a provided betCandidate.\n"
        "- averageOdds must be null or valid decimal odds greater than 1.0; never use 0 as a placeholder.\n"
        "- copy bestOdds, bestOddsBookmaker, bestPriceExpectedValue, and expectedClvPercent verbatim from the chosen betCandidate (null when absent).\n"
        "- do not recommend stake size, bankroll sizing, or chasing losses.\n"
        "- never invent parlays or combinations yourself; a joint (same-match conjunction) candidate may be selected only if it already appears in betCandidates — those are priced deterministically by the app, not by you.\n"
        "- do not mention model providers, prompts, or hidden reasoning.\n"
        "- do not quote the JSON input back verbatim.\n"
        f"Context JSON:\n{json.dumps(context, ensure_ascii=True)}"
    )


def build_deterministic_explanation(
    request: InternalExplainRequest,
) -> InternalExplainResponse:
    sorted_outcomes = sorted(
        request.prediction.winnerPrediction.items(),
        key=lambda item: item[1],
        reverse=True,
    )
    best_outcome, best_probability = sorted_outcomes[0]
    expected_goals = request.prediction.expectedGoals
    contributions = sorted(
        request.prediction.breakdown.contributions,
        key=lambda item: item.effect,
        reverse=True,
    )
    top_contributions = contributions[:2]
    missing_blocks = request.prediction.featureSummary.missingBlocks
    derived_blocks = request.prediction.featureSummary.derivedBlocks
    probability_model = request.prediction.probabilityModel

    summary = (
        f"For {request.match.homeTeam.name} vs {request.match.awayTeam.name}, "
        f"the core-research probability model leans {best_outcome} at {best_probability:.0%} "
        f"with calibrated confidence at {request.prediction.confidenceScore:.0%} "
        f"and data quality {request.prediction.dataQualityScore:.0%}. "
        f"Expected goals project at {expected_goals.home:.2f} - {expected_goals.away:.2f}, "
        f"and the most likely scoreline is "
        f"{request.prediction.scorelinePrediction.homeGoals}-{request.prediction.scorelinePrediction.awayGoals}."
    )

    reasons = [render_contribution_reason(item) for item in top_contributions]
    reasons.append(
        "The xG base rates were blended with market priors before roster and context adjustments."
    )
    feature_summary = request.prediction.featureSummary
    if (
        feature_summary.weatherConfidence
        and (
            abs(feature_summary.weatherGoalAdjustment or 0) > 0.001
            or abs(feature_summary.weatherCornerAdjustment or 0) > 0.001
            or abs(feature_summary.weatherCardAdjustment or 0) > 0.001
        )
    ):
        reasons.append(
            "Structured weather context made a conservative tempo-side adjustment for goals, corners, and cards."
        )
    if feature_summary.refereeSampleSize and feature_summary.refereeSampleSize > 0:
        reasons.append(
            f"Referee discipline history was shrunken from {feature_summary.refereeSampleSize} matching samples before affecting card expectations."
        )
    if feature_summary.marketMovementStrength and feature_summary.marketMovementStrength > 0:
        reasons.append(
            "Opening-to-current market movement was used only as a capped residual around the current fair-odds prior."
        )
    if request.prediction.historicalEvidence is not None:
        evidence = request.prediction.historicalEvidence
        reasons.append(
            "Historical similar-odds evidence used "
            f"{evidence.knnSupport.k} price-cluster peers, kernel ESS "
            f"{evidence.uncertainty.effectiveSampleSize:.1f}, and market fallback "
            f"{evidence.uncertainty.marketFallbackWeight:.0%}."
        )
        reasons.append(
            "The final 1X2 forecast applied a bounded odds-cluster correction at "
            f"{evidence.blend.historicalWeight:.0%} historical weight and "
            f"{evidence.blend.contextualWeight:.0%} contextual weight."
        )
    else:
        reasons.append(
            "Historical analog matching retained "
            f"{request.prediction.historicalSummary.sampleSize} candidates with effective sample size "
            f"{probability_model.effectiveSampleSize:.1f}."
        )
    reasons.append(
        "Match confidence was scaled from local 1X2 skill versus the league baseline by the effective historical sample size, so balanced matches no longer collapse just because the split is close."
    )
    reasons.append(
        "The Dixon-Coles score model used goal rates "
        f"{probability_model.homeLambda:.2f} and {probability_model.awayLambda:.2f} "
        f"with rho {probability_model.rho:.2f}."
    )

    if missing_blocks:
        reasons.append(
            "Confidence was reduced because some input blocks were missing: "
            + ", ".join(missing_blocks)
            + "."
        )
    elif derived_blocks:
        reasons.append(
            "Some signals were still derived rather than provider-native: "
            + ", ".join(derived_blocks)
            + "."
        )

    if request.match.coverage.baseData != "fresh":
        reasons.append("Official match context was not fully fresh at analysis time.")

    if request.intelligence.warnings or request.odds.warnings:
        reasons.append(
            "Some live or local inputs were partial, so the explanation stayed conservative."
        )

    bet_candidates = build_bet_candidates(request)
    bet_recommendations = build_deterministic_bet_recommendations(bet_candidates)
    bet_recommendation = bet_recommendations[0] if bet_recommendations else build_deterministic_bet_recommendation(bet_candidates)
    detailed_analysis = DetailedAnalysis(
        verdict=summary,
        keySignals=reasons[:3],
        marketRead=build_market_read(request, bet_recommendation),
        uncertaintyNotes=build_uncertainty_notes(request),
    )

    return InternalExplainResponse(
        summary=summary,
        reasons=reasons[:5],
        detailedAnalysis=detailed_analysis,
        betRecommendation=bet_recommendation,
        betRecommendations=bet_recommendations,
    )


def build_response_format_schema() -> dict[str, Any]:
    string_array = {"type": "array", "items": {"type": "string"}}
    nullable_number = {"anyOf": [{"type": "number"}, {"type": "null"}]}
    nullable_string = {"anyOf": [{"type": "string"}, {"type": "null"}]}
    recommendation_schema = {
        "type": "object",
        "additionalProperties": False,
        "required": [
            "id",
            "status",
            "market",
            "selection",
            "label",
            "lineValue",
            "averageOdds",
            "bestOdds",
            "bestOddsBookmaker",
            "bestPriceExpectedValue",
            "expectedClvPercent",
            "modelProbability",
            "marketFairProbability",
            "edge",
            "expectedValue",
            "confidence",
            "rationale",
            "riskNotes",
        ],
        "properties": {
            "id": nullable_string,
            "status": {"type": "string", "enum": ["play", "no_play"]},
            "market": {
                "anyOf": [
                    {"type": "string", "enum": ["1x2", "goals_total", "btts"]},
                    {"type": "string", "enum": ["asian_handicap", "joint"]},
                    {"type": "null"},
                ]
            },
            "selection": nullable_string,
            "label": {"type": "string"},
            "lineValue": nullable_number,
            "averageOdds": nullable_number,
            "bestOdds": nullable_number,
            "bestOddsBookmaker": nullable_string,
            "bestPriceExpectedValue": nullable_number,
            "expectedClvPercent": nullable_number,
            "modelProbability": nullable_number,
            "marketFairProbability": nullable_number,
            "edge": nullable_number,
            "expectedValue": nullable_number,
            "confidence": {"type": "number"},
            "rationale": string_array,
            "riskNotes": string_array,
        },
    }

    return {
        "type": "json_schema",
        "name": "match_analysis_explanation",
        "strict": True,
        "schema": {
            "type": "object",
            "additionalProperties": False,
            "required": ["summary", "reasons", "detailedAnalysis", "betRecommendation", "betRecommendations"],
            "properties": {
                "summary": {"type": "string"},
                "reasons": string_array,
                "detailedAnalysis": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["verdict", "keySignals", "marketRead", "uncertaintyNotes"],
                    "properties": {
                        "verdict": {"type": "string"},
                        "keySignals": string_array,
                        "marketRead": string_array,
                        "uncertaintyNotes": string_array,
                    },
                },
                "betRecommendation": recommendation_schema,
                "betRecommendations": {
                    "type": "array",
                    "items": recommendation_schema,
                },
            },
        },
    }


def build_bet_candidates(request: InternalExplainRequest) -> list[dict[str, Any]]:
    candidates = [
        make_candidate(request, "1x2_home", "1x2", "home", request.match.homeTeam.name, request.prediction.winnerPrediction.get("home"), "winner"),
        make_candidate(request, "1x2_draw", "1x2", "draw", "Draw", request.prediction.winnerPrediction.get("draw"), "winner"),
        make_candidate(request, "1x2_away", "1x2", "away", request.match.awayTeam.name, request.prediction.winnerPrediction.get("away"), "winner"),
        make_candidate(request, "goals_total_over_2_5", "goals_total", "over", "Over 2.5 goals", request.prediction.marketReport.over25, "goals", line_value=2.5),
        make_candidate(request, "goals_total_under_2_5", "goals_total", "under", "Under 2.5 goals", 1 - request.prediction.marketReport.over25, "goals", line_value=2.5),
        make_candidate(request, "btts_yes", "btts", "yes", "BTTS Yes", request.prediction.marketReport.btts, "btts"),
        make_candidate(request, "btts_no", "btts", "no", "BTTS No", 1 - request.prediction.marketReport.btts, "btts"),
    ]
    if request.prediction.handicapReport is not None:
        for item in request.prediction.handicapReport.selections:
            candidates.append(
                make_candidate(
                    request,
                    f"asian_handicap_{item.selection}_{item.lineValue:+.2f}",
                    "asian_handicap",
                    item.selection,
                    item.label,
                    item.modelProbability,
                    "handicap",
                    line_value=item.lineValue,
                    average_odds_override=item.averageOdds,
                    market_fair_probability_override=item.marketFairProbability,
                    expected_value_override=item.expectedValue,
                )
            )
    candidates.extend(build_joint_candidates(request))
    # Candidates without a bettable price are dropped here — joint candidates
    # therefore stay dormant until a venue's "joint" market snapshot arrives.
    return [candidate for candidate in candidates if candidate["averageOdds"] is not None]


JOINT_PAIR_SELECTIONS = {
    "over25_btts": "over25_btts_yes",
    "home_over25": "home_over25",
    "home_btts": "home_btts_yes",
}


def build_joint_candidates(request: InternalExplainRequest) -> list[dict[str, Any]]:
    """Same-match conjunction candidates from the gate-passing joint report.

    The model joint is used as the fair probability (its marginals are already
    market-anchored; the covariance is the part no marginal price encodes), so
    eligibility is driven by the best-price EV and expected-CLV gates.
    """

    report = request.prediction.jointMarketReport
    if report is None:
        return []
    home_name = request.match.homeTeam.name
    labels = {
        "over25_btts": "Over 2.5 & BTTS",
        "home_over25": f"{home_name} & Over 2.5",
        "home_btts": f"{home_name} & BTTS",
    }
    confidence = request.prediction.marketConfidence
    confidence_by_pair = {
        "over25_btts": min(confidence.goals or 0.0, confidence.btts or 0.0),
        "home_over25": min(confidence.winner or 0.0, confidence.goals or 0.0),
        "home_btts": min(confidence.winner or 0.0, confidence.btts or 0.0),
    }
    candidates = []
    for pair in report.pairs:
        selection = JOINT_PAIR_SELECTIONS.get(pair.pair)
        if selection is None:
            continue
        candidates.append(
            make_candidate(
                request,
                f"joint_{pair.pair}",
                "joint",
                selection,
                labels[pair.pair],
                pair.jointProbability,
                "goals",
                market_fair_probability_override=pair.jointProbability,
                confidence_override=confidence_by_pair.get(pair.pair),
            )
        )
    return candidates


def make_candidate(
    request: InternalExplainRequest,
    candidate_id: str,
    market: str,
    selection: str,
    label: str,
    model_probability: float | None,
    confidence_key: str,
    line_value: float | None = None,
    average_odds_override: float | None = None,
    market_fair_probability_override: float | None = None,
    expected_value_override: float | None = None,
    confidence_override: float | None = None,
) -> dict[str, Any]:
    odds_market = "totals" if market in {"totals_2_5", "goals_total"} else market
    average_odds, market_fair_probability = average_market_selection(
        request.odds.snapshots, odds_market, selection, line_value
    )
    best_odds, best_odds_bookmaker, book_count = best_market_selection(
        request.odds.snapshots, odds_market, selection, line_value
    )
    if average_odds_override is not None:
        average_odds = average_odds_override
    if market_fair_probability_override is not None:
        market_fair_probability = market_fair_probability_override
    confidence = (
        float(confidence_override)
        if confidence_override is not None
        else float(getattr(request.prediction.marketConfidence, confidence_key) or 0.0)
    )
    edge = (
        model_probability - market_fair_probability
        if model_probability is not None and market_fair_probability is not None
        else None
    )
    expected_value = expected_value_override if expected_value_override is not None else (
        model_probability * average_odds - 1
        if model_probability is not None and average_odds is not None
        else None
    )
    best_price_expected_value = (
        model_probability * best_odds - 1
        if model_probability is not None and best_odds is not None
        else None
    )
    # Line-shopping value: the best price measured against the predicted
    # closing fair probability. Default basis is the static assumption that
    # closing == current cross-book consensus; when a gate-passing steam
    # model is published it predicts the close instead. Only meaningful with
    # >=2 distinct books.
    expected_clv_percent = None
    expected_clv_basis = None
    if best_odds is not None and market_fair_probability is not None and book_count >= 2:
        closing_probability = market_fair_probability
        expected_clv_basis = "joint_model" if market == "joint" else "consensus_fair"
        steam_estimate = steam_closing_estimate(
            request,
            odds_market,
            selection,
            market_fair_probability,
            line_value,
            book_count,
        )
        if steam_estimate is not None:
            closing_probability = steam_estimate
            expected_clv_basis = "steam_model"
        expected_clv_percent = best_odds * closing_probability - 1
    gate_reasons = eligibility_failures(
        request,
        market,
        edge,
        expected_value,
        confidence,
        best_price_expected_value=best_price_expected_value,
        expected_clv_percent=expected_clv_percent,
        bettable_book_count=book_count,
    )

    return {
        "id": candidate_id,
        "market": market,
        "selection": selection,
        "label": label,
        "lineValue": round_or_none(line_value, 2),
        "averageOdds": round_or_none(average_odds, 4),
        "bestOdds": round_or_none(best_odds, 4),
        "bestOddsBookmaker": best_odds_bookmaker,
        "bestPriceExpectedValue": round_or_none(best_price_expected_value, 4),
        "expectedClvPercent": round_or_none(expected_clv_percent, 4),
        "expectedClvBasis": expected_clv_basis,
        "bettableBookCount": book_count,
        "modelProbability": round_or_none(model_probability, 4),
        "marketFairProbability": round_or_none(market_fair_probability, 4),
        "edge": round_or_none(edge, 4),
        "expectedValue": round_or_none(expected_value, 4),
        "confidence": round(confidence, 4),
        "eligible": len(gate_reasons) == 0,
        "gateReasons": gate_reasons,
    }


def steam_closing_estimate(
    request: InternalExplainRequest,
    odds_market: str,
    selection: str,
    market_fair_probability: float,
    line_value: float | None,
    book_count: int,
) -> float | None:
    """Predicted closing fair probability from the gated steam artifact.

    Only 1x2 and OU 2.5 have trained models; the under side is scored on the
    over axis and inverted. Returns None whenever no gate-passing model is
    published, which keeps the static consensus-fair basis.
    """

    if odds_market == "1x2" and selection in {"home", "draw", "away"}:
        steam_market, kind, pre_probability, invert = "winner", selection, market_fair_probability, False
    elif odds_market == "totals" and selection == "over":
        steam_market, kind, pre_probability, invert = "over25", "over", market_fair_probability, False
    elif odds_market == "totals" and selection == "under":
        steam_market, kind, pre_probability, invert = "over25", "over", 1 - market_fair_probability, True
    else:
        return None

    predicted = predict_closing_probability(
        steam_market,
        pre_probability=pre_probability,
        overround=market_mean_overround(request.odds.snapshots, odds_market, line_value),
        disagreement=selection_price_disagreement(request.odds.snapshots, odds_market, selection, line_value),
        book_count=float(book_count),
        league=request.match.league,
        selection_kind=kind,
    )
    if predicted is None:
        return None
    return 1 - predicted if invert else predicted


def eligibility_failures(
    request: InternalExplainRequest,
    market: str,
    edge: float | None,
    expected_value: float | None,
    confidence: float,
    *,
    best_price_expected_value: float | None = None,
    expected_clv_percent: float | None = None,
    bettable_book_count: int = 0,
) -> list[str]:
    failures: list[str] = []
    policy = BET_MARKET_POLICY.get(
        market,
        {
            "edge": MIN_BET_EDGE,
            "expected_value": MIN_BET_EXPECTED_VALUE,
            "market_confidence": 1.0,
        },
    )
    if edge is None or edge < policy["edge"]:
        failures.append("edge_below_threshold")
    if expected_value is None or expected_value < policy["expected_value"]:
        failures.append("expected_value_below_threshold")
    if bettable_book_count >= 2:
        best_price_threshold = BEST_PRICE_POLICY.get(market, MIN_BET_BEST_PRICE_EV)
        if best_price_expected_value is None or best_price_expected_value < best_price_threshold:
            failures.append("best_price_value_below_threshold")
        if expected_clv_percent is None or expected_clv_percent <= 0:
            failures.append("expected_clv_not_positive")
    if confidence < policy["market_confidence"]:
        failures.append("market_confidence_below_threshold")
    if market == "asian_handicap" and not HANDICAP_VALUE_OUTPUTS_ENABLED:
        failures.append("probability_base_not_ready_for_handicap")
    if request.prediction.dataQualityScore < MIN_BET_DATA_QUALITY:
        failures.append("data_quality_below_threshold")
    if request.odds.dataState != "fresh":
        failures.append("odds_not_fresh")
    if has_severe_odds_warning(request.odds.warnings):
        failures.append("severe_odds_warning")
    disagreement = max(
        request.prediction.featureSummary.bookmakerDisagreement or 0.0,
        request.prediction.featureSummary.sharpRetailDisagreement or 0.0,
    )
    if disagreement > 0.08:
        failures.append("market_disagreement_high")
    clv_sample_failure = clv_sample_size_failure(request, market)
    if clv_sample_failure:
        failures.append(clv_sample_failure)
    return failures


def has_severe_odds_warning(warnings: list[str]) -> bool:
    return any(warning != MANUAL_MARKET_ODDS_WARNING for warning in warnings)


def clv_sample_size_failure(request: InternalExplainRequest, market: str) -> str | None:
    sample_sizes: list[float] = []
    global_sizes: list[float] = []
    for snapshot in request.odds.snapshots:
        if clv_market_for_snapshot(snapshot.market) != market:
            continue
        metadata = snapshot.metadata or {}
        market_sample = metadata.get("clvSampleSize")
        global_sample = metadata.get("globalClvSampleSize")
        if isinstance(market_sample, (int, float)):
            sample_sizes.append(float(market_sample))
        if isinstance(global_sample, (int, float)):
            global_sizes.append(float(global_sample))
    if not sample_sizes and not global_sizes:
        return None
    if sample_sizes and max(sample_sizes) >= 30:
        return None
    if global_sizes and max(global_sizes) >= 100:
        return None
    return f"clv_sample_too_small_{market}"


def clv_market_for_snapshot(market: str) -> str | None:
    if market in {"1x2", "btts", "asian_handicap", "spreads"}:
        if market == "spreads":
            return "asian_handicap"
        return market
    if market in {"totals", "ou_2_5", "goals_total", "totals_2_5"}:
        return "goals_total"
    return None


def latest_bettable_snapshots(
    snapshots: list[Any],
    market: str,
    selection: str,
    line_value: float | None = None,
) -> list[Any]:
    """Freshest bettable snapshot per (source, bookmaker, line) so a stale
    early capture cannot masquerade as an available price."""

    latest: dict[tuple[str, str | None, float | None], Any] = {}
    for snapshot in snapshots:
        if snapshot.market not in market_aliases(market):
            continue
        if snapshot.selection not in {selection, f"{selection}_2_5"}:
            continue
        if not line_matches(snapshot.market, snapshot.selection, snapshot.lineValue, line_value):
            continue
        if not is_bettable_odds_source(snapshot.source):
            continue
        if not is_valid_decimal_odds(snapshot.oddsValue):
            continue
        metadata = getattr(snapshot, "metadata", None) or {}
        if metadata.get("executionEligible") is False:
            continue
        venue = metadata.get("executionVenue") or snapshot.bookmaker or snapshot.source
        key = (str(venue).lower(), None, snapshot.lineValue)
        current = latest.get(key)
        if current is None or (snapshot.capturedAt or "") >= (current.capturedAt or ""):
            latest[key] = snapshot
    result = []
    for snapshot in latest.values():
        metadata = getattr(snapshot, "metadata", None) or {}
        rate = metadata.get("exchangeCommission")
        if metadata.get("isExchange"):
            if not isinstance(rate, (int, float)) or not isfinite(rate) or not 0 <= rate < 1:
                continue
            snapshot = copy(snapshot)
            snapshot.oddsValue = 1 + (snapshot.oddsValue - 1) * (1 - rate)
        result.append(snapshot)
    return result


def best_market_selection(
    snapshots: list[Any],
    market: str,
    selection: str,
    line_value: float | None = None,
) -> tuple[float | None, str | None, int]:
    """Best bettable price for a selection plus how many distinct books quote it."""

    latest = latest_bettable_snapshots(snapshots, market, selection, line_value)
    if not latest:
        return None, None, 0
    best = max(latest, key=lambda snapshot: snapshot.oddsValue)
    book_count = len(latest)
    label = best.bookmaker or best.source
    return float(best.oddsValue), str(label), book_count


def selection_price_disagreement(
    snapshots: list[Any],
    market: str,
    selection: str,
    line_value: float | None = None,
) -> float | None:
    """Population stdev of implied probability across freshest book quotes."""

    latest = latest_bettable_snapshots(snapshots, market, selection, line_value)
    implied = [1.0 / snapshot.oddsValue for snapshot in latest]
    if len(implied) < 2:
        return None
    mean = sum(implied) / len(implied)
    return (sum((value - mean) ** 2 for value in implied) / len(implied)) ** 0.5


def market_mean_overround(
    snapshots: list[Any],
    market: str,
    line_value: float | None = None,
) -> float | None:
    """Mean overround across bettable books quoting the complete market."""

    required = (
        ["home", "draw", "away"]
        if market == "1x2"
        else ["over", "under"]
        if market == "totals"
        else ["home", "away"]
        if market == "asian_handicap"
        else ["yes", "no"]
    )
    groups: dict[tuple[str, str | None, str | None, float | None], dict[str, Any]] = {}
    for snapshot in snapshots:
        if snapshot.market not in market_aliases(market):
            continue
        if not is_bettable_odds_source(snapshot.source):
            continue
        if not is_valid_decimal_odds(snapshot.oddsValue):
            continue
        if not line_matches(snapshot.market, snapshot.selection, snapshot.lineValue, line_value):
            continue
        key = (snapshot.source, snapshot.bookmaker, snapshot.phase, snapshot.lineValue)
        groups.setdefault(key, {})[snapshot.selection.replace("_2_5", "")] = snapshot

    overrounds = []
    for values in groups.values():
        if not all(item in values for item in required):
            continue
        overrounds.append(sum(1.0 / values[item].oddsValue for item in required))
    if not overrounds:
        return None
    return sum(overrounds) / len(overrounds)


def average_market_selection(
    snapshots: list[Any],
    market: str,
    selection: str,
    line_value: float | None = None,
) -> tuple[float | None, float | None]:
    matching = latest_bettable_snapshots(snapshots, market, selection, line_value)
    if not matching:
        return None, None

    average_odds = sum(snapshot.oddsValue for snapshot in matching) / len(matching)
    fair_values: list[float] = []
    for snapshot in matching:
        if snapshot.fairProbability is not None:
            fair_values.append(snapshot.fairProbability)

    if not fair_values:
        fair_values = infer_fair_probabilities(snapshots, market, selection, line_value)

    average_fair = sum(fair_values) / len(fair_values) if fair_values else None
    return average_odds, average_fair


def infer_fair_probabilities(
    snapshots: list[Any],
    market: str,
    selection: str,
    line_value: float | None,
) -> list[float]:
    required = (
        ["home", "draw", "away"]
        if market == "1x2"
        else ["over", "under"]
        if market == "totals"
        else ["home", "away"]
        if market == "asian_handicap"
        else ["yes", "no"]
    )
    groups: dict[tuple[str, str | None, float | None], dict[str, Any]] = {}
    for snapshot in snapshots:
        if snapshot.market not in market_aliases(market):
            continue
        if not is_bettable_odds_source(snapshot.source):
            continue
        if not is_valid_decimal_odds(snapshot.oddsValue):
            continue
        if not line_matches(snapshot.market, snapshot.selection, snapshot.lineValue, line_value):
            continue
        key = (snapshot.source, snapshot.phase, snapshot.lineValue)
        groups.setdefault(key, {})[snapshot.selection.replace("_2_5", "")] = snapshot

    fair_values: list[float] = []
    for values in groups.values():
        if not all(item in values for item in required):
            continue
        inverse = [1 / values[item].oddsValue for item in required]
        if sum(inverse) <= 0:
            continue
        devigged = consensus_devig_from_implied(inverse)
        fair_by_selection = dict(zip(required, devigged))
        if selection in fair_by_selection:
            fair_values.append(fair_by_selection[selection])
    return fair_values


def market_aliases(market: str) -> set[str]:
    if market == "totals":
        return {"totals", "ou_2_5"}
    if market == "asian_handicap":
        return {"asian_handicap", "spreads"}
    return {market}


def line_matches(market: str, selection: str, snapshot_line: float | None, requested_line: float | None) -> bool:
    if requested_line is None:
        return True
    if snapshot_line is None:
        return True
    if abs(snapshot_line - requested_line) < 0.001:
        return True
    if market == "asian_handicap" and selection == "away" and abs(snapshot_line + requested_line) < 0.001:
        return True
    return False


def is_bettable_odds_source(source: str) -> bool:
    return (
        source == "manual-user"
        or source.startswith("the-odds-api:")
        or source.startswith("api-football-odds:")
        or source.startswith("opticodds-sgp:")
    )


def is_valid_decimal_odds(value: float) -> bool:
    return isfinite(value) and value > 1


def build_deterministic_bet_recommendation(candidates: list[dict[str, Any]]) -> BetRecommendation:
    recommendations = build_deterministic_bet_recommendations(candidates)
    if recommendations:
        return recommendations[0]

    return empty_no_play_recommendation()


def build_deterministic_bet_recommendations(candidates: list[dict[str, Any]]) -> list[BetRecommendation]:
    eligible = [candidate for candidate in candidates if candidate["eligible"]]
    if eligible:
        selected_candidates = sorted(
            eligible,
            key=lambda candidate: (
                candidate.get("bestPriceExpectedValue") or candidate["expectedValue"] or 0,
                candidate["edge"] or 0,
            ),
            reverse=True,
        )[:3]
        return [
            recommendation_from_candidate(
                selected,
                "play",
                build_play_rationale(selected),
                ["Demo betting records the stored price from this analysis; recheck real books separately."],
            )
            for selected in selected_candidates
        ]

    strongest = sorted(
        candidates,
        key=lambda candidate: (candidate["edge"] or -1, candidate["expectedValue"] or -1),
        reverse=True,
    )[0] if candidates else None
    if strongest is None:
        return [empty_no_play_recommendation()]
    return [
        recommendation_from_candidate(
            strongest,
            "no_play",
            [f"Closest lean is {strongest['label']}, but it failed the conservative value gates."],
            strongest["gateReasons"] or ["No candidate cleared the value threshold."],
        )
    ]


def empty_no_play_recommendation() -> BetRecommendation:
    return BetRecommendation(
        id=None,
        status="no_play",
        market=None,
        selection=None,
        label="No bet",
        lineValue=None,
        averageOdds=None,
        modelProbability=None,
        marketFairProbability=None,
        edge=None,
        expectedValue=None,
        confidence=0,
        rationale=["No complete real 1X2, goals total, or BTTS market was available for a value check."],
        riskNotes=["Wait for usable The Odds API, API-Football, or manual odds before treating the analysis as a betting read."],
    )


def build_play_rationale(candidate: dict[str, Any]) -> list[str]:
    rationale = [
        f"Model edge is {candidate['edge']:.1%} against the analyzed fair market.",
        f"Expected value is {candidate['expectedValue']:.1%} at average odds {candidate['averageOdds']:.2f}.",
    ]
    best_odds = candidate.get("bestOdds")
    expected_clv = candidate.get("expectedClvPercent")
    if best_odds is not None and expected_clv is not None:
        bookmaker = candidate.get("bestOddsBookmaker") or "best book"
        if candidate.get("expectedClvBasis") == "joint_model":
            rationale.append(f"Bookmaker combination price {best_odds:.2f} ({bookmaker}) has {expected_clv:+.1%} value against the joint model; closing value is unobserved.")
        else:
            rationale.append(
                f"Best price {best_odds:.2f} ({bookmaker}) sits {expected_clv:+.1%} above consensus fair — expected positive closing-line value."
            )
    return rationale


def recommendation_from_candidate(
    candidate: dict[str, Any],
    status: str,
    rationale: list[str],
    risk_notes: list[str],
) -> BetRecommendation:
    return BetRecommendation(
        id=candidate["id"],
        status=status,
        market=candidate["market"],
        selection=candidate["selection"],
        label=candidate["label"] if status == "play" else "No bet",
        lineValue=candidate["lineValue"],
        averageOdds=candidate["averageOdds"],
        bestOdds=candidate.get("bestOdds"),
        bestOddsBookmaker=candidate.get("bestOddsBookmaker"),
        bestPriceExpectedValue=candidate.get("bestPriceExpectedValue"),
        expectedClvPercent=candidate.get("expectedClvPercent"),
        modelProbability=candidate["modelProbability"],
        marketFairProbability=candidate["marketFairProbability"],
        edge=candidate["edge"],
        expectedValue=candidate["expectedValue"],
        confidence=candidate["confidence"],
        rationale=rationale,
        riskNotes=risk_notes,
    )


def enforce_bet_policy(
    response: InternalExplainResponse,
    candidates: list[dict[str, Any]],
) -> InternalExplainResponse:
    deterministic_recommendations = build_deterministic_bet_recommendations(candidates)
    eligible_by_key = {
        (candidate["market"], candidate["selection"]): candidate
        for candidate in candidates
        if candidate["eligible"]
    }
    recommendation = response.betRecommendation
    if recommendation is None:
        response.betRecommendations = deterministic_recommendations
        response.betRecommendation = deterministic_recommendations[0] if deterministic_recommendations else empty_no_play_recommendation()
        return response
    if recommendation.status != "play":
        response.betRecommendations = deterministic_recommendations
        response.betRecommendation = (
            deterministic_recommendations[0]
            if deterministic_recommendations
            else normalize_no_play_recommendation(recommendation)
        )
        return response

    candidate = eligible_by_key.get((recommendation.market, recommendation.selection))
    if candidate is None:
        response.betRecommendations = deterministic_recommendations
        response.betRecommendation = deterministic_recommendations[0] if deterministic_recommendations else build_deterministic_bet_recommendation(candidates)
        if response.betRecommendation.status == "play":
            return response
        response.betRecommendation.rationale.insert(
            0,
            "The generated betting recommendation was outside the eligible value list, so the conservative gate forced no-play.",
        )
        return response

    response.betRecommendation = recommendation_from_candidate(
        candidate,
        "play",
        response.betRecommendation.rationale[:5]
        or [f"{candidate['label']} cleared the precomputed value gates."],
        response.betRecommendation.riskNotes[:5]
        or ["Betting markets can move; recheck odds before acting."],
    )
    response.betRecommendations = deterministic_recommendations
    response.betRecommendation = deterministic_recommendations[0] if deterministic_recommendations else response.betRecommendation
    return response


def normalize_no_play_recommendation(recommendation: BetRecommendation) -> BetRecommendation:
    return BetRecommendation(
        id=None,
        status="no_play",
        market=None,
        selection=None,
        label="No bet",
        lineValue=None,
        averageOdds=None,
        modelProbability=None,
        marketFairProbability=None,
        edge=None,
        expectedValue=None,
        confidence=clamp(float(recommendation.confidence), 0, 1),
        rationale=recommendation.rationale[:5]
        or ["No candidate cleared the conservative value gates."],
        riskNotes=recommendation.riskNotes[:5]
        or ["Wait for usable positive market odds before treating this as a betting read."],
    )


def build_market_read(request: InternalExplainRequest, bet: BetRecommendation) -> list[str]:
    items = [
        f"1X2 split: home {request.prediction.winnerPrediction.get('home', 0):.0%}, draw {request.prediction.winnerPrediction.get('draw', 0):.0%}, away {request.prediction.winnerPrediction.get('away', 0):.0%}.",
        f"Goals read: {request.prediction.expectedGoals.total:.2f} expected total goals with Over 2.5 at {request.prediction.marketReport.over25:.0%}.",
        f"BTTS sits at {request.prediction.marketReport.btts:.0%}, with market confidence {request.prediction.marketConfidence.btts:.0%}.",
    ]
    if bet.status == "play":
        items.append(f"Conservative value gate points to {bet.label}.")
    else:
        items.append("No betting candidate cleared the conservative value gate.")
    return items


def build_uncertainty_notes(request: InternalExplainRequest) -> list[str]:
    notes = [
        f"Overall model confidence is {request.prediction.confidenceScore:.0%}; this is not a promised hit rate.",
        f"Data quality is {request.prediction.dataQualityScore:.0%}.",
    ]
    if request.prediction.featureSummary.missingBlocks:
        notes.append("Missing blocks: " + ", ".join(request.prediction.featureSummary.missingBlocks) + ".")
    if request.intelligence.warnings or request.odds.warnings:
        notes.append("Warnings were present in the intelligence or odds inputs.")
    return notes[:5]


def render_contribution_reason(contribution: Any) -> str:
    if contribution.side == "home":
        direction = "favored the home attack rate"
    elif contribution.side == "away":
        direction = "favored the away attack rate"
    elif contribution.side == "draw":
        direction = "supported draw stability"
    else:
        direction = "affected both teams"

    note = f" {contribution.note}" if contribution.note else ""
    return (
        f"{contribution.label} {direction} with effect {contribution.effect:.2f}."
        f"{note}"
    )


def read_reasoning_effort() -> str:
    value = os.getenv(
        "DEEPSEEK_ANALYSIS_REASONING_EFFORT",
        DEFAULT_DEEPSEEK_ANALYSIS_REASONING_EFFORT,
    ).strip()
    return (
        value
        if value in {"none", "minimal", "low", "medium", "high", "xhigh", "max"}
        else DEFAULT_DEEPSEEK_ANALYSIS_REASONING_EFFORT
    )


def read_max_output_tokens() -> int:
    try:
        value = int(
            os.getenv(
                "DEEPSEEK_ANALYSIS_MAX_OUTPUT_TOKENS",
                str(DEFAULT_DEEPSEEK_ANALYSIS_MAX_OUTPUT_TOKENS),
            )
        )
    except ValueError:
        return DEFAULT_DEEPSEEK_ANALYSIS_MAX_OUTPUT_TOKENS
    return max(1000, min(value, 50000))


def round_or_none(value: float | None, digits: int) -> float | None:
    if value is None:
        return None
    return round(value, digits)


def clamp(value: float, minimum: float, maximum: float) -> float:
    return max(minimum, min(maximum, value))


def extract_json_object(text: str) -> Any:
    stripped = text.strip()
    if not stripped:
        raise ValueError("Model output was empty.")

    if stripped.startswith("```"):
        lines = stripped.splitlines()
        if len(lines) >= 3:
            stripped = "\n".join(lines[1:-1]).strip()

    start = stripped.find("{")
    end = stripped.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("No JSON object found in model output.")

    return json.loads(stripped[start : end + 1])

import json
from math import exp, isfinite, log
from pathlib import Path
from typing import Any


DEFAULT_CALIBRATION = {
    "version": "default-v2",
    "winnerTemperature": 0.94,
    "winnerExpectedCalibrationError": 0.065,
    "winnerReliabilityMix": 0.18,
    "over25Temperature": 0.96,
    "over25ExpectedCalibrationError": 0.07,
    "over25ReliabilityMix": 0.0,
    "bttsTemperature": 0.98,
    "bttsExpectedCalibrationError": 0.075,
    "bttsReliabilityMix": 0.0,
    "bttsFallbackDistillation": {
        "status": "failed",
        "passed": False,
        "reason": "No chronological BTTS fallback distillation gate has been written.",
    },
    "reliabilityCurveMetadata": {
        "schemaVersion": 1,
        "winner": {"basis": "top_class_confidence", "bins": "confidence_correctness"},
        "over25": {"basis": "top_class_confidence", "bins": "confidence_correctness"},
        "btts": {"basis": "top_class_confidence", "bins": "confidence_correctness"},
    },
    "marketSkill": {
        "winner": {
            "priorEffectiveSampleSize": 24,
            "global": {
                "forecastBrierSkill": 0.34,
                "marketEdgeSkill": 0.07,
                "sampleSize": 160,
                "effectiveSampleSize": 72,
            },
            "bands": [
                {"lower": 0.0, "upper": 0.44, "forecastBrierSkill": 0.22, "marketEdgeSkill": 0.025, "sampleSize": 44, "effectiveSampleSize": 18},
                {"lower": 0.44, "upper": 0.58, "forecastBrierSkill": 0.34, "marketEdgeSkill": 0.07, "sampleSize": 68, "effectiveSampleSize": 31},
                {"lower": 0.58, "upper": 1.0, "forecastBrierSkill": 0.43, "marketEdgeSkill": 0.11, "sampleSize": 48, "effectiveSampleSize": 23},
            ],
        },
        "over25": {
            "priorEffectiveSampleSize": 20,
            "global": {
                "forecastBrierSkill": 0.32,
                "marketEdgeSkill": 0.055,
                "sampleSize": 150,
                "effectiveSampleSize": 64,
            },
            "bands": [
                {"lower": 0.0, "upper": 0.45, "forecastBrierSkill": 0.24, "marketEdgeSkill": 0.025, "sampleSize": 46, "effectiveSampleSize": 18},
                {"lower": 0.45, "upper": 0.58, "forecastBrierSkill": 0.31, "marketEdgeSkill": 0.05, "sampleSize": 58, "effectiveSampleSize": 26},
                {"lower": 0.58, "upper": 1.0, "forecastBrierSkill": 0.39, "marketEdgeSkill": 0.085, "sampleSize": 46, "effectiveSampleSize": 20},
            ],
        },
        "btts": {
            "priorEffectiveSampleSize": 20,
            "global": {
                "forecastBrierSkill": 0.28,
                "marketEdgeSkill": 0.045,
                "sampleSize": 150,
                "effectiveSampleSize": 60,
            },
            "bands": [
                {"lower": 0.0, "upper": 0.45, "forecastBrierSkill": 0.23, "marketEdgeSkill": 0.025, "sampleSize": 44, "effectiveSampleSize": 17},
                {"lower": 0.45, "upper": 0.58, "forecastBrierSkill": 0.27, "marketEdgeSkill": 0.04, "sampleSize": 62, "effectiveSampleSize": 26},
                {"lower": 0.58, "upper": 1.0, "forecastBrierSkill": 0.34, "marketEdgeSkill": 0.07, "sampleSize": 44, "effectiveSampleSize": 17},
            ],
        },
    },
    "marketGates": {
        "winner": {
            "status": "failed",
            "passed": False,
            "copyMarketWhenFailed": True,
            "reason": "No chronological non-regression gate has been written.",
        },
        "over25": {
            "status": "failed",
            "passed": False,
            "copyMarketWhenFailed": True,
            "reason": "No chronological non-regression gate has been written.",
        },
        "btts": {
            "status": "failed",
            "passed": False,
            "copyMarketWhenFailed": False,
            "reason": "No chronological BTTS market-skill gate has been written.",
        },
    },
    "historicalSimilarityV1": {
        "winner": {
            "status": "failed",
            "passed": False,
            "model": "hybrid_similarity_v1",
            "sampleSize": 0,
            "reason": "No chronological historicalSimilarityV1 gate has been written.",
        },
        "over25": {
            "status": "failed",
            "passed": False,
            "model": "hybrid_similarity_v1",
            "sampleSize": 0,
            "reason": "No chronological historicalSimilarityV1 gate has been written.",
        },
        "btts": {
            "status": "failed",
            "passed": False,
            "model": "hybrid_similarity_v1",
            "sampleSize": 0,
            "reason": "No chronological historicalSimilarityV1 gate has been written.",
        },
    },
    "residualGates": {},
    "residualModels": {},
    "winnerReliability": [
        [0.0, 0.08],
        [0.2, 0.24],
        [0.4, 0.43],
        [0.6, 0.63],
        [0.8, 0.8],
        [1.0, 0.96],
    ],
    "bttsReliability": [
        [0.0, 0.07],
        [0.2, 0.22],
        [0.4, 0.41],
        [0.6, 0.6],
        [0.8, 0.79],
        [1.0, 0.95],
    ],
    "over25Reliability": [
        [0.0, 0.07],
        [0.2, 0.23],
        [0.4, 0.42],
        [0.6, 0.61],
        [0.8, 0.8],
        [1.0, 0.95],
    ],
}

DEFAULT_BASELINES = {
    "version": "default-v1",
    "leagues": {
        "__global__": {
            "rho": -0.06,
            "cornersMean": 9.2,
            "cornersDispersion": 11.8,
            "cardsMean": 4.4,
            "cardsDispersion": 6.0,
            "cardsStd": 1.4,
            "refereeCardBoost": {},
        },
        "Premier League": {
            "rho": -0.055,
            "cornersMean": 9.45,
            "cornersDispersion": 11.5,
            "cardsMean": 4.15,
            "cardsDispersion": 5.8,
            "cardsStd": 1.32,
            "refereeCardBoost": {},
        },
    },
}


def artifact_root() -> Path:
    return Path(__file__).resolve().parents[1] / "artifacts"


# Keyed by path, invalidated by file mtime so promoted artifacts take effect
# without a service restart (an lru_cache here served stale artifacts forever).
_ARTIFACT_CACHE: dict[str, tuple[float | None, dict[str, Any]]] = {}


def load_cached_json(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    try:
        mtime: float | None = path.stat().st_mtime
    except OSError:
        mtime = None
    key = str(path)
    cached = _ARTIFACT_CACHE.get(key)
    if cached is not None and cached[0] == mtime:
        return cached[1]
    data = load_json(path, default)
    _ARTIFACT_CACHE[key] = (mtime, data)
    return data


def load_calibration_artifact() -> dict[str, Any]:
    return load_cached_json(artifact_root() / "calibration" / "default.json", DEFAULT_CALIBRATION)


def load_secondary_baselines() -> dict[str, Any]:
    return load_cached_json(artifact_root() / "secondary-baselines" / "default.json", DEFAULT_BASELINES)


# Absent-artifact fallback keeps the joint-market report disabled: the runtime
# prices conjunctions only when the offline joint_cli gate passed and published.
DEFAULT_JOINT_MARKET = {"gate": {"status": "absent"}}


def load_joint_market_artifact() -> dict[str, Any]:
    return load_cached_json(artifact_root() / "joint" / "default.json", DEFAULT_JOINT_MARKET)


def load_json(path: Path, default: dict[str, Any]) -> dict[str, Any]:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def artifact_version() -> str:
    return str(load_calibration_artifact().get("version", "default-v1"))


def interpolate_curve(probability: float, points: list[list[float]] | list[tuple[float, float]]) -> float:
    if not points:
        return probability

    bounded = max(0.0, min(1.0, probability))
    ordered = sorted((float(x), float(y)) for x, y in points)
    if bounded <= ordered[0][0]:
        return ordered[0][1]
    if bounded >= ordered[-1][0]:
        return ordered[-1][1]

    for left, right in zip(ordered, ordered[1:]):
        if left[0] <= bounded <= right[0]:
            span = right[0] - left[0]
            if span <= 0:
                return right[1]
            mix = (bounded - left[0]) / span
            return left[1] + mix * (right[1] - left[1])
    return bounded


def reliability_from_probability(probability: float, market: str = "winner") -> float:
    artifact = load_calibration_artifact()
    if market in ("over25", "btts") and not _binary_reliability_curve_is_compatible(artifact, market):
        return round(_clamp(probability, 0.0, 1.0), 4)
    key = {
        "winner": "winnerReliability",
        "btts": "bttsReliability",
        "over25": "over25Reliability",
    }.get(market, "winnerReliability")
    curve = artifact.get(key, DEFAULT_CALIBRATION["winnerReliability"])
    return round(max(0.0, min(1.0, interpolate_curve(probability, curve))), 4)


def expected_calibration_error(market: str = "winner") -> float:
    key = {
        "winner": "winnerExpectedCalibrationError",
        "over25": "over25ExpectedCalibrationError",
        "btts": "bttsExpectedCalibrationError",
    }.get(market, "winnerExpectedCalibrationError")
    return max(0.0, min(0.45, calibration_scalar(key, DEFAULT_CALIBRATION.get(key, 0.08))))


def reliability_confidence(market: str = "winner") -> float:
    return round(max(0.0, min(1.0, 1.0 - expected_calibration_error(market))), 4)


def market_temperature(market: str = "winner") -> float:
    if not market_gate_passed(market):
        return 1.0
    key = {
        "winner": "winnerTemperature",
        "over25": "over25Temperature",
        "btts": "bttsTemperature",
    }.get(market, "winnerTemperature")
    return max(0.25, calibration_scalar(key, DEFAULT_CALIBRATION.get(key, 1.0)))


def reliability_mix(market: str = "winner") -> float:
    if not market_gate_passed(market):
        return 0.0
    key = {
        "winner": "winnerReliabilityMix",
        "over25": "over25ReliabilityMix",
        "btts": "bttsReliabilityMix",
    }.get(market, "winnerReliabilityMix")
    if market in ("over25", "btts"):
        artifact = load_calibration_artifact()
        if not _binary_reliability_curve_is_compatible(artifact, market):
            return 0.0
        return max(0.0, min(0.5, _safe_float(artifact.get(key), 0.0)))
    return max(0.0, min(0.5, calibration_scalar(key, DEFAULT_CALIBRATION.get(key, 0.0))))


def _binary_reliability_curve_is_compatible(artifact: dict[str, Any], market: str) -> bool:
    metadata = artifact.get("reliabilityCurveMetadata")
    if not isinstance(metadata, dict) or metadata.get("schemaVersion") != 2:
        return False
    market_metadata = metadata.get(market)
    return bool(
        isinstance(market_metadata, dict)
        and market_metadata.get("basis") == "event_probability"
        and market_metadata.get("bins") == "event_probability_outcome"
    )


def calibrate_binary_probability(probability: float, market: str) -> float:
    bounded = _clamp(probability, 0.001, 0.999)
    params = _market_config(market).get("betaCalibration")
    if isinstance(params, dict) and market_gate_passed(market):
        alpha = _safe_float(params.get("alpha"), 1.0)
        beta = _safe_float(params.get("beta"), -1.0)
        intercept = _safe_float(params.get("intercept"), 0.0)
        logit = alpha * log(bounded) + beta * log(1 - bounded) + intercept
        calibrated = 1 / (1 + exp(-logit))
    elif market_gate_passed(market):
        temperature = market_temperature(market)
        centered_logit = log(bounded / (1 - bounded)) / temperature
        calibrated = 1 / (1 + exp(-centered_logit))
    else:
        calibrated = bounded

    mix = reliability_mix(market)
    if mix > 0:
        reliability = reliability_from_probability(calibrated, market)
        calibrated = (1 - mix) * calibrated + mix * reliability
    return round(_clamp(calibrated, 0.001, 0.999), 4)


def distill_btts_fallback_probability(
    probability: float,
    *,
    total_lambda: float,
    home_lambda: float,
    away_lambda: float,
    draw_probability: float,
) -> float:
    """Move a no-market BTTS estimate toward the learned BTTS market surface.

    The artifact is deliberately ignored unless its chronological gate passed.
    Direct BTTS quotes bypass this function in the prediction service.
    """

    bounded = _clamp(probability, 0.001, 0.999)
    config = calibration_parameters("bttsFallbackDistillation")
    if config.get("passed") is not True:
        return round(bounded, 4)

    means = config.get("means")
    scales = config.get("scales")
    coefficients = config.get("coefficients")
    if not (
        isinstance(means, list)
        and isinstance(scales, list)
        and isinstance(coefficients, list)
        and len(means) == 4
        and len(scales) == 4
        and len(coefficients) == 5
        and home_lambda > 0
        and away_lambda > 0
    ):
        return round(bounded, 4)

    features = [
        log(bounded / (1 - bounded)),
        total_lambda,
        abs(log(home_lambda / away_lambda)),
        draw_probability,
    ]
    standardized = [
        (value - _safe_float(means[index], 0.0))
        / max(abs(_safe_float(scales[index], 1.0)), 1e-8)
        for index, value in enumerate(features)
    ]
    teacher_logit = _safe_float(coefficients[0], 0.0) + sum(
        _safe_float(coefficients[index + 1], 0.0) * value
        for index, value in enumerate(standardized)
    )
    teacher_probability = 1 / (1 + exp(-_clamp(teacher_logit, -20.0, 20.0)))
    blend_weight = _clamp(_safe_float(config.get("blendWeight"), 0.0), 0.0, 1.0)
    blended_logit = (
        (1 - blend_weight) * log(bounded / (1 - bounded))
        + blend_weight * log(
            _clamp(teacher_probability, 0.001, 0.999)
            / (1 - _clamp(teacher_probability, 0.001, 0.999))
        )
    )
    return round(_clamp(1 / (1 + exp(-blended_logit)), 0.001, 0.999), 4)


def market_skill_signal(market: str, probability: float, support_ess: float = 0.0) -> dict[str, float | int | str]:
    config = _market_config(market)
    default_config = DEFAULT_CALIBRATION["marketSkill"].get(market, DEFAULT_CALIBRATION["marketSkill"]["winner"])
    gate = market_gate_config(market)
    gate_passed = bool(gate.get("passed") is True)
    global_skill = _skill_values(config.get("global"), default_config["global"])
    band_skill = _select_skill_band(config, probability) or global_skill
    prior_ess = max(_safe_float(config.get("priorEffectiveSampleSize"), _safe_float(default_config.get("priorEffectiveSampleSize"), 20.0)), 1.0)
    artifact_ess = max(_safe_float(band_skill.get("effectiveSampleSize"), 0.0), 0.0)
    support_weight = _clamp((artifact_ess + max(support_ess, 0.0)) / (artifact_ess + max(support_ess, 0.0) + prior_ess), 0.0, 1.0)
    sample_size = _safe_float(band_skill.get("sampleSize"), _safe_float(global_skill.get("sampleSize"), 0.0))
    evidence_scale = _clamp((sample_size + max(support_ess, 0.0)) / (500.0 + prior_ess), 0.0, 1.0)

    raw_forecast_skill = _clamp(
        (1 - support_weight) * _safe_float(global_skill.get("forecastBrierSkill"), 0.25)
        + support_weight * _safe_float(band_skill.get("forecastBrierSkill"), _safe_float(global_skill.get("forecastBrierSkill"), 0.25)),
        0.0,
        0.72,
    )
    raw_market_edge_skill = _clamp(
        (1 - support_weight) * _safe_float(global_skill.get("marketEdgeSkill"), 0.03)
        + support_weight * _safe_float(band_skill.get("marketEdgeSkill"), _safe_float(global_skill.get("marketEdgeSkill"), 0.03)),
        0.0,
        0.45,
    )
    forecast_skill = raw_forecast_skill * evidence_scale
    market_edge_skill = raw_market_edge_skill * evidence_scale if gate_passed else 0.0
    return {
        "forecastBrierSkill": round(forecast_skill, 4),
        "marketEdgeSkill": round(market_edge_skill, 4),
        "sampleSize": int(sample_size),
        "effectiveSampleSize": round(artifact_ess, 4),
        "shrinkageWeight": round(support_weight, 4),
        "evidenceScale": round(evidence_scale, 4),
        "gatePassed": 1 if gate_passed else 0,
        "gateStatus": str(gate.get("status", "failed")),
    }


def market_gate_config(market: str) -> dict[str, Any]:
    artifact = load_calibration_artifact()
    gates = artifact.get("marketGates")
    if isinstance(gates, dict):
        value = gates.get(market)
        if isinstance(value, dict):
            return value
    default_gates = DEFAULT_CALIBRATION.get("marketGates", {})
    value = default_gates.get(market) if isinstance(default_gates, dict) else None
    return value if isinstance(value, dict) else {
        "status": "failed",
        "passed": False,
        "copyMarketWhenFailed": True,
        "reason": "Missing chronological gate metadata.",
    }


def market_gate_passed(market: str) -> bool:
    return market_gate_config(market).get("passed") is True


def historical_similarity_gate_config(market: str) -> dict[str, Any]:
    artifact = load_calibration_artifact()
    gates = artifact.get("historicalSimilarityV1")
    if isinstance(gates, dict):
        value = gates.get(market)
        if isinstance(value, dict):
            return value
    default_gates = DEFAULT_CALIBRATION.get("historicalSimilarityV1", {})
    value = default_gates.get(market) if isinstance(default_gates, dict) else None
    return value if isinstance(value, dict) else {
        "status": "failed",
        "passed": False,
        "model": "hybrid_similarity_v1",
        "sampleSize": 0,
        "reason": "Missing historicalSimilarityV1 gate metadata.",
    }


def historical_similarity_gate_passed(market: str) -> bool:
    return historical_similarity_gate_config(market).get("passed") is True


def market_evidence_weight(
    market: str,
    probability: float,
    support_ess: float = 0.0,
    *,
    wmax: float = 0.35,
) -> float:
    signal = market_skill_signal(market, probability, support_ess)
    if not signal.get("gatePassed"):
        return 0.0
    market_edge_skill = _safe_float(signal.get("marketEdgeSkill"), 0.0)
    if market_edge_skill <= 0:
        return 0.0
    sample_size = _safe_float(signal.get("sampleSize"), 0.0) + max(support_ess, 0.0)
    sample_support = 1 - exp(-sample_size / 500.0)
    calibration_support = _clamp(1 - expected_calibration_error(market) / 0.08, 0.0, 1.0)
    skill_support = _clamp(market_edge_skill / 0.08, 0.0, 1.0)
    return round(_clamp(wmax * sample_support * calibration_support * skill_support, 0.0, wmax), 4)


def residual_gate_config(market: str, group: str) -> dict[str, Any]:
    artifact = load_calibration_artifact()
    gates = artifact.get("residualGates")
    if isinstance(gates, dict):
        market_gates = gates.get(market)
        if isinstance(market_gates, dict):
            value = market_gates.get(group)
            if isinstance(value, dict):
                return value
    return {
        "status": "failed",
        "passed": False,
        "sampleSize": 0,
        "brierDelta": None,
        "logLossDelta": None,
        "eceDelta": None,
        "maxAllowedTilt": 0.0,
        "confidenceCap": 0.2 if market == "btts" else 0.35,
        "reason": "Missing residual gate metadata.",
    }


def enabled_residual_groups(market: str) -> list[str]:
    artifact = load_calibration_artifact()
    gates = artifact.get("residualGates")
    if not isinstance(gates, dict):
        return []
    models = artifact.get("residualModels")
    if not isinstance(models, dict):
        return []
    market_models = models.get(market)
    if not isinstance(market_models, dict):
        return []
    market_gates = gates.get(market)
    if not isinstance(market_gates, dict):
        return []
    return sorted(
        str(group)
        for group, config in market_gates.items()
        if (
            isinstance(config, dict)
            and config.get("passed") is True
            and isinstance(market_models.get(group), dict)
            and _residual_model_is_compatible(market_models[group])
        )
    )


def _residual_model_is_compatible(model: dict[str, Any]) -> bool:
    return model.get("status") == "passed" and model.get("schemaVersion") == 2


def residual_model_config(market: str, group: str) -> dict[str, Any] | None:
    artifact = load_calibration_artifact()
    models = artifact.get("residualModels")
    if not isinstance(models, dict):
        return None
    market_models = models.get(market)
    if not isinstance(market_models, dict):
        return None
    value = market_models.get(group)
    if not isinstance(value, dict) or not _residual_model_is_compatible(value):
        return None
    if residual_gate_config(market, group).get("passed") is not True:
        return None
    return value


def residual_gate_reasons(market: str, groups: list[str]) -> dict[str, str]:
    reasons: dict[str, str] = {}
    for group in groups:
        gate = residual_gate_config(market, group)
        model = residual_model_config(market, group)
        if gate.get("passed") is True and model is not None:
            continue
        reason = gate.get("reason")
        if not reason and model is None:
            reason = "Missing passed residual model coefficients."
        reasons[group] = str(reason or "Residual group disabled.")
    return reasons


def apply_winner_residual_models(
    market_probabilities: dict[str, float] | None,
    fallback_probabilities: dict[str, float],
    features: dict[str, float],
    groups: list[str],
) -> tuple[dict[str, float], dict[str, Any]]:
    if market_probabilities is None:
        return fallback_probabilities, residual_application_diagnostic("winner", groups, 0.0, {}, "missing_market_baseline")
    enabled = [
        group
        for group in enabled_groups_for_application("winner", groups)
        if _residual_runtime_requirements_met(
            residual_model_config("winner", group), features
        )
    ]
    if not enabled:
        return fallback_probabilities, residual_application_diagnostic(
            "winner",
            groups,
            0.0,
            {},
            "no_applicable_passed_residual_model",
            enabled_override=[],
        )
    scores = {outcome: log(max(float(market_probabilities.get(outcome, 0.0)), 0.001)) for outcome in ("home", "draw", "away")}
    group_tilts: dict[str, Any] = {}
    max_abs_tilt = 0.0
    for group in enabled:
        model = residual_model_config("winner", group)
        if model is None:
            continue
        tilt_by_outcome = {
            outcome: model_tilt(model, outcome, features)
            for outcome in ("home", "draw", "away")
        }
        center = sum(tilt_by_outcome.values()) / 3
        cap = max(0.0, min(_safe_float(model.get("maxAllowedTilt"), 0.0), _safe_float(residual_gate_config("winner", group).get("maxAllowedTilt"), 0.0)))
        centered = {
            outcome: _clamp(value - center, -cap, cap)
            for outcome, value in tilt_by_outcome.items()
        }
        for outcome, tilt in centered.items():
            scores[outcome] += tilt
            max_abs_tilt = max(max_abs_tilt, abs(tilt))
        group_tilts[group] = {outcome: round(value, 4) for outcome, value in centered.items()}
    candidate_probabilities = softmax(scores)
    blend_weight = min(
        _clamp(
            _safe_float(
                (residual_model_config("winner", group) or {}).get(
                    "probabilityBlendWeight"
                ),
                1.0,
            ),
            0.0,
            1.0,
        )
        for group in enabled
    )
    normalized_market = softmax(
        {outcome: log(max(float(market_probabilities.get(outcome, 0.0)), 0.001)) for outcome in ("home", "draw", "away")}
    )
    probabilities = {
        outcome: (1.0 - blend_weight) * normalized_market[outcome]
        + blend_weight * candidate_probabilities[outcome]
        for outcome in ("home", "draw", "away")
    }
    return (
        {outcome: round(_clamp(probabilities[outcome], 0.001, 0.999), 4) for outcome in ("home", "draw", "away")},
        residual_application_diagnostic(
            "winner",
            groups,
            max_abs_tilt,
            group_tilts,
            None,
            enabled_override=enabled,
        ),
    )


def _residual_runtime_requirements_met(
    model: dict[str, Any] | None, features: dict[str, float]
) -> bool:
    if model is None:
        return False
    required_features = model.get("requiredRuntimeFeatures")
    if isinstance(required_features, dict):
        for name, minimum_value in required_features.items():
            if not isinstance(name, str):
                return False
            minimum = _safe_float(minimum_value, 1.0)
            if _safe_float(features.get(name), 0.0) < minimum:
                return False
    required = model.get("requiredRuntimeFeature")
    if not isinstance(required, str) or not required:
        return True
    minimum = _safe_float(model.get("requiredRuntimeFeatureMinimum"), 1.0)
    return _safe_float(features.get(required), 0.0) >= minimum


def apply_binary_residual_models(
    market: str,
    market_probability: float | None,
    fallback_probability: float,
    features: dict[str, float],
    groups: list[str],
) -> tuple[float, dict[str, Any]]:
    if market_probability is None or market_probability <= 0:
        return fallback_probability, residual_application_diagnostic(market, groups, 0.0, {}, "missing_market_baseline")
    enabled = enabled_groups_for_application(market, groups)
    if not enabled:
        return fallback_probability, residual_application_diagnostic(market, groups, 0.0, {}, "no_passed_residual_model")
    total_tilt = 0.0
    group_tilts: dict[str, float] = {}
    for group in enabled:
        model = residual_model_config(market, group)
        if model is None:
            continue
        cap = max(0.0, min(_safe_float(model.get("maxAllowedTilt"), 0.0), _safe_float(residual_gate_config(market, group).get("maxAllowedTilt"), 0.0)))
        tilt = _clamp(model_tilt(model, "yes", features), -cap, cap)
        total_tilt += tilt
        group_tilts[group] = round(tilt, 4)
    return (
        round(_clamp(1 / (1 + exp(-(logit_value(market_probability) + total_tilt))), 0.001, 0.999), 4),
        residual_application_diagnostic(market, groups, abs(total_tilt), group_tilts, None),
    )


def enabled_groups_for_application(market: str, groups: list[str]) -> list[str]:
    enabled = [group for group in groups if residual_model_config(market, group) is not None]
    if "full_residual_blend" in enabled:
        return ["full_residual_blend"]
    return enabled


def residual_application_diagnostic(
    market: str,
    groups: list[str],
    residual_tilt: float,
    group_tilts: dict[str, Any],
    disabled_reason: str | None,
    enabled_override: list[str] | None = None,
) -> dict[str, Any]:
    enabled = (
        enabled_groups_for_application(market, groups)
        if enabled_override is None
        else enabled_override
    )
    return {
        "residualTilt": round(residual_tilt, 4),
        "enabledResidualGroups": enabled,
        "disabledResidualGroups": [group for group in groups if group not in enabled],
        "residualGateReasons": residual_gate_reasons(market, [group for group in groups if group not in enabled]),
        "residualGroupTilts": group_tilts,
        "disabledReason": disabled_reason,
    }


def model_tilt(model: dict[str, Any], outcome: str, features: dict[str, float]) -> float:
    coefficients = model.get("coefficients")
    normalization = model.get("normalization")
    if not isinstance(coefficients, dict) or not isinstance(normalization, dict):
        return 0.0
    outcome_coefficients = coefficients.get(outcome)
    if not isinstance(outcome_coefficients, dict):
        return 0.0
    total = _safe_float(outcome_coefficients.get("intercept"), 0.0)
    weights = outcome_coefficients.get("weights")
    if not isinstance(weights, dict):
        return total
    for feature, weight in weights.items():
        stats = normalization.get(feature)
        if not isinstance(stats, dict):
            continue
        mean = _safe_float(stats.get("mean"), 0.0)
        std = max(_safe_float(stats.get("std"), 1.0), 1e-6)
        missing = _safe_float(stats.get("missingValue"), mean)
        value = _safe_float(features.get(str(feature), missing), missing)
        normalized = (value - mean) / std
        contribution = _safe_float(weight, 0.0) * normalized
        if isfinite(contribution):
            total += contribution
    return total if isfinite(total) else 0.0


def softmax(scores: dict[str, float]) -> dict[str, float]:
    maximum = max(scores.values()) if scores else 0.0
    values = {key: exp(value - maximum) for key, value in scores.items()}
    total = sum(values.values()) or 1.0
    return {key: value / total for key, value in values.items()}


def logit_value(probability: float) -> float:
    bounded = _clamp(probability, 0.001, 0.999)
    return log(bounded / (1 - bounded))


def residual_evidence_weight(
    market: str,
    groups: list[str],
    probability: float,
    support_ess: float = 0.0,
    *,
    default_wmax: float = 0.35,
) -> float:
    passed_groups = [
        residual_gate_config(market, group)
        for group in groups
        if residual_gate_config(market, group).get("passed") is True and residual_model_config(market, group) is not None
    ]
    if not passed_groups:
        return 0.0
    max_tilt = max(_safe_float(group.get("maxAllowedTilt"), 0.0) for group in passed_groups)
    if max_tilt <= 0:
        return 0.0
    return market_evidence_weight(
        market,
        probability,
        support_ess,
        wmax=min(default_wmax, max_tilt),
    )


def residual_confidence_cap(market: str, groups: list[str], fallback: float) -> float:
    passed_caps = [
        _safe_float(residual_gate_config(market, group).get("confidenceCap"), fallback)
        for group in groups
        if residual_gate_config(market, group).get("passed") is True and residual_model_config(market, group) is not None
    ]
    if not passed_caps:
        return min(fallback, 0.2 if market == "btts" else 0.35)
    return max(passed_caps)


def market_confidence_cap(
    market: str,
    probability: float,
    *,
    market_available: bool,
    support_ess: float = 0.0,
    odds_quality: float = 1.0,
) -> float:
    signal = market_skill_signal(market, probability, support_ess)
    sample_size = _safe_float(signal.get("sampleSize"), 0.0) + max(support_ess, 0.0)
    market_edge_skill = _safe_float(signal.get("marketEdgeSkill"), 0.0)
    ece = expected_calibration_error(market)

    if not market_available or odds_quality < 0.15:
        return 0.20 if market == "btts" else 0.35
    if not signal.get("gatePassed") or sample_size < 500 or ece > 0.08 or market_edge_skill <= 0:
        return 0.20
    if sample_size < 2000:
        return 0.30
    if market_edge_skill < 0.05 or ece > 0.04:
        return 0.45
    return 0.60


def calibration_parameters(key: str) -> dict[str, Any]:
    artifact = load_calibration_artifact()
    value = artifact.get(key)
    return value if isinstance(value, dict) else {}


def calibration_scalar(key: str, default: float) -> float:
    artifact = load_calibration_artifact()
    value = artifact.get(key, default)
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(default)


def league_baseline(league: str) -> dict[str, Any]:
    baselines = load_secondary_baselines()
    leagues = baselines.get("leagues", {})
    return leagues.get(league) or leagues.get("__global__", DEFAULT_BASELINES["leagues"]["__global__"])


def _market_config(market: str) -> dict[str, Any]:
    artifact = load_calibration_artifact()
    artifact_skills = artifact.get("marketSkill")
    default_skills = DEFAULT_CALIBRATION.get("marketSkill", {})
    if isinstance(artifact_skills, dict) and isinstance(artifact_skills.get(market), dict):
        config = dict(default_skills.get(market, {}))
        config.update(artifact_skills[market])
        return config
    return dict(default_skills.get(market, default_skills.get("winner", {})))


def _select_skill_band(config: dict[str, Any], probability: float) -> dict[str, Any] | None:
    bands = config.get("bands")
    if not isinstance(bands, list):
        return None
    bounded = _clamp(probability, 0.0, 1.0)
    for band in bands:
        if not isinstance(band, dict):
            continue
        lower = _safe_float(band.get("lower"), 0.0)
        upper = _safe_float(band.get("upper"), 1.0)
        if lower <= bounded <= upper:
            return _skill_values(band, config.get("global") if isinstance(config.get("global"), dict) else {})
    return None


def _skill_values(values: Any, fallback: Any) -> dict[str, Any]:
    merged = dict(fallback) if isinstance(fallback, dict) else {}
    if isinstance(values, dict):
        merged.update(values)
    return merged


def _safe_float(value: Any, default: float) -> float:
    try:
        fallback = float(default)
    except (TypeError, ValueError, OverflowError):
        fallback = 0.0
    if not isfinite(fallback):
        fallback = 0.0
    try:
        parsed = float(value)
    except (TypeError, ValueError, OverflowError):
        return fallback
    return parsed if isfinite(parsed) else fallback


def _clamp(value: float, minimum: float, maximum: float) -> float:
    return min(max(value, minimum), maximum)

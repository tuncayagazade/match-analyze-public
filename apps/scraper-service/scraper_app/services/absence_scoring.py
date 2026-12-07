from scraper_app.models import PlayerAvailability


STATUS_IMPACT_MULTIPLIERS = {
    "out": 1.0,
    "suspended": 0.85,
    "doubtful": 0.5,
}

POSITION_BASE_SCORES = {
    "GK": 0.72,
    "CB": 0.70,
    "DM": 0.66,
    "ST": 0.65,
    "AM": 0.63,
    "FB": 0.62,
    "CM": 0.60,
    "Winger": 0.58,
}


def clamp(value: float, lower: float, upper: float) -> float:
    return max(lower, min(upper, value))


def canonical_position(position: str | None) -> str:
    value = (position or "").strip().lower()
    if not value:
        return "Unknown"
    if "goal" in value or value == "gk":
        return "GK"
    if value in {"cb", "centre-back", "center-back"} or (
        "back" in value and ("centre" in value or "center" in value)
    ):
        return "CB"
    if value in {"fb", "full-back", "wing-back", "right-back", "left-back"} or (
        "full-back" in value
        or "wing-back" in value
        or ("back" in value and "centre" not in value and "center" not in value)
    ):
        return "FB"
    if value in {"dm", "defensive midfielder", "defensive midfield"} or (
        "defensive" in value and "mid" in value
    ):
        return "DM"
    if value in {"cm", "central midfielder", "midfield", "midfielder"} or (
        "central" in value and "mid" in value
    ):
        return "CM"
    if value in {"am", "attacking midfielder", "attacking midfield"} or (
        "attacking" in value and "mid" in value
    ):
        return "AM"
    if value in {"st", "striker", "center-forward", "centre-forward", "forward"} or (
        "forward" in value or "striker" in value
    ):
        return "ST"
    if value in {"winger", "left winger", "right winger"} or "winger" in value or "wide" in value:
        return "Winger"
    if "defender" in value:
        return "CB"
    return position or "Unknown"


def market_value_score(market_value_eur: int | None) -> float:
    if market_value_eur is None:
        return 0.25
    if market_value_eur >= 60_000_000:
        return 1.0
    if market_value_eur >= 35_000_000:
        return 0.85
    if market_value_eur >= 20_000_000:
        return 0.70
    if market_value_eur >= 10_000_000:
        return 0.55
    if market_value_eur >= 5_000_000:
        return 0.40
    return 0.25


def resolve_key_player_tier(player_importance_score: float) -> str:
    if player_importance_score >= 0.72:
        return "core"
    if player_importance_score >= 0.55:
        return "important"
    if player_importance_score >= 0.35:
        return "rotation"
    return "depth"


def score_absence(absence: PlayerAvailability) -> PlayerAvailability:
    source_impact_score = clamp(
        absence.sourceImpactScore
        if absence.sourceImpactScore is not None
        else absence.impactScore,
        0.0,
        1.0,
    )
    resolved_position = canonical_position(absence.position)
    position_base = POSITION_BASE_SCORES.get(resolved_position, 0.55)
    season_minutes = absence.seasonMinutesPlayed
    season_appearances = absence.seasonAppearances

    if (
        season_minutes is None
        and season_appearances is None
        and absence.marketValueEur is None
    ):
        role_score = clamp(0.7 * source_impact_score + 0.3 * position_base, 0.0, 1.0)
    else:
        minutes_score = clamp((season_minutes or 0) / 1800, 0.0, 1.0)
        appearance_score = clamp((season_appearances or 0) / 20, 0.0, 1.0)
        role_score = (
            0.45 * minutes_score
            + 0.20 * appearance_score
            + 0.20 * market_value_score(absence.marketValueEur)
            + 0.15 * position_base
        )
        if (
            (season_minutes is not None and season_minutes < 300)
            or (season_appearances is not None and season_appearances < 5)
        ):
            role_score = min(role_score, 0.35)

    player_importance_score = clamp(
        0.75 * role_score + 0.25 * source_impact_score,
        0.05,
        0.95,
    )
    impact_score = clamp(
        player_importance_score * STATUS_IMPACT_MULTIPLIERS.get(absence.status, 1.0),
        0.03,
        0.95,
    )
    return absence.model_copy(
        update={
            "position": resolved_position,
            "sourceImpactScore": round(source_impact_score, 4),
            "playerImportanceScore": round(player_importance_score, 4),
            "impactScore": round(impact_score, 4),
            "keyPlayerTier": resolve_key_player_tier(player_importance_score),
        }
    )


def normalize_absences(absences: list[PlayerAvailability]) -> list[PlayerAvailability]:
    scored = [score_absence(absence) for absence in absences]
    return sorted(scored, key=lambda absence: (-absence.impactScore, absence.playerName.lower()))

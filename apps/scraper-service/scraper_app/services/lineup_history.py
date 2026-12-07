from datetime import UTC, datetime

from scraper_app.models import (
    GoalkeeperContext,
    PlayerAvailability,
    ScrapeLineupAppearance,
    TeamIntelligenceSnapshot,
)

MIN_LINEUP_HISTORY_MATCHES = 3
MAX_LINEUP_HISTORY_AGE_DAYS = 45
GOALKEEPER_POSITIONS = {"GK", "Goalkeeper", "G"}
from scraper_app.services.absence_scoring import canonical_position
from scraper_app.services.local_intelligence import (
    calculate_attack_defense_penalties,
    calculate_availability_penalty,
    calculate_squad_stability,
)


def enrich_team_snapshot_from_lineup_history(
    snapshot: TeamIntelligenceSnapshot,
    appearances: list[ScrapeLineupAppearance],
) -> TeamIntelligenceSnapshot:
    if not is_reliable_lineup_history(appearances):
        return snapshot

    lineup_profiles = build_lineup_player_profiles(appearances)
    if not lineup_profiles:
        return snapshot

    profile_by_name = {
        normalize_player_key(profile["playerName"]): profile for profile in lineup_profiles
    }
    absent_keys = {
        normalize_player_key(absence.playerName) for absence in snapshot.absences
    }
    enriched_absences = [
        enrich_absence_from_lineup_history(
            absence,
            profile_by_name,
            lineup_profiles,
            absent_keys,
        )
        for absence in snapshot.absences
    ]

    lineup_model = build_lineup_confidence_model(lineup_profiles)
    history_weight = clamp((len(lineup_profiles) - 4) / 12, 0.18, 0.65)
    existing_weight = 1 - history_weight
    attack_penalty, defense_penalty = calculate_attack_defense_penalties(
        enriched_absences
    )
    blended_lineup_confidence = clamp(
        snapshot.lineupConfidence * existing_weight
        + lineup_model["lineupConfidence"] * history_weight,
        0.45,
        0.96,
    )
    blended_rotation_risk = clamp(
        snapshot.rotationRisk * existing_weight
        + lineup_model["rotationRisk"] * history_weight,
        0.05,
        0.6,
    )

    return snapshot.model_copy(
        update={
            "absences": enriched_absences,
            "lineupConfidence": round(max(snapshot.lineupConfidence, blended_lineup_confidence), 4),
            "rotationRisk": round(min(snapshot.rotationRisk, blended_rotation_risk), 4)
            if snapshot.lineupConfidence >= 0.9
            else round(blended_rotation_risk, 4),
            "availabilityPenalty": calculate_availability_penalty(enriched_absences),
            "attackAvailabilityPenalty": attack_penalty,
            "defenseAvailabilityPenalty": defense_penalty,
            "squadStability": calculate_squad_stability(enriched_absences),
        }
    )


def build_lineup_player_profiles(appearances: list[ScrapeLineupAppearance]) -> list[dict]:
    ordered_matches = distinct_recent_match_keys(appearances)[:5]
    if not ordered_matches:
        return []

    allowed_match_keys = set(ordered_matches)
    filtered = [
        appearance
        for appearance in appearances
        if lineup_match_key(appearance) in allowed_match_keys
    ]
    match_count = len(ordered_matches)
    grouped: dict[str, dict] = {}

    for appearance in filtered:
        key = normalize_player_key(appearance.playerName)
        current = grouped.get(
            key,
            {
                "playerName": appearance.playerName,
                "position": canonical_position(appearance.position),
                "starts": 0,
                "appearances": 0,
                "minutesPlayed": 0,
                "ratingTotal": 0.0,
                "ratingSamples": 0,
                "goals": 0,
                "assists": 0,
                "yellowCards": 0,
                "redCards": 0,
                "foulsCommitted": 0,
            },
        )
        fixture_stats = fixture_player_stats(appearance)
        current["starts"] += 1 if appearance.started else 0
        current["appearances"] += 1 if appearance.started or appearance.minutesPlayed > 0 else 0
        current["minutesPlayed"] += max(appearance.minutesPlayed, 0)
        if fixture_stats.get("rating") is not None:
            current["ratingTotal"] += fixture_stats["rating"]
            current["ratingSamples"] += 1
        current["goals"] += fixture_stats.get("goals") or 0
        current["assists"] += fixture_stats.get("assists") or 0
        current["yellowCards"] += fixture_stats.get("yellowCards") or 0
        current["redCards"] += fixture_stats.get("redCards") or 0
        current["foulsCommitted"] += fixture_stats.get("foulsCommitted") or 0
        if current["position"] == "Unknown" and appearance.position:
            current["position"] = canonical_position(appearance.position)
        grouped[key] = current

    profiles = []
    for value in grouped.values():
        starter_rate = clamp(value["starts"] / match_count, 0.0, 1.0)
        minutes_share = clamp(value["minutesPlayed"] / (match_count * 90), 0.0, 1.0)
        rating_score = (
            clamp((value["ratingTotal"] / value["ratingSamples"]) / 10, 0.0, 1.0)
            if value["ratingSamples"] > 0
            else 0.0
        )
        attacking_score = clamp((value["goals"] * 0.16 + value["assists"] * 0.11), 0.0, 0.2)
        discipline_drag = clamp(
            value["yellowCards"] * 0.015 + value["redCards"] * 0.05 + value["foulsCommitted"] * 0.002,
            0.0,
            0.08,
        )
        profiles.append(
            {
                **value,
                "starterRate": round(starter_rate, 4),
                "minutesShare": round(minutes_share, 4),
                "playerScore": round(
                    clamp(
                        0.55 * starter_rate
                        + 0.25 * minutes_share
                        + 0.2 * rating_score
                        + attacking_score
                        - discipline_drag,
                        0.05,
                        0.99,
                    ),
                    4,
                ),
            }
        )

    return sorted(profiles, key=lambda profile: profile["playerScore"], reverse=True)


def is_reliable_lineup_history(appearances: list[ScrapeLineupAppearance]) -> bool:
    match_keys = {lineup_match_key(appearance) for appearance in appearances}
    if len(match_keys) < MIN_LINEUP_HISTORY_MATCHES:
        return False

    parsed_dates = [
        parsed
        for parsed in (parse_match_date(appearance.matchDate) for appearance in appearances)
        if parsed is not None
    ]
    if not parsed_dates:
        return False

    latest = max(parsed_dates)
    age_days = (datetime.now(UTC) - latest).days
    return age_days <= MAX_LINEUP_HISTORY_AGE_DAYS


def parse_match_date(value: str) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def build_lineup_confidence_model(lineup_profiles: list[dict]) -> dict[str, float]:
    core_profiles = lineup_profiles[: min(len(lineup_profiles), 11)]
    denominator = max(len(core_profiles), 1)
    average_core_score = sum(profile["playerScore"] for profile in core_profiles) / denominator
    starter_concentration = sum(
        profile["starterRate"] for profile in core_profiles
    ) / denominator
    lineup_confidence = clamp(0.12 + 0.88 * average_core_score, 0.5, 0.94)
    rotation_risk = clamp(
        0.08 + (1 - starter_concentration) * 0.52 + (1 - lineup_confidence) * 0.18,
        0.08,
        0.46,
    )

    return {
        "lineupConfidence": round(lineup_confidence, 4),
        "rotationRisk": round(rotation_risk, 4),
    }


def enrich_absence_from_lineup_history(
    absence: PlayerAvailability,
    profile_by_name: dict[str, dict],
    lineup_profiles: list[dict],
    absent_keys: set[str],
) -> PlayerAvailability:
    normalized_key = normalize_player_key(absence.playerName)
    absent_profile = profile_by_name.get(normalized_key)
    normalized_position = canonical_position(absence.position)
    candidates = []

    for profile in lineup_profiles:
        profile_key = normalize_player_key(profile["playerName"])
        if profile_key == normalized_key or profile_key in absent_keys:
            continue

        position_match = position_match_score(normalized_position, profile["position"])
        if position_match < 0.5:
            continue

        candidates.append(
            {
                "profile": profile,
                "positionMatch": position_match,
                "score": position_match * 0.4
                + profile["starterRate"] * 0.35
                + profile["minutesShare"] * 0.25,
            }
        )

    candidates.sort(key=lambda candidate: candidate["score"], reverse=True)
    candidate = candidates[0] if candidates else None

    starter_probability = (
        absent_profile["playerScore"]
        if absent_profile
        else absence.starterProbability
    )
    replacement_quality = (
        compute_replacement_quality(
            absent_profile,
            candidate["profile"],
            candidate["positionMatch"],
        )
        if candidate
        else absence.replacementQuality
    )
    note = (
        merge_absence_note(
            absence.note,
            f"Likely replacement: {candidate['profile']['playerName']}.",
        )
        if candidate
        else absence.note
    )

    return absence.model_copy(
        update={
            "starterProbability": round(starter_probability, 4)
            if starter_probability is not None
            else None,
            "replacementQuality": round(replacement_quality, 4)
            if replacement_quality is not None
            else None,
            "note": note,
        }
    )


def compute_replacement_quality(
    absent_profile: dict | None,
    replacement_profile: dict,
    position_match: float,
) -> float:
    relative_role_value = (
        clamp(
            replacement_profile["playerScore"]
            / max(absent_profile["playerScore"], 0.2),
            0.25,
            1.0,
        )
        if absent_profile
        else replacement_profile["playerScore"]
    )
    return clamp(
        0.45 * replacement_profile["starterRate"]
        + 0.25 * position_match
        + 0.2 * replacement_profile["minutesShare"]
        + 0.1 * relative_role_value,
        0.12,
        0.95,
    )


def distinct_recent_match_keys(appearances: list[ScrapeLineupAppearance]) -> list[str]:
    ordered = sorted(
        appearances,
        key=lambda appearance: appearance.matchDate,
        reverse=True,
    )
    keys: list[str] = []
    seen: set[str] = set()

    for appearance in ordered:
        key = lineup_match_key(appearance)
        if key in seen:
            continue
        seen.add(key)
        keys.append(key)

    return keys


def lineup_match_key(appearance: ScrapeLineupAppearance) -> str:
    return appearance.matchId or appearance.matchDate


def fixture_player_stats(appearance: ScrapeLineupAppearance) -> dict:
    metadata = appearance.metadata or {}
    if not isinstance(metadata, dict):
        return {}
    stats = metadata.get("fixturePlayerStats")
    if not isinstance(stats, dict):
        return {}

    return {
        "rating": as_number(stats.get("rating")),
        "goals": as_number(stats.get("goals")),
        "assists": as_number(stats.get("assists")),
        "yellowCards": as_number(stats.get("yellowCards")),
        "redCards": as_number(stats.get("redCards")),
        "foulsCommitted": as_number(stats.get("foulsCommitted")),
    }


def as_number(value) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return None
    return None


def normalize_player_key(value: str) -> str:
    return " ".join("".join(ch if ch.isalnum() else " " for ch in value.lower()).split())


def position_match_score(target_position: str, candidate_position: str) -> float:
    if target_position == candidate_position:
        return 1.0

    target = canonical_position(target_position)
    candidate = canonical_position(candidate_position)
    pair = f"{target}:{candidate}"
    if pair in {
        "FB:CB",
        "CB:FB",
        "CM:DM",
        "DM:CM",
        "CM:AM",
        "AM:CM",
        "Winger:AM",
        "AM:Winger",
        "ST:Winger",
        "Winger:ST",
    }:
        return 0.78
    if target == "FB" and candidate == "Winger":
        return 0.58
    if target == "Winger" and candidate == "FB":
        return 0.55
    if target == "Unknown" or candidate == "Unknown":
        return 0.5
    return 0.35


def merge_absence_note(current_note: str | None, extra_note: str) -> str:
    if not current_note:
        return extra_note
    if extra_note in current_note:
        return current_note
    return f"{current_note} {extra_note}".strip()


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def extract_goalkeeper_appearances(
    appearances: list[ScrapeLineupAppearance],
) -> list[ScrapeLineupAppearance]:
    return [
        a for a in appearances
        if canonical_position(a.position) in GOALKEEPER_POSITIONS
    ]


def first_confirmed_goalkeeper_name(names: list[str] | None) -> str | None:
    if not names:
        return None
    for name in names:
        normalized = name.strip()
        if normalized:
            return normalized
    return None


def build_goalkeeper_profiles(
    appearances: list[ScrapeLineupAppearance],
) -> list[dict]:
    gk_appearances = extract_goalkeeper_appearances(appearances)
    if not gk_appearances:
        return []

    ordered_matches = distinct_recent_match_keys(gk_appearances)[:5]
    if not ordered_matches:
        return []

    allowed_match_keys = set(ordered_matches)
    filtered = [
        a for a in gk_appearances
        if lineup_match_key(a) in allowed_match_keys
    ]
    match_count = len(ordered_matches)
    grouped: dict[str, dict] = {}

    for appearance in filtered:
        key = normalize_player_key(appearance.playerName)
        current = grouped.get(
            key,
            {
                "playerName": appearance.playerName,
                "position": "GK",
                "starts": 0,
                "appearances": 0,
                "minutesPlayed": 0,
                "ratingTotal": 0.0,
                "ratingSamples": 0,
                "savesTotal": 0,
                "concededTotal": 0,
                "penaltiesSavedTotal": 0,
                "cleanSheets": 0,
            },
        )
        fixture_stats = goalkeeper_fixture_stats(appearance)
        current["starts"] += 1 if appearance.started else 0
        current["appearances"] += 1 if appearance.started or appearance.minutesPlayed > 0 else 0
        current["minutesPlayed"] += max(appearance.minutesPlayed, 0)
        if fixture_stats.get("rating") is not None:
            current["ratingTotal"] += fixture_stats["rating"]
            current["ratingSamples"] += 1
        current["savesTotal"] += fixture_stats.get("saves") or 0
        current["concededTotal"] += fixture_stats.get("conceded") or 0
        current["penaltiesSavedTotal"] += fixture_stats.get("penaltiesSaved") or 0
        if fixture_stats.get("conceded") is not None and fixture_stats["conceded"] == 0:
            current["cleanSheets"] += 1
        grouped[key] = current

    profiles = []
    for value in grouped.values():
        starter_rate = clamp(value["starts"] / match_count, 0.0, 1.0)
        minutes_share = clamp(value["minutesPlayed"] / (match_count * 90), 0.0, 1.0)
        rating_score = (
            clamp((value["ratingTotal"] / value["ratingSamples"]) / 10, 0.0, 1.0)
            if value["ratingSamples"] > 0
            else 0.5
        )
        save_rate = (
            clamp(value["savesTotal"] / max(value["savesTotal"] + value["concededTotal"], 1), 0.0, 1.0)
            if (value["savesTotal"] + value["concededTotal"]) > 0
            else 0.5
        )
        penalty_save_signal = (
            clamp(0.5 + value["penaltiesSavedTotal"] / max(match_count, 1), 0.5, 1.0)
            if value["penaltiesSavedTotal"] > 0
            else 0.5
        )
        profiles.append(
            {
                **value,
                "starterRate": round(starter_rate, 4),
                "minutesShare": round(minutes_share, 4),
                "ratingScore": round(rating_score, 4),
                "saveProxy": round(save_rate, 4),
                "penaltySaveSignal": round(penalty_save_signal, 4),
                "matchCount": match_count,
            }
        )

    return sorted(profiles, key=lambda p: p["starterRate"], reverse=True)


def goalkeeper_fixture_stats(appearance: ScrapeLineupAppearance) -> dict:
    metadata = appearance.metadata or {}
    if not isinstance(metadata, dict):
        return {}
    stats = metadata.get("fixturePlayerStats")
    if not isinstance(stats, dict):
        return {}

    return {
        "rating": as_number(stats.get("rating")),
        "saves": as_number(stats.get("saves")),
        "conceded": as_number(first_present(stats, "goalsConceded", "conceded")),
        "penaltiesSaved": as_number(first_present(stats, "penSaved", "penaltiesSaved")),
    }


def first_present(stats: dict, *keys: str):
    for key in keys:
        if key in stats and stats[key] is not None:
            return stats[key]
    return None


def compute_goalkeeper_quality_proxy(profile: dict) -> float:
    starter_rate = profile.get("starterRate", 0.5)
    minutes_share = profile.get("minutesShare", 0.5)
    rating_score = profile.get("ratingScore", 0.5)
    save_proxy = profile.get("saveProxy", 0.5)
    penalty_save_signal = profile.get("penaltySaveSignal", 0.5)

    quality = (
        0.30 * starter_rate
        + 0.20 * minutes_share
        + 0.20 * rating_score
        + 0.20 * save_proxy
        + 0.05 * penalty_save_signal
        + 0.05 * 0.5
    )
    return clamp(quality, 0.15, 0.92)


def determine_expected_goalkeeper(
    appearances: list[ScrapeLineupAppearance],
    absences: list[PlayerAvailability],
    confirmed_name: str | None = None,
) -> tuple[str | None, float, list[str]]:
    warnings: list[str] = []
    if confirmed_name:
        return confirmed_name, 0.92, warnings

    gk_profiles = build_goalkeeper_profiles(appearances)
    if not gk_profiles:
        return None, 0.0, warnings

    absent_keys = {normalize_player_key(a.playerName) for a in absences}
    available_profiles = [
        p for p in gk_profiles
        if normalize_player_key(p["playerName"]) not in absent_keys
    ]
    if not available_profiles:
        available_profiles = gk_profiles
        warnings.append("All recent goalkeepers have absence flags; using best available proxy.")

    top = available_profiles[0]
    confidence = clamp(0.45 + 0.35 * top["starterRate"] + 0.20 * min(top["matchCount"] / 4, 1.0), 0.35, 0.85)
    return top["playerName"], round(confidence, 4), warnings


def build_goalkeeper_context(
    appearances: list[ScrapeLineupAppearance],
    absences: list[PlayerAvailability],
    confirmed_lineup_names: list[str] | None = None,
    *,
    source: str = "lineup-history",
) -> GoalkeeperContext:
    warnings: list[str] = []
    gk_appearances = extract_goalkeeper_appearances(appearances)
    if not gk_appearances:
        confirmed_name = first_confirmed_goalkeeper_name(confirmed_lineup_names)
        if confirmed_name:
            return GoalkeeperContext(
                expectedStarterName=confirmed_name,
                confirmedStarterName=confirmed_name,
                starterConfidence=0.92,
                qualityProxy=0.5,
                replacementQualityProxy=0.5,
                sampleSize=0,
                dataConfidence=0.35,
                source=source,
                warnings=[
                    "Confirmed goalkeeper was found, but no recent goalkeeper lineup-history sample is available."
                ],
            )
        return GoalkeeperContext(
            source=source,
            warnings=["No goalkeeper appearances found in lineup history."],
        )

    confirmed_gk_name = first_confirmed_goalkeeper_name(confirmed_lineup_names)
    if confirmed_lineup_names:
        gk_profiles = build_goalkeeper_profiles(appearances)
        profile_names = {normalize_player_key(p["playerName"]): p["playerName"] for p in gk_profiles}
        for name in confirmed_lineup_names:
            if normalize_player_key(name) in profile_names:
                confirmed_gk_name = profile_names[normalize_player_key(name)]
                break

    expected_name, starter_confidence, detect_warnings = determine_expected_goalkeeper(
        appearances, absences, confirmed_gk_name,
    )
    warnings.extend(detect_warnings)

    gk_profiles = build_goalkeeper_profiles(appearances)
    quality_proxy = 0.5
    sample_size = 0
    data_confidence = 0.0
    replacement_quality = 0.5

    if gk_profiles:
        top_profile = next(
            (p for p in gk_profiles if normalize_player_key(p["playerName"]) == normalize_player_key(expected_name or "")),
            None,
        )
        if top_profile is None and confirmed_gk_name:
            warnings.append("Confirmed goalkeeper has no matching recent lineup-history profile; using neutral quality proxy.")
            return GoalkeeperContext(
                expectedStarterName=expected_name,
                confirmedStarterName=confirmed_gk_name,
                starterConfidence=starter_confidence,
                qualityProxy=quality_proxy,
                replacementQualityProxy=replacement_quality,
                sampleSize=sample_size,
                dataConfidence=0.35,
                source=source,
                warnings=warnings,
            )
        top_profile = top_profile or gk_profiles[0]
        quality_proxy = round(compute_goalkeeper_quality_proxy(top_profile), 4)
        sample_size = top_profile.get("matchCount", 0)
        data_confidence = clamp(
            0.30 + 0.35 * starter_confidence + 0.35 * min(sample_size / 4, 1.0),
            0.20,
            0.88,
        )
        data_confidence = round(data_confidence, 4)

        if len(gk_profiles) > 1:
            backup = gk_profiles[1]
            replacement_quality = round(compute_goalkeeper_quality_proxy(backup), 4)

    explanation_parts = []
    if expected_name:
        explanation_parts.append(f"expected {expected_name}")
    if confirmed_gk_name:
        explanation_parts.append("confirmed in lineup")
    if sample_size > 0:
        explanation_parts.append(f"{sample_size} recent starts")
    if quality_proxy != 0.5:
        explanation_parts.append(f"quality proxy {quality_proxy:.2f}")
    if explanation_parts:
        warnings.append("Goalkeeper proxy: " + ", ".join(explanation_parts) + f", data confidence {data_confidence:.2f}.")

    return GoalkeeperContext(
        expectedStarterName=expected_name,
        confirmedStarterName=confirmed_gk_name,
        starterConfidence=starter_confidence,
        qualityProxy=quality_proxy,
        replacementQualityProxy=replacement_quality,
        sampleSize=sample_size,
        dataConfidence=data_confidence,
        source=source,
        warnings=warnings,
    )


def enrich_snapshot_with_goalkeeper_context(
    snapshot: TeamIntelligenceSnapshot,
    appearances: list[ScrapeLineupAppearance],
    confirmed_lineup_names: list[str] | None = None,
) -> TeamIntelligenceSnapshot:
    gk_context = build_goalkeeper_context(
        appearances,
        snapshot.absences,
        confirmed_lineup_names,
    )
    if gk_context.sampleSize == 0 and not gk_context.confirmedStarterName:
        return snapshot

    return snapshot.model_copy(update={"goalkeeperContext": gk_context})

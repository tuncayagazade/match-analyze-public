import json
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel, Field, TypeAdapter, ValidationError

from scraper_app.models import (
    MatchContext,
    PlayerAvailability,
    TeamIntelligenceSnapshot,
    TeamProfile,
)
from scraper_app.services.absence_scoring import canonical_position, normalize_absences

DEFAULT_LINEUP_CONFIDENCE = 0.65
MAX_TRUSTED_REST_DAYS = 30
DEFAULT_TEAM_PROFILE = TeamProfile(
    attackRating=0.5,
    defenseRating=0.5,
    tempoRating=0.5,
    aggressionRating=0.5,
    setPieceRating=0.5,
    crossingReliance=0.5,
    aerialReliance=0.5,
    shortPassingReliance=0.5,
)
DEFENSIVE_POSITIONS = {"GK", "CB", "FB", "DM"}
CENTRAL_POSITIONS = {"GK", "CB", "CM", "DM", "AM", "ST"}


class LocalTeamIntelligence(BaseModel):
    rotationRisk: float = 0.0
    restDays: int | None = None
    motivation: float = 0.0
    lineupConfidence: float = DEFAULT_LINEUP_CONFIDENCE
    tacticalNotes: list[str] = Field(default_factory=list)
    absences: list[PlayerAvailability] = Field(default_factory=list)


class LocalMatchIntelligence(BaseModel):
    home: LocalTeamIntelligence = Field(default_factory=LocalTeamIntelligence)
    away: LocalTeamIntelligence = Field(default_factory=LocalTeamIntelligence)


TEAM_PROFILE_ADAPTER = TypeAdapter(dict[str, TeamProfile])
MATCH_INTELLIGENCE_ADAPTER = TypeAdapter(dict[str, LocalMatchIntelligence])


@lru_cache(maxsize=1)
def load_team_profiles(path: str | None = None) -> dict[str, TeamProfile]:
    resolved = Path(path) if path else data_path("team_profiles.json")
    return TEAM_PROFILE_ADAPTER.validate_python(load_json(resolved))


@lru_cache(maxsize=1)
def load_match_intelligence(path: str | None = None) -> dict[str, LocalMatchIntelligence]:
    resolved = Path(path) if path else data_path("match_intelligence.json")
    return MATCH_INTELLIGENCE_ADAPTER.validate_python(load_json(resolved))


def build_snapshots(
    match: MatchContext,
    team_profile_path: str | None = None,
    match_intelligence_path: str | None = None,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot, list[str], bool]:
    warnings: list[str] = []
    use_local_demo_data = (
        match.source.provider == "demo-local"
        and match.matchId.startswith("demo-local:")
    )
    profiles = (
        load_team_profiles(team_profile_path)
        if use_local_demo_data or team_profile_path is not None
        else {}
    )
    match_map = (
        load_match_intelligence(match_intelligence_path)
        if use_local_demo_data or match_intelligence_path is not None
        else {}
    )
    local_match = match_map.get(match.matchId)

    home_snapshot = build_team_snapshot(
        team_id=match.homeTeam.id,
        team_name=match.homeTeam.name,
        local_team=local_match.home if local_match else None,
        profiles=profiles,
        warnings=warnings,
    )
    away_snapshot = build_team_snapshot(
        team_id=match.awayTeam.id,
        team_name=match.awayTeam.name,
        local_team=local_match.away if local_match else None,
        profiles=profiles,
        warnings=warnings,
    )

    if local_match is None:
        warnings.append(
            f"No match-specific local intelligence was found for {match.matchId}; using team defaults."
        )

    return home_snapshot, away_snapshot, dedupe(warnings), local_match is not None


def build_team_snapshot(
    team_id: str,
    team_name: str,
    local_team: LocalTeamIntelligence | None,
    profiles: dict[str, TeamProfile],
    warnings: list[str],
) -> TeamIntelligenceSnapshot:
    profile = resolve_team_profile(profiles, team_id, team_name)
    if profile is None:
        warnings.append(f"No local team profile was found for {team_name}; using neutral defaults.")
        profile = DEFAULT_TEAM_PROFILE

    absences = normalize_absences(local_team.absences if local_team else [])
    attack_penalty, defense_penalty = calculate_attack_defense_penalties(absences)
    squad_stability = calculate_squad_stability(absences)

    return TeamIntelligenceSnapshot(
        teamId=team_id,
        teamName=team_name,
        absences=absences,
        rotationRisk=local_team.rotationRisk if local_team else 0.0,
        restDays=trusted_rest_days(local_team.restDays if local_team else None),
        motivation=local_team.motivation if local_team else 0.0,
        lineupConfidence=local_team.lineupConfidence if local_team else DEFAULT_LINEUP_CONFIDENCE,
        tacticalNotes=local_team.tacticalNotes if local_team else [],
        teamProfile=profile,
        availabilityPenalty=calculate_availability_penalty(absences),
        attackAvailabilityPenalty=attack_penalty,
        defenseAvailabilityPenalty=defense_penalty,
        squadStability=squad_stability,
    )


def calculate_availability_penalty(absences: list[PlayerAvailability]) -> float:
    penalty = 0.0
    for absence in absences:
        penalty -= weighted_absence_impact(absence)
    return round(max(penalty, -0.35), 4)


def trusted_rest_days(value: int | None) -> int | None:
    if value is None:
        return None
    return value if 0 <= value <= MAX_TRUSTED_REST_DAYS else None


def calculate_attack_defense_penalties(
    absences: list[PlayerAvailability],
) -> tuple[float, float]:
    attack_penalty = 0.0
    defense_penalty = 0.0
    for absence in absences:
        weighted_impact = weighted_absence_impact(absence)
        attack_share = absence.attackImpact if absence.attackImpact is not None else default_attack_share(absence.position)
        defense_share = absence.defenseImpact if absence.defenseImpact is not None else 1 - attack_share
        attack_penalty -= weighted_impact * attack_share
        defense_penalty -= weighted_impact * defense_share

    return round(max(attack_penalty, -0.35), 4), round(max(defense_penalty, -0.35), 4)


def calculate_squad_stability(absences: list[PlayerAvailability]) -> float:
    if not absences:
        return 1.0

    total_change_pressure = 0.0
    defensive_unit_hits = 0
    central_unit_hits = 0
    for absence in absences:
        total_change_pressure += weighted_absence_impact(absence)
        resolved_position = canonical_position(absence.position)
        if resolved_position in DEFENSIVE_POSITIONS:
            defensive_unit_hits += 1
        if resolved_position in CENTRAL_POSITIONS:
            central_unit_hits += 1

    non_linear_penalty = 0.06 * max(defensive_unit_hits - 1, 0) + 0.04 * max(central_unit_hits - 1, 0)
    stability = 1.0 - min(total_change_pressure * 0.42 + non_linear_penalty, 0.55)
    return round(max(stability, 0.45), 4)


def weighted_absence_impact(absence: PlayerAvailability) -> float:
    replacement_quality = absence.replacementQuality
    replacement_modifier = (
        1.0
        if replacement_quality is None
        else 0.9 + 0.2 * (1 - replacement_quality)
    )
    return round(
        max(0.0, min(absence.impactScore * replacement_modifier, 1.0)),
        4,
    )


def default_attack_share(position: str) -> float:
    resolved_position = canonical_position(position)
    if resolved_position in {"ST", "Winger", "AM"}:
        return 0.78
    if resolved_position in {"CM", "DM"}:
        return 0.45
    if resolved_position in {"FB"}:
        return 0.35
    if resolved_position in {"GK", "CB"}:
        return 0.15
    return 0.5


def infer_summary_lists(
    home: TeamIntelligenceSnapshot,
    away: TeamIntelligenceSnapshot,
) -> tuple[list[str], list[str], list[str], list[str]]:
    injuries: list[str] = []
    suspensions: list[str] = []
    lineups: list[str] = []
    form_notes: list[str] = []

    for snapshot in (home, away):
        injuries.extend(
            [
                format_absence(snapshot.teamName, absence)
                for absence in snapshot.absences
                if absence.status in {"out", "doubtful"}
            ]
        )
        suspensions.extend(
            [
                format_absence(snapshot.teamName, absence)
                for absence in snapshot.absences
                if absence.status == "suspended"
            ]
        )
        lineups.append(
            f"{snapshot.teamName}: lineup confidence {snapshot.lineupConfidence:.0%}, rotation risk {snapshot.rotationRisk:.0%}."
        )
        if snapshot.restDays is not None:
            form_notes.append(f"{snapshot.teamName}: {snapshot.restDays} rest days before kickoff.")
        form_notes.extend(
            [f"{snapshot.teamName}: {note}" for note in snapshot.tacticalNotes]
        )

    return dedupe(injuries), dedupe(suspensions), dedupe(lineups), dedupe(form_notes)


def load_json(path: Path) -> object:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def data_path(name: str) -> Path:
    return Path(__file__).resolve().parents[1] / "data" / name


def format_absence(team_name: str, absence: PlayerAvailability) -> str:
    detail = f" ({absence.note})" if absence.note else ""
    meta_bits: list[str] = [absence.position, f"impact {absence.impactScore:.2f}"]
    if absence.keyPlayerTier:
        meta_bits.append(absence.keyPlayerTier)
    if absence.minutesShare is not None:
        meta_bits.append(f"minutes {absence.minutesShare:.0%}")
    if absence.replacementQuality is not None:
        meta_bits.append(f"replacement {absence.replacementQuality:.0%}")
    return (
        f"{team_name}: {absence.playerName} {absence.status} "
        f"[{', '.join(meta_bits)}]{detail}"
    )


def dedupe(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))


def resolve_team_profile(
    profiles: dict[str, TeamProfile],
    team_id: str,
    team_name: str,
) -> TeamProfile | None:
    for candidate in team_profile_keys(team_id, team_name):
        profile = profiles.get(candidate)
        if profile is not None:
            return profile
    return None


def team_profile_keys(team_id: str, team_name: str) -> list[str]:
    raw_candidates = [team_id, team_name]
    normalized_candidates = [normalize_team_key(value) for value in raw_candidates]
    ordered = raw_candidates + normalized_candidates
    return [candidate for candidate in dedupe(ordered) if candidate]


def normalize_team_key(value: str) -> str:
    normalized = value.strip().lower()
    replacements = {
        "&": " and ",
        ".": " ",
        "-": " ",
        "_": " ",
        "/": " ",
    }
    for source, target in replacements.items():
        normalized = normalized.replace(source, target)

    tokens = [
        token
        for token in normalized.split()
        if token not in {"fc", "afc", "cf", "club", "the"}
    ]
    return "-".join(tokens)


def is_neutral_team_profile(profile: TeamProfile) -> bool:
    return profile.model_dump() == DEFAULT_TEAM_PROFILE.model_dump()


def clear_local_intelligence_caches() -> None:
    load_team_profiles.cache_clear()
    load_match_intelligence.cache_clear()


def validate_local_intelligence_files(
    team_profile_path: str | None = None,
    match_intelligence_path: str | None = None,
) -> None:
    try:
        load_team_profiles(team_profile_path)
        load_match_intelligence(match_intelligence_path)
    except ValidationError as error:
        raise ValueError(f"Local intelligence files are invalid: {error}") from error

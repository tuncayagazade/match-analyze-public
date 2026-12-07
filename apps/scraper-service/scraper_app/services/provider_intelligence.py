from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import BaseModel, Field

from scraper_app.models import (
    InternalScrapeRequest,
    PlayerAvailability,
    ProviderSourceHealth,
    ScrapeSourceContext,
)
from scraper_app.services.api_football_odds import (
    ApiFootballOddsError,
    api_football_get,
    configured_api_key,
)
from scraper_app.services.openai_web_enrichment import TeamNewsLineup


class ProviderIntelligenceResult(BaseModel):
    homeAbsences: list[PlayerAvailability] = Field(default_factory=list)
    awayAbsences: list[PlayerAvailability] = Field(default_factory=list)
    lineups: list[TeamNewsLineup] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    sourceDomains: list[str] = Field(default_factory=lambda: ["api-football.com"])
    provenance: list[str] = Field(default_factory=list)
    sourceHealth: list[ProviderSourceHealth] = Field(default_factory=list)


def collect_provider_intelligence(
    request: InternalScrapeRequest,
) -> ProviderIntelligenceResult | None:
    source = resolve_api_football_source(request)
    fixture_id = str(source.externalMatchId or "").strip() if source else ""
    if not fixture_id:
        return None

    api_key = configured_api_key()
    if not api_key:
        return ProviderIntelligenceResult(
            warnings=[
                "API-Football intelligence is unavailable because API_FOOTBALL_KEY is not configured."
            ]
        )

    coverage = source.coverage if source else None
    result = ProviderIntelligenceResult()

    if coverage is not None and coverage.lineups is False:
        add_endpoint_degradation(
            result,
            "lineups",
            "API-Football lineup coverage is marked unsupported for this competition and season.",
        )
    else:
        try:
            lineups_payload = api_football_get(
                "/fixtures/lineups",
                {"fixture": fixture_id},
                api_key=api_key,
            )
            parsed_lineups = parse_lineups_payload(lineups_payload, request=request)
            result.lineups.extend(parsed_lineups)
            if parsed_lineups:
                result.provenance.append("api-football:lineups")
            elif should_warn_for_missing_lineups(request):
                add_endpoint_degradation(
                    result,
                    "lineups",
                    f"API-Football returned an empty lineup response for fixture {fixture_id}.",
                )
        except ApiFootballOddsError as error:
            add_endpoint_degradation(
                result,
                "lineups",
                str(error).replace("odds fallback", "intelligence"),
            )

    if coverage is not None and coverage.injuries is False:
        add_endpoint_degradation(
            result,
            "injuries",
            "API-Football injury coverage is marked unsupported for this competition and season.",
        )
    else:
        try:
            injuries_payload = api_football_get(
                "/injuries",
                {"fixture": fixture_id},
                api_key=api_key,
            )
            home_absences, away_absences = parse_injuries_payload(
                injuries_payload,
                request=request,
            )
            result.homeAbsences.extend(home_absences)
            result.awayAbsences.extend(away_absences)
            if home_absences or away_absences:
                result.provenance.append("api-football:injuries")
            else:
                add_endpoint_degradation(
                    result,
                    "injuries",
                    f"API-Football returned no injury or suspension rows for fixture {fixture_id}.",
                )
        except ApiFootballOddsError as error:
            add_endpoint_degradation(
                result,
                "injuries",
                str(error).replace("odds fallback", "intelligence"),
            )

    result.warnings = dedupe(result.warnings)
    result.lineups = dedupe_lineups(result.lineups)
    result.homeAbsences = dedupe_absences(result.homeAbsences)
    result.awayAbsences = dedupe_absences(result.awayAbsences)
    result.provenance = dedupe(result.provenance)
    result.sourceHealth = dedupe_source_health(result.sourceHealth)
    return result


def add_endpoint_degradation(
    result: ProviderIntelligenceResult,
    endpoint: str,
    message: str,
) -> None:
    result.warnings.append(message)
    result.sourceHealth.append(
        ProviderSourceHealth(
            provider="api-football",
            endpoint=endpoint,
            status="degraded",
            message=message,
            capturedAt=datetime.now(UTC).isoformat(),
        )
    )


def resolve_api_football_source(
    request: InternalScrapeRequest,
) -> ScrapeSourceContext | None:
    provider_context = request.providerContext
    sources = provider_context.sources if provider_context else []
    for source in sources:
        if source.provider == "api-football" and source.externalMatchId:
            return source

    if request.match.source.provider == "api-football" and request.match.source.externalMatchId:
        return ScrapeSourceContext(
            provider=request.match.source.provider,
            externalMatchId=request.match.source.externalMatchId,
            lastSyncedAt=request.match.source.lastSyncedAt,
            dataState=request.match.source.dataState,
            coverage=None,
        )

    return None


def should_warn_for_missing_lineups(request: InternalScrapeRequest) -> bool:
    status = (request.match.status or "").strip().upper()
    if status and status not in {"NS", "TBD", "TIMED", "SCHEDULED"}:
        return True

    kickoff = parse_match_datetime(request.match.kickoffAt)
    if kickoff is None:
        return False

    return datetime.now(UTC) >= kickoff - timedelta(hours=2)


def parse_match_datetime(value: str | None) -> datetime | None:
    if not value:
        return None

    normalized = value.strip()
    if not normalized:
        return None

    try:
        parsed = datetime.fromisoformat(normalized.replace("Z", "+00:00"))
    except ValueError:
        return None

    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)

    return parsed.astimezone(UTC)


def parse_lineups_payload(
    payload: dict[str, Any],
    *,
    request: InternalScrapeRequest,
) -> list[TeamNewsLineup]:
    response = payload.get("response")
    if not isinstance(response, list):
        return []

    parsed: list[TeamNewsLineup] = []
    for item in response:
        if not isinstance(item, dict):
            continue

        team = item.get("team")
        start_xi = item.get("startXI")
        if not isinstance(team, dict) or not isinstance(start_xi, list):
            continue

        team_id = str(team.get("id") or "").strip()
        team_name = str(team.get("name") or "").strip()
        formation = str(item.get("formation") or "").strip()
        side = resolve_team_side(team_id, team_name, request)
        if side is None:
            side = resolve_lineup_side_from_order(parsed)
        if side is None:
            continue

        summary_bits = [
            f"{team_name or side.title()}: confirmed lineup via API-Football."
        ]
        if formation:
            summary_bits.append(f"Formation {formation}.")
        starter_names = [
            str(entry.get("player", {}).get("name") or "").strip()
            for entry in start_xi
            if isinstance(entry, dict)
        ]
        starter_names = [name for name in starter_names if name]
        if starter_names:
            summary_bits.append("XI: " + ", ".join(starter_names[:11]) + ".")

        tactical_notes = [f"Confirmed starting XI captured from API-Football."]
        if formation:
            tactical_notes.append(f"Expected shape: {formation}.")
        if starter_names:
            tactical_notes.append("Confirmed XI players: " + ", ".join(starter_names[:11]) + ".")

        parsed.append(
            TeamNewsLineup(
                teamSide=side,
                summary=" ".join(summary_bits).strip(),
                lineupConfidence=0.92,
                rotationRisk=0.08,
                tacticalNotes=tactical_notes,
            )
        )

    return parsed


def resolve_lineup_side_from_order(lineups: list[TeamNewsLineup]) -> str | None:
    if not lineups:
        return "home"
    if len(lineups) == 1 and lineups[0].teamSide == "home":
        return "away"
    return None


def parse_injuries_payload(
    payload: dict[str, Any],
    *,
    request: InternalScrapeRequest,
) -> tuple[list[PlayerAvailability], list[PlayerAvailability]]:
    response = payload.get("response")
    if not isinstance(response, list):
        return [], []

    home_absences: list[PlayerAvailability] = []
    away_absences: list[PlayerAvailability] = []
    home_team_id = request.match.homeTeam.id
    away_team_id = request.match.awayTeam.id
    home_team_name = request.match.homeTeam.name
    away_team_name = request.match.awayTeam.name

    for item in response:
        if not isinstance(item, dict):
            continue

        team = item.get("team")
        player = item.get("player")
        if not isinstance(team, dict) or not isinstance(player, dict):
            continue

        team_id = str(team.get("id") or "").strip()
        team_name = str(team.get("name") or "").strip()
        side = resolve_team_side(team_id, team_name, request)
        if side is None:
            continue

        player_name = str(player.get("name") or "").strip()
        if not player_name:
            continue

        status = normalize_absence_status(
            str(player.get("type") or player.get("reason") or "").strip()
        )
        position = (
            str(player.get("position") or player.get("pos") or "").strip() or "Unknown"
        )
        reason = str(player.get("reason") or "").strip()
        impact_score = 0.62 if status in {"out", "suspended"} else 0.42
        absence = PlayerAvailability(
            playerName=player_name,
            position=position,
            status=status,
            impactScore=impact_score,
            sourceImpactScore=impact_score,
            note=reason or "API-Football injury feed.",
        )

        if side == "home":
            if team_id == home_team_id or team_name.lower() == home_team_name.lower():
                home_absences.append(absence)
        elif side == "away":
            if team_id == away_team_id or team_name.lower() == away_team_name.lower():
                away_absences.append(absence)

    return home_absences, away_absences


def resolve_team_side(
    team_id: str,
    team_name: str,
    request: InternalScrapeRequest | None,
) -> str | None:
    if request is None:
        return None

    if team_id and team_id == request.match.homeTeam.id:
        return "home"
    if team_id and team_id == request.match.awayTeam.id:
        return "away"
    if team_name and team_name.lower() == request.match.homeTeam.name.lower():
        return "home"
    if team_name and team_name.lower() == request.match.awayTeam.name.lower():
        return "away"
    return None


def normalize_absence_status(value: str) -> str:
    normalized = value.lower()
    if "suspend" in normalized or "red card" in normalized:
        return "suspended"
    if any(
        marker in normalized
        for marker in ("doubt", "question", "late fitness", "test", "knock")
    ):
        return "doubtful"
    return "out"


def dedupe(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))


def dedupe_lineups(lineups: list[TeamNewsLineup]) -> list[TeamNewsLineup]:
    deduped: dict[str, TeamNewsLineup] = {}
    for lineup in lineups:
        deduped[lineup.teamSide] = lineup
    return list(deduped.values())


def dedupe_absences(absences: list[PlayerAvailability]) -> list[PlayerAvailability]:
    deduped: dict[str, PlayerAvailability] = {}
    for absence in absences:
        deduped[absence.playerName.lower()] = absence
    return list(deduped.values())


def dedupe_source_health(items: list[ProviderSourceHealth]) -> list[ProviderSourceHealth]:
    deduped: dict[tuple[str, str, str], ProviderSourceHealth] = {}
    for item in items:
        deduped[(item.provider, item.endpoint, item.message)] = item
    return list(deduped.values())

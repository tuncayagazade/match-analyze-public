from __future__ import annotations

import csv
import json
import os
import re
from dataclasses import dataclass, field
from io import StringIO
from urllib.parse import quote, urlencode

from scraper_app.models import (
    InternalScrapeRequest,
    MatchWeatherContext,
    SourceEvidence,
    TeamSide,
)
from scraper_app.services.openai_web_enrichment import TeamNewsLineup
from scraper_app.services.scraper_access_policy import (
    ScraperAccessError,
    ScraperAccessPolicy,
    default_access_policy,
)


UNDERSTAT_LEAGUES_BY_ID = {
    "39": "EPL",
    "140": "La_liga",
    "135": "Serie_A",
    "78": "Bundesliga",
    "61": "Ligue_1",
}
UNDERSTAT_LEAGUES_BY_NAME = {
    "premier league": "EPL",
    "la liga": "La_liga",
    "serie a": "Serie_A",
    "bundesliga": "Bundesliga",
    "ligue 1": "Ligue_1",
}
UEFA_COMPETITION_MARKERS = {"2", "3", "cl", "el", "ucl", "uel"}
CLUB_SUFFIXES = (
    "football club",
    "fc",
    "afc",
    "cf",
    "sc",
    "ac",
    "club",
)


@dataclass(frozen=True)
class XgMetric:
    team_side: TeamSide
    team_name: str
    xg_for: float
    xg_against: float
    sample_size: int | None
    source: str
    source_url: str


@dataclass(frozen=True)
class ConservativeGapFillResult:
    xg_metrics: list[XgMetric] = field(default_factory=list)
    lineups: list[TeamNewsLineup] = field(default_factory=list)
    venue_context: MatchWeatherContext | None = None
    warnings: list[str] = field(default_factory=list)
    source_evidence: list[SourceEvidence] = field(default_factory=list)


def conservative_gap_fill_enabled() -> bool:
    return os.getenv("ENABLE_CONSERVATIVE_SCRAPER_GAP_FILL", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def collect_conservative_gap_fill(
    request: InternalScrapeRequest,
    *,
    need_xg: bool,
    need_lineups: bool,
    need_venue: bool,
    access_policy: ScraperAccessPolicy = default_access_policy,
) -> ConservativeGapFillResult:
    if not conservative_gap_fill_enabled():
        return ConservativeGapFillResult()

    result = ConservativeGapFillResult()

    if need_xg:
        result.xg_metrics.extend(collect_understat_xg(request, access_policy=access_policy))
        if len({metric.team_side for metric in result.xg_metrics}) < 2:
            result.xg_metrics.extend(collect_oddalerts_xg(request, access_policy=access_policy))

    if need_lineups and is_uefa_competition(request):
        result.lineups.extend(collect_uefa_lineups(request, access_policy=access_policy))

    if need_venue:
        result.venue_context = collect_venue_context(request, access_policy=access_policy)

    result.source_evidence.extend(build_xg_evidence(result.xg_metrics))
    result.source_evidence.extend(build_lineup_evidence(result.lineups))
    if result.venue_context:
        for source_url in result.venue_context.venueSourceUrls:
            result.source_evidence.append(
                SourceEvidence(
                    signal="venue",
                    provider=result.venue_context.venueGeoSource or "venue-gap-fill",
                    sourceUrl=source_url,
                    note="Venue geo/altitude gap-fill.",
                )
            )

    return result


def collect_understat_xg(
    request: InternalScrapeRequest,
    *,
    access_policy: ScraperAccessPolicy = default_access_policy,
) -> list[XgMetric]:
    league = resolve_understat_league(request)
    season = request.match.season
    if league is None or season is None:
        return []

    base_url = os.getenv("UNDERSTAT_BASE_URL", "https://understat.com").rstrip("/")
    url = f"{base_url}/getLeagueData/{quote(league)}/{season}"
    try:
        payload = access_policy.fetch_json(url)
    except (ScraperAccessError, json.JSONDecodeError):
        return []

    rows = parse_understat_team_metrics(payload)
    return match_xg_rows_to_fixture_teams(rows, request, source="understat", source_url=url)


def collect_oddalerts_xg(
    request: InternalScrapeRequest,
    *,
    access_policy: ScraperAccessPolicy = default_access_policy,
) -> list[XgMetric]:
    export_url = os.getenv("ODDALERTS_XG_EXPORT_URL", "").strip()
    if not export_url:
        return []

    try:
        response = access_policy.fetch_text(export_url)
    except ScraperAccessError:
        return []

    rows = parse_oddalerts_xg_export(response.body)
    return match_xg_rows_to_fixture_teams(rows, request, source="oddalerts", source_url=export_url)


def collect_uefa_lineups(
    request: InternalScrapeRequest,
    *,
    access_policy: ScraperAccessPolicy = default_access_policy,
) -> list[TeamNewsLineup]:
    template = os.getenv("UEFA_LINEUPS_API_URL_TEMPLATE", "").strip()
    if not template:
        return []

    fixture_id = request.match.source.externalMatchId or request.match.matchId
    url = template.format(fixture_id=quote(str(fixture_id)), match_id=quote(request.match.matchId))
    try:
        payload = access_policy.fetch_json(url)
    except (ScraperAccessError, json.JSONDecodeError):
        return []

    return parse_uefa_lineups(payload, request=request, source_url=url)


def collect_venue_context(
    request: InternalScrapeRequest,
    *,
    access_policy: ScraperAccessPolicy = default_access_policy,
) -> MatchWeatherContext | None:
    existing = request.match.weather
    needs_coordinates = existing is None or existing.venueLatitude is None or existing.venueLongitude is None
    needs_metadata = existing is None or existing.venueCapacity is None or existing.venueSurface is None
    needs_altitude = existing is None or existing.venueAltitudeM is None

    if not request.match.venue and not needs_altitude:
        return None

    venue_context = None
    if (needs_coordinates or needs_metadata) and request.match.venue:
        venue_context = collect_overpass_venue_context(request, access_policy=access_policy)

    latitude = (
        venue_context.venueLatitude
        if venue_context and venue_context.venueLatitude is not None
        else existing.venueLatitude
        if existing
        else None
    )
    longitude = (
        venue_context.venueLongitude
        if venue_context and venue_context.venueLongitude is not None
        else existing.venueLongitude
        if existing
        else None
    )
    altitude_context = (
        collect_open_topo_altitude(latitude, longitude, access_policy=access_policy)
        if needs_altitude and latitude is not None and longitude is not None
        else None
    )

    if not venue_context and not altitude_context:
        return None

    source_urls = []
    if venue_context:
        source_urls.extend(venue_context.venueSourceUrls)
    if altitude_context:
        source_urls.extend(altitude_context.venueSourceUrls)

    return MatchWeatherContext(
        venueLatitude=latitude,
        venueLongitude=longitude,
        venueCapacity=venue_context.venueCapacity if venue_context else None,
        venueSurface=venue_context.venueSurface if venue_context else None,
        venueAltitudeM=altitude_context.venueAltitudeM if altitude_context else None,
        venueGeoSource=venue_context.venueGeoSource if venue_context else None,
        venueAltitudeSource=altitude_context.venueAltitudeSource if altitude_context else None,
        venueSourceUrls=dedupe(source_urls),
    )


def collect_overpass_venue_context(
    request: InternalScrapeRequest,
    *,
    access_policy: ScraperAccessPolicy,
) -> MatchWeatherContext | None:
    endpoint = os.getenv("OVERPASS_API_URL", "https://overpass-api.de/api/interpreter")
    query = build_overpass_query(request.match.venue or "", request.match.venueCity, request.match.venueCountry)
    url = f"{endpoint}?{urlencode({'data': query})}"
    try:
        payload = access_policy.fetch_json(url)
    except (ScraperAccessError, json.JSONDecodeError):
        return None

    parsed = parse_overpass_venue(payload)
    if parsed is None:
        return None

    return MatchWeatherContext(
        venueLatitude=parsed.get("latitude"),
        venueLongitude=parsed.get("longitude"),
        venueCapacity=parsed.get("capacity"),
        venueSurface=parsed.get("surface"),
        venueGeoSource="overpass",
        venueSourceUrls=[url],
    )


def collect_open_topo_altitude(
    latitude: float,
    longitude: float,
    *,
    access_policy: ScraperAccessPolicy,
) -> MatchWeatherContext | None:
    url = (
        "https://api.opentopodata.org/v1/aster30m?"
        + urlencode({"locations": f"{latitude:.6f},{longitude:.6f}"})
    )
    try:
        payload = access_policy.fetch_json(url)
    except (ScraperAccessError, json.JSONDecodeError):
        return None

    altitude = parse_open_topo_altitude(payload)
    if altitude is None:
        return None

    return MatchWeatherContext(
        venueAltitudeM=altitude,
        venueAltitudeSource="open-topo-data",
        venueSourceUrls=[url],
    )


def parse_understat_team_metrics(payload: object) -> list[dict[str, object]]:
    teams = None
    if isinstance(payload, dict):
        teams = payload.get("teams") if isinstance(payload.get("teams"), dict) else payload
    if not isinstance(teams, dict):
        return []

    rows: list[dict[str, object]] = []
    for value in teams.values():
        if not isinstance(value, dict):
            continue
        title = str(value.get("title") or "").strip()
        history = value.get("history")
        if not title or not isinstance(history, list):
            continue
        xg_values = [to_float(item.get("xG")) for item in history if isinstance(item, dict)]
        xga_values = [to_float(item.get("xGA")) for item in history if isinstance(item, dict)]
        xg_values = [item for item in xg_values if item is not None]
        xga_values = [item for item in xga_values if item is not None]
        sample_size = min(len(xg_values), len(xga_values))
        if sample_size <= 0:
            continue
        rows.append(
            {
                "teamName": title,
                "xgFor": round(sum(xg_values[:sample_size]) / sample_size, 4),
                "xgAgainst": round(sum(xga_values[:sample_size]) / sample_size, 4),
                "sampleSize": sample_size,
            }
        )
    return rows


def parse_oddalerts_xg_export(raw: str) -> list[dict[str, object]]:
    stripped = raw.strip()
    if not stripped:
        return []
    if stripped.startswith("{") or stripped.startswith("["):
        payload = json.loads(stripped)
        items = payload.get("data") if isinstance(payload, dict) else payload
        return normalize_xg_export_items(items if isinstance(items, list) else [])

    reader = csv.DictReader(StringIO(stripped))
    return normalize_xg_export_items(list(reader))


def normalize_xg_export_items(items: list[object]) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        team_name = str(
            item.get("team")
            or item.get("teamName")
            or item.get("name")
            or ""
        ).strip()
        xg_for = to_float(item.get("xgFor") or item.get("xg") or item.get("xG"))
        xg_against = to_float(item.get("xgAgainst") or item.get("xga") or item.get("xGA"))
        sample_size = to_int(item.get("sampleSize") or item.get("matches") or item.get("played"))
        if not team_name or xg_for is None or xg_against is None:
            continue
        rows.append(
            {
                "teamName": team_name,
                "xgFor": round(xg_for, 4),
                "xgAgainst": round(xg_against, 4),
                "sampleSize": sample_size,
            }
        )
    return rows


def parse_uefa_lineups(
    payload: object,
    *,
    request: InternalScrapeRequest,
    source_url: str,
) -> list[TeamNewsLineup]:
    items = payload.get("lineups") if isinstance(payload, dict) else payload
    if not isinstance(items, list):
        return []

    lineups: list[TeamNewsLineup] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        team_name = str(item.get("teamName") or item.get("team") or "").strip()
        side = resolve_team_side(team_name, request)
        if side is None:
            side = str(item.get("teamSide") or "").lower()
        if side not in {"home", "away"}:
            continue
        starters = extract_starter_names(item)
        if not starters:
            continue
        formation = str(item.get("formation") or "").strip()
        summary = f"{team_name or side.title()}: confirmed UEFA lineup."
        if formation:
            summary += f" Formation {formation}."
        summary += " XI: " + ", ".join(starters[:11]) + "."
        notes = ["Confirmed starting XI captured from UEFA API-like feed."]
        if formation:
            notes.append(f"Expected shape: {formation}.")
        notes.append(f"Source: {source_url}")
        lineups.append(
            TeamNewsLineup(
                teamSide=side,
                summary=summary,
                lineupConfidence=0.94,
                rotationRisk=0.06,
                tacticalNotes=notes,
            )
        )
    return lineups


def parse_overpass_venue(payload: object) -> dict[str, object] | None:
    elements = payload.get("elements") if isinstance(payload, dict) else None
    if not isinstance(elements, list):
        return None

    for element in elements:
        if not isinstance(element, dict):
            continue
        tags = element.get("tags") if isinstance(element.get("tags"), dict) else {}
        lat = to_float(element.get("lat"))
        lon = to_float(element.get("lon"))
        center = element.get("center") if isinstance(element.get("center"), dict) else None
        if lat is None and center:
            lat = to_float(center.get("lat"))
        if lon is None and center:
            lon = to_float(center.get("lon"))
        if lat is None or lon is None:
            continue
        return {
            "latitude": round(lat, 6),
            "longitude": round(lon, 6),
            "capacity": to_int(tags.get("capacity")),
            "surface": str(tags.get("surface") or "").strip() or None,
        }
    return None


def parse_open_topo_altitude(payload: object) -> float | None:
    results = payload.get("results") if isinstance(payload, dict) else None
    if not isinstance(results, list) or not results:
        return None
    first = results[0]
    if not isinstance(first, dict):
        return None
    elevation = to_float(first.get("elevation"))
    return round(elevation, 2) if elevation is not None else None


def match_xg_rows_to_fixture_teams(
    rows: list[dict[str, object]],
    request: InternalScrapeRequest,
    *,
    source: str,
    source_url: str,
) -> list[XgMetric]:
    metrics: list[XgMetric] = []
    targets = {
        "home": request.match.homeTeam.name,
        "away": request.match.awayTeam.name,
    }
    for side, team_name in targets.items():
        matched = next(
            (row for row in rows if same_team_name(str(row.get("teamName") or ""), team_name)),
            None,
        )
        if not matched:
            continue
        xg_for = to_float(matched.get("xgFor"))
        xg_against = to_float(matched.get("xgAgainst"))
        if xg_for is None or xg_against is None:
            continue
        metrics.append(
            XgMetric(
                team_side=side,  # type: ignore[arg-type]
                team_name=team_name,
                xg_for=xg_for,
                xg_against=xg_against,
                sample_size=to_int(matched.get("sampleSize")),
                source=source,
                source_url=source_url,
            )
        )
    return metrics


def resolve_understat_league(request: InternalScrapeRequest) -> str | None:
    league_id = (request.match.leagueId or "").strip()
    if league_id in UNDERSTAT_LEAGUES_BY_ID:
        return UNDERSTAT_LEAGUES_BY_ID[league_id]
    normalized = normalize_team_name(request.match.league)
    return UNDERSTAT_LEAGUES_BY_NAME.get(normalized)


def is_uefa_competition(request: InternalScrapeRequest) -> bool:
    league_id = (request.match.leagueId or "").strip().lower()
    league = normalize_team_name(request.match.league)
    return (
        league_id in UEFA_COMPETITION_MARKERS
        or "champions league" in league
        or "europa league" in league
        or "uefa" in league
    )


def build_overpass_query(venue: str, city: str | None, country: str | None) -> str:
    name = venue.replace('"', '\\"')
    place_bits = " ".join(item for item in [city, country] if item)
    area_clause = (
        f'area["name"~"{place_bits.replace(chr(34), "")}",i]->.searchArea;'
        if place_bits
        else ""
    )
    area_suffix = "(area.searchArea)" if area_clause else ""
    return (
        "[out:json][timeout:8];"
        f"{area_clause}"
        "("
        f'node["leisure"="stadium"]["name"~"{name}",i]{area_suffix};'
        f'way["leisure"="stadium"]["name"~"{name}",i]{area_suffix};'
        f'relation["leisure"="stadium"]["name"~"{name}",i]{area_suffix};'
        ");"
        "out center tags 1;"
    )


def build_xg_evidence(metrics: list[XgMetric]) -> list[SourceEvidence]:
    return [
        SourceEvidence(
            signal="xg",
            provider=metric.source,
            sourceUrl=metric.source_url,
            teamSide=metric.team_side,
            note=f"{metric.team_name} current-season xG/xGA gap-fill.",
        )
        for metric in metrics
    ]


def build_lineup_evidence(lineups: list[TeamNewsLineup]) -> list[SourceEvidence]:
    evidence: list[SourceEvidence] = []
    for lineup in lineups:
        source_url = next(
            (note.removeprefix("Source: ").strip() for note in lineup.tacticalNotes if note.startswith("Source: ")),
            None,
        )
        if source_url:
            evidence.append(
                SourceEvidence(
                    signal="lineups",
                    provider="uefa",
                    sourceUrl=source_url,
                    teamSide=lineup.teamSide,
                    note="Confirmed UEFA lineup gap-fill.",
                )
            )
    return evidence


def resolve_team_side(team_name: str, request: InternalScrapeRequest) -> TeamSide | None:
    if same_team_name(team_name, request.match.homeTeam.name):
        return "home"
    if same_team_name(team_name, request.match.awayTeam.name):
        return "away"
    return None


def extract_starter_names(item: dict[str, object]) -> list[str]:
    for key in ("startXI", "starters", "players", "lineup"):
        value = item.get(key)
        if not isinstance(value, list):
            continue
        names = []
        for entry in value:
            if isinstance(entry, str):
                names.append(entry.strip())
            elif isinstance(entry, dict):
                player = entry.get("player")
                if isinstance(player, dict):
                    names.append(str(player.get("name") or "").strip())
                else:
                    names.append(str(entry.get("name") or entry.get("playerName") or "").strip())
        return [name for name in names if name]
    return []


def same_team_name(left: str, right: str) -> bool:
    normalized_left = normalize_team_name(left)
    normalized_right = normalize_team_name(right)
    return normalized_left == normalized_right or normalized_left in normalized_right or normalized_right in normalized_left


def normalize_team_name(value: str | None) -> str:
    normalized = re.sub(r"[^a-z0-9 ]+", " ", (value or "").lower())
    words = [word for word in normalized.split() if word not in CLUB_SUFFIXES]
    return " ".join(words).strip()


def to_float(value: object) -> float | None:
    if isinstance(value, (int, float)):
        parsed = float(value)
        return parsed if parsed == parsed else None
    if isinstance(value, str) and value.strip():
        try:
            return float(value.replace(",", ""))
        except ValueError:
            return None
    return None


def to_int(value: object) -> int | None:
    parsed = to_float(value)
    return int(parsed) if parsed is not None else None


def dedupe(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))

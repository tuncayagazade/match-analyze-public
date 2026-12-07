from __future__ import annotations

import json
import os
import re
import time
import unicodedata
from math import isfinite
from uuid import uuid4
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scraper_app.models import MatchContext, OddsSnapshot

ODDS_API_BASE_URL = os.getenv(
    "THE_ODDS_API_BASE_URL", "https://api.the-odds-api.com/v4"
)
REQUEST_TIMEOUT_SECONDS = max(8, int(os.getenv("THE_ODDS_API_TIMEOUT_SECONDS", "20")))
MAX_RETRIES = max(1, int(os.getenv("THE_ODDS_API_MAX_RETRIES", "3")))
RETRY_BACKOFF_SECONDS = max(
    0.1, float(os.getenv("THE_ODDS_API_RETRY_BACKOFF_SECONDS", "0.75"))
)
CORE_MARKET = "h2h"
DISCOVERABLE_TARGET_MARKETS = (
    "totals",
    "btts",
    "draw_no_bet",
    "spreads",
)
DEFAULT_TARGET_BOOKMAKERS = (
    "betfair_ex_uk",
    "betfair_ex_eu",
    "matchbook",
    "smarkets",
    "pinnacle",
    "betvictor",
    "betway",
    "williamhill",
    "unibet_uk",
    "sport888", "betano_uk", "betfair_sb_uk", "betfred_uk",
    "boylesports", "casumo", "coral", "grosvenor", "ladbrokes_uk",
    "leovegas", "livescorebet", "paddypower", "skybet", "virginbet",
    "draftkings", "fanduel",
)
DEFAULT_REGION_PRIORITY = ("eu", "uk", "us", "au")
EVENT_MATCH_WINDOW_SECONDS = 36 * 60 * 60

EXCHANGE_BOOKMAKERS = {
    "betfair_ex_uk",
    "betfair_ex_eu",
    "betfair_ex_au",
    "matchbook",
    "smarkets",
}
SHARP_BOOKMAKERS = EXCHANGE_BOOKMAKERS | {"pinnacle"}
RETAIL_BOOKMAKERS = {
    "bet365",
    "bet365_au",
    "betvictor",
    "betway",
    "williamhill",
    "unibet_uk",
    "sport888",
    "paddypower",
    "skybet",
    "marathonbet",
}
BOOKMAKER_REGIONS = {
    "betfair_ex_uk": "uk",
    "betfair_ex_eu": "eu",
    "betfair_ex_au": "au",
    "matchbook": "uk/eu",
    "smarkets": "uk",
    "pinnacle": "eu",
    "betvictor": "uk/eu",
    "betway": "uk",
    "williamhill": "uk/eu",
    "unibet_uk": "uk",
    "sport888": "uk/eu",
    "marathonbet": "eu",
    "paddypower": "uk",
    "skybet": "uk",
}

LEAGUE_ID_TO_SPORT_KEY = {
    # API-Football numeric IDs
    "39": "soccer_epl",
    "140": "soccer_spain_la_liga",
    "135": "soccer_italy_serie_a",
    "78": "soccer_germany_bundesliga",
    "61": "soccer_france_ligue_one",
    "203": "soccer_turkey_super_league",
    # football-data.org competition codes
    "PL": "soccer_epl",
    "PD": "soccer_spain_la_liga",
    "SA": "soccer_italy_serie_a",
    "BL1": "soccer_germany_bundesliga",
    "FL1": "soccer_france_ligue_one",
    "TSL": "soccer_turkey_super_league",
    "CL": "soccer_uefa_champs_league",
    "EL": "soccer_uefa_europa_league",
    "WC": "soccer_fifa_world_cup",
    "1": "soccer_fifa_world_cup",
}

LEAGUE_NAME_TO_SPORT_KEY = {
    "premier league": "soccer_epl",
    "english premier league": "soccer_epl",
    "la liga": "soccer_spain_la_liga",
    "laliga": "soccer_spain_la_liga",
    "primera division": "soccer_spain_la_liga",
    "serie a": "soccer_italy_serie_a",
    "bundesliga": "soccer_germany_bundesliga",
    "ligue 1": "soccer_france_ligue_one",
    "ligue one": "soccer_france_ligue_one",
    "super lig": "soccer_turkey_super_league",
    "super lig": "soccer_turkey_super_league",
    "turkish super lig": "soccer_turkey_super_league",
    "turkish league": "soccer_turkey_super_league",
    "super league": "soccer_turkey_super_league",
    "champions league": "soccer_uefa_champs_league",
    "uefa champions league": "soccer_uefa_champs_league",
    "uefa champions league europe": "soccer_uefa_champs_league",
    "ucl": "soccer_uefa_champs_league",
    "europa league": "soccer_uefa_europa_league",
    "uefa europa league": "soccer_uefa_europa_league",
    "uefa europa league europe": "soccer_uefa_europa_league",
    "uel": "soccer_uefa_europa_league",
    "fifa world cup": "soccer_fifa_world_cup",
    "world cup": "soccer_fifa_world_cup",
    "wc": "soccer_fifa_world_cup",
}

TEAM_SUFFIX_TOKENS = {
    "ac",
    "afc",
    "as",
    "bsc",
    "cf",
    "club",
    "cp",
    "de",
    "fc",
    "fk",
    "jk",
    "ogc",
    "rc",
    "rcd",
    "sc",
    "sk",
    "ssc",
    "stade",
    "sv",
    "tsg",
    "ud",
    "us",
}

TOKEN_EQUIVALENTS = {
    "utd": "united",
    "man": "manchester",
    "st": "saint",
    "ste": "saint",
    "int": "internazionale",
    "inter": "internazionale",
    "psg": "paris",
    "wolves": "wolverhampton",
    "gladbach": "monchengladbach",
    "sociedad": "real sociedad",
    "betis": "real betis",
    # French club: Stade Rennais → known as Rennes on Odds API
    "rennais": "rennes",
    # German: münchen umlaut normalises to 'munchen' here but Odds API says 'munich'
    "munchen": "munich",
    # Handles 'muenchen' form if encountered
    "muenchen": "munich",
}

TEAM_ALIASES = {
    "man utd": "manchester united",
    "man united": "manchester united",
    "man city": "manchester city",
    "atletico": "atletico madrid",
    "atleti": "atletico madrid",
    "atletico de madrid": "atletico madrid",
    "club atletico de madrid": "atletico madrid",
    "athletic club": "athletic bilbao",
    "athletic": "athletic bilbao",
    "inter milan": "internazionale milano",
    "inter": "internazionale milano",
    "internazionale milano": "inter milano",
    "psg": "paris saint germain",
    "paris saint germain": "paris saint germain",
    "spurs": "tottenham hotspur",
    "wolverhampton wanderers": "wolverhampton",
    "wolverhampton": "wolverhampton",
    "brighton hove albion": "brighton",
    "brighton and hove albion": "brighton",
    "west bromwich albion": "west brom",
    "sheffield united": "sheffield united",
    "nottingham forest": "nottingham forest",
    "nott'm forest": "nottingham forest",
    "borussia monchengladbach": "monchengladbach",
    "vfl wolfsburg": "wolfsburg",
    "rb leipzig": "leipzig",
    "rasenballsport leipzig": "leipzig",
    "eintracht frankfurt": "eintracht frankfurt",
    "real sociedad de futbol": "real sociedad",
    "real betis balompie": "real betis",
    "villarreal": "villarreal",
    "olympique de marseille": "marseille",
    "olympique lyonnais": "lyon",
    "olympique lyon": "lyon",
    "as monaco": "monaco",
    "stade rennais": "rennes",
    "stade de reims": "reims",
    "losc lille": "lille",
    "galatasaray sk": "galatasaray",
    "fenerbahce sk": "fenerbahce",
    "besiktas jk": "besiktas",
    "trabzonspor": "trabzonspor",
    # Bayern München: football-data normalises ü→u giving 'munchen'; Odds API says 'munich'
    "fc bayern munchen": "bayern munich",
    "bayern munchen": "bayern munich",
    # Kasımpaşa: ı normalises to empty string in NFKD, so football-data gives 'kasmpasa'
    "kasmpasa": "kasimpasa",
    "kasmpasa sk": "kasimpasa",
}

COMPETITION_ALIASES = {
    "england premier league": "premier league",
    "spanish la liga": "la liga",
    "primera division": "la liga",
    "italy serie a": "serie a",
    "france ligue 1": "ligue 1",
    "turkiye super lig": "super lig",
    "turkish super league": "super lig",
    "turkish league": "super lig",
    "super lig": "super lig",
    "champions league": "uefa champions league",
    "uefa champions league": "uefa champions league",
    "ucl": "uefa champions league",
    "europa league": "uefa europa league",
    "uefa europa league": "uefa europa league",
    "uel": "uefa europa league",
}


@dataclass
class OddsApiResult:
    snapshots: list[OddsSnapshot]
    warnings: list[str]


class OddsApiError(RuntimeError):
    def __init__(self, message: str, *, kind: str) -> None:
        super().__init__(message)
        self.kind = kind


def collect_event_odds(match: MatchContext, *, phase: str = "live") -> OddsApiResult:
    api_key = configured_api_key()
    if not api_key:
        return OddsApiResult(
            snapshots=[],
            warnings=[
                "The Odds API key is not configured; manual odds entry is required for live market context."
            ],
        )

    warnings: list[str] = []
    try:
        sport_key, discovery_warning = resolve_sport_key(match, api_key=api_key)
    except OddsApiError as error:
        return OddsApiResult(snapshots=[], warnings=[str(error)])

    if discovery_warning:
        warnings.append(discovery_warning)

    if not sport_key:
        return OddsApiResult(
            snapshots=[],
            warnings=warnings
            + [
                f"The Odds API sport mapping is not configured for {match.league}; manual odds entry is required."
            ],
        )

    try:
        event = find_matching_event(match, sport_key=sport_key, api_key=api_key)
    except OddsApiError as error:
        return OddsApiResult(snapshots=[], warnings=warnings + [str(error)])

    if event is None:
        return OddsApiResult(
            snapshots=[],
            warnings=warnings
            + [
                "The Odds API did not return a supported event close enough to this fixture across the configured regions."
            ],
        )

    event_id = str(event.get("id") or "").strip()
    if not event_id:
        return OddsApiResult(
            snapshots=[],
            warnings=warnings
            + [
                "The Odds API returned an event without a usable event id; manual odds entry is required."
            ],
        )

    available_markets: set[str] = set()
    if phase not in {"opening", "movement"}:
        available_markets, discovery_market_warning = discover_event_markets(
            sport_key=sport_key,
            event_id=event_id,
            api_key=api_key,
        )
        if discovery_market_warning:
            warnings.append(discovery_market_warning)

    target_markets = resolve_target_markets(available_markets, phase=phase)
    last_error: OddsApiError | None = None
    best_snapshots: list[OddsSnapshot] = []
    best_missing: list[str] = []

    bookmaker_keys = configured_target_bookmakers()
    request_scopes: list[tuple[str, dict[str, Any]]] = []
    if bookmaker_keys:
        request_scopes.append(("focused bookmakers", {"bookmakers": ",".join(bookmaker_keys)}))
    else:
        request_scopes.append(("configured regions", {"regions": ",".join(configured_target_regions())}))
    # One odds request covers the entire configured basket. Serial regional
    # fallback both discarded books and made capture costs unpredictable.
    capture_id = str(uuid4())

    for scope_label, scope_params in request_scopes:
        try:
            payload, headers = odds_api_get(
                f"/sports/{sport_key}/events/{event_id}/odds",
                {
                    "apiKey": api_key,
                    **scope_params,
                    "markets": ",".join(target_markets),
                    "oddsFormat": "decimal",
                    "dateFormat": "iso",
                    "includeBetLimits": "true",
                },
            )
        except OddsApiError as error:
            last_error = error
            continue

        request_cost = parse_provider_request_cost(headers)
        snapshots = parse_event_odds_payload(
            payload,
            match=match,
            phase=phase,
            odds_api_event_id=event_id,
            sport_key=sport_key,
            request_scope=scope_label,
            provider_request_cost=request_cost,
        )
        for snapshot in snapshots:
            snapshot.metadata = {**(snapshot.metadata or {}), "providerCaptureId": capture_id,
                                 "providerRequestCost": (request_cost or len(target_markets) * max(1, (len(bookmaker_keys) + 9) // 10))
                                 + int(phase not in {"opening", "movement"})}
        missing_markets = missing_market_keys(snapshots)
        if snapshots and not missing_markets:
            best_snapshots = snapshots
            best_missing = []
            break
        if snapshots and (not best_snapshots or len(missing_markets) < len(best_missing)):
            best_snapshots = snapshots
            best_missing = missing_markets

    if not best_snapshots:
        if last_error is not None:
            return OddsApiResult(snapshots=[], warnings=warnings + [str(last_error)])
        return OddsApiResult(
            snapshots=[],
            warnings=warnings
            + [
                "The Odds API did not return usable live odds for this fixture in the configured regions."
            ],
        )

    if best_missing:
        warnings.append(
            "The Odds API returned incomplete market coverage for "
            + ", ".join(best_missing)
            + "; manual odds entry may be required."
        )

    books = {snapshot.source for snapshot in best_snapshots if snapshot.market == "1x2"}
    if len(books) < 20:
        warnings.append(f"Bookmaker coverage: {len(books)} returned 1X2 sources; target is 20. Availability depends on the fixture and subscription.")
    if not any((snapshot.metadata or {}).get("isExchange") for snapshot in best_snapshots):
        warnings.append("Bookmaker coverage: no exchange quote returned for this fixture.")

    return OddsApiResult(snapshots=best_snapshots, warnings=warnings)


def configured_api_key() -> str | None:
    for key_name in ("ODDS_API_KEY", "THE_ODDS_API_KEY"):
        value = os.getenv(key_name, "").strip()
        if value:
            return value
    return None


def configured_target_regions() -> list[str]:
    raw_value = os.getenv("THE_ODDS_API_REGIONS", "").strip()
    if raw_value:
        parsed = [item.strip().lower() for item in raw_value.split(",") if item.strip()]
        if parsed:
            return dedupe(parsed)
    return list(DEFAULT_REGION_PRIORITY)


def configured_target_bookmakers() -> list[str]:
    raw_value = os.getenv("THE_ODDS_API_BOOKMAKERS", "").strip()
    if raw_value.lower() == "regions":
        return []
    if raw_value:
        parsed = [item.strip().lower() for item in raw_value.split(",") if item.strip()]
        if parsed:
            return dedupe(parsed)
    return list(DEFAULT_TARGET_BOOKMAKERS)


def resolve_sport_key(
    match: MatchContext,
    *,
    api_key: str,
) -> tuple[str | None, str | None]:
    if match.leagueId and match.leagueId in LEAGUE_ID_TO_SPORT_KEY:
        return LEAGUE_ID_TO_SPORT_KEY[match.leagueId], None

    normalized_league = normalize_competition_name(match.league)
    direct_match = LEAGUE_NAME_TO_SPORT_KEY.get(normalized_league)
    if direct_match:
        return direct_match, None

    try:
        discovered = discover_sport_key(match, api_key=api_key)
    except OddsApiError:
        raise
    if discovered:
        return (
            discovered,
            f"The Odds API sport key was discovered dynamically for {match.league}.",
        )

    return None, None


def discover_sport_key(match: MatchContext, *, api_key: str) -> str | None:
    payload, _headers = odds_api_get(
        "/sports",
        {
            "apiKey": api_key,
        },
    )
    if not isinstance(payload, list):
        return None

    expected = normalize_competition_name(match.league)
    best_match: tuple[float, str] | None = None

    for item in payload:
        if not isinstance(item, dict):
            continue
        if item.get("has_outrights") is True:
            continue
        if str(item.get("active", True)).lower() == "false":
            continue

        sport_key = str(item.get("key") or "").strip()
        if not sport_key.startswith("soccer_"):
            continue

        title = normalize_competition_name(str(item.get("title") or ""))
        description = normalize_competition_name(str(item.get("description") or ""))
        candidates = [value for value in (title, description) if value]
        score = max(
            (competition_similarity(expected, candidate) for candidate in candidates),
            default=0.0,
        )
        if score < 0.72:
            continue

        if best_match is None or score > best_match[0]:
            best_match = (score, sport_key)

    return best_match[1] if best_match else None


def find_matching_event(
    match: MatchContext, *, sport_key: str, api_key: str
) -> dict[str, Any] | None:
    # Use commenceTimeFrom/commenceTimeTo to narrow results (free endpoint, no quota cost)
    kickoff_dt = parse_iso_datetime(match.kickoffAt)
    time_from = (kickoff_dt - timedelta(hours=36)).strftime("%Y-%m-%dT%H:%M:%SZ")
    time_to = (kickoff_dt + timedelta(hours=36)).strftime("%Y-%m-%dT%H:%M:%SZ")

    payload, _headers = odds_api_get(
        f"/sports/{sport_key}/events",
        {
            "apiKey": api_key,
            "dateFormat": "iso",
            "commenceTimeFrom": time_from,
            "commenceTimeTo": time_to,
        },
    )
    if not isinstance(payload, list):
        return None

    kickoff = parse_iso_datetime(match.kickoffAt)
    best_match: tuple[float, float, dict[str, Any]] | None = None

    for item in payload:
        if not isinstance(item, dict):
            continue

        home_score = team_name_similarity(
            match.homeTeam.name, str(item.get("home_team", ""))
        )
        away_score = team_name_similarity(
            match.awayTeam.name, str(item.get("away_team", ""))
        )
        if home_score < 0.72 or away_score < 0.72:
            continue

        commence_time = item.get("commence_time")
        if not isinstance(commence_time, str):
            continue

        candidate_time = parse_iso_datetime(commence_time)
        delta_seconds = abs((candidate_time - kickoff).total_seconds())
        if delta_seconds > EVENT_MATCH_WINDOW_SECONDS:
            continue

        combined_score = home_score + away_score
        if best_match is None:
            best_match = (combined_score, delta_seconds, item)
            continue

        best_combined_score, best_delta_seconds, _best_item = best_match
        if combined_score > best_combined_score:
            best_match = (combined_score, delta_seconds, item)
            continue
        if combined_score == best_combined_score and delta_seconds < best_delta_seconds:
            best_match = (combined_score, delta_seconds, item)

    return best_match[2] if best_match else None


def discover_event_markets(
    *, sport_key: str, event_id: str, api_key: str
) -> tuple[set[str], str | None]:
    try:
        payload, _headers = odds_api_get(
            f"/sports/{sport_key}/events/{event_id}/markets",
            {
                "apiKey": api_key,
            },
        )
    except OddsApiError:
        return set(), None

    discovered: set[str] = set()
    for item in flatten_market_payload(payload):
        if isinstance(item, str):
            discovered.add(item)
            continue
        if not isinstance(item, dict):
            continue
        key = item.get("key") or item.get("market_key") or item.get("market")
        if isinstance(key, str) and key.strip():
            discovered.add(key.strip())
            continue
        markets = item.get("markets")
        if isinstance(markets, list):
            for market in markets:
                if isinstance(market, str):
                    discovered.add(market)
                elif isinstance(market, dict) and isinstance(market.get("key"), str):
                    discovered.add(str(market["key"]))

    return discovered, None


def flatten_market_payload(payload: Any) -> list[Any]:
    if isinstance(payload, list):
        return payload
    if not isinstance(payload, dict):
        return []
    for key in ("markets", "data", "bookmakers"):
        value = payload.get(key)
        if isinstance(value, list):
            return value
    return []


def resolve_target_markets(available_markets: set[str], phase: str = "live") -> list[str]:
    markets = [CORE_MARKET]
    if phase in {"opening", "movement"}:
        return markets
    phase_targets = (
        ("totals", "btts")
        if phase == "preclose"
        else DISCOVERABLE_TARGET_MARKETS
    )
    if available_markets:
        markets.extend(
            market for market in phase_targets if market in available_markets
        )
    else:
        markets.extend(("totals", "btts"))
    return dedupe(markets)


def odds_api_get(path: str, params: dict[str, Any]) -> tuple[Any, dict[str, str]]:
    query = urlencode(
        {key: value for key, value in params.items() if value is not None}
    )
    url = f"{ODDS_API_BASE_URL}{path}?{query}"
    request = Request(
        url,
        headers={
            "accept": "application/json",
            "user-agent": "match-analyze/0.1",
        },
    )

    last_error: Exception | None = None
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            with urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
                body = response.read().decode("utf-8")
                return json.loads(body), dict(response.headers.items())
        except HTTPError as error:
            message = parse_odds_api_error(error)
            kind = classify_http_error(error, message)
            if should_retry_http_error(error, kind) and attempt < MAX_RETRIES:
                time.sleep(RETRY_BACKOFF_SECONDS * attempt)
                last_error = error
                continue
            raise OddsApiError(message, kind=kind) from error
        except URLError as error:
            if attempt < MAX_RETRIES:
                time.sleep(RETRY_BACKOFF_SECONDS * attempt)
                last_error = error
                continue
            raise OddsApiError(
                "The Odds API request failed before a response was returned; manual odds entry is required.",
                kind="network",
            ) from error
        except json.JSONDecodeError as error:
            raise OddsApiError(
                "The Odds API returned invalid JSON for this fixture; manual odds entry is required.",
                kind="invalid_json",
            ) from error

    if isinstance(last_error, HTTPError):
        message = parse_odds_api_error(last_error)
        raise OddsApiError(
            message, kind=classify_http_error(last_error, message)
        ) from last_error
    if isinstance(last_error, URLError):
        raise OddsApiError(
            "The Odds API request failed before a response was returned; manual odds entry is required.",
            kind="network",
        ) from last_error

    raise OddsApiError(
        "The Odds API request failed unexpectedly; manual odds entry is required.",
        kind="unknown",
    )


def parse_provider_request_cost(headers: dict[str, str]) -> int | None:
    for key, value in headers.items():
        if key.lower() != "x-requests-last":
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            return None
    return None


def should_retry_http_error(error: HTTPError, kind: str) -> bool:
    if error.code in {408, 425, 429, 500, 502, 503, 504}:
        return True
    return kind in {"rate_limit", "http"} and error.code >= 500


def parse_odds_api_error(error: HTTPError) -> str:
    status_code = error.code
    try:
        payload = json.loads(error.read().decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        payload = None

    if isinstance(payload, dict):
        message = str(
            payload.get("message") or payload.get("error_message") or ""
        ).strip()
        error_code = str(payload.get("error_code") or "").strip()
        combined = (
            " ".join(part for part in [error_code, message] if part).strip().lower()
        )
        if "quota" in combined or "credit" in combined or "usage" in combined:
            return "The Odds API quota appears to be exhausted; manual odds entry is required."
        if "rate" in combined or "limit" in combined:
            return (
                "The Odds API request was rate-limited; manual odds entry is required."
            )
        if "api key" in combined or "authentication" in combined:
            return "The Odds API key was rejected; check the configured key and use manual odds entry for now."

    if status_code in {401, 403}:
        return "The Odds API key was rejected; check the configured key and use manual odds entry for now."
    if status_code == 429:
        return "The Odds API request was rate-limited or out of credits; manual odds entry is required."

    return f"The Odds API request failed with status {status_code}; manual odds entry is required."


def classify_http_error(error: HTTPError, message: str) -> str:
    if error.code == 429:
        return "limit"
    normalized = message.lower()
    if "quota" in normalized or "credit" in normalized or "usage" in normalized:
        return "quota"
    if "rate-limited" in normalized or "rate limited" in normalized:
        return "rate_limit"
    if "key" in normalized or error.code in {401, 403}:
        return "auth"
    return "http"


def parse_event_odds_payload(
    payload: Any,
    *,
    match: MatchContext,
    phase: str = "live",
    odds_api_event_id: str | None = None,
    sport_key: str | None = None,
    request_scope: str | None = None,
    provider_request_cost: int | None = None,
) -> list[OddsSnapshot]:
    if not isinstance(payload, dict):
        return []

    payload_event_id = str(payload.get("id") or odds_api_event_id or "").strip() or None
    payload_sport_key = str(payload.get("sport_key") or sport_key or "").strip() or None
    bookmakers = payload.get("bookmakers")
    if not isinstance(bookmakers, list):
        return []

    snapshots: list[OddsSnapshot] = []
    for bookmaker in bookmakers:
        if not isinstance(bookmaker, dict):
            continue
        bookmaker_key = str(bookmaker.get("key") or "unknown")
        bookmaker_title = str(bookmaker.get("title") or bookmaker_key)
        source = f"the-odds-api:{bookmaker_key}"
        bookmaker_metadata = {
            "oddsApiEventId": payload_event_id,
            "sportKey": payload_sport_key,
            "region": BOOKMAKER_REGIONS.get(bookmaker_key, request_scope),
            "bookmakerKey": bookmaker_key,
            "isExchange": bookmaker_key in EXCHANGE_BOOKMAKERS,
            "bookmakerTier": bookmaker_tier(bookmaker_key),
            "providerRequestCost": provider_request_cost,
            "executionVenue": "betfair_exchange" if bookmaker_key.startswith("betfair_ex_") else bookmaker_key,
        }
        if bookmaker_key in EXCHANGE_BOOKMAKERS:
            try:
                rates = json.loads(os.getenv("THE_ODDS_API_EXCHANGE_COMMISSIONS", "{}"))
                rate = rates.get(bookmaker_key) if isinstance(rates, dict) else None
                valid_rate = isinstance(rate, (float, int)) and not isinstance(rate, bool) and isfinite(rate) and 0 <= rate < 1
            except (ValueError, TypeError):
                valid_rate, rate = False, None
            bookmaker_metadata["executionEligible"] = valid_rate
            if valid_rate:
                bookmaker_metadata["exchangeCommission"] = rate
        markets = bookmaker.get("markets")
        if not isinstance(markets, list):
            continue

        for market in markets:
            if not isinstance(market, dict):
                continue
            market_key = str(market.get("key") or "")
            outcomes = market.get("outcomes")
            if not isinstance(outcomes, list):
                continue
            captured_at = str(
                market.get("last_update")
                or bookmaker.get("last_update")
                or datetime.now(UTC).isoformat()
            )
            market_metadata = {
                **bookmaker_metadata,
                "marketKey": market_key,
                "providerLastUpdate": captured_at,
            }
            if market_key == "h2h":
                snapshots.extend(
                    parse_h2h_market(
                        outcomes,
                        source=source,
                        bookmaker=bookmaker_title,
                        phase=phase,
                        captured_at=captured_at,
                        match=match,
                        metadata=market_metadata,
                    )
                )
            elif market_key == "h2h_lay":
                snapshots.extend(
                    parse_h2h_market(
                        outcomes,
                        source=source,
                        bookmaker=bookmaker_title,
                        phase=phase,
                        captured_at=captured_at,
                        match=match,
                        metadata=market_metadata,
                        output_market="1x2_lay",
                    )
                )
            elif market_key == "totals":
                snapshots.extend(
                    parse_totals_market(
                        outcomes,
                        source=source,
                        bookmaker=bookmaker_title,
                        phase=phase,
                        captured_at=captured_at,
                        metadata=market_metadata,
                    )
                )
            elif market_key == "btts":
                snapshots.extend(
                    parse_btts_market(
                        outcomes,
                        source=source,
                        bookmaker=bookmaker_title,
                        phase=phase,
                        captured_at=captured_at,
                        metadata=market_metadata,
                    )
                )
            elif market_key == "draw_no_bet":
                snapshots.extend(
                    parse_draw_no_bet_market(
                        outcomes,
                        source=source,
                        bookmaker=bookmaker_title,
                        phase=phase,
                        captured_at=captured_at,
                        match=match,
                        metadata=market_metadata,
                    )
                )
            elif market_key == "spreads":
                snapshots.extend(
                    parse_spreads_market(
                        outcomes,
                        source=source,
                        bookmaker=bookmaker_title,
                        phase=phase,
                        captured_at=captured_at,
                        match=match,
                        metadata=market_metadata,
                    )
                )

    return snapshots


def parse_h2h_market(
    outcomes: list[Any],
    *,
    source: str,
    bookmaker: str,
    phase: str,
    captured_at: str,
    match: MatchContext,
    metadata: dict[str, Any],
    output_market: str = "1x2",
) -> list[OddsSnapshot]:
    mapped: dict[str, OddsSnapshot] = {}

    for outcome in outcomes:
        if not isinstance(outcome, dict):
            continue
        selection_name = str(outcome.get("name") or "")
        if selection_matches_team(selection_name, match.homeTeam.name):
            selection = "home"
        elif selection_matches_team(selection_name, match.awayTeam.name):
            selection = "away"
        elif normalize_team_name(selection_name) == "draw":
            selection = "draw"
        else:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market=output_market,
            selection=selection,
            odds_value=outcome.get("price"),
            phase=phase,
            captured_at=captured_at,
            metadata={**metadata, "betLimit": parse_bet_limit(outcome)},
        )
        if snapshot:
            mapped[selection] = snapshot

    return [mapped[key] for key in ("home", "draw", "away") if key in mapped]


def parse_totals_market(
    outcomes: list[Any],
    *,
    source: str,
    bookmaker: str,
    phase: str,
    captured_at: str,
    metadata: dict[str, Any],
) -> list[OddsSnapshot]:
    by_line: dict[float, dict[str, OddsSnapshot]] = {}

    for outcome in outcomes:
        if not isinstance(outcome, dict):
            continue
        point = outcome.get("point")
        if point is None:
            continue
        try:
            line_value = round(float(point), 2)
        except (TypeError, ValueError):
            continue

        selection_name = str(outcome.get("name") or "").strip().lower()
        if selection_name == "over":
            selection = "over"
        elif selection_name == "under":
            selection = "under"
        else:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market="totals",
            selection=selection,
            odds_value=outcome.get("price"),
            phase=phase,
            captured_at=captured_at,
            line_value=line_value,
            metadata={**metadata, "betLimit": parse_bet_limit(outcome)},
        )
        if snapshot:
            by_line.setdefault(line_value, {})[selection] = snapshot

    chosen_line = choose_totals_line(by_line)
    if chosen_line is None:
        return []

    mapped = by_line[chosen_line]
    return [mapped[key] for key in ("over", "under") if key in mapped]


def choose_totals_line(by_line: dict[float, dict[str, OddsSnapshot]]) -> float | None:
    complete_lines = [
        line_value
        for line_value, selections in by_line.items()
        if {"over", "under"}.issubset(selections.keys())
    ]
    if not complete_lines:
        return None
    return min(complete_lines, key=lambda value: (abs(value - 2.5), value))


def parse_btts_market(
    outcomes: list[Any],
    *,
    source: str,
    bookmaker: str,
    phase: str,
    captured_at: str,
    metadata: dict[str, Any],
) -> list[OddsSnapshot]:
    mapped: dict[str, OddsSnapshot] = {}
    for outcome in outcomes:
        if not isinstance(outcome, dict):
            continue
        selection_name = str(outcome.get("name") or "").strip().lower()
        if selection_name == "yes":
            selection = "yes"
        elif selection_name == "no":
            selection = "no"
        else:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market="btts",
            selection=selection,
            odds_value=outcome.get("price"),
            phase=phase,
            captured_at=captured_at,
            metadata={**metadata, "betLimit": parse_bet_limit(outcome)},
        )
        if snapshot:
            mapped[selection] = snapshot

    return [mapped[key] for key in ("yes", "no") if key in mapped]


def parse_draw_no_bet_market(
    outcomes: list[Any],
    *,
    source: str,
    bookmaker: str,
    phase: str,
    captured_at: str,
    match: MatchContext,
    metadata: dict[str, Any],
) -> list[OddsSnapshot]:
    mapped: dict[str, OddsSnapshot] = {}
    for outcome in outcomes:
        if not isinstance(outcome, dict):
            continue
        selection_name = str(outcome.get("name") or "")
        if selection_matches_team(selection_name, match.homeTeam.name):
            selection = "home"
        elif selection_matches_team(selection_name, match.awayTeam.name):
            selection = "away"
        else:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market="draw_no_bet",
            selection=selection,
            odds_value=outcome.get("price"),
            phase=phase,
            captured_at=captured_at,
            metadata={**metadata, "betLimit": parse_bet_limit(outcome)},
        )
        if snapshot:
            mapped[selection] = snapshot

    return [mapped[key] for key in ("home", "away") if key in mapped]


def parse_spreads_market(
    outcomes: list[Any],
    *,
    source: str,
    bookmaker: str,
    phase: str,
    captured_at: str,
    match: MatchContext,
    metadata: dict[str, Any],
) -> list[OddsSnapshot]:
    by_line: dict[float, dict[str, OddsSnapshot]] = {}
    for outcome in outcomes:
        if not isinstance(outcome, dict):
            continue
        point = outcome.get("point")
        if point is None:
            continue
        try:
            line_value = round(float(point), 2)
        except (TypeError, ValueError):
            continue

        selection_name = str(outcome.get("name") or "")
        if selection_matches_team(selection_name, match.homeTeam.name):
            selection = "home"
        elif selection_matches_team(selection_name, match.awayTeam.name):
            selection = "away"
        else:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market="spreads",
            selection=selection,
            odds_value=outcome.get("price"),
            phase=phase,
            captured_at=captured_at,
            line_value=line_value,
            metadata={**metadata, "betLimit": parse_bet_limit(outcome)},
        )
        if snapshot:
            by_line.setdefault(abs(line_value), {})[selection] = snapshot

    complete_lines = [
        line_key
        for line_key, selections in by_line.items()
        if {"home", "away"}.issubset(selections.keys())
    ]
    if not complete_lines:
        return []
    chosen_key = min(complete_lines, key=lambda value: (abs(value), value))
    mapped = by_line[chosen_key]
    return [mapped[key] for key in ("home", "away") if key in mapped]


def build_snapshot(
    *,
    source: str,
    bookmaker: str,
    market: str,
    selection: str,
    odds_value: Any,
    phase: str,
    captured_at: str,
    line_value: float | None = None,
    metadata: dict[str, Any] | None = None,
) -> OddsSnapshot | None:
    try:
        price = float(odds_value)
    except (TypeError, ValueError):
        return None
    if not isfinite(price) or price <= 1:
        return None

    return OddsSnapshot(
        source=source,
        bookmaker=bookmaker,
        market=market,
        selection=selection,
        phase=phase,
        lineValue=line_value,
        oddsValue=round(price, 2),
        impliedProbability=round(1 / price, 4),
        fairProbability=None,
        capturedAt=captured_at,
        metadata=strip_nullish(metadata or {}),
    )


def missing_market_keys(snapshots: list[OddsSnapshot]) -> list[str]:
    grouped: dict[str, set[str]] = {}
    totals_lines: set[float] = set()

    for snapshot in snapshots:
        grouped.setdefault(snapshot.market, set()).add(snapshot.selection)
        if snapshot.market == "totals" and snapshot.lineValue is not None:
            totals_lines.add(round(snapshot.lineValue, 2))

    missing: list[str] = []
    if not {"home", "draw", "away"}.issubset(grouped.get("1x2", set())):
        missing.append("h2h")
    if not {"over", "under"}.issubset(grouped.get("totals", set())):
        missing.append("totals")
    if not {"yes", "no"}.issubset(grouped.get("btts", set())):
        missing.append("btts")

    return missing


def bookmaker_tier(bookmaker_key: str) -> str:
    if bookmaker_key in EXCHANGE_BOOKMAKERS:
        return "exchange"
    if bookmaker_key in SHARP_BOOKMAKERS:
        return "sharp"
    if bookmaker_key in RETAIL_BOOKMAKERS:
        return "retail"
    return "unknown"


def parse_bet_limit(outcome: dict[str, Any]) -> float | None:
    for key in ("bet_limit", "betLimit", "limit"):
        value = outcome.get(key)
        if value is None:
            continue
        try:
            parsed = float(value)
        except (TypeError, ValueError):
            continue
        if parsed > 0:
            return round(parsed, 2)
    return None


def strip_nullish(value: dict[str, Any]) -> dict[str, Any]:
    return {
        key: item
        for key, item in value.items()
        if item is not None
    }


def selection_matches_team(selection_name: str, team_name: str) -> bool:
    return team_name_similarity(selection_name, team_name) >= 0.72


def team_name_similarity(left: str, right: str) -> float:
    if not left.strip() or not right.strip():
        return 0.0

    normalized_left = normalize_team_name(left)
    normalized_right = normalize_team_name(right)
    if normalized_left == normalized_right:
        return 1.0

    compact_left = normalize_compact_text(left)
    compact_right = normalize_compact_text(right)
    if compact_left and compact_left == compact_right:
        return 0.99

    tokens_left = team_name_tokens(left)
    tokens_right = team_name_tokens(right)
    if not tokens_left or not tokens_right:
        return 0.0

    if tokens_left == tokens_right:
        return 0.97

    intersection = tokens_left & tokens_right
    union = tokens_left | tokens_right
    jaccard = len(intersection) / len(union) if union else 0.0

    left_in_right = " ".join(sorted(tokens_left)).replace(" ", "") in compact_right
    right_in_left = " ".join(sorted(tokens_right)).replace(" ", "") in compact_left

    if left_in_right or right_in_left:
        jaccard = max(jaccard, 0.82)

    if (
        len(intersection) >= min(len(tokens_left), len(tokens_right))
        and len(intersection) >= 2
    ):
        jaccard = max(jaccard, 0.9)

    return round(jaccard, 4)


def team_name_tokens(value: str) -> set[str]:
    normalized = normalize_team_name(value)
    alias = TEAM_ALIASES.get(normalized, normalized)
    tokens = [TOKEN_EQUIVALENTS.get(token, token) for token in alias.split() if token]
    # Strip suffix tokens and purely numeric tokens (e.g. "04" in "Bayer 04", "1899" in "TSG 1899")
    filtered = [
        token
        for token in tokens
        if token not in TEAM_SUFFIX_TOKENS and not token.isdigit()
    ]
    long_tokens = [token for token in filtered if len(token) > 2]
    if long_tokens:
        return set(long_tokens)
    return set(filtered)


def normalize_team_name(value: str) -> str:
    ascii_value = normalize_ascii(value)
    cleaned = re.sub(r"[^a-z0-9]+", " ", ascii_value).strip()
    tokens = [TOKEN_EQUIVALENTS.get(token, token) for token in cleaned.split() if token]
    normalized = " ".join(tokens).strip()
    alias = TEAM_ALIASES.get(normalized)
    return alias or normalized


def normalize_compact_text(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", normalize_team_name(value))


def normalize_competition_name(value: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", " ", normalize_ascii(value)).strip()
    return COMPETITION_ALIASES.get(normalized, normalized)


def competition_similarity(left: str, right: str) -> float:
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    left_tokens = set(left.split())
    right_tokens = set(right.split())
    if not left_tokens or not right_tokens:
        return 0.0
    overlap = len(left_tokens & right_tokens) / len(left_tokens | right_tokens)
    if left in right or right in left:
        overlap = max(overlap, 0.86)
    return round(overlap, 4)


def normalize_ascii(value: str) -> str:
    normalized = unicodedata.normalize("NFKD", value)
    return normalized.encode("ascii", "ignore").decode("ascii").lower()


def parse_iso_datetime(value: str) -> datetime:
    normalized = value.replace("Z", "+00:00")
    parsed = datetime.fromisoformat(normalized)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def dedupe(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))

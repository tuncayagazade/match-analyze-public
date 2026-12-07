from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scraper_app.models import MatchContext, OddsSnapshot
from scraper_app.models import ProviderSourceHealth
from scraper_app.services.odds_api import (
    build_snapshot,
    choose_totals_line,
    selection_matches_team,
)

API_FOOTBALL_BASE_URL = os.getenv(
    "API_FOOTBALL_BASE_URL", "https://v3.football.api-sports.io"
).rstrip("/")
REQUEST_TIMEOUT_SECONDS = max(8, int(os.getenv("API_FOOTBALL_TIMEOUT_SECONDS", "20")))
MAX_RETRIES = max(1, int(os.getenv("API_FOOTBALL_MAX_RETRIES", "3")))
RETRY_BACKOFF_SECONDS = max(
    0.1, float(os.getenv("API_FOOTBALL_RETRY_BACKOFF_SECONDS", "0.75"))
)


@dataclass
class ApiFootballOddsResult:
    snapshots: list[OddsSnapshot]
    warnings: list[str]
    sourceHealth: list[ProviderSourceHealth] = field(default_factory=list)


def collect_fixture_odds(
    match: MatchContext,
    *,
    fixture_id_override: str | None = None,
) -> ApiFootballOddsResult:
    fixture_id = str(
        fixture_id_override
        or (match.source.externalMatchId if match.source.provider == "api-football" else "")
    ).strip()
    if not fixture_id:
        return ApiFootballOddsResult(snapshots=[], warnings=[], sourceHealth=[])

    api_key = configured_api_key()
    if not api_key:
        return ApiFootballOddsResult(
            snapshots=[],
            warnings=[
                "API-Football odds fallback is unavailable because API_FOOTBALL_KEY is not configured."
            ],
            sourceHealth=[],
        )

    try:
        payload = api_football_get(
            "/odds",
            {
                "fixture": fixture_id,
            },
            api_key=api_key,
        )
    except ApiFootballOddsError as error:
        message = str(error)
        return ApiFootballOddsResult(
            snapshots=[],
            warnings=[message],
            sourceHealth=[source_health("odds", message)],
        )

    from scraper_app.services.api_football_joint import remember_payload
    remember_payload(fixture_id, payload)
    snapshots = parse_api_football_odds_payload(payload, match=match, fixture_id=fixture_id)
    if not snapshots:
        return ApiFootballOddsResult(
            snapshots=[],
            warnings=[
                f"API-Football did not return usable pre-match odds for fixture {fixture_id}."
            ],
            sourceHealth=[
                source_health(
                    "odds",
                    f"API-Football did not return usable pre-match odds for fixture {fixture_id}.",
                )
            ],
        )

    return ApiFootballOddsResult(
        snapshots=snapshots,
        warnings=[
            "API-Football supplied bookmaker odds as a live fallback for this fixture."
        ],
        sourceHealth=[],
    )


class ApiFootballOddsError(RuntimeError):
    pass


def configured_api_key() -> str | None:
    value = os.getenv("API_FOOTBALL_KEY", "").strip()
    return value or None


def source_health(endpoint: str, message: str) -> ProviderSourceHealth:
    return ProviderSourceHealth(
        provider="api-football",
        endpoint=endpoint,
        status="degraded",
        message=message,
        capturedAt=datetime.now(UTC).isoformat(),
    )


def api_football_get(
    path: str, params: dict[str, Any], *, api_key: str, max_retries: int | None = None
) -> dict[str, Any]:
    query = urlencode(
        {key: value for key, value in params.items() if value is not None}
    )
    url = f"{API_FOOTBALL_BASE_URL}{path}?{query}"
    request = Request(
        url,
        headers={
            "accept": "application/json",
            "user-agent": "match-analyze/0.1",
            "x-apisports-key": api_key,
        },
    )

    last_error: Exception | None = None
    attempts = MAX_RETRIES if max_retries is None else max(1, max_retries)
    for attempt in range(1, attempts + 1):
        try:
            with urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
                body = response.read().decode("utf-8")
                payload = json.loads(body)
                if not isinstance(payload, dict):
                    raise ApiFootballOddsError(
                        "API-Football odds fallback returned an unexpected payload."
                    )

                errors = payload.get("errors")
                if isinstance(errors, dict) and errors:
                    detail = "; ".join(
                        f"{key}: {value}" for key, value in errors.items()
                    ).strip()
                    raise ApiFootballOddsError(
                        f"API-Football odds fallback reported an error: {detail or 'unknown error'}."
                    )
                if isinstance(errors, list) and errors:
                    raise ApiFootballOddsError(
                        "API-Football odds fallback reported an error response."
                    )

                return payload
        except HTTPError as error:
            message = parse_http_error(error)
            if should_retry_http_error(error.code) and attempt < attempts:
                time.sleep(RETRY_BACKOFF_SECONDS * attempt)
                last_error = error
                continue
            raise ApiFootballOddsError(message) from error
        except URLError as error:
            if attempt < attempts:
                time.sleep(RETRY_BACKOFF_SECONDS * attempt)
                last_error = error
                continue
            raise ApiFootballOddsError(
                "API-Football odds fallback could not reach the upstream service."
            ) from error
        except json.JSONDecodeError as error:
            raise ApiFootballOddsError(
                "API-Football odds fallback returned invalid JSON."
            ) from error

    if isinstance(last_error, HTTPError):
        raise ApiFootballOddsError(parse_http_error(last_error)) from last_error
    if isinstance(last_error, URLError):
        raise ApiFootballOddsError(
            "API-Football odds fallback could not reach the upstream service."
        ) from last_error

    raise ApiFootballOddsError(
        "API-Football odds fallback failed unexpectedly."
    )


def should_retry_http_error(status_code: int) -> bool:
    return status_code in {408, 425, 429, 500, 502, 503, 504}


def parse_http_error(error: HTTPError) -> str:
    try:
        payload = json.loads(error.read().decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        payload = None

    if isinstance(payload, dict):
        message = str(
            payload.get("message") or payload.get("error") or ""
        ).strip()
        if message:
            return f"API-Football odds fallback failed: {message}"

    if error.code in {401, 403}:
        return "API-Football odds fallback was rejected; check API_FOOTBALL_KEY."
    if error.code == 429:
        return "API-Football odds fallback was rate-limited."

    return f"API-Football odds fallback failed with status {error.code}."


def parse_api_football_odds_payload(
    payload: dict[str, Any], *, match: MatchContext, fixture_id: str
) -> list[OddsSnapshot]:
    responses = payload.get("response")
    if not isinstance(responses, list):
        return []

    snapshots: list[OddsSnapshot] = []
    for item in responses:
        if not isinstance(item, dict):
            continue

        response_fixture_id = str(item.get("fixture", {}).get("id") or "").strip()
        if response_fixture_id and response_fixture_id != fixture_id:
            continue

        bookmakers = item.get("bookmakers")
        if not isinstance(bookmakers, list):
            continue

        for bookmaker in bookmakers:
            if not isinstance(bookmaker, dict):
                continue

            bookmaker_key = str(bookmaker.get("id") or bookmaker.get("name") or "unknown")
            bookmaker_title = str(bookmaker.get("name") or bookmaker_key)
            source = f"api-football-odds:{bookmaker_key}"
            captured_at = str(
                item.get("update")
                or bookmaker.get("update")
                or datetime.now(UTC).isoformat()
            )
            bets = bookmaker.get("bets")
            if not isinstance(bets, list):
                continue

            for bet in bets:
                if not isinstance(bet, dict):
                    continue
                bet_name = normalize_bet_name(str(bet.get("name") or ""))
                values = bet.get("values")
                if not isinstance(values, list):
                    continue

                if is_match_winner_bet(bet_name):
                    snapshots.extend(
                        parse_match_winner_bet(
                            values,
                            source=source,
                            bookmaker=bookmaker_title,
                            captured_at=captured_at,
                            match=match,
                        )
                    )
                elif is_totals_bet(bet_name):
                    snapshots.extend(
                        parse_totals_bet(
                            values,
                            source=source,
                            bookmaker=bookmaker_title,
                            captured_at=captured_at,
                        )
                    )
                elif is_btts_bet(bet_name):
                    snapshots.extend(
                        parse_btts_bet(
                            values,
                            source=source,
                            bookmaker=bookmaker_title,
                            captured_at=captured_at,
                        )
                    )

    return dedupe_snapshots(snapshots)


def normalize_bet_name(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.strip().lower()).strip()


def is_match_winner_bet(name: str) -> bool:
    return name in {"match winner", "winner", "match result"}


def is_totals_bet(name: str) -> bool:
    return "over under" in name or "goals over under" in name


def is_btts_bet(name: str) -> bool:
    return name in {"both teams score", "both teams to score"}


def parse_match_winner_bet(
    values: list[Any],
    *,
    source: str,
    bookmaker: str,
    captured_at: str,
    match: MatchContext,
) -> list[OddsSnapshot]:
    mapped: dict[str, OddsSnapshot] = {}

    for value in values:
        if not isinstance(value, dict):
            continue

        raw_selection = str(value.get("value") or "").strip()
        normalized_selection = raw_selection.lower()
        if normalized_selection in {"home", "1"} or selection_matches_team(
            raw_selection, match.homeTeam.name
        ):
            selection = "home"
        elif normalized_selection in {"away", "2"} or selection_matches_team(
            raw_selection, match.awayTeam.name
        ):
            selection = "away"
        elif normalized_selection in {"draw", "x"}:
            selection = "draw"
        else:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market="1x2",
            selection=selection,
            odds_value=value.get("odd"),
            phase="live",
            captured_at=captured_at,
        )
        if snapshot:
            mapped[selection] = snapshot

    return [mapped[key] for key in ("home", "draw", "away") if key in mapped]


def parse_totals_bet(
    values: list[Any],
    *,
    source: str,
    bookmaker: str,
    captured_at: str,
) -> list[OddsSnapshot]:
    by_line: dict[float, dict[str, OddsSnapshot]] = {}

    for value in values:
        if not isinstance(value, dict):
            continue

        raw_selection = str(value.get("value") or "").strip()
        normalized_selection = raw_selection.lower()
        if normalized_selection.startswith("over"):
            selection = "over"
        elif normalized_selection.startswith("under"):
            selection = "under"
        else:
            continue

        line_value = parse_line_value(value)
        if line_value is None:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market="totals",
            selection=selection,
            odds_value=value.get("odd"),
            phase="live",
            captured_at=captured_at,
            line_value=line_value,
        )
        if snapshot:
            by_line.setdefault(line_value, {})[selection] = snapshot

    chosen_line = choose_totals_line(by_line)
    if chosen_line is None:
        return []

    line_snapshots = by_line.get(chosen_line, {})
    return [
        line_snapshots[key] for key in ("over", "under") if key in line_snapshots
    ]


def parse_btts_bet(
    values: list[Any],
    *,
    source: str,
    bookmaker: str,
    captured_at: str,
) -> list[OddsSnapshot]:
    mapped: dict[str, OddsSnapshot] = {}

    for value in values:
        if not isinstance(value, dict):
            continue

        normalized_selection = str(value.get("value") or "").strip().lower()
        if normalized_selection == "yes":
            selection = "yes"
        elif normalized_selection == "no":
            selection = "no"
        else:
            continue

        snapshot = build_snapshot(
            source=source,
            bookmaker=bookmaker,
            market="btts",
            selection=selection,
            odds_value=value.get("odd"),
            phase="live",
            captured_at=captured_at,
        )
        if snapshot:
            mapped[selection] = snapshot

    return [mapped[key] for key in ("yes", "no") if key in mapped]


def parse_line_value(value: dict[str, Any]) -> float | None:
    handicap = value.get("handicap")
    if handicap is not None:
        try:
            return round(float(handicap), 2)
        except (TypeError, ValueError):
            pass

    raw_value = str(value.get("value") or "").strip().lower()
    match = re.search(r"(-?\d+(?:\.\d+)?)", raw_value)
    if not match:
        return None

    try:
        return round(float(match.group(1)), 2)
    except ValueError:
        return None


def dedupe_snapshots(snapshots: list[OddsSnapshot]) -> list[OddsSnapshot]:
    deduped: dict[tuple[str, str, str, float | None], OddsSnapshot] = {}
    for snapshot in snapshots:
        key = (
            snapshot.bookmaker or "",
            snapshot.market,
            snapshot.selection,
            snapshot.lineValue,
        )
        deduped[key] = snapshot
    return list(deduped.values())

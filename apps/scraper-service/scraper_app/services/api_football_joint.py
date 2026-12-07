"""Budgeted collection of predefined bookmaker combinations on API-Football.

The batch feed is research-only: its update time is not an executable quote
timestamp. Uses the existing key, fixture mapping, and canonical joint markets.
"""
import os
import time
from datetime import UTC, datetime
from threading import Lock

from scraper_app.models import MatchContext, OddsSnapshot
from scraper_app.services.api_football_odds import api_football_get, configured_api_key, ApiFootballOddsError
from scraper_app.services.odds_api import OddsApiResult, build_snapshot, parse_iso_datetime

SPECS = {
    24: ("Results/Both Teams Score", "home/yes", "home_btts_yes"),
    25: ("Result/Total Goals", "home/over 2.5", "home_over25"),
    49: ("Total Goals/Both Teams To Score", "o/yes 2.5", "over25_btts_yes"),
}
_CACHE: dict[str, tuple[float, dict]] = {}
_LOCK = Lock()
_DAY = ""
_REQUESTS = 0


def remember_payload(fixture_id: str, payload: dict) -> None:
    with _LOCK:
        _remember(fixture_id, payload)


def _remember(fixture_id: str, payload: dict) -> None:
    if len(_CACHE) >= 64:
        _CACHE.pop(next(iter(_CACHE)))
    _CACHE[fixture_id] = (time.monotonic(), payload)


def parse_joint_payload(payload: dict, match: MatchContext, fixture_id: str, phase: str,
                        now: datetime | None = None) -> list[OddsSnapshot]:
    now = now or datetime.now(UTC)
    kickoff = parse_iso_datetime(match.kickoffAt)
    if kickoff <= now:
        return []
    snapshots = []
    responses = payload.get("response", [])
    if not isinstance(responses, list):
        return []
    for item in responses:
        if not isinstance(item, dict) or not isinstance(item.get("fixture"), dict):
            continue
        fixture = item["fixture"]
        if str(fixture.get("id", "")) != fixture_id:
            continue
        try:
            provider_kickoff = parse_iso_datetime(fixture["date"])
            updated = parse_iso_datetime(item["update"])
        except (KeyError, TypeError, ValueError, AttributeError):
            continue
        if abs((provider_kickoff - kickoff).total_seconds()) > 300 or not updated <= now < kickoff:
            continue
        # An hours-old batch refresh is never relabelled as a closing quote.
        quote_phase = phase if phase != "closing" or (kickoff - updated).total_seconds() <= 1800 else "preclose"
        books = item.get("bookmakers", [])
        if not isinstance(books, list):
            continue
        for book in books:
            if not isinstance(book, dict) or not book.get("id") or not book.get("name"):
                continue
            bets = book.get("bets", [])
            if not isinstance(bets, list):
                continue
            for bet in bets:
                if not isinstance(bet, dict):
                    continue
                spec = SPECS.get(bet.get("id")) if isinstance(bet.get("id"), int) else None
                if not spec or bet.get("name") != spec[0]:
                    continue
                values = bet.get("values")
                if not isinstance(values, list):
                    continue
                found = [v for v in values if isinstance(v, dict) and str(v.get("value", "")).strip().lower() == spec[1]]
                if len(found) != 1:
                    continue
                value = found[0]
                quote = build_snapshot(
                    source=f"api-football-odds:{book['id']}", bookmaker=book["name"],
                    market="joint", selection=spec[2], odds_value=value.get("odd"),
                    phase=quote_phase, captured_at=updated.isoformat(), metadata={
                        "quoteKind": "bookmaker_predefined_combination", "providerFixtureId": fixture_id,
                        "providerBetId": bet["id"], "providerBetName": bet["name"],
                        "providerSelection": value["value"], "collectedAt": now.isoformat(),
                        "requestedPhase": phase, "timestampBasis": "provider_batch_update",
                        "executionEligible": False, "executionReason": "batch_feed_requires_price_reconfirmation",
                    })
                if quote:
                    snapshots.append(quote)
    return snapshots


def collect_joint_odds(match: MatchContext, *, fixture_id_override: str | None = None,
                       phase: str = "live") -> OddsApiResult:
    global _DAY, _REQUESTS
    if os.getenv("API_FOOTBALL_JOINT_ENABLED", "true").lower() != "true" or phase not in {"live", "preclose", "closing"}:
        return OddsApiResult([], [])
    key = configured_api_key()
    fixture_id = str(fixture_id_override or (match.source.externalMatchId if match.source.provider == "api-football" else ""))
    if not key or not fixture_id or parse_iso_datetime(match.kickoffAt) <= datetime.now(UTC):
        return OddsApiResult([], [])
    warnings = []
    with _LOCK:
        day = datetime.now(UTC).date().isoformat()
        if day != _DAY:
            _DAY, _REQUESTS = day, 0
        cached = _CACHE.get(fixture_id)
        if cached and time.monotonic() - cached[0] < 3 * 3600:
            payload = cached[1]
        else:
            try:
                budget = max(0, int(os.getenv("API_FOOTBALL_JOINT_MAX_REQUESTS_PER_DAY", "12")))
            except ValueError:
                budget = 0
            if _REQUESTS >= budget:
                return OddsApiResult([], ["API-Football joint: daily collector request budget reached."])
            _REQUESTS += 1
            try:
                payload = api_football_get("/odds", {"fixture": fixture_id}, api_key=key, max_retries=1)
            except ApiFootballOddsError:
                # Cache failures for the same window; don't burn a free
                # account's quota on repeated entitlement/rate-limit failures.
                _remember(fixture_id, {"response": []})
                return OddsApiResult([], ["API-Football joint: combination feed unavailable for this capture."])
            _remember(fixture_id, payload)
    paging = payload.get("paging") or {}
    if isinstance(paging, dict) and isinstance(paging.get("total"), int) and paging["total"] > 1:
        warnings.append("API-Football joint: only the first fixture odds page was collected within the request budget.")
    snapshots = parse_joint_payload(payload, match, fixture_id, phase)
    if snapshots:
        warnings.append("API-Football joint: delayed bookmaker combination prices collected for research; price reconfirmation required.")
    else:
        warnings.append("API-Football joint: no supported pre-match combination quotes available in this capture.")
    return OddsApiResult(snapshots, warnings)

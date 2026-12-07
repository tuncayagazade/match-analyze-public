"""Direct bookmaker SGP quotes; never multiply legs or use AI consensus.

Wire format: https://developer.opticodds.com/reference/post_parlay-odds
Disabled until an entitled key and OPTICODDS_SGP_ENABLED=true are configured.
"""
import json
import os
from collections import Counter
from datetime import UTC, datetime, timedelta
from math import isfinite
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from scraper_app.models import MatchContext, OddsSnapshot
from scraper_app.services.odds_api import OddsApiResult, parse_iso_datetime, team_name_similarity

BASE_URL = "https://api.opticodds.com/api/v3"
PAIRS = {
    "over25_btts_yes": ("over25", "btts"),
    "home_over25": ("home", "over25"),
    "home_btts_yes": ("home", "btts"),
}


class SgpFeedError(RuntimeError):
    pass


def optic_request(path: str, *, key: str, params: dict | None = None, body: dict | None = None):
    url = BASE_URL + path + "?" + urlencode(params or {}, doseq=True)
    request = Request(url, data=json.dumps(body).encode() if body is not None else None,
                      headers={"X-Api-Key": key, "Content-Type": "application/json"})
    try:
        with urlopen(request, timeout=20) as response:
            return json.load(response)
    except HTTPError as error:
        # Neither provider response bodies nor credential-bearing exceptions
        # enter warnings. No automatic retry of paid pricing requests.
        raise SgpFeedError(f"OpticOdds SGP returned HTTP {error.code}; check access and quota.") from None
    except (URLError, TimeoutError, OSError, ValueError):
        raise SgpFeedError("OpticOdds SGP request failed; no substitute price was generated.") from None


def fixture_matches(item: dict, match: MatchContext) -> bool:
    try:
        return (
            item.get("sport", {}).get("id") == "soccer"
            and item.get("status") == "unplayed" and item.get("is_live") is False
            and abs((parse_iso_datetime(item["start_date"]) - parse_iso_datetime(match.kickoffAt)).total_seconds()) <= 300
            and team_name_similarity(match.homeTeam.name, item.get("home_team_display", "")) >= .9
            and team_name_similarity(match.awayTeam.name, item.get("away_team_display", "")) >= .9
        )
    except (KeyError, TypeError, ValueError, AttributeError):
        return False


def find_fixture(match: MatchContext, key: str) -> dict:
    kickoff = parse_iso_datetime(match.kickoffAt)
    matches = {}
    for page in range(1, 4):
        payload = optic_request("/fixtures", key=key, params={
            "sport": "soccer", "status": "unplayed", "is_live": "false", "page": page,
            "start_date_after": (kickoff - timedelta(minutes=6)).isoformat(),
            "start_date_before": (kickoff + timedelta(minutes=6)).isoformat(),
        })
        if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
            raise SgpFeedError("OpticOdds returned malformed fixture data.")
        for item in payload["data"]:
            if isinstance(item, dict) and item.get("id") and fixture_matches(item, match):
                matches[str(item["id"])] = item
        if payload.get("has_more") is False:
            if len(matches) != 1:
                raise SgpFeedError("OpticOdds SGP fixture is missing or ambiguous; no quote requested.")
            return next(iter(matches.values()))
    raise SgpFeedError("OpticOdds fixture pagination exceeded the capture limit.")


def leg_kind(odd: dict, fixture: dict) -> str | None:
    """Strict full-time markets only; request names come from observed odds."""
    market = str(odd.get("market", "")).strip().lower()
    name = str(odd.get("name", "")).strip().lower()
    if odd.get("player_id") or odd.get("team_id") and market not in {"moneyline", "moneyline 3-way"}:
        return None
    if market in {"moneyline", "moneyline 3-way"} and name == str(fixture["home_team_display"]).lower():
        return "home"
    if market == "total goals" and odd.get("points") == 2.5 and odd.get("selection_line") == "over":
        return "over25"
    if market == "both teams to score" and name == "yes":
        return "btts"
    return None


def available_entries(payload: dict, fixture: dict, books: list[str], now: datetime) -> dict:
    by_book: dict = {}
    three_way_books = set()
    for event in payload.get("data", []):
        if not isinstance(event, dict) or event.get("id") != fixture["id"]:
            continue
        odds = event.get("odds", [])
        if not isinstance(odds, list) or event.get("is_live") is True:
            continue
        for odd in odds:
            if not isinstance(odd, dict) or odd.get("sportsbook") not in books:
                continue
            try:
                price = float(odd["price"])
                age = now.timestamp() - float(odd["timestamp"])
                if not isfinite(price) or price <= 1 or not 0 <= age <= 300:
                    continue
            except (KeyError, ValueError, TypeError):
                continue
            if str(odd.get("market", "")).lower() in {"moneyline", "moneyline 3-way"} and str(odd.get("name", "")).lower() == "draw":
                three_way_books.add(odd["sportsbook"])
            kind = leg_kind(odd, fixture)
            if kind:
                entry = {"fixture_id": fixture["id"], "market": odd["market"], "name": odd["name"]}
                choices = by_book.setdefault(odd["sportsbook"], {})
                # Ambiguous variants are skipped, never guessed.
                if kind in choices and choices[kind] != entry:
                    choices[kind] = None
                else:
                    choices[kind] = entry
    for book, choices in by_book.items():
        if book not in three_way_books:
            choices.pop("home", None)  # exclude two-way/to-qualify moneylines
    return by_book


def parse_parlay(payload: dict, *, entries: list[dict], books: list[str], selection: str,
                 phase: str, captured_at: datetime) -> list[OddsSnapshot]:
    expected = Counter((e["fixture_id"], e["market"], e["name"]) for e in entries)
    snapshots = []
    data = payload.get("data", {}) if isinstance(payload, dict) else {}
    if not isinstance(data, dict):
        return []
    for book in books:
        quote = data.get(book)
        if not isinstance(quote, dict) or quote.get("error") or quote.get("missing_entries"):
            continue
        legs = quote.get("legs")
        if not isinstance(legs, list) or len(legs) != 2 or not all(isinstance(e, dict) for e in legs):
            continue
        if not all(isinstance(e.get(k), str) for e in legs for k in ("fixture_id", "market", "name")):
            continue
        actual = Counter((e.get("fixture_id"), e.get("market"), e.get("name")) for e in legs)
        if actual != expected:
            continue
        try:
            price = float(quote["price"])
        except (KeyError, ValueError, TypeError):
            continue
        if not isfinite(price) or price <= 1:
            continue
        snapshots.append(OddsSnapshot(
            source="opticodds-sgp:" + book.lower().replace(" ", "_"), bookmaker=book,
            market="joint", selection=selection, phase=phase,
            oddsValue=price, impliedProbability=1 / price, fairProbability=None,
            capturedAt=captured_at.isoformat(), metadata={
                "provider": "opticodds", "providerFixtureId": entries[0]["fixture_id"],
                "quoteKind": "bookmaker_sgp", "legs": entries,
                "timestampBasis": "response_received_at", "oddsFormat": "DECIMAL",
            },
        ))
    return snapshots


def collect_sgp_odds(match: MatchContext, *, phase: str = "live") -> OddsApiResult:
    if os.getenv("OPTICODDS_SGP_ENABLED", "false").lower() != "true":
        return OddsApiResult([], [])
    if phase not in {"live", "preclose", "closing"}:
        return OddsApiResult([], [])
    key = os.getenv("OPTICODDS_API_KEY", "").strip()
    if not key:
        return OddsApiResult([], ["OpticOdds SGP is enabled but no API key is configured."])
    books = list(dict.fromkeys(b.strip() for b in os.getenv(
        "OPTICODDS_SGP_BOOKMAKERS", "BetMGM,DraftKings,William Hill").split(",") if b.strip()))
    if not 1 <= len(books) <= 5 or any("opticodds" in b.lower() for b in books):
        return OddsApiResult([], ["OpticOdds SGP requires 1–5 real sportsbooks; AI consensus is not a venue quote."])
    snapshots, warnings = [], []
    try:
        kickoff = parse_iso_datetime(match.kickoffAt)
        if kickoff <= datetime.now(UTC):
            return OddsApiResult([], ["OpticOdds SGP capture skipped: fixture has started."])
        fixture = find_fixture(match, key)
        payload = optic_request("/fixtures/odds", key=key, params={
            "fixture_id": fixture["id"], "sportsbook": books, "odds_format": "DECIMAL",
        })
        if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
            raise SgpFeedError("OpticOdds returned malformed leg odds.")
        available = available_entries(payload, fixture, books, datetime.now(UTC))
        for selection, kinds in PAIRS.items():
            eligible = {book: [available[book].get(k) for k in kinds] for book in books if book in available}
            eligible = {book: entries for book, entries in eligible.items() if all(entries)}
            if not eligible:
                warnings.append(f"OpticOdds SGP lacks fresh full-time legs for {selection}.")
                continue
            entries = next(iter(eligible.values()))
            same_entries_books = [book for book, legs in eligible.items() if legs == entries]
            if datetime.now(UTC) >= kickoff:
                break
            quote = optic_request("/parlay/odds", key=key,
                                  params={"odds_format": "DECIMAL", "allow_missing_entries": "false"},
                                  body={"sportsbooks": same_entries_books, "entries": entries})
            captured = datetime.now(UTC)
            if captured >= kickoff:
                break
            parsed = parse_parlay(quote, entries=entries, books=same_entries_books, selection=selection,
                                  phase=phase, captured_at=captured)
            snapshots.extend(parsed)
            if not parsed:
                warnings.append(f"OpticOdds returned no valid bookmaker combination quote for {selection}.")
    except (SgpFeedError, ValueError) as error:
        warnings.append(str(error))
    return OddsApiResult(snapshots, warnings)

from datetime import UTC, datetime, timedelta

import pytest

from scraper_app.services import opticodds_sgp as sgp
from scraper_app.services.odds import merge_market_snapshots
from scraper_app.models import OddsSnapshot
from test_odds_api import demo_match


def fixture(match):
    return {"id": "fixture-1", "sport": {"id": "soccer"}, "status": "unplayed",
            "is_live": False, "start_date": match.kickoffAt,
            "home_team_display": match.homeTeam.name, "away_team_display": match.awayTeam.name}


def entries():
    return [{"fixture_id": "fixture-1", "market": "Total Goals", "name": "Over 2.5"},
            {"fixture_id": "fixture-1", "market": "Both Teams To Score", "name": "Yes"}]


def parse(data):
    return sgp.parse_parlay(data, entries=entries(), books=["BetMGM"], selection="over25_btts_yes",
                           phase="closing", captured_at=datetime.now(UTC))


def response():
    return {"data": {"BetMGM": {"error": None, "missing_entries": None,
                               "legs": entries(), "price": 2.7}}}


def test_direct_decimal_quote_preserves_both_legs_and_does_not_invent_fair_probability():
    quote = parse(response())[0]
    assert quote.oddsValue == 2.7
    assert quote.market == "joint" and quote.selection == "over25_btts_yes"
    assert quote.fairProbability is None
    assert quote.metadata["legs"] == entries()
    assert quote.phase == "closing"


@pytest.mark.parametrize("change", ["missing", "error", "wrong_fixture", "wrong_line", "extra_leg", "nan", "zero", "ai"])
def test_rejects_incomplete_or_mismatched_or_nonvenue_quotes(change):
    payload = response()
    quote = payload["data"]["BetMGM"]
    if change == "missing": quote["missing_entries"] = [entries()[0]]
    if change == "error": quote["error"] = "cannot combine"
    if change == "wrong_fixture": quote["legs"][0]["fixture_id"] = "different"
    if change == "wrong_line": quote["legs"][0]["name"] = "Over 3.5"
    if change == "extra_leg": quote["legs"].append(entries()[0])
    if change == "nan": quote["price"] = float("nan")
    if change == "zero": quote["price"] = 0
    if change == "ai": payload["data"] = {"OpticOdds AI": quote}
    assert parse(payload) == []


def test_disabled_or_missing_key_makes_no_network_request(monkeypatch):
    monkeypatch.setattr(sgp, "optic_request", lambda *a, **kw: pytest.fail("unexpected request"))
    monkeypatch.setenv("OPTICODDS_SGP_ENABLED", "false")
    assert sgp.collect_sgp_odds(demo_match()).snapshots == []
    monkeypatch.setenv("OPTICODDS_SGP_ENABLED", "true")
    monkeypatch.delenv("OPTICODDS_API_KEY", raising=False)
    assert "no API key" in sgp.collect_sgp_odds(demo_match()).warnings[0]


def test_collector_requests_observed_fulltime_legs_and_preserves_three_pairs(monkeypatch):
    match = demo_match().model_copy(update={"kickoffAt": (datetime.now(UTC) + timedelta(hours=1)).isoformat()})
    event = fixture(match)
    calls = []
    def request(path, **kwargs):
        calls.append((path, kwargs))
        if path == "/fixtures": return {"data": [event], "has_more": False}
        if path == "/fixtures/odds":
            assert kwargs["params"]["sportsbook"] == ["BetMGM"]
            return {"data": [{"id": "fixture-1", "odds": [
                {"sportsbook": "BetMGM", "market": market, "name": name,
                 "price": 1.9, "timestamp": datetime.now(UTC).timestamp(), **extra}
                for market, name, extra in [
                    ("Total Goals", "Over 2.5", {"points": 2.5, "selection_line": "over"}),
                    ("Both Teams To Score", "Yes", {}), ("Moneyline", "Draw", {}),
                    ("Moneyline", match.homeTeam.name, {})]]}]}
        assert path == "/parlay/odds"
        assert kwargs["params"]["odds_format"] == "DECIMAL"
        assert kwargs["params"]["allow_missing_entries"] == "false"
        return {"data": {"BetMGM": {"price": 2.75, "legs": kwargs["body"]["entries"]}}}
    monkeypatch.setenv("OPTICODDS_SGP_ENABLED", "true")
    monkeypatch.setenv("OPTICODDS_API_KEY", "test")
    monkeypatch.setenv("OPTICODDS_SGP_BOOKMAKERS", "BetMGM")
    monkeypatch.setattr(sgp, "optic_request", request)
    result = sgp.collect_sgp_odds(match, phase="preclose")
    assert not result.warnings
    assert {s.selection for s in result.snapshots} == set(sgp.PAIRS)
    assert len(calls) == 5
    assert all(s.phase == "preclose" for s in result.snapshots)


def test_fixture_ambiguity_and_inplay_and_wrong_team_are_rejected(monkeypatch):
    match = demo_match()
    event = fixture(match)
    for update in ({"is_live": True}, {"status": "completed"}, {"home_team_display": "Other Team"}):
        assert not sgp.fixture_matches({**event, **update}, match)
    monkeypatch.setattr(sgp, "optic_request", lambda *a, **kw: {
        "data": [event, {**event, "id": "fixture-2"}], "has_more": False})
    with pytest.raises(sgp.SgpFeedError, match="ambiguous"):
        sgp.find_fixture(match, "test")


def test_merge_keeps_other_books_and_replaces_only_derived_and_older_duplicates():
    def quote(source, price, date="2026-09-07T10:00:00Z"):
        return OddsSnapshot(source=source, bookmaker=source, market="1x2", selection="home", phase="live",
                            oddsValue=price, impliedProbability=1/price, capturedAt=date)
    merged = merge_market_snapshots(base=[quote("derived-book", 3), quote("the-odds-api:a", 2)],
        incoming=[quote("api-football-odds:b", 2.2), quote("the-odds-api:a", 2.1, "2026-09-07T11:00:00Z")],
        markets={"1x2"})
    assert {s.source: s.oddsValue for s in merged} == {"the-odds-api:a": 2.1, "api-football-odds:b": 2.2}

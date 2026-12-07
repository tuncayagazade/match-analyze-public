from copy import deepcopy
from datetime import UTC, datetime

import pytest

from scraper_app.services import api_football_joint as joint, odds
from scraper_app.models import InternalScrapeRequest
from scraper_app.services.odds_api import OddsApiResult
from test_api_football_odds import api_football_match, build_snapshot


NOW = datetime(2030, 1, 1, 12, tzinfo=UTC)


def match():
    return api_football_match().model_copy(update={"kickoffAt": "2030-01-01T18:00:00Z"})


def payload():
    return {"response": [{"fixture": {"id": 70001, "date": match().kickoffAt},
        "update": "2030-01-01T09:00:00Z", "bookmakers": [{"id": 8, "name": "Bet365", "bets": [
            {"id": 24, "name": "Results/Both Teams Score", "values": [{"value": "Home/Yes", "odd": "4.75"}]},
            {"id": 25, "name": "Result/Total Goals", "values": [{"value": "Home/Over 2.5", "odd": "3.75"}]},
            {"id": 49, "name": "Total Goals/Both Teams To Score", "values": [{"value": "o/yes 2.5", "odd": "2.50"}]}]}]}]}


def test_parses_observed_provider_formats_with_original_timestamp_as_research_only():
    quotes = joint.parse_joint_payload(payload(), match(), "70001", "closing", NOW)
    assert {q.selection: q.oddsValue for q in quotes} == {
        "home_btts_yes": 4.75, "home_over25": 3.75, "over25_btts_yes": 2.5}
    assert all(q.phase == "preclose" for q in quotes)
    assert all(q.capturedAt == "2030-01-01T09:00:00+00:00" for q in quotes)
    assert all(q.fairProbability is None and q.metadata["executionEligible"] is False for q in quotes)


@pytest.mark.parametrize("bad", ["id", "kickoff", "future_update", "missing_update", "line", "half", "duplicates", "nan"])
def test_rejects_wrong_fixture_timestamp_line_period_and_invalid_prices(bad):
    data = payload()
    item = data["response"][0]
    if bad == "id": item["fixture"]["id"] = 999
    if bad == "kickoff": item["fixture"]["date"] = "2030-01-02T18:00:00Z"
    if bad == "future_update": item["update"] = "2030-01-01T13:00:00Z"
    if bad == "missing_update": del item["update"]
    for bet in item["bookmakers"][0]["bets"]:
        if bad == "line": bet["values"][0]["value"] = "Home/Over 3.5"
        if bad == "half": bet["name"] = "Halftime " + bet["name"]
        if bad == "duplicates": bet["values"].append(deepcopy(bet["values"][0]))
        if bad == "nan": bet["values"][0]["odd"] = "NaN"
    assert joint.parse_joint_payload(data, match(), "70001", "live", NOW) == []


@pytest.fixture
def enabled(monkeypatch):
    monkeypatch.setenv("API_FOOTBALL_KEY", "test")
    monkeypatch.setenv("API_FOOTBALL_JOINT_ENABLED", "true")
    monkeypatch.setenv("API_FOOTBALL_JOINT_MAX_REQUESTS_PER_DAY", "1")
    monkeypatch.setattr(joint, "_CACHE", {})
    monkeypatch.setattr(joint, "_DAY", "")
    monkeypatch.setattr(joint, "_REQUESTS", 0)


def test_cache_budget_and_no_retry(enabled, monkeypatch):
    calls = []
    def fetch(path, params, **kwargs):
        calls.append((path, params, kwargs))
        return {"response": []}
    monkeypatch.setattr(joint, "api_football_get", fetch)
    joint.collect_joint_odds(match())
    joint.collect_joint_odds(match())
    blocked = joint.collect_joint_odds(match(), fixture_id_override="999")
    assert len(calls) == 1 and calls[0][2]["max_retries"] == 1
    assert "budget" in blocked.warnings[0]


def test_reuses_normal_fallback_payload_without_another_request(enabled, monkeypatch):
    joint.remember_payload("70001", {"response": []})
    monkeypatch.setattr(joint, "api_football_get", lambda *a, **kw: pytest.fail("duplicated upstream request"))
    joint.collect_joint_odds(match())
    assert joint._REQUESTS == 0


def test_scheduled_capture_collects_joint_even_when_main_feed_is_complete(monkeypatch):
    calls = []
    quoted = joint.parse_joint_payload(payload(), match(), "70001", "closing", NOW)
    monkeypatch.setattr(odds, "ODDS_ADAPTERS", {})
    monkeypatch.setattr(odds, "collect_event_odds", lambda *a, **kw: OddsApiResult(
        [build_snapshot("1x2", selection, 3) for selection in ("home", "draw", "away")]
        + [build_snapshot("totals", selection, 2, 2.5) for selection in ("over", "under")]
        + [build_snapshot("btts", selection, 2) for selection in ("yes", "no")], []))
    monkeypatch.setattr(odds, "collect_sgp_odds", lambda *a, **kw: OddsApiResult([], []))
    def collect(*a, **kwargs):
        calls.append(kwargs)
        return OddsApiResult(quoted, [])
    monkeypatch.setattr(odds, "collect_joint_odds", collect)
    request = InternalScrapeRequest(jobId="joint-test", matchId="api-football:70001", match=match(),
                                   targets=["the-odds-api-scheduled", "phase:closing"])
    result = odds.collect_odds(request)
    assert len([q for q in result.snapshots if q.market == "joint"]) == 3
    assert calls[0] == {"fixture_id_override": "70001", "phase": "closing"}

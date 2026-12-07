from scraper_app.models import InternalScrapeRequest, MatchContext, OddsSnapshot
from scraper_app.services import api_football_odds, odds
from scraper_app.services.api_football_odds import collect_fixture_odds
from scraper_app.services.odds_api import OddsApiResult


def api_football_match() -> MatchContext:
    return MatchContext.model_validate(
        {
            "matchId": "api-football:70001",
            "kickoffAt": "2026-04-10T19:15:00Z",
            "kickoffTimezone": "UTC",
            "league": "Primeira Liga",
            "leagueId": "94",
            "country": "Portugal",
            "season": 2025,
            "status": "NS",
            "venue": "Estadio do Dragao",
            "venueCity": "Porto",
            "venueCountry": "Portugal",
            "referee": "Ref A",
            "homeTeam": {"id": "33", "name": "FC Porto"},
            "awayTeam": {"id": "34", "name": "Sporting CP"},
            "source": {
                "provider": "api-football",
                "externalMatchId": "70001",
                "lastSyncedAt": "2026-04-10T17:00:00Z",
                "dataState": "fresh",
            },
            "coverage": {
                "baseData": "fresh",
                "form": "fresh",
            },
            "form": [],
        }
    )


def build_snapshot(market: str, selection: str, odds_value: float, line_value: float | None = None) -> OddsSnapshot:
    return OddsSnapshot(
        source="the-odds-api:test",
        bookmaker="Test",
        market=market,
        selection=selection,
        phase="live",
        lineValue=line_value,
        oddsValue=odds_value,
        impliedProbability=round(1 / odds_value, 4),
        capturedAt="2026-04-10T17:00:00Z",
    )


def test_collect_fixture_odds_parses_match_winner_totals_and_btts(monkeypatch) -> None:
    monkeypatch.setenv("API_FOOTBALL_KEY", "api-key")

    def fake_api_football_get(path, params, *, api_key):
        assert path == "/odds"
        assert params == {"fixture": "70001"}
        assert api_key == "api-key"
        return {
            "response": [
                {
                    "fixture": {"id": 70001},
                    "update": "2026-04-10T17:00:00Z",
                    "bookmakers": [
                        {
                            "id": 6,
                            "name": "Bet365",
                            "bets": [
                                {
                                    "name": "Match Winner",
                                    "values": [
                                        {"value": "Home", "odd": "1.80"},
                                        {"value": "Draw", "odd": "3.50"},
                                        {"value": "Away", "odd": "4.60"},
                                    ],
                                },
                                {
                                    "name": "Goals Over/Under",
                                    "values": [
                                        {"value": "Over 3.5", "odd": "2.20"},
                                        {"value": "Under 3.5", "odd": "1.68"},
                                        {"value": "Over 2.5", "odd": "1.84"},
                                        {"value": "Under 2.5", "odd": "2.00"},
                                    ],
                                },
                                {
                                    "name": "Both Teams Score",
                                    "values": [
                                        {"value": "Yes", "odd": "1.70"},
                                        {"value": "No", "odd": "2.10"},
                                    ],
                                },
                            ],
                        }
                    ],
                }
            ]
        }

    monkeypatch.setattr(api_football_odds, "api_football_get", fake_api_football_get)

    result = collect_fixture_odds(api_football_match())

    assert result.warnings == [
        "API-Football supplied bookmaker odds as a live fallback for this fixture."
    ]
    assert len(result.snapshots) == 7
    assert {snapshot.market for snapshot in result.snapshots} == {"1x2", "totals", "btts"}
    totals = [snapshot for snapshot in result.snapshots if snapshot.market == "totals"]
    assert len(totals) == 2
    assert {snapshot.lineValue for snapshot in totals} == {2.5}


def test_collect_fixture_odds_surfaces_odds_endpoint_source_health_when_empty(monkeypatch) -> None:
    monkeypatch.setenv("API_FOOTBALL_KEY", "api-key")
    monkeypatch.setattr(
        api_football_odds,
        "api_football_get",
        lambda path, params, *, api_key: {"response": []},
    )

    result = collect_fixture_odds(api_football_match())

    assert result.snapshots == []
    assert "API-Football did not return usable pre-match odds for fixture 70001." in result.warnings
    assert len(result.sourceHealth) == 1
    assert result.sourceHealth[0].provider == "api-football"
    assert result.sourceHealth[0].endpoint == "odds"
    assert result.sourceHealth[0].status == "degraded"


def test_collect_odds_uses_api_football_before_openai_when_live_markets_are_incomplete(
    monkeypatch,
) -> None:
    request = InternalScrapeRequest.model_validate(
        {
            "jobId": "job-1",
            "matchId": "api-football:70001",
            "targets": [],
            "match": api_football_match().model_dump(mode="json"),
        }
    )

    monkeypatch.setattr(odds, "ODDS_ADAPTERS", {})
    monkeypatch.setattr(
        odds,
        "collect_event_odds",
        lambda match, *, phase="live": OddsApiResult(
            snapshots=[
                build_snapshot("1x2", "home", 1.8),
                build_snapshot("1x2", "draw", 3.5),
                build_snapshot("1x2", "away", 4.6),
            ],
            warnings=["The Odds API returned incomplete market coverage for totals, btts; manual odds entry may be required."],
        ),
    )
    monkeypatch.setattr(
        odds,
        "collect_fixture_odds",
        lambda match, *, fixture_id_override=None: api_football_odds.ApiFootballOddsResult(
            snapshots=[
                build_snapshot("totals", "over", 1.84, 2.5),
                build_snapshot("totals", "under", 2.0, 2.5),
                build_snapshot("btts", "yes", 1.7),
                build_snapshot("btts", "no", 2.1),
            ],
            warnings=["API-Football supplied bookmaker odds as a live fallback for this fixture."],
        ),
    )

    def should_not_run(_match):
        raise AssertionError("OpenAI live-odds fallback should not run once API-Football completes coverage.")

    monkeypatch.setattr(odds, "collect_live_odds", should_not_run)

    payload = odds.collect_odds(request)

    assert {snapshot.market for snapshot in payload.snapshots} == {"1x2", "totals", "btts"}
    assert "API-Football supplied bookmaker odds as a live fallback for this fixture." in payload.warnings


def test_collect_odds_uses_mapped_api_football_fixture_for_non_primary_matches(
    monkeypatch,
) -> None:
    request = InternalScrapeRequest.model_validate(
        {
            "jobId": "job-2",
            "matchId": "football-data:538097",
            "targets": [],
            "match": {
                **api_football_match().model_dump(mode="json"),
                "matchId": "football-data:538097",
                "source": {
                    "provider": "football-data",
                    "externalMatchId": "538097",
                    "lastSyncedAt": "2026-04-10T17:00:00Z",
                    "dataState": "fresh",
                },
            },
            "providerContext": {
                "sources": [
                    {
                        "provider": "football-data",
                        "externalMatchId": "538097",
                        "lastSyncedAt": "2026-04-10T17:00:00Z",
                        "dataState": "fresh",
                    },
                    {
                        "provider": "api-football",
                        "externalMatchId": "70001",
                        "lastSyncedAt": "2026-04-10T17:05:00Z",
                        "dataState": "fresh",
                        "coverage": {"odds": True},
                    },
                ],
                "teamSeasonMetrics": [],
                "lineupHistory": {"home": [], "away": []},
            },
        }
    )

    monkeypatch.setattr(odds, "ODDS_ADAPTERS", {})
    monkeypatch.setattr(
        odds,
        "collect_event_odds",
        lambda match, *, phase="live": OddsApiResult(
            snapshots=[
                build_snapshot("1x2", "home", 1.8),
                build_snapshot("1x2", "draw", 3.5),
                build_snapshot("1x2", "away", 4.6),
            ],
            warnings=["The Odds API returned incomplete market coverage for totals, btts; manual odds entry may be required."],
        ),
    )

    def fake_collect_fixture_odds(match, *, fixture_id_override=None):
        assert match.source.provider == "football-data"
        assert fixture_id_override == "70001"
        return api_football_odds.ApiFootballOddsResult(
            snapshots=[
                build_snapshot("totals", "over", 1.84, 2.5),
                build_snapshot("totals", "under", 2.0, 2.5),
                build_snapshot("btts", "yes", 1.7),
                build_snapshot("btts", "no", 2.1),
            ],
            warnings=["API-Football supplied bookmaker odds as a live fallback for this fixture."],
        )

    monkeypatch.setattr(odds, "collect_fixture_odds", fake_collect_fixture_odds)

    def should_not_run(_match):
        raise AssertionError("OpenAI live-odds fallback should not run for mapped API-Football fixtures.")

    monkeypatch.setattr(odds, "collect_live_odds", should_not_run)

    payload = odds.collect_odds(request)

    assert {snapshot.market for snapshot in payload.snapshots} == {"1x2", "totals", "btts"}
    assert "API-Football supplied bookmaker odds as a live fallback for this fixture." in payload.warnings

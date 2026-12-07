from scraper_app.models import InternalScrapeRequest
from scraper_app.services import provider_intelligence


def build_request(kickoff_at: str) -> InternalScrapeRequest:
    return InternalScrapeRequest.model_validate(
        {
            "jobId": "job-1",
            "matchId": "api-football:1394691",
            "targets": [],
            "match": {
                "matchId": "api-football:1394691",
                "kickoffAt": kickoff_at,
                "kickoffTimezone": "UTC",
                "league": "Turkish League",
                "leagueId": "203",
                "country": "Turkey",
                "season": 2025,
                "status": "NS",
                "venue": "Example Ground",
                "venueCity": "Kayseri",
                "venueCountry": "Turkey",
                "referee": "Ref A",
                "homeTeam": {"id": "1001", "name": "Kayserispor"},
                "awayTeam": {"id": "611", "name": "Fenerbahce"},
                "source": {
                    "provider": "api-football",
                    "externalMatchId": "1394691",
                    "lastSyncedAt": "2026-04-10T18:00:00Z",
                    "dataState": "fresh",
                },
                "coverage": {
                    "baseData": "fresh",
                    "form": "fresh",
                },
                "form": [],
            },
            "providerContext": {
                "sources": [
                    {
                        "provider": "api-football",
                        "externalMatchId": "1394691",
                        "lastSyncedAt": "2026-04-10T18:00:00Z",
                        "dataState": "fresh",
                    }
                ],
                "teamSeasonMetrics": [],
                "lineupHistory": {"home": [], "away": []},
            },
        }
    )


def test_collect_provider_intelligence_skips_empty_lineup_warning_before_window(
    monkeypatch,
) -> None:
    monkeypatch.setattr(provider_intelligence, "configured_api_key", lambda: "api-key")
    monkeypatch.setattr(
        provider_intelligence,
        "api_football_get",
        lambda path, params, *, api_key: {"response": []},
    )

    result = provider_intelligence.collect_provider_intelligence(
        build_request("2099-04-11T17:00:00Z")
    )

    assert result is not None
    assert result.lineups == []
    assert not any("empty lineup response" in warning.lower() for warning in result.warnings)


def test_collect_provider_intelligence_warns_for_empty_lineups_close_to_kickoff(
    monkeypatch,
) -> None:
    monkeypatch.setattr(provider_intelligence, "configured_api_key", lambda: "api-key")
    monkeypatch.setattr(
        provider_intelligence,
        "api_football_get",
        lambda path, params, *, api_key: {"response": []},
    )

    result = provider_intelligence.collect_provider_intelligence(
        build_request("2020-04-10T17:00:00Z")
    )

    assert result is not None
    assert any("empty lineup response" in warning.lower() for warning in result.warnings)


def test_collect_provider_intelligence_warns_for_empty_injury_feed(
    monkeypatch,
) -> None:
    monkeypatch.setattr(provider_intelligence, "configured_api_key", lambda: "api-key")
    monkeypatch.setattr(
        provider_intelligence,
        "api_football_get",
        lambda path, params, *, api_key: {"response": []},
    )

    result = provider_intelligence.collect_provider_intelligence(
        build_request("2099-04-11T17:00:00Z")
    )

    assert result is not None
    assert any("no injury or suspension rows" in warning.lower() for warning in result.warnings)


def test_collect_provider_intelligence_includes_confirmed_xi_names(
    monkeypatch,
) -> None:
    monkeypatch.setattr(provider_intelligence, "configured_api_key", lambda: "api-key")

    def fake_get(path, params, *, api_key):
        if path == "/fixtures/lineups":
            return {
                "response": [
                    {
                        "team": {"id": 1001, "name": "Kayserispor"},
                        "formation": "4-2-3-1",
                        "startXI": [
                            {"player": {"name": "Starter One"}},
                            {"player": {"name": "Starter Two"}},
                        ],
                    }
                ]
            }
        return {"response": []}

    monkeypatch.setattr(provider_intelligence, "api_football_get", fake_get)

    result = provider_intelligence.collect_provider_intelligence(
        build_request("2099-04-11T17:00:00Z")
    )

    assert result is not None
    assert result.lineups
    assert "Starter One" in result.lineups[0].summary
    assert "Confirmed XI players: Starter One, Starter Two." in result.lineups[0].tacticalNotes


def test_collect_provider_intelligence_keeps_injuries_when_lineups_endpoint_degrades(
    monkeypatch,
) -> None:
    monkeypatch.setattr(provider_intelligence, "configured_api_key", lambda: "api-key")

    def fake_get(path, params, *, api_key):
        if path == "/fixtures/lineups":
            raise provider_intelligence.ApiFootballOddsError(
                "API-Football intelligence reported an error: lineups unavailable."
            )
        return {
            "response": [
                {
                    "team": {"id": 611, "name": "Fenerbahce"},
                    "player": {
                        "name": "Important Forward",
                        "position": "F",
                        "type": "Injured",
                        "reason": "Hamstring",
                    },
                }
            ]
        }

    monkeypatch.setattr(provider_intelligence, "api_football_get", fake_get)

    result = provider_intelligence.collect_provider_intelligence(
        build_request("2099-04-11T17:00:00Z")
    )

    assert result is not None
    assert result.awayAbsences
    assert result.awayAbsences[0].playerName == "Important Forward"
    assert any(item.endpoint == "lineups" for item in result.sourceHealth)
    assert not any(item.endpoint == "injuries" for item in result.sourceHealth)

from scraper_app.models import InternalScrapeRequest
from scraper_app.services.conservative_gap_fill import (
    collect_conservative_gap_fill,
    parse_oddalerts_xg_export,
    parse_open_topo_altitude,
    parse_overpass_venue,
    parse_understat_team_metrics,
    parse_uefa_lineups,
)


class FakeAccessPolicy:
    def __init__(self, payloads: dict[str, object]) -> None:
        self.payloads = payloads
        self.urls: list[str] = []

    def fetch_json(self, url: str):
        self.urls.append(url)
        value = self.payloads[url]
        return value

    def fetch_text(self, url: str):
        self.urls.append(url)

        class Response:
            body = str(self.payloads[url])

        return Response()


def test_parse_understat_team_metrics_handles_current_shape() -> None:
    payload = {
        "teams": {
            "1": {
                "title": "Arsenal",
                "history": [
                    {"xG": "2.0", "xGA": "0.8"},
                    {"xG": "1.6", "xGA": "1.2"},
                ],
            }
        }
    }

    assert parse_understat_team_metrics(payload) == [
        {
            "teamName": "Arsenal",
            "xgFor": 1.8,
            "xgAgainst": 1.0,
            "sampleSize": 2,
        }
    ]


def test_parse_oddalerts_export_supports_csv_shape() -> None:
    rows = parse_oddalerts_xg_export(
        "team,xgFor,xgAgainst,matches\nArsenal,1.91,0.84,21\nLiverpool,1.82,1.02,21\n"
    )

    assert rows[0]["teamName"] == "Arsenal"
    assert rows[0]["xgFor"] == 1.91
    assert rows[0]["sampleSize"] == 21


def test_parse_uefa_lineups_returns_confirmed_lineup_with_source_note() -> None:
    lineups = parse_uefa_lineups(
        {
            "lineups": [
                {
                    "teamName": "Arsenal FC",
                    "formation": "4-3-3",
                    "starters": ["Player One", "Player Two"],
                }
            ]
        },
        request=build_request(),
        source_url="https://www.uefa.com/api/lineups/fixture-1",
    )

    assert lineups[0].teamSide == "home"
    assert lineups[0].lineupConfidence == 0.94
    assert "Player One" in lineups[0].summary
    assert "Source: https://www.uefa.com/api/lineups/fixture-1" in lineups[0].tacticalNotes


def test_parse_venue_sources_handles_overpass_and_open_topo() -> None:
    overpass = parse_overpass_venue(
        {
            "elements": [
                {
                    "center": {"lat": 51.5549, "lon": -0.1084},
                    "tags": {"capacity": "60704", "surface": "grass"},
                }
            ]
        }
    )
    altitude = parse_open_topo_altitude({"results": [{"elevation": 42.25}]})

    assert overpass == {
        "latitude": 51.5549,
        "longitude": -0.1084,
        "capacity": 60704,
        "surface": "grass",
    }
    assert altitude == 42.25


def test_collect_conservative_gap_fill_is_disabled_by_default(monkeypatch) -> None:
    monkeypatch.delenv("ENABLE_CONSERVATIVE_SCRAPER_GAP_FILL", raising=False)
    result = collect_conservative_gap_fill(
        build_request(),
        need_xg=True,
        need_lineups=True,
        need_venue=True,
        access_policy=FakeAccessPolicy({}),  # type: ignore[arg-type]
    )

    assert result.xg_metrics == []
    assert result.lineups == []
    assert result.venue_context is None


def test_collect_conservative_gap_fill_uses_only_gap_targets(monkeypatch) -> None:
    monkeypatch.setenv("ENABLE_CONSERVATIVE_SCRAPER_GAP_FILL", "true")
    monkeypatch.setenv("UNDERSTAT_BASE_URL", "https://understat.com")
    understat_url = "https://understat.com/getLeagueData/EPL/2026"
    fake_policy = FakeAccessPolicy(
        {
            understat_url: {
                "teams": {
                    "1": {
                        "title": "Arsenal",
                        "history": [{"xG": "1.8", "xGA": "0.9"}],
                    },
                    "2": {
                        "title": "Liverpool",
                        "history": [{"xG": "1.7", "xGA": "1.1"}],
                    },
                }
            },
        }
    )

    result = collect_conservative_gap_fill(
        build_request(),
        need_xg=True,
        need_lineups=True,
        need_venue=False,
        access_policy=fake_policy,  # type: ignore[arg-type]
    )

    assert {metric.team_side for metric in result.xg_metrics} == {"home", "away"}
    assert {item.signal for item in result.source_evidence} == {"xg"}
    assert result.venue_context is None
    assert fake_policy.urls == [understat_url]


def build_request() -> InternalScrapeRequest:
    return InternalScrapeRequest.model_validate(
        {
            "jobId": "job-2",
            "matchId": "demo-local:premier-league-arsenal-liverpool",
            "targets": [],
            "match": {
                "matchId": "demo-local:premier-league-arsenal-liverpool",
                "kickoffAt": "2026-04-18T17:30:00Z",
                "kickoffTimezone": "UTC",
                "league": "Premier League",
                "leagueId": "39",
                "country": "England",
                "season": 2026,
                "status": "NS",
                "venue": "Emirates Stadium",
                "venueCity": "London",
                "venueCountry": "England",
                "referee": "Michael Oliver",
                "homeTeam": {"id": "arsenal", "name": "Arsenal"},
                "awayTeam": {"id": "liverpool", "name": "Liverpool"},
                "source": {
                    "provider": "api-football",
                    "externalMatchId": "demo-match-001",
                    "lastSyncedAt": "2026-03-27T00:09:11Z",
                    "dataState": "fresh",
                },
                "coverage": {
                    "baseData": "fresh",
                    "form": "fresh",
                },
                "form": [],
            },
            "providerContext": {
                "sources": [],
                "teamSeasonMetrics": [],
                "teamContext": {"home": None, "away": None},
                "lineupHistory": {"home": [], "away": []},
            },
        }
    )

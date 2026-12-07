from fastapi.testclient import TestClient

from scraper_app.main import app
from scraper_app.models import InternalScrapeRequest, MatchContext, OddsSnapshot
from scraper_app.services.openai_web_enrichment import (
    TeamNewsLineup,
    TeamNewsResult,
    TeamXgResult,
)
from scraper_app.services.provider_intelligence import ProviderIntelligenceResult
from scraper_app.services import local_intelligence
from scraper_app.services.intelligence import attach_travel_load
from scraper_app.services.local_intelligence import (
    build_snapshots,
    clear_local_intelligence_caches,
    validate_local_intelligence_files,
)
from scraper_app.services.odds_api import OddsApiResult


client = TestClient(app)


def enable_openai_fallback(monkeypatch) -> None:
    monkeypatch.setenv("ENABLE_WEB_INTELLIGENCE_FALLBACK", "true")


def test_health_endpoint() -> None:
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True}


def test_scrape_odds_returns_snapshots() -> None:
    response = client.post(
        "/internal/scrape/odds",
        json={
            "jobId": "job-1",
            "matchId": "api-football:1",
            "targets": ["bet365"],
            "match": {
                "matchId": "api-football:1",
                "kickoffAt": "2026-03-26T12:00:00Z",
                "kickoffTimezone": "UTC",
                "league": "Premier League",
                "leagueId": "39",
                "country": "England",
                "season": 2026,
                "status": "NS",
                "venue": "Example Ground",
                "venueCity": "London",
                "venueCountry": "England",
                "referee": "Ref A",
                "homeTeam": {"id": "1", "name": "Home FC"},
                "awayTeam": {"id": "2", "name": "Away FC"},
                "source": {
                    "provider": "api-football",
                    "externalMatchId": "1",
                    "lastSyncedAt": "2026-03-26T10:00:00Z",
                    "dataState": "fresh"
                },
                "coverage": {
                    "baseData": "fresh",
                    "form": "partial"
                },
                "form": []
            }
        },
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["provider"] == "scraper-service"
    assert len(payload["snapshots"]) == 7
    assert payload["dataState"] == "partial"
    assert any("derived odds prior" in warning for warning in payload["warnings"])


def test_scrape_intelligence_returns_structured_payload() -> None:
    response = client.post(
        "/internal/scrape/intelligence",
        json=demo_request_payload(),
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["provider"] == "scraper-service"
    assert payload["home"]["teamName"] == "Arsenal"
    assert payload["away"]["rotationRisk"] > 0
    assert any("Arsenal" in item for item in payload["lineups"])


def test_scrape_intelligence_keeps_api_football_prediction_comparison_advisory(
    monkeypatch,
) -> None:
    monkeypatch.delenv("ENABLE_WEB_INTELLIGENCE_FALLBACK", raising=False)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_provider_intelligence",
        lambda _request: None,
    )

    payload = demo_request_payload()
    payload["matchId"] = "football-data:unknown-profile"
    payload["match"]["matchId"] = "football-data:unknown-profile"
    payload["match"]["homeTeam"] = {"id": "home-1", "name": "Unknown Home"}
    payload["match"]["awayTeam"] = {"id": "away-1", "name": "Unknown Away"}
    payload["providerContext"] = {
        "sources": [
            {
                "provider": "api-football",
                "externalMatchId": "70001",
                "lastSyncedAt": "2026-04-10T17:00:00Z",
                "dataState": "fresh",
                "externalPrediction": {
                    "provider": "api-football",
                    "fixtureId": "70001",
                    "comparison": {
                        "att": {"home": "64%", "away": "36%"},
                        "def": {"home": "58%", "away": "42%"},
                        "goals": {"home": "61%", "away": "39%"},
                        "poisson_distribution": {"home": "55%", "away": "45%"},
                    },
                    "comparisonOnly": True,
                    "collectedAt": "2026-04-10T17:00:00Z",
                },
            }
        ],
        "teamSeasonMetrics": [],
        "teamContext": {"home": None, "away": None},
        "lineupHistory": {"home": [], "away": []},
    }

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert body["home"]["teamProfile"] == {
        "attackRating": 0.5,
        "defenseRating": 0.5,
        "tempoRating": 0.5,
        "aggressionRating": 0.5,
        "setPieceRating": 0.5,
        "crossingReliance": 0.5,
        "aerialReliance": 0.5,
        "shortPassingReliance": 0.5,
    }
    assert body["away"]["teamProfile"] == body["home"]["teamProfile"]
    assert not any("prediction comparison adjusted" in item for item in body["formNotes"])


def test_scrape_intelligence_merges_openai_team_news(monkeypatch) -> None:
    enable_openai_fallback(monkeypatch)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_team_news",
        lambda _match: TeamNewsResult(
            homeAbsences=[
                {
                    "playerName": "Bukayo Saka",
                    "position": "Winger",
                    "status": "doubtful",
                    "impactScore": 0.62,
                    "note": "BBC Sport: late fitness test."
                }
            ],
            lineups=[
                TeamNewsLineup(
                    teamSide="home",
                    summary="Arsenal: Saka faces a late test; Martinelli expected to start if needed.",
                    lineupConfidence=0.78,
                    rotationRisk=0.16,
                    tacticalNotes=["Expect Arsenal to protect the right side if Saka is limited."]
                )
            ],
            sourceDomains=["www.bbc.com"],
        ),
    )

    response = client.post("/internal/scrape/intelligence", json=demo_request_payload())

    assert response.status_code == 200
    payload = response.json()
    assert any("Bukayo Saka" in item for item in payload["injuries"])
    assert payload["home"]["lineupConfidence"] == 0.78
    assert payload["home"]["rotationRisk"] == 0.16
    assert any("BBC Sport" in item for item in payload["injuries"])
    assert any("www.bbc.com" in item for item in payload["formNotes"])


def test_scrape_intelligence_merges_live_xg(monkeypatch) -> None:
    enable_openai_fallback(monkeypatch)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_team_xg",
        lambda _match: TeamXgResult(
            homeXgFor=1.91,
            homeXgAgainst=0.84,
            awayXgFor=1.83,
            awayXgAgainst=0.96,
            sourceDomains=["footystats.org"],
        ),
    )

    response = client.post("/internal/scrape/intelligence", json=demo_request_payload())

    assert response.status_code == 200
    payload = response.json()
    assert payload["home"]["xgFor"] == 1.91
    assert payload["home"]["xgAgainst"] == 0.84
    assert payload["home"]["xgDiff"] == 1.07
    assert payload["home"]["xgSource"] == "parallel-search-deepseek"
    assert payload["away"]["xgFor"] == 1.83
    assert payload["away"]["xgAgainst"] == 0.96
    assert any("live xG" in item for item in payload["formNotes"])
    assert any("footystats.org" in item for item in payload["formNotes"])


def test_scrape_intelligence_reuses_preloaded_form_xg_without_web_enrichment(
    monkeypatch,
) -> None:
    def fail_collect_team_xg(_match):
        raise AssertionError("collect_team_xg should not run when both form snapshots already include xG.")

    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_team_xg",
        fail_collect_team_xg,
    )

    payload = demo_request_payload()
    payload["match"]["form"] = [
        {
            "teamId": "arsenal",
            "teamName": "Arsenal",
            "homeAwayFlag": "home",
            "last5Results": ["W", "W", "D", "W", "L"],
            "avgGoalsScored": 2.0,
            "avgGoalsConceded": 0.8,
            "strengthRating": 0.8,
            "xgFor": 1.94,
            "xgAgainst": 0.81,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
        {
            "teamId": "liverpool",
            "teamName": "Liverpool",
            "homeAwayFlag": "away",
            "last5Results": ["W", "D", "W", "W", "W"],
            "avgGoalsScored": 2.2,
            "avgGoalsConceded": 0.9,
            "strengthRating": 0.84,
            "xgFor": 2.01,
            "xgAgainst": 0.88,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
    ]

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert body["home"]["xgFor"] == 1.94
    assert body["home"]["xgAgainst"] == 0.81
    assert body["home"]["xgSource"] == "provider"
    assert body["away"]["xgFor"] == 2.01
    assert body["away"]["xgAgainst"] == 0.88
    assert body["away"]["xgSource"] == "provider"
    assert any(
        "Preloaded current-season xG was reused from the Node sync layer." == item
        for item in body["formNotes"]
    )


def test_scrape_intelligence_surfaces_openai_degradation_warnings(monkeypatch) -> None:
    enable_openai_fallback(monkeypatch)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_team_xg",
        lambda _match: TeamXgResult(
            warnings=["Current-season xG evidence was incomplete for one or both teams."],
            sourceDomains=["understat.com"],
        ),
    )
    response = client.post("/internal/scrape/intelligence", json=demo_request_payload())

    assert response.status_code == 200
    payload = response.json()
    assert payload["dataState"] == "partial"
    assert "Current-season xG evidence was incomplete for one or both teams." in payload["warnings"]
    assert any("Live xG sources: understat.com." == item for item in payload["formNotes"])


def test_scrape_intelligence_marks_missing_required_xg_partial_despite_informational_warnings(
    monkeypatch,
) -> None:
    enable_openai_fallback(monkeypatch)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_team_xg",
        lambda _match: TeamXgResult(
            warnings=[
                "Data access blocked (403) for primary sources; current-season per-match xG/xGA values could not be retrieved from trusted sources in this session."
            ],
            sourceDomains=["fbref.com"],
        ),
    )
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_team_news",
        lambda _match: TeamNewsResult(
            warnings=[
                "No reliable, date-stamped injury/suspension or lineup information found for Arsenal or Liverpool specific to the 18 Apr 2026 kickoff window.",
                "Fixture schedule confirms 18 Apr 2026 17:30 UTC kickoff (Arsenal v Liverpool) per Premier League announcements; no corroborated injury updates linked to this exact fixture time were found in trusted sources.",
                "Injury/suspension news dated Apr 6-7, 2026; latest official club/press updates should be checked 24-48 hours pre-match.",
                "Absences limited to reliable reports; some details may be provisional pending final squad announcement.",
            ],
            sourceDomains=["www.bbc.com"],
        ),
    )

    response = client.post("/internal/scrape/intelligence", json=demo_request_payload())

    assert response.status_code == 200
    payload = response.json()
    assert payload["dataState"] == "partial"
    assert any("Required current-season xG coverage is missing" in item for item in payload["warnings"])


def test_scrape_intelligence_does_not_merge_model_derived_team_context(monkeypatch) -> None:
    enable_openai_fallback(monkeypatch)

    def should_not_run(_match):
        raise AssertionError("Model-derived team-context scores must stay out of prediction inputs.")

    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_context", should_not_run)

    payload = demo_request_payload()
    payload["matchId"] = "football-data:538097"
    payload["match"]["matchId"] = "football-data:538097"
    payload["match"]["homeTeam"] = {"id": "Arsenal FC", "name": "Arsenal FC"}
    payload["match"]["awayTeam"] = {"id": "AFC Bournemouth", "name": "AFC Bournemouth"}

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert not any("Live team-context sources" in item for item in body["formNotes"])


def test_scrape_intelligence_keeps_provider_profiles_even_when_some_fields_are_low_confidence(
    monkeypatch,
) -> None:
    enable_openai_fallback(monkeypatch)

    def should_not_run(_match):
        raise AssertionError("OpenAI team-context should not replace provider team profiles.")

    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_context", should_not_run)

    payload = demo_request_payload()
    payload["providerContext"] = {
        "teamSeasonMetrics": [
            {
                "teamSide": "home",
                "teamId": "arsenal",
                "teamName": "Arsenal",
                "xgFor": 1.94,
                "xgAgainst": 0.81,
                "sampleSize": 28,
                "source": "understat-cache",
                "syncedAt": "2026-04-10T12:00:00Z",
                "teamProfile": {
                    "attackRating": 0.82,
                    "defenseRating": 0.77,
                    "tempoRating": 0.3,
                    "aggressionRating": 0.28,
                    "setPieceRating": 0.3,
                    "crossingReliance": 0.5,
                    "aerialReliance": 0.5,
                    "shortPassingReliance": 0.5,
                },
            },
            {
                "teamSide": "away",
                "teamId": "liverpool",
                "teamName": "Liverpool",
                "xgFor": 2.01,
                "xgAgainst": 0.88,
                "sampleSize": 28,
                "source": "understat-cache",
                "syncedAt": "2026-04-10T12:00:00Z",
                "teamProfile": {
                    "attackRating": 0.84,
                    "defenseRating": 0.74,
                    "tempoRating": 0.3,
                    "aggressionRating": 0.28,
                    "setPieceRating": 0.3,
                    "crossingReliance": 0.5,
                    "aerialReliance": 0.5,
                    "shortPassingReliance": 0.5,
                },
            },
        ],
        "teamContext": {"home": None, "away": None},
        "lineupHistory": {"home": [], "away": []},
        "sources": [],
    }

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert body["home"]["teamProfile"]["attackRating"] == 0.82
    assert body["home"]["teamProfile"]["defenseRating"] == 0.77
    assert body["home"]["teamProfile"]["tempoRating"] == 0.3
    assert body["home"]["teamProfile"]["aggressionRating"] == 0.28
    assert body["home"]["teamProfile"]["setPieceRating"] == 0.3
    assert body["home"]["teamProfile"]["crossingReliance"] == 0.5
    assert body["away"]["teamProfile"]["attackRating"] == 0.84
    assert body["away"]["teamProfile"]["tempoRating"] == 0.3
    assert body["away"]["teamProfile"]["aggressionRating"] == 0.28
    assert body["away"]["teamProfile"]["setPieceRating"] == 0.3
    assert any("Structured season team-profile ratings were reused" in item for item in body["formNotes"])


def test_scrape_intelligence_skips_openai_when_provider_backed_inputs_are_available(
    monkeypatch,
) -> None:
    monkeypatch.delenv("ENABLE_WEB_INTELLIGENCE_FALLBACK", raising=False)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_provider_intelligence",
        lambda _request: ProviderIntelligenceResult(
            homeAbsences=[
                {
                    "playerName": "Bukayo Saka",
                    "position": "Winger",
                    "status": "doubtful",
                    "impactScore": 0.62,
                    "sourceImpactScore": 0.62,
                    "note": "API-Football injury feed.",
                }
            ],
            lineups=[
                TeamNewsLineup(
                    teamSide="home",
                    summary="Arsenal: confirmed lineup via API-Football.",
                    lineupConfidence=0.92,
                    rotationRisk=0.08,
                    tacticalNotes=["Confirmed starting XI captured from API-Football."],
                )
            ],
            provenance=["api-football:lineups", "api-football:injuries"],
        ),
    )

    def should_not_run(_match):
        raise AssertionError("OpenAI intelligence fallback should stay disabled by default.")

    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_context", should_not_run)
    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_xg", should_not_run)
    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_news", should_not_run)

    payload = demo_request_payload()
    payload["providerContext"] = {
        "sources": [
            {
                "provider": "api-football",
                "externalMatchId": "70001",
                "lastSyncedAt": "2026-04-10T17:00:00Z",
                "dataState": "fresh",
                "coverage": {
                    "lineups": True,
                    "injuries": True,
                    "statistics": True,
                },
            }
        ],
        "teamSeasonMetrics": [
            {
                "teamSide": "home",
                "teamId": "arsenal",
                "teamName": "Arsenal",
                "xgFor": 1.94,
                "xgAgainst": 0.81,
                "sampleSize": 28,
                "source": "understat-cache",
                "syncedAt": "2026-04-10T12:00:00Z",
            },
            {
                "teamSide": "away",
                "teamId": "liverpool",
                "teamName": "Liverpool",
                "xgFor": 2.01,
                "xgAgainst": 0.88,
                "sampleSize": 28,
                "source": "understat-cache",
                "syncedAt": "2026-04-10T12:00:00Z",
            },
        ],
        "lineupHistory": {
            "home": [
                {
                    "teamSide": "home",
                    "playerName": "Martin Odegaard",
                    "position": "M",
                    "started": True,
                    "minutesPlayed": 90,
                    "matchDate": "2026-04-05T15:30:00Z",
                    "matchId": "api-football:69990",
                    "source": "api-football",
                }
            ],
            "away": [
                {
                    "teamSide": "away",
                    "playerName": "Virgil van Dijk",
                    "position": "D",
                    "started": True,
                    "minutesPlayed": 90,
                    "matchDate": "2026-04-06T18:00:00Z",
                    "matchId": "api-football:69991",
                    "source": "api-football",
                }
            ],
        },
        "teamContext": {
            "home": {
                "teamSide": "home",
                "teamId": "arsenal",
                "teamName": "Arsenal",
                "tablePosition": 1,
                "points": 76,
                "matchesPlayed": 34,
                "motivation": 1.3,
                "competitionState": {
                    "tablePosition": 1,
                    "points": 76,
                    "matchesPlayed": 34,
                    "gamesRemaining": 4,
                    "pointsToTitle": 0,
                    "pointsToEurope": 0,
                    "pointsToSafety": 0,
                    "pressureType": "title",
                    "mustWinIndex": 0.92,
                    "deadRubber": False,
                    "rotationIncentive": 0.02,
                },
            },
            "away": None,
        },
    }

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert body["home"]["xgFor"] == 1.94
    assert body["away"]["xgAgainst"] == 0.88
    assert body["home"]["xgSource"] == "understat-cache"
    assert body["home"]["lineupConfidence"] >= 0.92
    assert body["home"]["motivation"] == 1.3
    assert body["home"]["competitionState"]["pressureType"] == "title"
    assert any("Bukayo Saka" in item for item in body["injuries"])
    assert any("Provider-backed intelligence" in item for item in body["formNotes"])
    assert any("Stored lineup-history" in item for item in body["formNotes"])


def test_enabled_openai_fallback_skips_redundant_provider_backed_calls(
    monkeypatch,
) -> None:
    enable_openai_fallback(monkeypatch)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_provider_intelligence",
        lambda _request: ProviderIntelligenceResult(
            homeAbsences=[
                {
                    "playerName": "Bukayo Saka",
                    "position": "Winger",
                    "status": "doubtful",
                    "impactScore": 0.62,
                    "note": "API-Football injury feed.",
                }
            ],
            lineups=[
                TeamNewsLineup(
                    teamSide="home",
                    summary="Arsenal: confirmed lineup via API-Football.",
                    lineupConfidence=0.92,
                    rotationRisk=0.08,
                    tacticalNotes=["Confirmed starting XI captured from API-Football."],
                )
            ],
            provenance=["api-football:lineups", "api-football:injuries"],
        ),
    )

    def should_not_run(_match):
        raise AssertionError("OpenAI data fallback should not run when provider-backed inputs are complete.")

    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_context", should_not_run)
    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_xg", should_not_run)
    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_news", should_not_run)

    payload = demo_request_payload()
    payload["match"]["form"] = [
        {
            "teamId": "arsenal",
            "teamName": "Arsenal",
            "homeAwayFlag": "home",
            "last5Results": ["W", "W", "D", "W", "L"],
            "avgGoalsScored": 2.0,
            "avgGoalsConceded": 0.8,
            "strengthRating": 0.8,
            "xgFor": 1.94,
            "xgAgainst": 0.81,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
        {
            "teamId": "liverpool",
            "teamName": "Liverpool",
            "homeAwayFlag": "away",
            "last5Results": ["W", "D", "W", "W", "W"],
            "avgGoalsScored": 2.2,
            "avgGoalsConceded": 0.9,
            "strengthRating": 0.84,
            "xgFor": 2.01,
            "xgAgainst": 0.88,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
    ]
    payload["providerContext"] = provider_context_with_complete_api_football_inputs()

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert any("Bukayo Saka" in item for item in body["injuries"])
    assert body["home"]["lineupConfidence"] >= 0.92
    assert body["home"]["teamProfile"]["attackRating"] == 0.74
    assert any("Provider-backed intelligence" in item for item in body["formNotes"])


def test_enabled_openai_fallback_does_not_search_news_when_api_football_has_absences_without_lineups(
    monkeypatch,
) -> None:
    enable_openai_fallback(monkeypatch)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_provider_intelligence",
        lambda _request: ProviderIntelligenceResult(
            homeAbsences=[
                {
                    "playerName": "Bukayo Saka",
                    "position": "Winger",
                    "status": "doubtful",
                    "impactScore": 0.62,
                    "note": "API-Football injury feed.",
                }
            ],
            lineups=[],
            provenance=["api-football:injuries"],
        ),
    )

    def should_not_run(_match):
        raise AssertionError("OpenAI team-news should not run only because confirmed XI is unavailable.")

    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_news", should_not_run)
    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_context", should_not_run)
    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_xg", should_not_run)

    payload = demo_request_payload()
    payload["match"]["form"] = [
        {
            "teamId": "arsenal",
            "teamName": "Arsenal",
            "homeAwayFlag": "home",
            "last5Results": ["W", "W", "D", "W", "L"],
            "avgGoalsScored": 2.0,
            "avgGoalsConceded": 0.8,
            "strengthRating": 0.8,
            "xgFor": 1.94,
            "xgAgainst": 0.81,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
        {
            "teamId": "liverpool",
            "teamName": "Liverpool",
            "homeAwayFlag": "away",
            "last5Results": ["W", "D", "W", "W", "W"],
            "avgGoalsScored": 2.2,
            "avgGoalsConceded": 0.9,
            "strengthRating": 0.84,
            "xgFor": 2.01,
            "xgAgainst": 0.88,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
    ]
    payload["providerContext"] = provider_context_with_complete_api_football_inputs()

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert any("Bukayo Saka" in item for item in body["injuries"])
    assert not any("Live team-news sources" in item for item in body["formNotes"])


def test_enabled_openai_fallback_searches_news_when_api_football_injuries_are_blocked(
    monkeypatch,
) -> None:
    enable_openai_fallback(monkeypatch)
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_provider_intelligence",
        lambda _request: ProviderIntelligenceResult(
            warnings=[
                "API-Football intelligence reported an error: plan: Free plans do not have access to this season."
            ],
        ),
    )
    monkeypatch.setattr(
        "scraper_app.services.intelligence.collect_team_news",
        lambda _match: TeamNewsResult(
            homeAbsences=[
                {
                    "playerName": "Bukayo Saka",
                    "position": "Winger",
                    "status": "doubtful",
                    "impactScore": 0.62,
                    "note": "BBC Sport pre-match update.",
                }
            ],
            sourceDomains=["bbc.com"],
        ),
    )

    def should_not_run(_match):
        raise AssertionError("Only team-news fallback should run for provider injury gaps.")

    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_context", should_not_run)
    monkeypatch.setattr("scraper_app.services.intelligence.collect_team_xg", should_not_run)

    payload = demo_request_payload()
    payload["match"]["form"] = [
        {
            "teamId": "arsenal",
            "teamName": "Arsenal",
            "homeAwayFlag": "home",
            "last5Results": ["W", "W", "D", "W", "L"],
            "avgGoalsScored": 2.0,
            "avgGoalsConceded": 0.8,
            "strengthRating": 0.8,
            "xgFor": 1.94,
            "xgAgainst": 0.81,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
        {
            "teamId": "liverpool",
            "teamName": "Liverpool",
            "homeAwayFlag": "away",
            "last5Results": ["W", "D", "W", "W", "W"],
            "avgGoalsScored": 2.2,
            "avgGoalsConceded": 0.9,
            "strengthRating": 0.84,
            "xgFor": 2.01,
            "xgAgainst": 0.88,
            "xgDiff": 1.13,
            "xgSource": "provider",
            "syncedAt": "2026-03-27T00:09:11Z",
            "provider": "demo-local",
            "dataState": "fresh",
        },
    ]
    payload["providerContext"] = provider_context_with_complete_api_football_inputs()

    response = client.post("/internal/scrape/intelligence", json=payload)

    assert response.status_code == 200
    body = response.json()
    assert any("Bukayo Saka" in item for item in body["injuries"])
    assert any("Live team-news sources: bbc.com." in item for item in body["formNotes"])


def test_team_profile_lookup_normalizes_common_club_suffixes() -> None:
    clear_local_intelligence_caches()
    normalized_match = app_request_context(model_match_id="demo-local:missing-match")
    normalized_match.homeTeam.id = "Arsenal FC"
    normalized_match.homeTeam.name = "Arsenal FC"
    normalized_match.awayTeam.id = "Liverpool FC"
    normalized_match.awayTeam.name = "Liverpool FC"

    home_snapshot, away_snapshot, warnings, has_match_specific = build_snapshots(
        match=normalized_match
    )

    assert has_match_specific is False
    assert home_snapshot.teamProfile.attackRating == 0.82
    assert away_snapshot.teamProfile.attackRating == 0.84
    assert not any("No local team profile was found for Arsenal FC" in warning for warning in warnings)


def test_scrape_odds_prefers_the_odds_api_live_markets(monkeypatch) -> None:
    monkeypatch.setattr(
        "scraper_app.services.odds.collect_event_odds",
        lambda _match, phase="live": OddsApiResult(
            snapshots=[
                OddsSnapshot(source="the-odds-api:bet365", bookmaker="Bet365", market="1x2", selection="home", phase="live", oddsValue=2.18, impliedProbability=0.4587, capturedAt="2026-04-18T17:00:00Z"),
                OddsSnapshot(source="the-odds-api:bet365", bookmaker="Bet365", market="1x2", selection="draw", phase="live", oddsValue=3.42, impliedProbability=0.2924, capturedAt="2026-04-18T17:00:00Z"),
                OddsSnapshot(source="the-odds-api:bet365", bookmaker="Bet365", market="1x2", selection="away", phase="live", oddsValue=3.51, impliedProbability=0.2849, capturedAt="2026-04-18T17:00:00Z"),
                OddsSnapshot(source="the-odds-api:bet365", bookmaker="Bet365", market="totals", selection="over", phase="live", lineValue=2.5, oddsValue=1.93, impliedProbability=0.5181, capturedAt="2026-04-18T17:00:00Z"),
                OddsSnapshot(source="the-odds-api:bet365", bookmaker="Bet365", market="totals", selection="under", phase="live", lineValue=2.5, oddsValue=1.95, impliedProbability=0.5128, capturedAt="2026-04-18T17:00:00Z"),
                OddsSnapshot(source="the-odds-api:bet365", bookmaker="Bet365", market="btts", selection="yes", phase="live", oddsValue=1.74, impliedProbability=0.5747, capturedAt="2026-04-18T17:00:00Z"),
                OddsSnapshot(source="the-odds-api:bet365", bookmaker="Bet365", market="btts", selection="no", phase="live", oddsValue=2.03, impliedProbability=0.4926, capturedAt="2026-04-18T17:00:00Z"),
            ],
            warnings=[],
        ),
    )

    response = client.post("/internal/scrape/odds", json=demo_request_payload())

    assert response.status_code == 200
    payload = response.json()
    assert payload["dataState"] == "fresh"
    assert {item["selection"] for item in payload["snapshots"]} == {"home", "draw", "away", "over", "under", "yes", "no"}
    assert all(item["source"] == "the-odds-api:bet365" for item in payload["snapshots"])
    assert payload["warnings"] == []


def test_match_specific_local_intelligence_override() -> None:
    clear_local_intelligence_caches()
    home_snapshot, away_snapshot, warnings, has_match_specific = build_snapshots(
        match=app_request_context()
    )
    assert has_match_specific is True
    assert home_snapshot.restDays == 6
    assert away_snapshot.absences[0].impactScore >= away_snapshot.absences[1].impactScore
    assert {absence.playerName for absence in away_snapshot.absences} == {"Ibrahima Konate", "Curtis Jones"}
    assert warnings == []


def test_team_profile_fallback_when_match_specific_missing() -> None:
    clear_local_intelligence_caches()
    missing_match = app_request_context(model_match_id="demo-local:missing-match")
    home_snapshot, away_snapshot, warnings, has_match_specific = build_snapshots(
        match=missing_match
    )
    assert has_match_specific is False
    assert home_snapshot.teamProfile.attackRating == 0.82
    assert away_snapshot.teamProfile.attackRating == 0.84
    assert any("No match-specific local intelligence" in warning for warning in warnings)


def test_demo_team_profiles_do_not_leak_into_live_provider_matches() -> None:
    clear_local_intelligence_caches()
    live_match = app_request_context(model_match_id="football-data:arsenal-liverpool")
    live_match.source.provider = "football-data"
    live_match.source.externalMatchId = "arsenal-liverpool"

    home_snapshot, away_snapshot, _warnings, has_match_specific = build_snapshots(
        match=live_match
    )

    assert has_match_specific is False
    assert home_snapshot.teamProfile.model_dump() == {
        "attackRating": 0.5,
        "defenseRating": 0.5,
        "tempoRating": 0.5,
        "aggressionRating": 0.5,
        "setPieceRating": 0.5,
        "crossingReliance": 0.5,
        "aerialReliance": 0.5,
        "shortPassingReliance": 0.5,
    }
    assert away_snapshot.teamProfile == home_snapshot.teamProfile


def test_invalid_local_file_shape_raises(monkeypatch) -> None:
    clear_local_intelligence_caches()
    monkeypatch.setattr(
        local_intelligence,
        "load_json",
        lambda path: {"arsenal": {"attackRating": "bad"}},
    )

    try:
        validate_local_intelligence_files(
            team_profile_path="ignored-team-path.json",
            match_intelligence_path="ignored-match-path.json",
        )
    except ValueError as error:
        assert "invalid" in str(error).lower()
    else:
        raise AssertionError("Expected invalid local intelligence data to raise.")


def test_phase2_travel_load_missing_rest_does_not_create_congestion() -> None:
    payload = demo_request_payload()
    payload["providerContext"] = {
        "sources": [],
        "teamSeasonMetrics": [],
        "teamContext": {
            "home": {"teamSide": "home", "teamId": "arsenal", "teamName": "Arsenal"},
            "away": {"teamSide": "away", "teamId": "liverpool", "teamName": "Liverpool"},
        },
        "lineupHistory": {"home": [], "away": []},
    }

    request = InternalScrapeRequest.model_validate(payload)
    _home_snapshot, away_snapshot, _warnings, _has_specific = build_snapshots(request.match)
    away_snapshot = away_snapshot.model_copy(update={"restDays": None})
    loaded = attach_travel_load(away_snapshot, request, "away")

    assert loaded.travelLoad is not None
    assert loaded.travelLoad.congestionIndex == 0
    assert loaded.travelLoad.matchesLast7Days == 1
    assert loaded.travelLoad.matchesLast14Days == 2
    assert loaded.travelLoad.distanceKm > 250
    assert loaded.travelLoad.timeZonesCrossed is not None
    assert loaded.travelLoad.eastwardHours is not None
    assert loaded.travelLoad.eastwardHours > 0


def test_phase2_travel_load_timezone_fields_stay_missing_without_coordinates() -> None:
    payload = demo_request_payload()
    payload["match"]["venueCity"] = "Unknown City"
    payload["providerContext"] = {
        "sources": [],
        "teamSeasonMetrics": [],
        "teamContext": {
            "home": {"teamSide": "home", "teamId": "arsenal", "teamName": "Arsenal"},
            "away": {"teamSide": "away", "teamId": "unknown", "teamName": "Unknown FC"},
        },
        "lineupHistory": {"home": [], "away": []},
    }

    request = InternalScrapeRequest.model_validate(payload)
    _home_snapshot, away_snapshot, _warnings, _has_specific = build_snapshots(request.match)
    loaded = attach_travel_load(away_snapshot, request, "away")

    assert loaded.travelLoad is not None
    assert loaded.travelLoad.timeZonesCrossed is None
    assert loaded.travelLoad.eastwardHours is None


def demo_request_payload() -> dict:
    return {
        "jobId": "job-2",
        "matchId": "demo-local:premier-league-arsenal-liverpool",
        "targets": ["bet365"],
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
                "provider": "demo-local",
                "externalMatchId": "demo-match-001",
                "lastSyncedAt": "2026-03-27T00:09:11Z",
                "dataState": "fresh"
            },
            "coverage": {
                "baseData": "fresh",
                "form": "fresh"
            },
            "form": [
                {
                    "teamId": "arsenal",
                    "teamName": "Arsenal",
                    "homeAwayFlag": "home",
                    "last5Results": ["W", "W", "D", "W", "L"],
                    "avgGoalsScored": 2.0,
                    "avgGoalsConceded": 0.8,
                    "strengthRating": 0.8,
                    "syncedAt": "2026-03-27T00:09:11Z",
                    "provider": "demo-local",
                    "dataState": "fresh"
                }
            ]
        }
    }


def provider_context_with_complete_api_football_inputs() -> dict:
    return {
        "sources": [
            {
                "provider": "api-football",
                "externalMatchId": "70001",
                "lastSyncedAt": "2026-04-10T17:00:00Z",
                "dataState": "fresh",
                "coverage": {
                    "lineups": True,
                    "injuries": True,
                    "statistics": True,
                },
            }
        ],
        "teamSeasonMetrics": [
            {
                "teamSide": "home",
                "teamId": "arsenal",
                "teamName": "Arsenal",
                "xgFor": 0,
                "xgAgainst": 0,
                "sampleSize": 28,
                "source": "api-football-team-statistics",
                "syncedAt": "2026-04-10T12:00:00Z",
                "teamProfile": {
                    "attackRating": 0.74,
                    "defenseRating": 0.69,
                    "tempoRating": 0.61,
                    "aggressionRating": 0.44,
                    "setPieceRating": 0.52,
                    "crossingReliance": 0.46,
                    "aerialReliance": 0.48,
                    "shortPassingReliance": 0.64,
                },
            },
            {
                "teamSide": "away",
                "teamId": "liverpool",
                "teamName": "Liverpool",
                "xgFor": 0,
                "xgAgainst": 0,
                "sampleSize": 28,
                "source": "api-football-team-statistics",
                "syncedAt": "2026-04-10T12:00:00Z",
                "teamProfile": {
                    "attackRating": 0.77,
                    "defenseRating": 0.71,
                    "tempoRating": 0.63,
                    "aggressionRating": 0.45,
                    "setPieceRating": 0.55,
                    "crossingReliance": 0.43,
                    "aerialReliance": 0.5,
                    "shortPassingReliance": 0.66,
                },
            },
        ],
        "teamContext": {
            "home": {
                "teamSide": "home",
                "teamId": "arsenal",
                "teamName": "Arsenal",
                "restDays": 6,
                "motivation": 1.2,
            },
            "away": {
                "teamSide": "away",
                "teamId": "liverpool",
                "teamName": "Liverpool",
                "restDays": 5,
                "motivation": 1.1,
            },
        },
        "lineupHistory": {"home": [], "away": []},
    }


def app_request_context(model_match_id: str = "demo-local:premier-league-arsenal-liverpool"):
    payload = demo_request_payload()
    payload["matchId"] = model_match_id
    payload["match"]["matchId"] = model_match_id
    return MatchContext.model_validate(payload["match"])

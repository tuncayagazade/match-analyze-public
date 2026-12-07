from datetime import date

from scraper_app.models import MatchContext
from scraper_app.services import openai_web_enrichment as enrichment_module
from scraper_app.services.openai_web_enrichment import (
    _build_parallel_search_payload,
    _parse_domains,
    _run_parallel_search,
    collect_referee_profile,
    collect_live_odds,
    collect_team_context,
    collect_team_news,
    collect_team_xg,
    filter_fixture_tracker_results,
    filter_team_news_warnings,
    filter_transfermarkt_warnings,
)


class FakeResponse:
    def __init__(self, payload: dict, *, output_text: str = "") -> None:
        self._payload = payload
        self.output_text = output_text

    def model_dump(self) -> dict:
        return self._payload


class FakeResponsesApi:
    def __init__(self, response: FakeResponse) -> None:
        self._response = response
        self.last_kwargs: dict | None = None

    def create(self, **kwargs):
        self.last_kwargs = kwargs
        return self._response


class FakeParallelSearchApi:
    def __init__(self, responses) -> None:
        self._responses = list(responses) if isinstance(responses, list) else [responses]
        self.calls = 0
        self.last_kwargs: dict | None = None

    def create(self, **kwargs):
        self.last_kwargs = kwargs
        response = self._responses[min(self.calls, len(self._responses) - 1)]
        self.calls += 1
        payload = response.model_dump()
        urls: list[str] = []
        for source in payload.get("sources", []):
            if isinstance(source, dict) and source.get("url"):
                urls.append(source["url"])
        for output_item in payload.get("output", []):
            if not isinstance(output_item, dict) or output_item.get("type") != "web_search_call":
                continue
            action = output_item.get("action", {})
            for source in action.get("sources", []) if isinstance(action, dict) else []:
                if isinstance(source, dict) and source.get("url"):
                    urls.append(source["url"])
        if not urls:
            urls = ["https://untrusted.invalid/no-citation"]
        return {
            "results": [
                {"url": url, "title": "Test source", "excerpts": ["Test evidence"]}
                for url in urls
            ],
            "warnings": [],
        }


class FakeClient:
    def __init__(self, response: FakeResponse) -> None:
        self.responses = FakeResponsesApi(response)
        self.parallel_search = FakeParallelSearchApi(response)


def demo_match() -> MatchContext:
    return MatchContext.model_validate(
        {
            "matchId": "demo-local:arsenal-bournemouth",
            "kickoffAt": "2026-03-31T17:15:00Z",
            "kickoffTimezone": "UTC",
            "league": "Premier League",
            "leagueId": "39",
            "country": "England",
            "season": 2026,
            "status": "NS",
            "venue": "Emirates Stadium",
            "venueCity": "London",
            "venueCountry": "England",
            "referee": "Ref A",
            "homeTeam": {"id": "arsenal", "name": "Arsenal FC"},
            "awayTeam": {"id": "bournemouth", "name": "AFC Bournemouth"},
            "source": {
                "provider": "demo-local",
                "externalMatchId": "1",
                "lastSyncedAt": "2026-03-31T16:00:00Z",
                "dataState": "fresh",
            },
            "coverage": {
                "baseData": "fresh",
                "form": "fresh",
            },
            "form": [],
        }
    )


def test_collect_referee_profile_parses_cited_numeric_fields(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"referee":"Ref A","sampleSize":12,'
                                '"foulsPerMatch":25.4,"cardsPerMatch":4.8,'
                                '"yellowCardsPerMatch":4.4,"redCardsPerMatch":0.2,'
                                '"penaltiesPerMatch":0.25,"varMomentsPerMatch":0.5,'
                                '"homePenaltyShare":null,"homeFoulDifferential":null,'
                                '"homeCardDifferential":null,"warnings":["home splits unavailable"],'
                                '"sourceDomains":["www.worldfootball.net"],'
                                '"sourceUrls":["https://www.worldfootball.net/referee/ref-a/"]}'
                            ),
                        }
                    ],
                },
                {
                    "type": "web_search_call",
                    "action": {
                        "sources": [
                            {"url": "https://www.worldfootball.net/referee/ref-a/"}
                        ]
                    },
                },
            ],
        }
    )

    result = collect_referee_profile(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.sampleSize == 12
    assert result.cardsPerMatch == 4.8
    assert result.redCardsPerMatch == 0.2
    assert result.sourceUrls == ["https://www.worldfootball.net/referee/ref-a/"]
    assert "home splits unavailable." in result.warnings


def test_collect_referee_profile_rejects_uncited_empty_payload(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"referee":"Ref A","sampleSize":0,'
                                '"foulsPerMatch":null,"cardsPerMatch":null,'
                                '"yellowCardsPerMatch":null,"redCardsPerMatch":null,'
                                '"penaltiesPerMatch":null,"varMomentsPerMatch":null,'
                                '"homePenaltyShare":null,"homeFoulDifferential":null,'
                                '"homeCardDifferential":null,"warnings":["no public stats"],'
                                '"sourceDomains":[],"sourceUrls":[]}'
                            ),
                        }
                    ],
                }
            ],
        }
    )

    result = collect_referee_profile(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.sampleSize == 0
    assert result.foulsPerMatch is None
    assert result.warnings == [
        "Web referee-profile enrichment did not return a usable result."
    ]


def test_collect_referee_profile_rejects_uncited_numeric_claims(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"referee":"Ref A","sampleSize":12,'
                                '"foulsPerMatch":25.4,"cardsPerMatch":4.8,'
                                '"yellowCardsPerMatch":4.4,"redCardsPerMatch":0.2,'
                                '"penaltiesPerMatch":0.25,"varMomentsPerMatch":0.5,'
                                '"homePenaltyShare":null,"homeFoulDifferential":null,'
                                '"homeCardDifferential":null,"warnings":[],'
                                '"sourceDomains":["www.worldfootball.net"],'
                                '"sourceUrls":["https://www.worldfootball.net/referee/ref-a/"]}'
                            ),
                        }
                    ],
                }
            ],
        }
    )

    result = collect_referee_profile(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.sampleSize == 0
    assert result.cardsPerMatch is None
    assert result.sourceUrls == []
    assert any("without web-source evidence" in warning for warning in result.warnings)


def test_collect_team_news_reports_incomplete_max_output_tokens(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "incomplete",
            "incomplete_details": {"reason": "max_output_tokens"},
            "output": [],
            "sources": [{"url": "https://www.bbc.com/sport/football"}],
        }
    )

    result = collect_team_news(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.warnings == [
        "DeepSeek team-news enrichment stopped before a final answer because max_output_tokens was reached."
    ]
    assert result.sourceDomains == ["bbc.com"]


def test_collect_team_news_retries_after_max_output_tokens(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    responses = [
        FakeResponse(
            {
                "status": "incomplete",
                "incomplete_details": {"reason": "max_output_tokens"},
                "output": [],
                "sources": [{"url": "https://www.bbc.com/sport/football"}],
            }
        ),
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"homeAbsences":[{"playerName":"Bukayo Saka","position":"Winger",'
                                    '"status":"doubtful","impactScore":0.62,"note":"BBC Sport"}],'
                                    '"awayAbsences":[],"lineups":[{"teamSide":"home","summary":"Saka late check",'
                                    '"lineupConfidence":0.64,"rotationRisk":0.18,"tacticalNotes":["Monitor wing minutes"]}],'
                                    '"warnings":[],"sourceDomains":["www.bbc.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.bbc.com/sport/football"}],
            }
        ),
    ]

    class SequencedResponsesApi:
        def __init__(self, queued_responses) -> None:
            self._queued_responses = list(queued_responses)
            self.calls = 0

        def create(self, **_kwargs):
            response = self._queued_responses[self.calls]
            self.calls += 1
            return response

    class SequencedClient:
        def __init__(self, queued_responses) -> None:
            self.responses = SequencedResponsesApi(queued_responses)
            self.parallel_search = FakeParallelSearchApi(queued_responses)

    client = SequencedClient(responses)
    result = collect_team_news(demo_match(), client=client)

    assert result is not None
    assert result.homeAbsences[0].playerName == "Bukayo Saka"
    assert result.homeAbsences[0].impactScore == 0.5
    assert result.lineups[0].teamSide == "home"
    assert result.lineups[0].lineupConfidence is None
    assert result.lineups[0].rotationRisk is None
    assert result.lineups[0].tacticalNotes == []
    assert result.warnings == []
    assert result.sourceDomains == ["bbc.com"]
    assert client.responses.calls == 2


def test_collect_team_news_uses_message_text_when_output_text_is_blank(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"homeAbsences":[{"playerName":"Bukayo Saka","position":"Winger",'
                                '"status":"doubtful","impactScore":0.62,"note":"BBC Sport"}],'
                                '"awayAbsences":[],"lineups":[],"warnings":[],"sourceDomains":["www.bbc.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://www.bbc.com/sport/football"}],
        }
    )

    result = collect_team_news(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.homeAbsences[0].playerName == "Bukayo Saka"
    assert result.sourceDomains == ["bbc.com"]


def test_collect_team_news_enriches_absences_with_transfermarkt_profiles(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    responses = [
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"homeAbsences":['
                                    '{"playerName":"Mykhaylo Mudryk","position":"Winger","status":"suspended","impactScore":0.25,"note":"FotMob"},'
                                    '{"playerName":"Reece James","position":"defender/midfield","status":"out","impactScore":0.20,"note":"FotMob"}'
                                    '],"awayAbsences":[],"lineups":[],"warnings":[],"sourceDomains":["www.fotmob.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.fotmob.com/match/example"}],
            }
        ),
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"players":['
                                    '{"teamSide":"home","playerName":"Mykhaylo Mudryk","seasonAppearances":3,'
                                    '"seasonMinutesPlayed":180,"marketValueEur":30000000,"playerMainPosition":"Winger","note":"Transfermarkt: long absence"},'
                                    '{"teamSide":"home","playerName":"Reece James","seasonAppearances":18,'
                                    '"seasonMinutesPlayed":1520,"marketValueEur":28000000,"playerMainPosition":"Right-Back","note":"Transfermarkt: current squad regular"}'
                                    '],"warnings":[],"sourceDomains":["www.transfermarkt.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.transfermarkt.com/player/example"}],
            }
        ),
    ]

    class SequencedResponsesApi:
        def __init__(self, queued_responses) -> None:
            self._queued_responses = list(queued_responses)
            self.calls = 0

        def create(self, **_kwargs):
            response = self._queued_responses[self.calls]
            self.calls += 1
            return response

    class SequencedClient:
        def __init__(self, queued_responses) -> None:
            self.responses = SequencedResponsesApi(queued_responses)
            self.parallel_search = FakeParallelSearchApi(queued_responses)

    result = collect_team_news(demo_match(), client=SequencedClient(responses))

    assert result is not None
    assert [absence.playerName for absence in result.homeAbsences] == [
        "Reece James",
        "Mykhaylo Mudryk",
    ]
    assert result.homeAbsences[0].keyPlayerTier == "important"
    assert result.homeAbsences[0].impactScore > result.homeAbsences[1].impactScore
    assert result.sourceDomains == ["fotmob.com", "transfermarkt.com"]


def test_collect_team_news_filters_generic_transfermarkt_methodology_warnings(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    responses = [
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"homeAbsences":['
                                    '{"playerName":"Mykhaylo Mudryk","position":"Winger","status":"suspended","impactScore":0.25,"note":"FotMob"}'
                                    '],"awayAbsences":[],"lineups":[],"warnings":[],"sourceDomains":["www.fotmob.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.fotmob.com/match/example"}],
            }
        ),
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"players":['
                                    '{"teamSide":"home","playerName":"Mykhaylo Mudryk","seasonAppearances":3,'
                                    '"seasonMinutesPlayed":180,"marketValueEur":30000000,"playerMainPosition":"Winger","note":"Transfermarkt: long absence"}'
                                    '],"warnings":['
                                    '"Data verified only for listed players on Transfermarkt",'
                                    '"Some fields may be incomplete or season-specific"'
                                    '],"sourceDomains":["www.transfermarkt.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.transfermarkt.com/player/example"}],
            }
        ),
    ]

    class SequencedResponsesApi:
        def __init__(self, queued_responses) -> None:
            self._queued_responses = list(queued_responses)
            self.calls = 0

        def create(self, **_kwargs):
            response = self._queued_responses[self.calls]
            self.calls += 1
            return response

    class SequencedClient:
        def __init__(self, queued_responses) -> None:
            self.responses = SequencedResponsesApi(queued_responses)
            self.parallel_search = FakeParallelSearchApi(queued_responses)

    result = collect_team_news(demo_match(), client=SequencedClient(responses))

    assert result is not None
    assert result.warnings == []
    assert result.sourceDomains == ["fotmob.com", "transfermarkt.com"]


def test_filter_transfermarkt_warnings_removes_generic_methodology_caveats() -> None:
    assert filter_transfermarkt_warnings(
        [
            "Data verified only for listed players on Transfermarkt",
            "Some fields may be incomplete or season-specific",
            "Only Elche Fort data verified on Transfermarkt 25/26 season.",
            "OpenAI Transfermarkt absence enrichment hit max output tokens before finishing.",
        ]
    ) == ["OpenAI Transfermarkt absence enrichment hit max output tokens before finishing."]


def test_collect_team_news_requests_four_parallel_results_by_default(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"homeAbsences":[],"awayAbsences":[],"lineups":[],"warnings":[],'
                                '"sourceDomains":["www.bbc.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://www.bbc.com/sport/football"}],
        }
    )
    client = FakeClient(response)

    result = collect_team_news(demo_match(), client=client)

    assert result is not None
    assert client.responses.last_kwargs is not None
    assert client.parallel_search.last_kwargs is not None
    assert client.parallel_search.last_kwargs["advanced_settings"]["max_results"] == 4
    assert "tools" not in client.responses.last_kwargs
    assert client.responses.last_kwargs["model"] == "deepseek-v4-pro"
    assert "PARALLEL SEARCH EVIDENCE" in client.responses.last_kwargs["input"]
    assert "https://www.bbc.com/sport/football" in client.responses.last_kwargs["input"]


def test_collect_live_odds_includes_incomplete_reason_when_json_is_truncated(
    monkeypatch,
) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "incomplete",
            "incomplete_details": {"reason": "max_output_tokens"},
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": '{"sourceLabel":"web-search:flashscore","selections":[{"selection":"home"',
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://www.flashscore.com/match/example"}],
        }
    )

    result = collect_live_odds(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.warnings == [
        "DeepSeek live-odds fallback stopped before a final answer because max_output_tokens was reached.",
        "DeepSeek live-odds fallback returned invalid JSON.",
    ]
    assert result.sourceDomains == ["flashscore.com"]


def test_collect_live_odds_strips_assistant_rerun_chatter(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"sourceLabel":"web-search:oddsportal","selections":[],"warnings":['
                                '"No confirmed 1X2 odds were found close to kickoff.",'
                                '"Unable to retrieve a complete line. If you want, I can broaden the search."],'
                                '"sourceDomains":["www.oddsportal.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://www.oddsportal.com/soccer/example"}],
        }
    )

    result = collect_live_odds(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.warnings == [
        "No confirmed 1X2 odds were found close to kickoff.",
        "Unable to retrieve a complete line.",
    ]


def test_collect_live_odds_accepts_verified_fixture_context(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"sourceLabel":"web-search:oddschecker",'
                                '"fixtureContext":"Arsenal FC vs AFC Bournemouth",'
                                '"competitionContext":"Premier League",'
                                '"fixtureDateLabel":"2026-03-31",'
                                '"capturedAtLabel":"2026-03-31 16:40 UTC",'
                                '"selections":[{"selection":"home","oddsValue":1.44,"impliedProbability":0.693},'
                                '{"selection":"draw","oddsValue":4.8,"impliedProbability":0.208},'
                                '{"selection":"away","oddsValue":7.5,"impliedProbability":0.133}],'
                                '"warnings":["Closest pre-match 1X2 line captured from 2026-03-31 16:40 UTC."],'
                                '"sourceDomains":["oddschecker.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://www.oddschecker.com/football/england/premier-league/arsenal-v-afc-bournemouth/winner"}],
        }
    )

    result = collect_live_odds(demo_match(), client=FakeClient(response))

    assert result is not None
    assert [item.selection for item in result.selections] == ["home", "draw", "away"]
    assert result.fixtureDateLabel == "2026-03-31"
    assert result.sourceDomains == ["oddschecker.com"]


def test_collect_live_odds_discards_unverified_fixture_context(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"sourceLabel":"web-search:oddschecker",'
                                '"fixtureContext":"Paris Saint-Germain vs Toulouse",'
                                '"competitionContext":"Ligue 1",'
                                '"fixtureDateLabel":"2026-04-11",'
                                '"capturedAtLabel":"2026-04-11 07:30 EDT",'
                                '"selections":[{"selection":"home","oddsValue":2.25,"impliedProbability":0.4444},'
                                '{"selection":"draw","oddsValue":5.0,"impliedProbability":0.2},'
                                '{"selection":"away","oddsValue":10.0,"impliedProbability":0.0909}],'
                                '"warnings":["Odds sourced from OddsChecker pre-match market (closest to kickoff)."],'
                                '"sourceDomains":["oddschecker.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://www.oddschecker.com/football/france/ligue-1/paris-saint-germain-v-toulouse/winner"}],
        }
    )

    result = collect_live_odds(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.selections == []
    assert any("exact fixture could not be verified" in warning.lower() for warning in result.warnings)


def test_collect_live_odds_does_not_let_payload_verify_its_own_fixture(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"sourceLabel":"web-search:oddschecker",'
                                '"fixtureContext":"Arsenal FC vs AFC Bournemouth",'
                                '"competitionContext":"Premier League",'
                                '"fixtureDateLabel":"2026-03-31",'
                                '"capturedAtLabel":"2026-03-31 16:40 UTC",'
                                '"selections":[{"selection":"home","oddsValue":1.44,"impliedProbability":0.693},'
                                '{"selection":"draw","oddsValue":4.8,"impliedProbability":0.208},'
                                '{"selection":"away","oddsValue":7.5,"impliedProbability":0.133}],'
                                '"warnings":[],"sourceDomains":["oddschecker.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [
                {
                    "url": "https://www.oddschecker.com/football/france/ligue-1/paris-saint-germain-v-toulouse/winner"
                }
            ],
        }
    )

    result = collect_live_odds(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.selections == []
    assert any("exact fixture could not be verified" in warning.lower() for warning in result.warnings)


def test_collect_team_news_preserves_model_warning_text_and_payload(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"homeAbsences":[{"playerName":"Lewis Cook","position":"midfield","status":"out",'
                                '"impactScore":0.4,"note":"Hamstring injury"}],'
                                '"awayAbsences":[],"lineups":[],"warnings":["Lewis Cook listed as out with hamstring injury."],'
                                '"sourceDomains":["www.fotmob.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://www.fotmob.com/match/example"}],
        }
    )

    result = collect_team_news(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.homeAbsences[0].playerName == "Lewis Cook"
    assert result.warnings == ["Lewis Cook listed as out with hamstring injury."]
    assert result.sourceDomains == ["fotmob.com"]


def test_collect_live_odds_prefers_payload_source_domains(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"sourceLabel":"web-search:oddschecker",'
                                '"fixtureContext":"Arsenal FC vs AFC Bournemouth",'
                                '"competitionContext":"Premier League",'
                                '"fixtureDateLabel":"2026-03-31",'
                                '"capturedAtLabel":"04/11/2026 7:30 AM EDT",'
                                '"selections":[{"selection":"home","oddsValue":1.44,"impliedProbability":0.693},'
                                '{"selection":"draw","oddsValue":4.8,"impliedProbability":0.208},'
                                '{"selection":"away","oddsValue":7.5,"impliedProbability":0.133}],'
                                '"warnings":["Closest pre-match 1X2 line captured from 04/11/2026 7:30 AM EDT."],'
                                '"sourceDomains":["oddschecker.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [
                {"url": "https://www.oddschecker.com/football/example"},
                {"url": "https://www.reddit.com/r/soccer/example"},
                {"url": "https://en.wikipedia.org/wiki/Arsenal_F.C."},
            ],
        }
    )

    result = collect_live_odds(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.sourceDomains == ["oddschecker.com"]


def test_collect_live_odds_retries_when_first_fixture_is_unverified(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    responses = [
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"sourceLabel":"web-search:oddschecker",'
                                    '"fixtureContext":"Paris Saint-Germain vs Toulouse",'
                                    '"competitionContext":"Ligue 1",'
                                    '"fixtureDateLabel":"2026-04-11",'
                                    '"capturedAtLabel":"2026-04-11 07:30 EDT",'
                                    '"selections":[{"selection":"home","oddsValue":2.25,"impliedProbability":0.4444},'
                                    '{"selection":"draw","oddsValue":5.0,"impliedProbability":0.2},'
                                    '{"selection":"away","oddsValue":10.0,"impliedProbability":0.0909}],'
                                    '"warnings":["Odds sourced from OddsChecker pre-match market (closest to kickoff)."],'
                                    '"sourceDomains":["oddschecker.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.oddschecker.com/football/france/ligue-1/paris-saint-germain-v-toulouse/winner"}],
            }
        ),
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"sourceLabel":"web-search:oddschecker",'
                                    '"fixtureContext":"Arsenal FC vs AFC Bournemouth",'
                                    '"competitionContext":"Premier League",'
                                    '"fixtureDateLabel":"2026-03-31",'
                                    '"capturedAtLabel":"2026-03-31 16:40 UTC",'
                                    '"selections":[{"selection":"home","oddsValue":1.44,"impliedProbability":0.693},'
                                    '{"selection":"draw","oddsValue":4.8,"impliedProbability":0.208},'
                                    '{"selection":"away","oddsValue":7.5,"impliedProbability":0.133}],'
                                    '"warnings":["Closest pre-match 1X2 line captured from 2026-03-31 16:40 UTC."],'
                                    '"sourceDomains":["oddschecker.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.oddschecker.com/football/england/premier-league/arsenal-v-afc-bournemouth/winner"}],
            }
        ),
    ]

    class SequencedResponsesApi:
        def __init__(self, queued_responses) -> None:
            self._queued_responses = list(queued_responses)
            self.calls = 0

        def create(self, **_kwargs):
            response = self._queued_responses[self.calls]
            self.calls += 1
            return response

    class SequencedClient:
        def __init__(self, queued_responses) -> None:
            self.responses = SequencedResponsesApi(queued_responses)
            self.parallel_search = FakeParallelSearchApi(queued_responses)

    client = SequencedClient(responses)
    result = collect_live_odds(demo_match(), client=client)

    assert result is not None
    assert [item.selection for item in result.selections] == ["home", "draw", "away"]
    assert result.fixtureContext == "Arsenal FC vs AFC Bournemouth"
    assert client.responses.calls == 2


def test_collect_team_context_prefers_actual_cited_domains(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"home":{"teamSide":"home","restDays":5,"motivation":0.4,"tacticalNotes":["note"],'
                                '"teamProfile":null},'
                                '"away":{"teamSide":"away","restDays":6,"motivation":0.1,"tacticalNotes":["note"],'
                                '"teamProfile":null},'
                                '"warnings":["Insufficient verified data."],'
                                '"sourceDomains":["sky.com","fbref.com","thisisanfield.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [
                {"url": "https://www.skysports.com/football/news/example"},
                {"url": "https://fbref.com/en/matches/example"},
            ],
        }
    )

    from scraper_app.services.openai_web_enrichment import collect_team_context

    result = collect_team_context(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.sourceDomains == ["skysports.com", "fbref.com"]


def test_collect_team_context_retries_after_invalid_first_payload(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    responses = [
        FakeResponse(
            {
                "status": "incomplete",
                "incomplete_details": {"reason": "max_output_tokens"},
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": '{"home":{"teamSide":"home","restDays":5',
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://www.skysports.com/football"}],
            }
        ),
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"home":{"teamSide":"home","restDays":5,"motivation":0.8,"tacticalNotes":["High press"],'
                                    '"teamProfile":{"attackRating":0.82,"defenseRating":0.74,"tempoRating":0.68,'
                                    '"aggressionRating":0.41,"setPieceRating":0.56,"crossingReliance":0.33,'
                                    '"aerialReliance":0.29,"shortPassingReliance":0.81}},'
                                    '"away":{"teamSide":"away","restDays":6,"motivation":0.3,"tacticalNotes":["Compact block"],'
                                    '"teamProfile":{"attackRating":0.61,"defenseRating":0.58,"tempoRating":0.52,'
                                    '"aggressionRating":0.49,"setPieceRating":0.51,"crossingReliance":0.48,'
                                    '"aerialReliance":0.46,"shortPassingReliance":0.54}},'
                                    '"warnings":[],"sourceDomains":["fbref.com","skysports.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [
                    {"url": "https://fbref.com/en/squads/example"},
                    {"url": "https://www.skysports.com/football"},
                ],
            }
        ),
    ]

    class SequencedResponsesApi:
        def __init__(self, queued_responses) -> None:
            self._queued_responses = list(queued_responses)
            self.calls = 0

        def create(self, **_kwargs):
            response = self._queued_responses[self.calls]
            self.calls += 1
            return response

    class SequencedClient:
        def __init__(self, queued_responses) -> None:
            self.responses = SequencedResponsesApi(queued_responses)
            self.parallel_search = FakeParallelSearchApi(queued_responses)

    client = SequencedClient(responses)
    result = collect_team_context(demo_match(), client=client)

    assert result is not None
    assert result.home is not None
    assert result.home.restDays == 5
    assert result.away is not None
    assert result.away.teamProfile is not None
    assert result.warnings == []
    assert result.sourceDomains == ["fbref.com", "skysports.com"]
    assert client.responses.calls == 2


def test_collect_team_xg_reports_completed_without_final_message(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "id": "resp_0a1a89f5830831500069cd24a006c4819494564f94fce9ca1f",
            "status": "completed",
            "output": [],
            "sources": [{"url": "https://understat.com/league/EPL"}],
        }
    )

    result = collect_team_xg(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.warnings == [
        "DeepSeek team xG enrichment (response resp_0a1a89f5830831500069cd24a006c4819494564f94fce9ca1f) completed without a final message.",
        "Web team xG enrichment did not return a usable result.",
    ]
    assert result.sourceDomains == ["understat.com"]


def test_collect_team_xg_retries_when_first_payload_uses_wrong_schema(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    responses = [
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"home":{"teamSide":"home","restDays":5,"motivation":0.4,"tacticalNotes":["note"],"teamProfile":null},'
                                    '"away":{"teamSide":"away","restDays":6,"motivation":0.1,"tacticalNotes":["note"],"teamProfile":null},'
                                    '"warnings":[],"sourceDomains":["fbref.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://fbref.com/en/squads/example"}],
            }
        ),
        FakeResponse(
            {
                "status": "completed",
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "type": "output_text",
                                "text": (
                                    '{"homeXgFor":1.91,"homeXgAgainst":0.84,'
                                    '"awayXgFor":1.33,"awayXgAgainst":1.58,'
                                    '"warnings":[],"sourceDomains":["fbref.com"]}'
                                ),
                            }
                        ],
                    }
                ],
                "sources": [{"url": "https://fbref.com/en/squads/example"}],
            }
        ),
    ]

    class SequencedResponsesApi:
        def __init__(self, queued_responses) -> None:
            self._queued_responses = list(queued_responses)
            self.calls = 0

        def create(self, **_kwargs):
            response = self._queued_responses[self.calls]
            self.calls += 1
            return response

    class SequencedClient:
        def __init__(self, queued_responses) -> None:
            self.responses = SequencedResponsesApi(queued_responses)
            self.parallel_search = FakeParallelSearchApi(queued_responses)

    client = SequencedClient(responses)
    result = collect_team_xg(demo_match(), client=client)

    assert result is not None
    assert result.homeXgFor == 1.91
    assert result.awayXgAgainst == 1.58
    assert result.sourceDomains == ["fbref.com"]
    assert client.responses.calls == 2


def test_collect_team_xg_preserves_payload_warnings(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"homeXgFor":null,"homeXgAgainst":null,'
                                '"awayXgFor":null,"awayXgAgainst":null,'
                                '"warnings":["Current-season per-match xG data for Rayo Vallecano and Elche CF in La Liga '
                                '(2025-2026) could not be reliably retrieved from trusted sources accessible here."],'
                                '"sourceDomains":["www.understat.com"]}'
                            ),
                        }
                    ],
                }
            ],
            "sources": [{"url": "https://understat.com/league/La_liga"}],
        }
    )

    result = collect_team_xg(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.warnings == [
        "Current-season per-match xG data for Rayo Vallecano and Elche CF in La Liga (2025-2026) could not be reliably retrieved from trusted sources accessible here."
    ]
    assert result.sourceDomains == ["understat.com"]


def test_parse_domains_merges_env_values_with_fallback(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_ODDS_FALLBACK_DOMAINS", "custom.example,www.oddsportal.com")

    domains = _parse_domains("PARALLEL_ODDS_FALLBACK_DOMAINS", ["www.flashscore.com", "www.oddsportal.com"])

    assert domains == ["custom.example", "www.oddsportal.com", "www.flashscore.com"]


def test_fixture_tracker_results_drop_conflicting_fixture_dates() -> None:
    results = [
        {
            "url": "https://www.sofascore.com/football/match/real-sociedad-celta-vigo/old",
            "title": "Real Sociedad v Celta Vigo - Jan 25, 2026",
            "excerpts": ["Fixture page for January 25, 2026."],
        },
        {
            "url": "https://www.sofascore.com/football/match/real-sociedad-celta-vigo/new",
            "title": "Real Sociedad v Celta Vigo - Sep 3, 2026",
            "excerpts": ["Fixture page for 2026-09-03."],
        },
        {
            "url": "https://www.bbc.com/sport/football/team-news",
            "title": "Real Sociedad team news from Jan 25, 2026",
            "excerpts": ["News context, not a fixture tracker page."],
        },
    ]

    filtered = filter_fixture_tracker_results(results, date(2026, 9, 3))

    assert [result["url"] for result in filtered] == [
        "https://www.sofascore.com/football/match/real-sociedad-celta-vigo/new",
        "https://www.bbc.com/sport/football/team-news",
    ]


def test_team_news_warnings_drop_staff_and_optional_transfermarkt_notes() -> None:
    warnings = filter_team_news_warnings(
        [
            "Fotmob lists Pellegrino Matarazzo among unavailable; not included as a player.",
            "No Transfermarkt evidence for listed Real Sociedad players in supplied sources.",
            "No Celta Vigo absence details found in the supplied evidence.",
            "Official injury page could not be retrieved.",
        ]
    )

    assert warnings == ["Official injury page could not be retrieved."]


def test_player_profile_warnings_drop_optional_missing_fields() -> None:
    assert filter_transfermarkt_warnings(
        [
            "Season appearances, minutes, and market values were not available in the provided evidence.",
            "Player identity could not be verified.",
        ]
    ) == ["Player identity could not be verified."]


def test_parallel_search_payload_enforces_domain_allowlist(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_SEARCH_MAX_CHARS_TOTAL", "12000")

    payload = _build_parallel_search_payload(
        prompt="Extract odds for Arsenal FC vs AFC Bournemouth in Premier League around kickoff 2026-03-31.",
        allowed_domains=["www.flashscore.com"],
        max_results=4,
        warning_label="live-odds fallback",
    )

    assert payload["search_queries"] == [
        "Arsenal FC AFC Bournemouth odds",
        "Arsenal FC AFC Bournemouth 1X2",
    ]
    assert payload["max_chars_total"] == 12000
    assert payload["advanced_settings"]["max_results"] == 4
    assert payload["advanced_settings"]["source_policy"] == {
        "include_domains": ["flashscore.com"]
    }
    assert payload["advanced_settings"]["fetch_policy"] == {
        "max_age_seconds": 300
    }


def test_parallel_search_posts_to_configured_endpoint_with_api_key(monkeypatch) -> None:
    captured: dict = {}

    class FakeHttpResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {
                "results": [
                    {
                        "url": "https://www.bbc.com/sport/football",
                        "title": "BBC Sport",
                        "excerpts": ["Fixture team news"],
                    }
                ]
            }

    def fake_post(url, *, headers, json, timeout):
        captured.update(
            {"url": url, "headers": headers, "json": json, "timeout": timeout}
        )
        return FakeHttpResponse()

    monkeypatch.setenv("PARALLEL_API_KEY", "parallel-test-key")
    monkeypatch.setenv("PARALLEL_BASE_URL", "https://parallel.example")
    monkeypatch.setattr(enrichment_module.httpx, "post", fake_post)

    result = _run_parallel_search(
        prompt="Extract team news about Arsenal FC vs AFC Bournemouth in Premier League around kickoff 2026-03-31.",
        allowed_domains=["www.bbc.com"],
        max_results=4,
        warning_label="team-news enrichment",
        client=None,
    )

    assert result["results"][0]["url"] == "https://www.bbc.com/sport/football"
    assert captured["url"] == "https://parallel.example/v1/search"
    assert captured["headers"]["x-api-key"] == "parallel-test-key"
    assert captured["json"]["advanced_settings"]["source_policy"] == {
        "include_domains": ["bbc.com"]
    }
    assert captured["timeout"] == 30.0


def test_collect_team_news_rejects_uncited_claims(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"homeAbsences":[{"playerName":"Invented Player",'
                                '"position":"Winger","status":"out","impactScore":0.9,'
                                '"note":"Claimed by BBC"}],"awayAbsences":[],"lineups":[],'
                                '"warnings":[],"sourceDomains":["www.bbc.com"]}'
                            ),
                        }
                    ],
                }
            ],
        }
    )

    result = collect_team_news(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.homeAbsences == []
    assert result.sourceDomains == []
    assert any("without web-source evidence" in warning for warning in result.warnings)


def test_collect_team_xg_rejects_uncited_values(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"homeXgFor":3.9,"homeXgAgainst":0.2,'
                                '"awayXgFor":0.3,"awayXgAgainst":3.8,'
                                '"warnings":[],"sourceDomains":["fbref.com"]}'
                            ),
                        }
                    ],
                }
            ],
        }
    )

    result = collect_team_xg(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.homeXgFor is None
    assert result.awayXgAgainst is None
    assert result.sourceDomains == []
    assert any("without web-source evidence" in warning for warning in result.warnings)


def test_collect_team_xg_does_not_trust_model_authored_sources(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_json",
                            "json": {
                                "homeXgFor": 3.9,
                                "homeXgAgainst": 0.2,
                                "awayXgFor": 0.3,
                                "awayXgAgainst": 3.8,
                                "warnings": [],
                                "sourceDomains": ["fbref.com"],
                                "sources": [
                                    {"url": "https://fbref.com/en/squads/invented"}
                                ],
                            },
                        }
                    ],
                }
            ],
        }
    )

    result = collect_team_xg(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.homeXgFor is None
    assert result.sourceDomains == []
    assert any("without web-source evidence" in warning for warning in result.warnings)


def test_collect_team_context_rejects_uncited_values(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"home":{"teamSide":"home","restDays":2,"motivation":2.0,'
                                '"tacticalNotes":["Must win"],"teamProfile":null},'
                                '"away":{"teamSide":"away","restDays":8,"motivation":-2.0,'
                                '"tacticalNotes":["Already safe"],"teamProfile":null},'
                                '"warnings":[],"sourceDomains":["skysports.com"]}'
                            ),
                        }
                    ],
                }
            ],
        }
    )

    result = collect_team_context(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.home is None
    assert result.away is None
    assert result.sourceDomains == []
    assert any("without web-source evidence" in warning for warning in result.warnings)


def test_collect_live_odds_rejects_uncited_exact_fixture_payload(monkeypatch) -> None:
    monkeypatch.setenv("PARALLEL_API_KEY", "test-key")
    response = FakeResponse(
        {
            "status": "completed",
            "output": [
                {
                    "type": "message",
                    "content": [
                        {
                            "type": "output_text",
                            "text": (
                                '{"sourceLabel":"web-search:oddschecker",'
                                '"fixtureContext":"Arsenal FC vs AFC Bournemouth",'
                                '"competitionContext":"Premier League",'
                                '"fixtureDateLabel":"2026-03-31","capturedAtLabel":null,'
                                '"selections":[{"selection":"home","oddsValue":1.8},'
                                '{"selection":"draw","oddsValue":3.5},'
                                '{"selection":"away","oddsValue":4.5}],'
                                '"warnings":[],"sourceDomains":["oddschecker.com"]}'
                            ),
                        }
                    ],
                }
            ],
        }
    )

    result = collect_live_odds(demo_match(), client=FakeClient(response))

    assert result is not None
    assert result.selections == []
    assert result.sourceDomains == []
    assert any("exact fixture could not be verified" in warning.lower() for warning in result.warnings)

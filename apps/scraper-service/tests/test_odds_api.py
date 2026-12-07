from scraper_app.models import MatchContext, OddsSnapshot
from scraper_app.services import odds_api
from scraper_app.services.odds_api import (
    OddsApiError,
    choose_totals_line,
    collect_event_odds,
    discover_event_markets,
    discover_sport_key,
    find_matching_event,
    missing_market_keys,
    parse_event_odds_payload,
    resolve_target_markets,
    resolve_sport_key,
    selection_matches_team,
    team_name_similarity,
)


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


def test_team_name_similarity_handles_common_aliases() -> None:
    assert team_name_similarity("Manchester United", "Man Utd") >= 0.72
    assert team_name_similarity("Paris Saint-Germain", "PSG") >= 0.72
    assert selection_matches_team("Arsenal", "Arsenal FC") is True
    assert selection_matches_team("AFC Bournemouth", "Bournemouth") is True


def test_find_matching_event_accepts_aliases_and_prefers_closest_kickoff(
    monkeypatch,
) -> None:
    payload = [
        {
            "id": "farther",
            "home_team": "Arsenal",
            "away_team": "Bournemouth",
            "commence_time": "2026-03-30T17:15:00Z",
        },
        {
            "id": "closest",
            "home_team": "Arsenal",
            "away_team": "Bournemouth",
            "commence_time": "2026-03-31T17:05:00Z",
        },
        {
            "id": "wrong-home",
            "home_team": "Brighton",
            "away_team": "Bournemouth",
            "commence_time": "2026-03-31T17:05:00Z",
        },
    ]

    monkeypatch.setattr(
        odds_api,
        "odds_api_get",
        lambda path, params: (payload, {}),
    )

    match = demo_match()
    event = find_matching_event(match, sport_key="soccer_epl", api_key="test-key")

    assert event is not None
    assert event["id"] == "closest"


def test_discover_sport_key_matches_league_title_dynamically(monkeypatch) -> None:
    sports_payload = [
        {
            "key": "soccer_epl",
            "group": "Soccer",
            "title": "Premier League",
            "description": "England Premier League",
            "active": True,
            "has_outrights": False,
        },
        {
            "key": "soccer_france_ligue_one",
            "group": "Soccer",
            "title": "Ligue 1",
            "description": "France Ligue 1",
            "active": True,
            "has_outrights": False,
        },
    ]

    monkeypatch.setattr(
        odds_api,
        "odds_api_get",
        lambda path, params: (sports_payload, {}),
    )

    match = demo_match()
    match.leagueId = "999999"
    match.league = "Premier League England"

    discovered = discover_sport_key(match, api_key="test-key")
    resolved, warning = resolve_sport_key(match, api_key="test-key")

    assert discovered == "soccer_epl"
    assert resolved == "soccer_epl"
    assert (
        warning
        == "The Odds API sport key was discovered dynamically for Premier League England."
    )


def test_resolve_sport_key_maps_ucl_directly_without_discovery(monkeypatch) -> None:
    def should_not_run(path, params):
        raise AssertionError("sport discovery should not run for direct UCL mapping")

    monkeypatch.setattr(odds_api, "odds_api_get", should_not_run)

    match = demo_match()
    match.leagueId = "CL"
    match.league = "UEFA Champions League"

    resolved, warning = resolve_sport_key(match, api_key="test-key")

    assert resolved == "soccer_uefa_champs_league"
    assert warning is None


def test_resolve_sport_key_maps_ucl_name_aliases_directly(monkeypatch) -> None:
    def should_not_run(path, params):
        raise AssertionError("sport discovery should not run for direct UCL aliases")

    monkeypatch.setattr(odds_api, "odds_api_get", should_not_run)

    match = demo_match()
    match.leagueId = None
    match.league = "UCL"

    resolved, warning = resolve_sport_key(match, api_key="test-key")

    assert resolved == "soccer_uefa_champs_league"
    assert warning is None


def test_resolve_sport_key_maps_uel_directly_without_discovery(monkeypatch) -> None:
    def should_not_run(path, params):
        raise AssertionError("sport discovery should not run for direct UEL mapping")

    monkeypatch.setattr(odds_api, "odds_api_get", should_not_run)

    match = demo_match()
    match.leagueId = "EL"
    match.league = "UEFA Europa League"

    resolved, warning = resolve_sport_key(match, api_key="test-key")

    assert resolved == "soccer_uefa_europa_league"
    assert warning is None


def test_resolve_sport_key_maps_uel_name_aliases_directly(monkeypatch) -> None:
    def should_not_run(path, params):
        raise AssertionError("sport discovery should not run for direct UEL aliases")

    monkeypatch.setattr(odds_api, "odds_api_get", should_not_run)

    match = demo_match()
    match.leagueId = None
    match.league = "UEL"

    resolved, warning = resolve_sport_key(match, api_key="test-key")

    assert resolved == "soccer_uefa_europa_league"
    assert warning is None


def test_resolve_sport_key_maps_world_cup_directly_without_discovery(monkeypatch) -> None:
    def should_not_run(path, params):
        raise AssertionError("sport discovery should not run for direct World Cup mapping")

    monkeypatch.setattr(odds_api, "odds_api_get", should_not_run)

    match = demo_match()
    match.leagueId = "WC"
    match.league = "FIFA World Cup"

    resolved, warning = resolve_sport_key(match, api_key="test-key")

    assert resolved == "soccer_fifa_world_cup"
    assert warning is None


def test_resolve_sport_key_maps_api_football_world_cup_directly(monkeypatch) -> None:
    def should_not_run(path, params):
        raise AssertionError("sport discovery should not run for API-Football World Cup mapping")

    monkeypatch.setattr(odds_api, "odds_api_get", should_not_run)

    match = demo_match()
    match.leagueId = "1"
    match.league = "FIFA World Cup"

    resolved, warning = resolve_sport_key(match, api_key="test-key")

    assert resolved == "soccer_fifa_world_cup"
    assert warning is None


def test_resolve_sport_key_propagates_discovery_errors(monkeypatch) -> None:
    def raise_error(path, params):
        raise OddsApiError("boom", kind="network")

    monkeypatch.setattr(odds_api, "odds_api_get", raise_error)

    match = demo_match()
    match.leagueId = "999999"
    match.league = "Unknown Competition"

    try:
        resolve_sport_key(match, api_key="test-key")
    except OddsApiError as error:
        assert error.kind == "network"
    else:
        raise AssertionError("Expected sport discovery error to propagate.")


def test_discover_event_markets_failure_is_silent_non_manual(monkeypatch) -> None:
    def raise_error(path, params):
        raise OddsApiError(
            "The Odds API request failed with status 422; manual odds entry is required.",
            kind="http",
        )

    monkeypatch.setattr(odds_api, "odds_api_get", raise_error)

    markets, warning = discover_event_markets(
        sport_key="soccer_epl",
        event_id="event-1",
        api_key="test-key",
    )

    assert markets == set()
    assert warning is None


def test_parse_event_odds_payload_chooses_complete_totals_line_closest_to_2_5() -> None:
    payload = {
        "bookmakers": [
            {
                "key": "bet365",
                "title": "Bet365",
                "last_update": "2026-03-31T16:40:00Z",
                "markets": [
                    {
                        "key": "h2h",
                        "outcomes": [
                            {"name": "Arsenal", "price": 1.44},
                            {"name": "Draw", "price": 4.8},
                            {"name": "Bournemouth", "price": 7.5},
                        ],
                    },
                    {
                        "key": "totals",
                        "outcomes": [
                            {"name": "Over", "point": 3.5, "price": 2.11},
                            {"name": "Under", "point": 3.5, "price": 1.75},
                            {"name": "Over", "point": 2.25, "price": 1.82},
                            {"name": "Under", "point": 2.25, "price": 2.01},
                            {"name": "Over", "point": 2.5, "price": 1.91},
                        ],
                    },
                    {
                        "key": "btts",
                        "outcomes": [
                            {"name": "Yes", "price": 1.74},
                            {"name": "No", "price": 2.03},
                        ],
                    },
                ],
            }
        ]
    }

    snapshots = parse_event_odds_payload(payload, match=demo_match())

    totals = [snapshot for snapshot in snapshots if snapshot.market == "totals"]
    assert len(totals) == 2
    assert {snapshot.selection for snapshot in totals} == {"over", "under"}
    assert {snapshot.lineValue for snapshot in totals} == {2.25}
    assert missing_market_keys(snapshots) == []


def test_choose_totals_line_prefers_nearest_complete_line() -> None:
    snapshot = OddsSnapshot(
        source="the-odds-api:test",
        bookmaker="Test",
        market="totals",
        selection="over",
        phase="live",
        lineValue=2.5,
        oddsValue=1.91,
        impliedProbability=0.5236,
        capturedAt="2026-03-31T16:40:00Z",
    )
    by_line = {
        3.5: {"over": snapshot, "under": snapshot},
        2.25: {"over": snapshot, "under": snapshot},
        2.5: {"over": snapshot},
    }

    assert choose_totals_line(by_line) == 2.25


def test_resolve_target_markets_uses_event_discovery() -> None:
    assert resolve_target_markets({"btts", "draw_no_bet", "spreads"}) == [
        "h2h",
        "btts",
        "draw_no_bet",
        "spreads",
    ]
    assert resolve_target_markets({"btts", "draw_no_bet", "spreads"}, phase="preclose") == [
        "h2h",
        "btts",
    ]
    assert resolve_target_markets({"btts", "draw_no_bet", "spreads"}, phase="opening") == ["h2h"]
    assert resolve_target_markets(set()) == ["h2h", "totals", "btts"]


def test_collect_event_odds_prefers_bookmaker_keys_and_discovers_markets(
    monkeypatch,
) -> None:
    calls = []

    def fake_get(path, params):
        calls.append((path, params))
        if path == "/sports/soccer_epl/events":
            return (
                [
                    {
                        "id": "event-1",
                        "home_team": "Arsenal",
                        "away_team": "Bournemouth",
                        "commence_time": "2026-03-31T17:15:00Z",
                    }
                ],
                {},
            )
        if path == "/sports/soccer_epl/events/event-1/markets":
            return (["h2h", "btts", "draw_no_bet", "spreads"], {})
        if path == "/sports/soccer_epl/events/event-1/odds":
            return (
                {
                    "id": "event-1",
                    "sport_key": "soccer_epl",
                    "bookmakers": [
                        {
                            "key": "betfair_ex_uk",
                            "title": "Betfair Exchange",
                            "last_update": "2026-03-31T16:40:00Z",
                            "markets": [
                                {
                                    "key": "h2h",
                                    "outcomes": [
                                        {"name": "Arsenal", "price": 1.9, "bet_limit": 1200},
                                        {"name": "Draw", "price": 3.6, "bet_limit": 900},
                                        {"name": "Bournemouth", "price": 4.4, "bet_limit": 700},
                                    ],
                                }
                            ],
                        }
                    ],
                },
                {"x-requests-last": "2"},
            )
        raise AssertionError(path)

    monkeypatch.setenv("ODDS_API_KEY", "test-key")
    monkeypatch.setenv("THE_ODDS_API_BOOKMAKERS", "betfair_ex_uk,pinnacle")
    monkeypatch.setattr(odds_api, "odds_api_get", fake_get)

    result = collect_event_odds(demo_match(), phase="preclose")

    odds_call = [item for item in calls if item[0].endswith("/odds")][0]
    assert odds_call[1]["bookmakers"] == "betfair_ex_uk,pinnacle"
    assert "regions" not in odds_call[1]
    assert odds_call[1]["markets"] == "h2h,btts"
    assert odds_call[1]["includeBetLimits"] == "true"
    assert {snapshot.phase for snapshot in result.snapshots} == {"preclose"}
    metadata = result.snapshots[0].metadata or {}
    assert metadata["oddsApiEventId"] == "event-1"
    assert metadata["bookmakerKey"] == "betfair_ex_uk"
    assert metadata["bookmakerTier"] == "exchange"
    assert metadata["isExchange"] is True
    assert metadata["providerRequestCost"] == 3  # odds + market discovery
    assert metadata["providerCaptureId"]
    assert metadata["betLimit"] == 1200
    assert len([call for call in calls if call[0].endswith("/odds")]) == 1
    assert metadata["executionEligible"] is False  # no account commission supplied


def test_parse_event_odds_payload_supports_lay_draw_no_bet_and_spreads() -> None:
    payload = {
        "id": "event-1",
        "sport_key": "soccer_epl",
        "bookmakers": [
            {
                "key": "pinnacle",
                "title": "Pinnacle",
                "last_update": "2026-03-31T16:40:00Z",
                "markets": [
                    {
                        "key": "h2h_lay",
                        "outcomes": [
                            {"name": "Arsenal", "price": 1.95},
                            {"name": "Draw", "price": 3.7},
                            {"name": "Bournemouth", "price": 4.6},
                        ],
                    },
                    {
                        "key": "draw_no_bet",
                        "outcomes": [
                            {"name": "Arsenal", "price": 1.42},
                            {"name": "Bournemouth", "price": 2.85},
                        ],
                    },
                    {
                        "key": "spreads",
                        "outcomes": [
                            {"name": "Arsenal", "point": -1.5, "price": 2.2},
                            {"name": "Bournemouth", "point": 1.5, "price": 1.72},
                            {"name": "Arsenal", "point": -0.5, "price": 1.75},
                            {"name": "Bournemouth", "point": 0.5, "price": 2.05},
                        ],
                    },
                ],
            }
        ],
    }

    snapshots = parse_event_odds_payload(payload, match=demo_match(), phase="closing")

    assert {snapshot.market for snapshot in snapshots} == {"1x2_lay", "draw_no_bet", "spreads"}
    assert len([snapshot for snapshot in snapshots if snapshot.market == "1x2_lay"]) == 3
    assert len([snapshot for snapshot in snapshots if snapshot.market == "draw_no_bet"]) == 2
    spreads = [snapshot for snapshot in snapshots if snapshot.market == "spreads"]
    assert len(spreads) == 2
    assert {snapshot.lineValue for snapshot in spreads} == {-0.5, 0.5}
    assert all(snapshot.phase == "closing" for snapshot in snapshots)

from scraper_app.models import ScrapeLineupAppearance
from scraper_app.services.lineup_history import build_lineup_player_profiles


def test_lineup_profiles_use_api_football_fixture_player_stats() -> None:
    profiles = build_lineup_player_profiles(
        [
            ScrapeLineupAppearance(
                teamSide="home",
                playerName="High Rated Starter",
                position="M",
                started=True,
                minutesPlayed=90,
                matchDate="2026-04-01T19:00:00Z",
                matchId="api-football:1",
                source="api-football",
                metadata={
                    "fixturePlayerStats": {
                        "rating": 8.2,
                        "goals": 1,
                        "assists": 1,
                    }
                },
            ),
            ScrapeLineupAppearance(
                teamSide="home",
                playerName="Low Rated Starter",
                position="M",
                started=True,
                minutesPlayed=90,
                matchDate="2026-04-01T19:00:00Z",
                matchId="api-football:1",
                source="api-football",
                metadata={
                    "fixturePlayerStats": {
                        "rating": 5.0,
                        "yellowCards": 1,
                        "foulsCommitted": 5,
                    }
                },
            ),
        ]
    )

    by_name = {profile["playerName"]: profile for profile in profiles}
    assert by_name["High Rated Starter"]["playerScore"] > by_name["Low Rated Starter"]["playerScore"]

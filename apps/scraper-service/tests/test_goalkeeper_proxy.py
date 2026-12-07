from scraper_app.models import (
    GoalkeeperContext,
    PlayerAvailability,
    ScrapeLineupAppearance,
    TeamIntelligenceSnapshot,
    TeamProfile,
)
from scraper_app.services.lineup_history import (
    build_goalkeeper_context,
    build_goalkeeper_profiles,
    compute_goalkeeper_quality_proxy,
    enrich_snapshot_with_goalkeeper_context,
    extract_goalkeeper_appearances,
    goalkeeper_fixture_stats,
)

NEUTRAL_PROFILE = TeamProfile(
    attackRating=0.5,
    defenseRating=0.5,
    tempoRating=0.5,
    aggressionRating=0.5,
    setPieceRating=0.5,
)


def _make_snapshot(team_name: str = "Test Team") -> TeamIntelligenceSnapshot:
    return TeamIntelligenceSnapshot(
        teamId="1",
        teamName=team_name,
        absences=[],
        rotationRisk=0.1,
        restDays=3,
        motivation=0.5,
        lineupConfidence=0.7,
        teamProfile=NEUTRAL_PROFILE,
        availabilityPenalty=0.0,
    )


def test_extract_goalkeeper_appearances_filters_gk_only() -> None:
    appearances = [
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="GK One",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Striker",
            position="F",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
        ),
    ]
    gk_only = extract_goalkeeper_appearances(appearances)
    assert len(gk_only) == 1
    assert gk_only[0].playerName == "GK One"


def test_goalkeeper_fixture_stats_extracts_saves_and_conceded() -> None:
    appearance = ScrapeLineupAppearance(
        teamSide="home",
        playerName="GK One",
        position="G",
        started=True,
        minutesPlayed=90,
        matchDate="2026-04-01T19:00:00Z",
        matchId="api-football:1",
        source="api-football",
        metadata={
            "fixturePlayerStats": {
                "rating": 7.5,
                "saves": 5,
                "goalsConceded": 1,
                "penSaved": 1,
            }
        },
    )
    stats = goalkeeper_fixture_stats(appearance)
    assert stats["rating"] == 7.5
    assert stats["saves"] == 5
    assert stats["conceded"] == 1
    assert stats["penaltiesSaved"] == 1


def test_goalkeeper_fixture_stats_handles_missing_fields() -> None:
    appearance = ScrapeLineupAppearance(
        teamSide="home",
        playerName="GK One",
        position="G",
        started=True,
        minutesPlayed=90,
        matchDate="2026-04-01T19:00:00Z",
        matchId="api-football:1",
        source="api-football",
        metadata={"fixturePlayerStats": {"rating": 6.0}},
    )
    stats = goalkeeper_fixture_stats(appearance)
    assert stats["rating"] == 6.0
    assert stats["saves"] is None
    assert stats["conceded"] is None
    assert stats["penaltiesSaved"] is None


def test_goalkeeper_fixture_stats_preserves_zero_conceded() -> None:
    appearance = ScrapeLineupAppearance(
        teamSide="home",
        playerName="GK One",
        position="G",
        started=True,
        minutesPlayed=90,
        matchDate="2026-04-01T19:00:00Z",
        matchId="api-football:1",
        source="api-football",
        metadata={"fixturePlayerStats": {"saves": 2, "goalsConceded": 0, "penaltiesSaved": 0}},
    )

    stats = goalkeeper_fixture_stats(appearance)

    assert stats["conceded"] == 0
    assert stats["penaltiesSaved"] == 0


def test_goalkeeper_fixture_stats_handles_no_metadata() -> None:
    appearance = ScrapeLineupAppearance(
        teamSide="home",
        playerName="GK One",
        position="G",
        started=True,
        minutesPlayed=90,
        matchDate="2026-04-01T19:00:00Z",
        matchId="api-football:1",
        source="api-football",
    )
    stats = goalkeeper_fixture_stats(appearance)
    assert stats == {}


def test_build_goalkeeper_profiles_aggregates_multiple_matches() -> None:
    appearances = [
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Starter GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.5, "saves": 5, "goalsConceded": 1}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Starter GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-03T19:00:00Z",
            matchId="api-football:2",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.0, "saves": 3, "goalsConceded": 2}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Backup GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-05T19:00:00Z",
            matchId="api-football:3",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 6.0, "saves": 2, "goalsConceded": 3}},
        ),
    ]
    profiles = build_goalkeeper_profiles(appearances)
    assert len(profiles) == 2
    by_name = {p["playerName"]: p for p in profiles}
    assert by_name["Starter GK"]["starts"] == 2
    assert by_name["Starter GK"]["savesTotal"] == 8
    assert by_name["Starter GK"]["concededTotal"] == 3
    assert by_name["Backup GK"]["starts"] == 1


def test_compute_goalkeeper_quality_proxy_uses_correct_weights() -> None:
    profile = {
        "starterRate": 0.8,
        "minutesShare": 0.9,
        "ratingScore": 0.75,
        "saveProxy": 0.7,
        "penaltySaveSignal": 0.1,
    }
    quality = compute_goalkeeper_quality_proxy(profile)
    expected = (
        0.30 * 0.8
        + 0.20 * 0.9
        + 0.20 * 0.75
        + 0.20 * 0.7
        + 0.05 * 0.1
        + 0.05 * 0.5
    )
    assert abs(quality - expected) < 0.001
    assert 0.15 <= quality <= 0.92


def test_compute_goalkeeper_quality_proxy_neutral_missing() -> None:
    profile = {
        "starterRate": 0.5,
        "minutesShare": 0.5,
        "ratingScore": 0.5,
        "saveProxy": 0.5,
        "penaltySaveSignal": 0.5,
    }
    quality = compute_goalkeeper_quality_proxy(profile)
    assert abs(quality - 0.5) < 0.001


def test_build_goalkeeper_context_no_appearances() -> None:
    context = build_goalkeeper_context([], [])
    assert context.expectedStarterName is None
    assert context.sampleSize == 0
    assert len(context.warnings) > 0


def test_build_goalkeeper_context_with_data() -> None:
    appearances = [
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Alisson",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.8, "saves": 4, "goalsConceded": 0}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Alisson",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-04T19:00:00Z",
            matchId="api-football:2",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.2, "saves": 3, "goalsConceded": 1}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Alisson",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-07T19:00:00Z",
            matchId="api-football:3",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.5, "saves": 5, "goalsConceded": 1}},
        ),
    ]
    context = build_goalkeeper_context(appearances, [])
    assert context.expectedStarterName == "Alisson"
    assert context.sampleSize > 0
    assert context.qualityProxy > 0.5
    assert context.dataConfidence > 0.3


def test_build_goalkeeper_context_confirmed_lineup() -> None:
    appearances = [
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Alisson",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.5, "saves": 3, "goalsConceded": 1}},
        ),
    ]
    context = build_goalkeeper_context(
        appearances, [], confirmed_lineup_names=["Alisson"],
    )
    assert context.confirmedStarterName == "Alisson"
    assert context.expectedStarterName == "Alisson"
    assert context.starterConfidence >= 0.9


def test_build_goalkeeper_context_confirmed_lineup_without_history_uses_neutral_proxy() -> None:
    context = build_goalkeeper_context([], [], confirmed_lineup_names=["New Keeper"])

    assert context.confirmedStarterName == "New Keeper"
    assert context.expectedStarterName == "New Keeper"
    assert context.qualityProxy == 0.5
    assert context.sampleSize == 0
    assert context.dataConfidence > 0


def test_build_goalkeeper_context_confirmed_new_keeper_does_not_use_old_profile_quality() -> None:
    appearances = [
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Old Keeper",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 8.5, "saves": 8, "goalsConceded": 0}},
        )
    ]

    context = build_goalkeeper_context(
        appearances, [], confirmed_lineup_names=["New Keeper"],
    )

    assert context.confirmedStarterName == "New Keeper"
    assert context.expectedStarterName == "New Keeper"
    assert context.qualityProxy == 0.5
    assert context.sampleSize == 0


def test_build_goalkeeper_context_injured_gk_uses_backup() -> None:
    appearances = [
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Injured GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.5, "saves": 3, "goalsConceded": 1}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Injured GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-04T19:00:00Z",
            matchId="api-football:2",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.0, "saves": 2, "goalsConceded": 2}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Backup GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-07T19:00:00Z",
            matchId="api-football:3",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 6.5, "saves": 4, "goalsConceded": 1}},
        ),
    ]
    absences = [
        PlayerAvailability(
            playerName="Injured GK",
            position="GK",
            status="out",
            impactScore=0.8,
        )
    ]
    context = build_goalkeeper_context(appearances, absences)
    assert context.expectedStarterName == "Backup GK"


def test_enrich_snapshot_with_goalkeeper_context_adds_context() -> None:
    appearances = [
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Test GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-01T19:00:00Z",
            matchId="api-football:1",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.0, "saves": 3, "goalsConceded": 1}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Test GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-04T19:00:00Z",
            matchId="api-football:2",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 7.2, "saves": 4, "goalsConceded": 0}},
        ),
        ScrapeLineupAppearance(
            teamSide="home",
            playerName="Test GK",
            position="G",
            started=True,
            minutesPlayed=90,
            matchDate="2026-04-07T19:00:00Z",
            matchId="api-football:3",
            source="api-football",
            metadata={"fixturePlayerStats": {"rating": 6.8, "saves": 2, "goalsConceded": 2}},
        ),
    ]
    snapshot = _make_snapshot()
    enriched = enrich_snapshot_with_goalkeeper_context(snapshot, appearances)
    assert enriched.goalkeeperContext is not None
    assert enriched.goalkeeperContext.expectedStarterName == "Test GK"
    assert enriched.goalkeeperContext.sampleSize > 0


def test_enrich_snapshot_with_goalkeeper_context_no_data_keeps_none() -> None:
    snapshot = _make_snapshot()
    enriched = enrich_snapshot_with_goalkeeper_context(snapshot, [])
    assert enriched.goalkeeperContext is None

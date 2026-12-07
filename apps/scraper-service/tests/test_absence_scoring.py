from scraper_app.models import PlayerAvailability
from scraper_app.services.absence_scoring import normalize_absences, score_absence


def test_current_starter_full_back_ranks_above_long_term_low_minute_winger() -> None:
    absences = normalize_absences(
        [
            PlayerAvailability(
                playerName="Mykhaylo Mudryk",
                position="Winger",
                status="suspended",
                impactScore=0.25,
                seasonAppearances=3,
                seasonMinutesPlayed=180,
                marketValueEur=30_000_000,
            ),
            PlayerAvailability(
                playerName="Reece James",
                position="defender/midfield",
                status="out",
                impactScore=0.20,
                seasonAppearances=18,
                seasonMinutesPlayed=1_520,
                marketValueEur=28_000_000,
            ),
        ]
    )

    assert absences[0].playerName == "Reece James"
    assert absences[0].impactScore > absences[1].impactScore


def test_low_current_usage_caps_high_market_value_player() -> None:
    absence = score_absence(
        PlayerAvailability(
            playerName="Expensive Reserve",
            position="AM",
            status="out",
            impactScore=0.40,
            seasonAppearances=4,
            seasonMinutesPlayed=220,
            marketValueEur=75_000_000,
        )
    )

    assert absence.playerImportanceScore is not None
    assert absence.playerImportanceScore < 0.5
    assert absence.keyPlayerTier in {"rotation", "depth"}


def test_ever_present_defender_scores_as_important_even_with_lower_market_value() -> None:
    absence = score_absence(
        PlayerAvailability(
            playerName="Reliable Center Back",
            position="defender",
            status="out",
            impactScore=0.36,
            seasonAppearances=24,
            seasonMinutesPlayed=2_100,
            marketValueEur=8_000_000,
        )
    )

    assert absence.playerImportanceScore is not None
    assert absence.playerImportanceScore >= 0.55
    assert absence.keyPlayerTier == "important"


def test_missing_transfermarkt_fields_falls_back_to_source_score_and_position() -> None:
    absence = score_absence(
        PlayerAvailability(
            playerName="Fallback Full Back",
            position="full-back",
            status="out",
            impactScore=0.52,
        )
    )

    assert absence.sourceImpactScore == 0.52
    assert absence.playerImportanceScore is not None
    assert absence.playerImportanceScore > 0.45
    assert absence.position == "FB"

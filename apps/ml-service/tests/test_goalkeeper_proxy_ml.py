from ml_app.models import (
    GoalkeeperContext,
    IntelligencePayload,
    MatchContext,
    MatchCoverage,
    MatchSourceMetadata,
    MatchWeatherContext,
    OddsPayload,
    TeamFormSnapshot,
    TeamIntelligenceSnapshot,
    TeamProfile,
    TeamReference,
)
from ml_app.services.feature_engineering import (
    build_goalkeeper_proxy_features,
)
from ml_app.services.prediction import calculate_lambdas

NEUTRAL_PROFILE = TeamProfile(
    attackRating=0.5,
    defenseRating=0.5,
    tempoRating=0.5,
    aggressionRating=0.5,
    setPieceRating=0.5,
)


def _make_intelligence(
    home_gk: GoalkeeperContext | None = None,
    away_gk: GoalkeeperContext | None = None,
) -> IntelligencePayload:
    return IntelligencePayload(
        home=TeamIntelligenceSnapshot(
            teamId="1",
            teamName="Home Team",
            absences=[],
            rotationRisk=0.1,
            restDays=3,
            motivation=0.5,
            lineupConfidence=0.7,
            teamProfile=NEUTRAL_PROFILE,
            availabilityPenalty=0.0,
            goalkeeperContext=home_gk,
        ),
        away=TeamIntelligenceSnapshot(
            teamId="2",
            teamName="Away Team",
            absences=[],
            rotationRisk=0.1,
            restDays=3,
            motivation=0.5,
            lineupConfidence=0.7,
            teamProfile=NEUTRAL_PROFILE,
            availabilityPenalty=0.0,
            goalkeeperContext=away_gk,
        ),
        provider="test",
        dataState="fresh",
    )


def _make_request(intelligence: IntelligencePayload):
    from ml_app.models import InternalPredictRequest, TeamEventHistory

    return InternalPredictRequest(
        jobId="job-1",
        matchId="test-1",
        match=MatchContext(
            matchId="test-1",
            kickoffAt="2026-05-20T19:00:00Z",
            league="Test League",
            homeTeam=TeamReference(id="1", name="Home Team"),
            awayTeam=TeamReference(id="2", name="Away Team"),
            source=MatchSourceMetadata(provider="test", dataState="fresh"),
            coverage=MatchCoverage(baseData="fresh", form="fresh"),
            form=[
                TeamFormSnapshot(
                    teamId="1",
                    teamName="Home Team",
                    homeAwayFlag="home",
                    avgGoalsScored=1.5,
                    avgGoalsConceded=1.0,
                    xgFor=1.5,
                    xgAgainst=1.0,
                    xgDiff=0.5,
                    dataState="fresh",
                ),
                TeamFormSnapshot(
                    teamId="2",
                    teamName="Away Team",
                    homeAwayFlag="away",
                    avgGoalsScored=1.2,
                    avgGoalsConceded=1.3,
                    xgFor=1.2,
                    xgAgainst=1.3,
                    xgDiff=-0.1,
                    dataState="fresh",
                ),
            ],
        ),
        intelligence=intelligence,
        odds=OddsPayload(provider="test", dataState="fresh", snapshots=[]),
        teamHistories=TeamEventHistory(),
    )


def test_goalkeeper_proxy_skipped_when_no_context() -> None:
    intelligence = _make_intelligence()
    request = _make_request(intelligence)
    features = build_goalkeeper_proxy_features(request)
    assert features.skipped is True
    assert features.home_quality_proxy == 0.5
    assert features.away_quality_proxy == 0.5


def test_goalkeeper_proxy_neutral_when_both_neutral() -> None:
    home_gk = GoalkeeperContext(
        expectedStarterName="Home GK",
        qualityProxy=0.5,
        dataConfidence=0.5,
        sampleSize=3,
    )
    away_gk = GoalkeeperContext(
        expectedStarterName="Away GK",
        qualityProxy=0.5,
        dataConfidence=0.5,
        sampleSize=3,
    )
    intelligence = _make_intelligence(home_gk=home_gk, away_gk=away_gk)
    request = _make_request(intelligence)
    features = build_goalkeeper_proxy_features(request)
    assert features.skipped is True
    assert features.home_lambda_adjustment == 0.0
    assert features.away_lambda_adjustment == 0.0


def test_strong_home_gk_reduces_opponent_lambda() -> None:
    home_gk = GoalkeeperContext(
        expectedStarterName="Strong GK",
        qualityProxy=0.8,
        dataConfidence=0.8,
        sampleSize=4,
    )
    away_gk = GoalkeeperContext(
        expectedStarterName="Average GK",
        qualityProxy=0.5,
        dataConfidence=0.5,
        sampleSize=3,
    )
    intelligence = _make_intelligence(home_gk=home_gk, away_gk=away_gk)
    request = _make_request(intelligence)
    features = build_goalkeeper_proxy_features(request)

    assert features.home_quality_proxy == 0.8
    assert features.away_quality_proxy == 0.5
    assert features.away_lambda_adjustment < 0
    assert abs(features.away_lambda_adjustment) <= 0.025


def test_weak_home_gk_raises_opponent_lambda() -> None:
    home_gk = GoalkeeperContext(
        expectedStarterName="Weak GK",
        qualityProxy=0.25,
        dataConfidence=0.7,
        sampleSize=3,
    )
    away_gk = GoalkeeperContext(
        expectedStarterName="Average GK",
        qualityProxy=0.5,
        dataConfidence=0.5,
        sampleSize=3,
    )
    intelligence = _make_intelligence(home_gk=home_gk, away_gk=away_gk)
    request = _make_request(intelligence)
    features = build_goalkeeper_proxy_features(request)

    assert features.home_quality_proxy == 0.25
    assert features.away_lambda_adjustment > 0


def test_goalkeeper_lambda_adjustment_is_capped() -> None:
    home_gk = GoalkeeperContext(
        expectedStarterName="Very Strong GK",
        qualityProxy=0.92,
        dataConfidence=0.9,
        sampleSize=5,
    )
    away_gk = GoalkeeperContext(
        expectedStarterName="Very Weak GK",
        qualityProxy=0.15,
        dataConfidence=0.8,
        sampleSize=4,
    )
    intelligence = _make_intelligence(home_gk=home_gk, away_gk=away_gk)
    request = _make_request(intelligence)
    features = build_goalkeeper_proxy_features(request)

    assert abs(features.home_lambda_adjustment) <= 0.025
    assert abs(features.away_lambda_adjustment) <= 0.025


def test_low_confidence_reduces_goalkeeper_effect() -> None:
    home_gk_low_conf = GoalkeeperContext(
        expectedStarterName="Uncertain GK",
        qualityProxy=0.8,
        dataConfidence=0.2,
        sampleSize=1,
    )
    home_gk_high_conf = GoalkeeperContext(
        expectedStarterName="Certain GK",
        qualityProxy=0.8,
        dataConfidence=0.8,
        sampleSize=4,
    )
    away_gk = GoalkeeperContext(
        expectedStarterName="Average GK",
        qualityProxy=0.5,
        dataConfidence=0.5,
        sampleSize=3,
    )

    int_low = _make_intelligence(home_gk=home_gk_low_conf, away_gk=away_gk)
    req_low = _make_request(int_low)
    feat_low = build_goalkeeper_proxy_features(req_low)

    int_high = _make_intelligence(home_gk=home_gk_high_conf, away_gk=away_gk)
    req_high = _make_request(int_high)
    feat_high = build_goalkeeper_proxy_features(req_high)

    assert abs(feat_low.away_lambda_adjustment) < abs(feat_high.away_lambda_adjustment)


def test_missing_gk_data_is_neutral() -> None:
    home_gk = GoalkeeperContext(
        expectedStarterName="Known GK",
        qualityProxy=0.7,
        dataConfidence=0.7,
        sampleSize=3,
    )
    intelligence = _make_intelligence(home_gk=home_gk, away_gk=None)
    request = _make_request(intelligence)
    features = build_goalkeeper_proxy_features(request)

    assert features.away_quality_proxy == 0.5
    assert features.away_data_confidence == 0.0


def test_goalkeeper_proxy_prediction_changes_only_opponent_lambda() -> None:
    baseline = _make_request(_make_intelligence())
    strong_home = _make_request(
        _make_intelligence(
            home_gk=GoalkeeperContext(
                expectedStarterName="Strong GK",
                qualityProxy=0.8,
                dataConfidence=0.8,
                sampleSize=4,
            )
        )
    )

    base_home, base_away, *_ = calculate_lambdas(baseline, 0.0, 0.0, 0.0)
    adjusted_home, adjusted_away, *_ = calculate_lambdas(strong_home, 0.0, 0.0, 0.0)

    assert adjusted_home == base_home
    assert adjusted_away < base_away

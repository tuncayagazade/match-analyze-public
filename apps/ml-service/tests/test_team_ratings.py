"""Tests for the offline team-ratings runtime fallback (Phase B1/B3)."""

import json

from ml_app.models import InternalPredictRequest
from ml_app.services import team_ratings
from ml_app.services.prediction import run_prediction
from ml_app.services.team_ratings import (
    build_ratings_prior,
    resolve_team_key,
    slugify,
    stripped_slug,
)
from test_internal_routes import prediction_request_payload


def snapshot_fixture() -> dict:
    return {
        "schemaVersion": 1,
        "generatedAt": "2026-07-01T00:00:00+00:00",
        "kind": "offline_ratings_snapshot_v1",
        "dixonColes": {
            "options": {"learningRate": 0.05, "halfLifeDays": 390.0, "warmupMatches": 12},
            "leagues": {
                "Premier League": {
                    "logHomeGoals": 0.37,
                    "logAwayGoals": 0.12,
                    "homeAdvantage": 0.05,
                    "matches": 8000,
                }
            },
            "teams": {
                "football-data-co-uk:team:arsenal": {
                    "attack": 0.30,
                    "defense": 0.25,
                    "matches": 700,
                    "lastSeen": "2026-03-01T15:00:00+00:00",
                },
                "football-data-co-uk:team:liverpool": {
                    "attack": 0.22,
                    "defense": 0.18,
                    "matches": 650,
                    "lastSeen": "2026-03-01T15:00:00+00:00",
                },
                "football-data-co-uk:team:man-united": {
                    "attack": 0.10,
                    "defense": 0.05,
                    "matches": 640,
                    "lastSeen": "2026-03-01T15:00:00+00:00",
                },
                "football-data-co-uk:team:ac-milan": {
                    "attack": 0.05,
                    "defense": 0.02,
                    "matches": 40,
                    "lastSeen": "2024-05-01T15:00:00+00:00",
                },
                "football-data-co-uk:team:milan": {
                    "attack": 0.20,
                    "defense": 0.15,
                    "matches": 600,
                    "lastSeen": "2026-03-01T15:00:00+00:00",
                },
                "football-data-co-uk:team:newteam": {
                    "attack": 0.0,
                    "defense": 0.0,
                    "matches": 2,
                    "lastSeen": "2026-03-01T15:00:00+00:00",
                },
            },
        },
        "eloGoals": {"options": {}, "ratings": {}, "matches": {}},
    }


def write_snapshot(tmp_path, snapshot: dict) -> None:
    ratings_dir = tmp_path / "ratings"
    ratings_dir.mkdir(parents=True, exist_ok=True)
    (ratings_dir / "default.json").write_text(json.dumps(snapshot), encoding="utf8")


def patch_artifact_root(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(team_ratings, "artifact_root", lambda: tmp_path)
    team_ratings._INDEX_CACHE = None


def test_slugify_matches_import_side_behavior():
    assert slugify("Bayer 04 Leverkusen") == "bayer-04-leverkusen"
    assert slugify("Nott'm Forest") == "nottm-forest"
    assert slugify("M'gladbach") == "mgladbach"
    assert slugify("São Paulo") == "sao-paulo"
    assert stripped_slug("fc-porto") == "porto"
    assert stripped_slug("ss-lazio") == "lazio"
    assert stripped_slug("manchester-united-fc") == "manchester-united"


def test_resolve_team_key_exact_alias_and_support_preference(monkeypatch, tmp_path):
    snapshot = snapshot_fixture()
    write_snapshot(tmp_path, snapshot)
    patch_artifact_root(monkeypatch, tmp_path)
    loaded = team_ratings.load_ratings_snapshot()

    assert resolve_team_key("Arsenal", None, loaded) == "football-data-co-uk:team:arsenal"
    assert resolve_team_key("Manchester United FC", None, loaded) == "football-data-co-uk:team:man-united"
    # Both an exact hit (ac-milan, 40 matches) and an alias hit (milan, 600
    # matches) exist; support-based selection must pick the well-fed entry.
    assert resolve_team_key("AC Milan", None, loaded) == "football-data-co-uk:team:milan"
    assert resolve_team_key("Unknown Wanderers", None, loaded) is None


def test_ratings_prior_decay_and_weight(monkeypatch, tmp_path):
    snapshot = snapshot_fixture()
    write_snapshot(tmp_path, snapshot)
    patch_artifact_root(monkeypatch, tmp_path)

    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = []
    request = InternalPredictRequest.model_validate(payload)
    prior = build_ratings_prior(request)
    assert prior is not None
    # Arsenal attack 0.30 vs Liverpool defense 0.18 on top of the league base.
    assert prior.home_lambda > prior.away_lambda
    assert 0.0 < prior.weight <= 0.75
    assert prior.max_staleness_days > 0

    # A brand-new team (2 matches) must produce a near-zero weight pairing.
    payload["match"]["awayTeam"] = {"id": "newteam", "name": "Newteam"}
    request = InternalPredictRequest.model_validate(payload)
    thin_prior = build_ratings_prior(request)
    assert thin_prior is not None
    assert thin_prior.weight < 0.2


def test_staleness_halves_ratings_after_half_life(monkeypatch, tmp_path):
    # Two separate artifact roots: rewriting the same file within one mtime
    # tick would serve the cached first snapshot for the second load.
    stale_root = tmp_path / "stale"
    fresh_root = tmp_path / "fresh"
    snapshot = snapshot_fixture()
    for entry in snapshot["dixonColes"]["teams"].values():
        entry["lastSeen"] = "2025-03-02T12:00:00+00:00"
    write_snapshot(stale_root, snapshot)
    patch_artifact_root(monkeypatch, stale_root)

    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = []
    payload["match"]["kickoffAt"] = "2026-03-27T12:00:00Z"  # ~390 days later
    request = InternalPredictRequest.model_validate(payload)
    prior = build_ratings_prior(request)
    assert prior is not None

    write_snapshot(fresh_root, snapshot_fixture())
    patch_artifact_root(monkeypatch, fresh_root)
    fresh_prior = build_ratings_prior(request)
    assert fresh_prior is not None
    # Stale ratings shrink toward the league mean, so the home/away lambda gap
    # must be smaller than with fresh ratings.
    assert abs(prior.home_lambda - prior.away_lambda) < abs(
        fresh_prior.home_lambda - fresh_prior.away_lambda
    )


def test_run_prediction_uses_ratings_fallback_without_odds(monkeypatch, tmp_path):
    snapshot = snapshot_fixture()
    write_snapshot(tmp_path, snapshot)
    patch_artifact_root(monkeypatch, tmp_path)

    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = []
    request = InternalPredictRequest.model_validate(payload)
    response = run_prediction(request)

    assert response.featureSummary.ratingsPriorApplied is True
    assert response.featureSummary.noOddsWinnerBase == "contextual_dc"
    assert response.featureSummary.winnerBaseSource == "contextual_dc"
    assert response.featureSummary.ratingsPriorSupportMatches > 0
    assert any(
        item.key == "team_ratings_prior" for item in response.breakdown.contributions
    )
    winner = response.winnerPrediction
    assert abs(winner["home"] + winner["draw"] + winner["away"] - 1.0) < 0.01


def test_run_prediction_ignores_ratings_with_real_odds(monkeypatch, tmp_path):
    snapshot = snapshot_fixture()
    write_snapshot(tmp_path, snapshot)
    patch_artifact_root(monkeypatch, tmp_path)

    payload = prediction_request_payload()
    request = InternalPredictRequest.model_validate(payload)
    response = run_prediction(request)

    assert response.featureSummary.ratingsPriorApplied is False
    assert response.featureSummary.noOddsWinnerBase is None
    assert response.featureSummary.winnerBaseSource == "market_direct"
    assert not any(
        item.key == "team_ratings_prior" for item in response.breakdown.contributions
    )


def test_missing_snapshot_keeps_legacy_behavior(monkeypatch, tmp_path):
    patch_artifact_root(monkeypatch, tmp_path)  # empty dir: no ratings artifact

    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = []
    request = InternalPredictRequest.model_validate(payload)
    response = run_prediction(request)

    assert response.featureSummary.ratingsPriorApplied is False
    # kNN retirement applies regardless of ratings availability.
    assert response.featureSummary.noOddsWinnerBase == "contextual_dc"

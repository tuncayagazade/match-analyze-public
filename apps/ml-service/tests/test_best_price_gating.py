"""Tests for best-price value gating and expected CLV (Phase B2).

Evidence basis: the full-scale backtest showed value only exists when taking
the best captured price (edge>=5% -> +2.7% ROI, 56% CLV hit) while
average-price betting loses. The gates engage only when >=2 distinct
bettable books are captured; single-source flows keep legacy behavior.
"""

from ml_app.models import InternalExplainRequest, InternalPredictRequest
from ml_app.services.explanation import (
    best_market_selection,
    build_bet_candidates,
    eligibility_failures,
)
from ml_app.services.prediction import run_prediction
from test_internal_routes import prediction_request_payload


def snapshot(
    source: str,
    selection: str,
    odds: float,
    *,
    market: str = "1x2",
    bookmaker: str | None = None,
    fair: float | None = None,
    captured_at: str | None = None,
    line_value: float | None = None,
) -> dict:
    return {
        "source": source,
        "bookmaker": bookmaker,
        "market": market,
        "selection": selection,
        "lineValue": line_value,
        "oddsValue": odds,
        "impliedProbability": round(1 / odds, 4),
        "fairProbability": fair,
        "phase": "preclose",
        "capturedAt": captured_at,
    }


def two_book_1x2_snapshots() -> list[dict]:
    rows = []
    for book, prices in (
        ("pinnacle", {"home": 2.10, "draw": 3.40, "away": 3.60}),
        ("betfair_ex_uk", {"home": 2.24, "draw": 3.55, "away": 3.70}),
    ):
        for selection, odds in prices.items():
            rows.append(
                snapshot(
                    f"the-odds-api:{book}",
                    selection,
                    odds,
                    bookmaker=book,
                    captured_at="2026-03-26T10:00:00Z",
                )
            )
    return rows


def explain_request(odds_snapshots: list[dict]) -> InternalExplainRequest:
    payload = prediction_request_payload()
    payload["odds"]["snapshots"] = odds_snapshots
    payload["odds"]["dataState"] = "fresh"
    prediction = run_prediction(InternalPredictRequest.model_validate(payload))
    return InternalExplainRequest.model_validate(
        {
            "jobId": "job-bp",
            "matchId": payload["matchId"],
            "match": payload["match"],
            "prediction": prediction.model_dump(mode="json"),
            "intelligence": payload["intelligence"],
            "odds": payload["odds"],
        }
    )


class SnapshotView:
    def __init__(self, data: dict):
        self.source = data["source"]
        self.bookmaker = data.get("bookmaker")
        self.market = data["market"]
        self.selection = data["selection"]
        self.phase = data.get("phase")
        self.lineValue = data.get("lineValue")
        self.oddsValue = data["oddsValue"]
        self.fairProbability = data.get("fairProbability")
        self.capturedAt = data.get("capturedAt")
        self.metadata = data.get("metadata")


def test_exchange_prices_use_net_commission_and_shared_venue_identity():
    raw = snapshot("the-odds-api:betfair_ex_uk", "home", 2.3, bookmaker="Betfair UK")
    raw["metadata"] = {"isExchange": True, "exchangeCommission": .05, "executionVenue": "betfair_exchange"}
    uk = SnapshotView(raw)
    eu = SnapshotView({**raw, "source": "the-odds-api:betfair_ex_eu", "bookmaker": "Betfair EU"})
    best, _, count = best_market_selection([uk, eu], "1x2", "home")
    assert abs(best - 2.235) < 1e-10
    assert count == 1
    assert uk.oddsValue == 2.3  # preserve raw observations
    eu.metadata = {"isExchange": True, "executionEligible": False}
    assert best_market_selection([eu], "1x2", "home") == (None, None, 0)


def test_opticodds_quote_reaches_existing_joint_candidates():
    rows = two_book_1x2_snapshots()
    for book in ("betmgm", "draftkings"):
        rows.append(snapshot(f"opticodds-sgp:{book}", "over25_btts_yes", 2.8,
                             market="joint", bookmaker=book, captured_at="2026-03-26T10:00:00Z"))
    candidates = build_bet_candidates(explain_request(rows))
    joint = next(c for c in candidates if c["selection"] == "over25_btts_yes")
    assert joint["bestOdds"] == 2.8
    assert joint["bettableBookCount"] == 2
    assert joint["expectedClvBasis"] == "joint_model"


def test_batch_combination_quotes_are_not_recommended_as_executable_prices():
    rows = two_book_1x2_snapshots()
    rows.append({**snapshot("api-football-odds:8", "over25_btts_yes", 99,
        market="joint", bookmaker="Bet365", captured_at="2026-03-26T10:00:00Z"),
        "metadata": {"executionEligible": False, "timestampBasis": "provider_batch_update"}})
    candidates = build_bet_candidates(explain_request(rows))
    assert not any(c["selection"] == "over25_btts_yes" for c in candidates)


def test_best_market_selection_prefers_freshest_price_per_book():
    snapshots = [
        SnapshotView(snapshot("the-odds-api:pinnacle", "home", 2.30, bookmaker="pinnacle", captured_at="2026-03-26T08:00:00Z")),
        SnapshotView(snapshot("the-odds-api:pinnacle", "home", 2.10, bookmaker="pinnacle", captured_at="2026-03-26T10:00:00Z")),
        SnapshotView(snapshot("the-odds-api:betfair_ex_uk", "home", 2.24, bookmaker="betfair_ex_uk", captured_at="2026-03-26T10:00:00Z")),
        SnapshotView(snapshot("bet365", "home", 9.99)),  # not a bettable source
    ]
    best_odds, best_book, book_count = best_market_selection(snapshots, "1x2", "home")
    # Pinnacle's stale 2.30 must be superseded by its fresh 2.10; best price
    # is then the exchange's 2.24 across two distinct books.
    assert best_odds == 2.24
    assert best_book == "betfair_ex_uk"
    assert book_count == 2


def test_new_gates_only_engage_with_multiple_books():
    request = explain_request(two_book_1x2_snapshots())

    multi = eligibility_failures(
        request,
        "1x2",
        edge=0.06,
        expected_value=0.09,
        confidence=0.9,
        best_price_expected_value=0.02,
        expected_clv_percent=-0.01,
        bettable_book_count=2,
    )
    assert "best_price_value_below_threshold" in multi
    assert "expected_clv_not_positive" in multi

    passing = eligibility_failures(
        request,
        "1x2",
        edge=0.06,
        expected_value=0.09,
        confidence=0.9,
        best_price_expected_value=0.07,
        expected_clv_percent=0.015,
        bettable_book_count=2,
    )
    assert "best_price_value_below_threshold" not in passing
    assert "expected_clv_not_positive" not in passing

    single = eligibility_failures(
        request,
        "1x2",
        edge=0.06,
        expected_value=0.09,
        confidence=0.9,
        best_price_expected_value=None,
        expected_clv_percent=None,
        bettable_book_count=1,
    )
    assert "best_price_value_below_threshold" not in single
    assert "expected_clv_not_positive" not in single


def test_candidates_carry_best_price_and_expected_clv_fields():
    request = explain_request(two_book_1x2_snapshots())
    candidates = build_bet_candidates(request)
    one_x_two = [candidate for candidate in candidates if candidate["market"] == "1x2"]
    assert one_x_two, "expected 1x2 candidates from two-book snapshots"
    for candidate in one_x_two:
        assert candidate["bettableBookCount"] == 2
        assert candidate["bestOdds"] is not None
        assert candidate["bestOdds"] >= candidate["averageOdds"] - 1e-9
        assert candidate["bestOddsBookmaker"] in {"pinnacle", "betfair_ex_uk"}
        assert candidate["expectedClvPercent"] is not None
        # Best price above the cross-book fair implies positive expected CLV
        # exactly when the best book beats the consensus margin.
        reconstructed = candidate["bestOdds"] * candidate["marketFairProbability"] - 1
        assert abs(reconstructed - candidate["expectedClvPercent"]) < 0.01


def steam_artifact_fixture(intercept: float) -> dict:
    """A gate-passed winner steam model that applies a constant logit drift."""

    from ml_app.services.steam import LEAGUE_GROUP_ORDER

    features = [
        "pre_logit", "pre_prob", "longshot", "overround", "disagreement",
        "book_count", "is_draw", "is_away", "is_over",
    ] + [f"league_{group}" for group in LEAGUE_GROUP_ORDER[:-1]]
    return {
        "schemaVersion": 1,
        "kind": "steam_model_v1",
        "markets": {
            "winner": {
                "modelType": "steam_logit_drift_v1",
                "status": "passed",
                "features": features,
                "coefficients": {name: 0.0 for name in features},
                "normalization": {
                    name: {"mean": 0.0, "std": 1.0, "missingValue": 0.0} for name in features
                },
                "intercept": intercept,
            }
        },
        "gates": {"winner": {"passed": True}},
    }


def test_expected_clv_uses_steam_model_when_published(monkeypatch, tmp_path):
    import json as json_module

    from ml_app.services import steam

    steam_dir = tmp_path / "steam"
    steam_dir.mkdir(parents=True)
    (steam_dir / "default.json").write_text(
        json_module.dumps(steam_artifact_fixture(intercept=0.2)), encoding="utf8"
    )
    monkeypatch.setattr(steam, "artifact_root", lambda: tmp_path)

    request = explain_request(two_book_1x2_snapshots())
    candidates = build_bet_candidates(request)
    home = next(candidate for candidate in candidates if candidate["id"] == "1x2_home")
    assert home["expectedClvBasis"] == "steam_model"
    # A +0.2 logit drift raises the predicted closing probability above the
    # consensus fair, so expected CLV must exceed the static computation.
    static_clv = home["bestOdds"] * home["marketFairProbability"] - 1
    assert home["expectedClvPercent"] > static_clv


def test_expected_clv_falls_back_to_consensus_without_artifact(monkeypatch, tmp_path):
    from ml_app.services import steam

    monkeypatch.setattr(steam, "artifact_root", lambda: tmp_path)  # empty dir
    request = explain_request(two_book_1x2_snapshots())
    candidates = build_bet_candidates(request)
    home = next(candidate for candidate in candidates if candidate["id"] == "1x2_home")
    assert home["expectedClvBasis"] == "consensus_fair"
    static_clv = home["bestOdds"] * home["marketFairProbability"] - 1
    assert abs(home["expectedClvPercent"] - static_clv) < 0.01


def test_single_book_candidates_have_no_expected_clv():
    single_book = [
        snapshot("the-odds-api:pinnacle", sel, odds, bookmaker="pinnacle", captured_at="2026-03-26T10:00:00Z")
        for sel, odds in (("home", 2.10), ("draw", 3.40), ("away", 3.60))
    ]
    request = explain_request(single_book)
    candidates = build_bet_candidates(request)
    one_x_two = [candidate for candidate in candidates if candidate["market"] == "1x2"]
    assert one_x_two
    for candidate in one_x_two:
        assert candidate["bettableBookCount"] == 1
        assert candidate["expectedClvPercent"] is None
        assert "best_price_value_below_threshold" not in candidate["gateReasons"]
        assert "expected_clv_not_positive" not in candidate["gateReasons"]

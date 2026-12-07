from urllib.error import HTTPError

import pytest

from scraper_app.services.scraper_access_policy import ScraperAccessError, ScraperAccessPolicy


def test_access_policy_blocks_high_risk_domains() -> None:
    policy = ScraperAccessPolicy()

    guardian = policy.precheck("https://www.theguardian.com/football/team-news")
    transfermarkt = policy.precheck("https://www.transfermarkt.com/example")

    assert guardian.allowed is False
    assert "blocked" in (guardian.reason or "")
    assert transfermarkt.allowed is False


def test_access_policy_rejects_non_allowlisted_domains() -> None:
    policy = ScraperAccessPolicy()

    decision = policy.precheck("https://example.com/data.json")

    assert decision.allowed is False
    assert "allowlist" in (decision.reason or "")


def test_access_policy_limits_uefa_to_api_like_paths() -> None:
    policy = ScraperAccessPolicy()

    html = policy.precheck("https://www.uefa.com/uefachampionsleague/match/123/")
    feed = policy.precheck("https://www.uefa.com/api/lineups/123")

    assert html.allowed is False
    assert feed.allowed is True


def test_access_policy_opens_circuit_on_forbidden(monkeypatch) -> None:
    policy = ScraperAccessPolicy(circuit_breaker_seconds=60)

    def forbidden(*_args, **_kwargs):
        raise HTTPError(
            "https://understat.com/getLeagueData/EPL/2026",
            403,
            "Forbidden",
            None,
            None,
        )

    monkeypatch.setattr("scraper_app.services.scraper_access_policy.urlopen", forbidden)

    with pytest.raises(ScraperAccessError):
        policy.fetch_text("https://understat.com/getLeagueData/EPL/2026")

    decision = policy.precheck("https://understat.com/getLeagueData/EPL/2026")
    assert decision.allowed is False
    assert "circuit breaker" in (decision.reason or "")

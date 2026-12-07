from __future__ import annotations

import json
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen


DEFAULT_TIMEOUT_SECONDS = 8
BLOCKED_DOMAINS = {
    "theguardian.com",
    "www.theguardian.com",
    "transfermarkt.com",
    "www.transfermarkt.com",
    "transfermarkt.co.uk",
    "www.transfermarkt.co.uk",
}
ALLOWLISTED_DOMAINS = {
    "understat.com",
    "www.oddalerts.com",
    "api.oddalerts.com",
    "uefa.com",
    "www.uefa.com",
    "overpass-api.de",
    "overpass.kumi.systems",
    "api.opentopodata.org",
}
API_LIKE_PATH_MARKERS = (
    "/getLeagueData/",
    "/api/",
    "/v1/",
    "/export",
    "/feeds/",
)


@dataclass(frozen=True)
class AccessDecision:
    allowed: bool
    reason: str | None = None


@dataclass(frozen=True)
class FetchResult:
    url: str
    status: int
    body: str
    content_type: str | None = None


class ScraperAccessPolicy:
    def __init__(
        self,
        *,
        min_interval_seconds: float = 1.0,
        cache_ttl_seconds: int = 3600,
        circuit_breaker_seconds: int = 900,
        timeout_seconds: int = DEFAULT_TIMEOUT_SECONDS,
    ) -> None:
        self.min_interval_seconds = min_interval_seconds
        self.cache_ttl_seconds = cache_ttl_seconds
        self.circuit_breaker_seconds = circuit_breaker_seconds
        self.timeout_seconds = timeout_seconds
        self._last_request_at: dict[str, float] = {}
        self._cache: dict[str, tuple[datetime, FetchResult]] = {}
        self._circuit_open_until: dict[str, datetime] = {}

    def precheck(self, url: str) -> AccessDecision:
        parsed = urlparse(url)
        if parsed.scheme != "https":
            return AccessDecision(False, "Only HTTPS scraper gap-fill URLs are allowed.")

        domain = parsed.netloc.lower()
        if domain in BLOCKED_DOMAINS:
            return AccessDecision(False, f"{domain} is blocked by the conservative scraper policy.")
        if domain not in ALLOWLISTED_DOMAINS:
            return AccessDecision(False, f"{domain} is not on the conservative scraper allowlist.")

        if domain in {"uefa.com", "www.uefa.com"} and not self._is_api_like_path(parsed.path):
            return AccessDecision(False, "UEFA access is limited to API-like/feed URLs, not page HTML.")
        if domain in {"www.oddalerts.com", "api.oddalerts.com"} and not self._is_api_like_path(parsed.path):
            return AccessDecision(False, "OddAlerts access is limited to public export/API-like URLs.")

        circuit_until = self._circuit_open_until.get(domain)
        if circuit_until and circuit_until > datetime.now(UTC):
            return AccessDecision(False, f"{domain} circuit breaker is open until {circuit_until.isoformat()}.")

        return AccessDecision(True)

    def fetch_text(self, url: str) -> FetchResult:
        decision = self.precheck(url)
        if not decision.allowed:
            raise ScraperAccessError(decision.reason or "Scraper access denied.")

        cached = self._cache.get(url)
        if cached and cached[0] > datetime.now(UTC):
            return cached[1]

        domain = urlparse(url).netloc.lower()
        self._respect_rate_limit(domain)
        request = Request(
            url,
            headers={
                "User-Agent": "MatchAnalyzeGapFill/0.1 (+conservative-cache)",
                "Accept": "application/json,text/plain,*/*;q=0.8",
            },
        )
        try:
            with urlopen(request, timeout=self.timeout_seconds) as response:
                body = response.read().decode("utf-8", errors="replace")
                result = FetchResult(
                    url=url,
                    status=response.status,
                    body=body,
                    content_type=response.headers.get("content-type"),
                )
        except HTTPError as error:
            if error.code in {403, 429} or error.code >= 500:
                self._open_circuit(domain)
            raise ScraperAccessError(f"Scraper request failed: {error.code} {error.reason}") from error
        except URLError as error:
            raise ScraperAccessError(f"Scraper request failed: {error.reason}") from error

        self._cache[url] = (
            datetime.now(UTC) + timedelta(seconds=self.cache_ttl_seconds),
            result,
        )
        return result

    def fetch_json(self, url: str) -> Any:
        result = self.fetch_text(url)
        return json.loads(result.body)

    def _respect_rate_limit(self, domain: str) -> None:
        last_request = self._last_request_at.get(domain)
        now = time.monotonic()
        if last_request is not None:
            wait_for = self.min_interval_seconds - (now - last_request)
            if wait_for > 0:
                time.sleep(wait_for)
        self._last_request_at[domain] = time.monotonic()

    def _open_circuit(self, domain: str) -> None:
        self._circuit_open_until[domain] = datetime.now(UTC) + timedelta(
            seconds=self.circuit_breaker_seconds
        )

    @staticmethod
    def _is_api_like_path(path: str) -> bool:
        return any(marker in path for marker in API_LIKE_PATH_MARKERS)


class ScraperAccessError(RuntimeError):
    pass


default_access_policy = ScraperAccessPolicy()

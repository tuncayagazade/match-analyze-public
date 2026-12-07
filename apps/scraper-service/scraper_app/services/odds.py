from datetime import UTC, datetime

from scraper_app.models import InternalScrapeRequest, OddsPayload, OddsSnapshot
from scraper_app.providers.odds import ODDS_ADAPTERS
from scraper_app.providers.placeholder import PROVIDERS
from scraper_app.services.api_football_odds import collect_fixture_odds
from scraper_app.services.api_football_joint import collect_joint_odds
from scraper_app.services.odds_api import collect_event_odds
from scraper_app.services.opticodds_sgp import collect_sgp_odds
from scraper_app.services.openai_web_enrichment import (
    collect_live_odds,
    to_odds_snapshots,
)


def collect_odds(request: InternalScrapeRequest) -> OddsPayload:
    target_keys = request.targets or [provider.key for provider in PROVIDERS]
    scheduled_capture = "the-odds-api-scheduled" in target_keys
    odds_api_phase = resolve_odds_api_phase(target_keys)
    snapshots: list[OddsSnapshot] = []
    warnings: list[str] = []
    source_health = []

    for provider_key, adapter in ODDS_ADAPTERS.items():
        if provider_key not in target_keys:
            continue

        result = adapter.collect(request)
        snapshots.extend(result.snapshots)
        warnings.extend(result.warnings)

    live_result = collect_event_odds(request.match, phase=odds_api_phase)
    if live_result.snapshots:
        snapshots = merge_market_snapshots(
            base=snapshots,
            incoming=live_result.snapshots,
            markets={snapshot.market for snapshot in live_result.snapshots},
        )
    warnings.extend(live_result.warnings)

    sgp_result = collect_sgp_odds(request.match, phase=odds_api_phase)
    snapshots.extend(sgp_result.snapshots)
    warnings.extend(sgp_result.warnings)

    if not scheduled_capture and not has_complete_live_market_coverage(snapshots):
        api_football_result = collect_fixture_odds(
            request.match,
            fixture_id_override=resolve_api_football_fixture_id(request),
        )
        if api_football_result.snapshots:
            snapshots = merge_market_snapshots(
                base=snapshots,
                incoming=api_football_result.snapshots,
                markets={snapshot.market for snapshot in api_football_result.snapshots},
            )
        warnings.extend(api_football_result.warnings)
        source_health.extend(api_football_result.sourceHealth)

    joint_result = collect_joint_odds(request.match,
        fixture_id_override=resolve_api_football_fixture_id(request), phase=odds_api_phase)
    snapshots = merge_market_snapshots(base=snapshots, incoming=joint_result.snapshots, markets={"joint"})
    warnings.extend(joint_result.warnings)

    if scheduled_capture:
        return OddsPayload(
            snapshots=snapshots,
            provider="the-odds-api",
            dataState="fresh" if live_result.snapshots and not quality_warnings(warnings) else "partial",
            collectedAt=datetime.now(UTC).isoformat(),
            warnings=list(dict.fromkeys(warnings)),
            sourceHealth=source_health,
        )

    if not has_complete_market(
        snapshots,
        market="1x2",
        selections={"home", "draw", "away"},
        live_only=True,
    ):
        live_web_result = collect_live_odds(request.match)
        if live_web_result and live_web_result.selections:
            web_snapshots = to_odds_snapshots(live_web_result)
            snapshots = merge_market_snapshots(
                base=snapshots,
                incoming=web_snapshots,
                markets={"1x2"},
            )
        if live_web_result:
            warnings.extend(live_web_result.warnings)

    if not snapshots:
        warnings.append("No odds targets matched the request.")
    elif not has_complete_live_market_coverage(snapshots):
        warnings.append(
            "Using derived odds prior for missing markets because live bookmaker coverage is incomplete; market blend is degraded."
        )
    else:
        warnings = [
            warning
            for warning in warnings
            if "Derived odds prior is not a live bookmaker market" not in warning
            and "Using derived odds prior" not in warning
        ]

    data_state = (
        "fresh"
        if has_complete_live_market_coverage(snapshots) and not quality_warnings(warnings)
        else "partial"
    )
    if request.match.coverage.baseData == "stale":
        data_state = "stale"

    return OddsPayload(
        snapshots=snapshots,
        provider="scraper-service",
        dataState=data_state,
        collectedAt=datetime.now(UTC).isoformat(),
        warnings=list(dict.fromkeys(warnings)),
        sourceHealth=list({(item.provider, item.endpoint, item.message): item for item in source_health}.values()),
    )


def quality_warnings(warnings: list[str]) -> list[str]:
    # Optional breadth / SGP diagnostics do not invalidate complete main lines.
    return [warning for warning in warnings
            if not warning.startswith(("Bookmaker coverage:", "OpticOdds", "API-Football joint:"))]


def resolve_odds_api_phase(target_keys: list[str]) -> str:
    for key in target_keys:
        if not key.startswith("phase:"):
            continue
        phase = key.split(":", 1)[1].strip().lower()
        if phase in {"opening", "movement", "preclose", "closing", "live"}:
            return phase
    return "live"


def resolve_api_football_fixture_id(request: InternalScrapeRequest) -> str | None:
    if request.match.source.provider == "api-football":
        return request.match.source.externalMatchId

    provider_context = request.providerContext
    if provider_context is None:
        return None

    for source in provider_context.sources:
        if source.provider == "api-football" and source.externalMatchId:
            return source.externalMatchId

    return None


def uses_only_derived_odds(snapshots: list[OddsSnapshot]) -> bool:
    return bool(snapshots) and all(
        snapshot.source.startswith("derived-") for snapshot in snapshots
    )


def has_complete_live_market_coverage(snapshots: list[OddsSnapshot]) -> bool:
    return (
        has_complete_market(
            snapshots,
            market="1x2",
            selections={"home", "draw", "away"},
            live_only=True,
        )
        and has_complete_market(
            snapshots,
            market="totals",
            selections={"over", "under"},
            live_only=True,
            line_value=2.5,
            accept_any_line=True,
        )
        and has_complete_market(
            snapshots,
            market="btts",
            selections={"yes", "no"},
            live_only=True,
        )
    )


def has_complete_market(
    snapshots: list[OddsSnapshot],
    *,
    market: str,
    selections: set[str],
    live_only: bool,
    line_value: float | None = None,
    accept_any_line: bool = False,
) -> bool:
    filtered = [
        snapshot
        for snapshot in snapshots
        if snapshot.market == market
        and (not live_only or not snapshot.source.startswith("derived-"))
    ]

    if not filtered:
        return False

    if line_value is None:
        return selections.issubset({snapshot.selection for snapshot in filtered})

    exact_line = [
        snapshot for snapshot in filtered if snapshot.lineValue in {None, line_value}
    ]
    if selections.issubset({snapshot.selection for snapshot in exact_line}):
        return True

    if not accept_any_line:
        return False

    grouped_by_line: dict[float | None, set[str]] = {}
    for snapshot in filtered:
        grouped_by_line.setdefault(snapshot.lineValue, set()).add(snapshot.selection)

    return any(selections.issubset(found) for found in grouped_by_line.values())


def merge_market_snapshots(
    *,
    base: list[OddsSnapshot],
    incoming: list[OddsSnapshot],
    markets: set[str],
) -> list[OddsSnapshot]:
    # Replace derived priors, not other real books. Keep the freshest quote per
    # source/book/market/selection/line/phase when providers overlap.
    preserved = [snapshot for snapshot in base
                 if snapshot.market not in markets or not snapshot.source.startswith("derived-")]
    merged = {}
    for snapshot in [*preserved, *incoming]:
        key = (snapshot.source, snapshot.bookmaker, snapshot.market, snapshot.selection,
               snapshot.lineValue, snapshot.phase)
        current = merged.get(key)
        if current is None or (snapshot.capturedAt or "") >= (current.capturedAt or ""):
            merged[key] = snapshot
    return list(merged.values())

import os
from datetime import UTC, datetime
from math import asin, cos, log1p, radians, sin, sqrt

from scraper_app.models import (
    IntelligencePayload,
    InternalScrapeRequest,
    ScrapeLineupAppearance,
    ScrapeTopPlayerSignal,
    TeamFormSnapshot,
    TeamIntelligenceSnapshot,
)
from scraper_app.services.local_intelligence import (
    build_snapshots,
    calculate_availability_penalty,
    calculate_attack_defense_penalties,
    calculate_squad_stability,
    infer_summary_lists,
    is_neutral_team_profile,
)
from scraper_app.services.lineup_history import (
    enrich_team_snapshot_from_lineup_history,
    enrich_snapshot_with_goalkeeper_context,
    merge_absence_note,
    normalize_player_key,
)
from scraper_app.services.absence_scoring import normalize_absences
from scraper_app.services.provider_intelligence import (
    ProviderIntelligenceResult,
    collect_provider_intelligence,
)
from scraper_app.services.conservative_gap_fill import (
    ConservativeGapFillResult,
    collect_conservative_gap_fill,
)
from scraper_app.services.openai_web_enrichment import (
    TeamContextSnapshot,
    TeamNewsLineup,
    TeamNewsResult,
    TeamXgResult,
    collect_team_context,
    collect_team_news,
    collect_team_xg,
)

LOW_CONFIDENCE_TEAM_PROFILE_BASELINES = {
    "tempoRating": 0.3,
    "aggressionRating": 0.28,
    "setPieceRating": 0.3,
}
MAX_TRUSTED_REST_DAYS = 30

CITY_COORDINATES = {
    "barcelona": (41.3874, 2.1686),
    "berlin": (52.52, 13.405),
    "bilbao": (43.263, -2.935),
    "birmingham": (52.4862, -1.8904),
    "brighton": (50.8225, -0.1372),
    "dortmund": (51.5136, 7.4653),
    "istanbul": (41.0082, 28.9784),
    "izmir": (38.4237, 27.1428),
    "kayseri": (38.7205, 35.4826),
    "leicester": (52.6369, -1.1398),
    "leipzig": (51.3397, 12.3731),
    "liverpool": (53.4084, -2.9916),
    "london": (51.5072, -0.1276),
    "manchester": (53.4808, -2.2426),
    "madrid": (40.4168, -3.7038),
    "milan": (45.4642, 9.19),
    "monaco": (43.7384, 7.4246),
    "munich": (48.1351, 11.582),
    "naples": (40.8518, 14.2681),
    "paris": (48.8566, 2.3522),
    "porto": (41.1579, -8.6291),
    "rome": (41.9028, 12.4964),
    "seville": (37.3891, -5.9845),
    "turin": (45.0703, 7.6869),
    "valencia": (39.4699, -0.3763),
}

TEAM_HOME_CITY_OVERRIDES = {
    "arsenal": "london",
    "aston villa": "birmingham",
    "atletico madrid": "madrid",
    "atlético madrid": "madrid",
    "bayern munich": "munich",
    "bayern münchen": "munich",
    "besiktas": "istanbul",
    "beşiktaş": "istanbul",
    "chelsea": "london",
    "crystal palace": "london",
    "everton": "liverpool",
    "fenerbahce": "istanbul",
    "fenerbahçe": "istanbul",
    "galatasaray": "istanbul",
    "getafe": "madrid",
    "inter": "milan",
    "internazionale": "milan",
    "juventus": "turin",
    "lazio": "rome",
    "manchester city": "manchester",
    "manchester united": "manchester",
    "monaco": "monaco",
    "napoli": "naples",
    "psg": "paris",
    "paris saint-germain": "paris",
    "real madrid": "madrid",
    "roma": "rome",
    "tottenham": "london",
    "west ham": "london",
}


def collect_match_intelligence(request: InternalScrapeRequest) -> IntelligencePayload:
    warnings: list[str] = []
    source_health = []

    home_snapshot, away_snapshot, local_warnings, _ = build_snapshots(
        request.match
    )
    home_snapshot, away_snapshot, preloaded_xg_notes = apply_preloaded_form_xg(
        home_snapshot,
        away_snapshot,
        request.match.form,
    )

    form_notes = list(local_warnings)
    form_notes.extend(preloaded_xg_notes)

    form_notes.extend(
        [
            f"{request.match.homeTeam.name} vs {request.match.awayTeam.name} in {request.match.league}.",
            f"Kickoff timezone: {request.match.kickoffTimezone or 'UTC'}.",
        ]
    )

    if request.match.coverage.baseData != "fresh":
        warnings.append(
            "Base match context is not fully fresh, so downstream intelligence may be degraded."
        )

    if request.match.form:
        form_notes.append("Preloaded form snapshots were received from the Node sync layer.")
    elif request.match.coverage.form == "partial":
        warnings.append("No preloaded form snapshots were available in the official-data handoff.")

    provider_intelligence = collect_provider_intelligence(request)
    if provider_intelligence:
        home_snapshot, away_snapshot = merge_provider_intelligence(
            home_snapshot,
            away_snapshot,
            provider_intelligence,
        )
        warnings.extend(provider_intelligence.warnings)
        source_health.extend(provider_intelligence.sourceHealth)
        if provider_intelligence.provenance:
            form_notes.append(
                "Provider-backed intelligence: "
                + ", ".join(provider_intelligence.provenance)
                + "."
            )
    form_notes.extend(external_prediction_notes(request))

    home_snapshot, away_snapshot, metric_notes = apply_cached_team_season_xg(
        home_snapshot,
        away_snapshot,
        request,
        include_xg=not has_current_season_xg_coverage(home_snapshot, away_snapshot),
    )
    form_notes.extend(metric_notes)

    home_snapshot, away_snapshot, cached_context_notes = apply_cached_team_context(
        home_snapshot,
        away_snapshot,
        request,
    )
    form_notes.extend(cached_context_notes)

    home_snapshot, away_snapshot, lineup_history_notes = apply_lineup_history(
        home_snapshot,
        away_snapshot,
        request,
    )
    form_notes.extend(lineup_history_notes)

    conservative_gap_fill = collect_conservative_gap_fill(
        request,
        need_xg=not has_current_season_xg_coverage(home_snapshot, away_snapshot),
        need_lineups=should_collect_conservative_lineups(provider_intelligence),
        need_venue=should_collect_venue_context(request),
    )
    if conservative_gap_fill.xg_metrics:
        home_snapshot, away_snapshot, conservative_xg_notes = merge_conservative_xg(
            home_snapshot,
            away_snapshot,
            conservative_gap_fill,
        )
        form_notes.extend(conservative_xg_notes)
    if conservative_gap_fill.lineups:
        home_snapshot, away_snapshot = merge_conservative_lineups(
            home_snapshot,
            away_snapshot,
            conservative_gap_fill,
        )
        form_notes.append("Conservative lineup gap-fill used allowed UEFA API-like source data.")
    if conservative_gap_fill.source_evidence:
        form_notes.extend(source_evidence_notes(conservative_gap_fill))
    warnings.extend(conservative_gap_fill.warnings)

    home_snapshot = attach_travel_load(home_snapshot, request, "home")
    away_snapshot = attach_travel_load(away_snapshot, request, "away")
    home_snapshot = attach_tactical_matchup(home_snapshot, away_snapshot)
    away_snapshot = attach_tactical_matchup(away_snapshot, home_snapshot)
    home_snapshot = attach_regime_state(home_snapshot)
    away_snapshot = attach_regime_state(away_snapshot)

    openai_team_news_lineups = []
    team_news_result: TeamNewsResult | None = None
    if openai_intelligence_fallback_enabled():
        if not has_current_season_xg_coverage(home_snapshot, away_snapshot):
            team_xg = collect_team_xg(request.match)
            if team_xg:
                home_snapshot, away_snapshot = merge_team_xg(
                    home_snapshot,
                    away_snapshot,
                    team_xg,
                )
                warnings.extend(team_xg.warnings)
                if team_xg.homeXgFor is not None and team_xg.homeXgAgainst is not None:
                    form_notes.append(
                        f"{home_snapshot.teamName} live xG: {team_xg.homeXgFor:.2f} for, {team_xg.homeXgAgainst:.2f} against."
                    )
                if team_xg.awayXgFor is not None and team_xg.awayXgAgainst is not None:
                    form_notes.append(
                        f"{away_snapshot.teamName} live xG: {team_xg.awayXgFor:.2f} for, {team_xg.awayXgAgainst:.2f} against."
                    )
                if team_xg.sourceDomains:
                    form_notes.append(
                        "Live xG sources: " + ", ".join(team_xg.sourceDomains) + "."
                    )

        if should_collect_openai_team_news(provider_intelligence):
            team_news = collect_team_news(request.match)
            if team_news:
                team_news_result = team_news
                home_snapshot, away_snapshot = merge_team_news(
                    home_snapshot,
                    away_snapshot,
                    team_news,
                )
                warnings.extend(team_news.warnings)
                openai_team_news_lineups = team_news.lineups
                if team_news.sourceDomains:
                    form_notes.append(
                        "Live team-news sources: "
                        + ", ".join(team_news.sourceDomains)
                        + "."
                    )

    injuries, suspensions, lineups, inferred_form_notes = infer_summary_lists(
        home_snapshot, away_snapshot
    )
    form_notes.extend(inferred_form_notes)
    lineups = merge_lineup_summaries(lineups, openai_team_news_lineups)

    required_capability_warnings: list[str] = []
    if not has_current_season_xg_coverage(home_snapshot, away_snapshot):
        required_capability_warnings.append(
            "Required current-season xG coverage is missing for one or both teams."
        )
    if not has_grounded_availability_evidence(
        provider_intelligence,
        team_news_result,
        conservative_gap_fill,
    ):
        required_capability_warnings.append(
            "Required grounded player-availability coverage is missing."
        )
    warnings.extend(required_capability_warnings)

    data_state = "fresh"
    if request.match.coverage.baseData == "stale":
        data_state = "stale"
    elif (
        request.match.coverage.baseData != "fresh"
        or required_capability_warnings
    ):
        data_state = "partial"

    return IntelligencePayload(
        injuries=injuries,
        suspensions=suspensions,
        lineups=lineups,
        formNotes=dedupe(form_notes),
        home=home_snapshot,
        away=away_snapshot,
        provider="scraper-service",
        dataState=data_state,
        collectedAt=datetime.now(UTC).isoformat(),
        warnings=dedupe(warnings),
        venueContext=conservative_gap_fill.venue_context,
        sourceEvidence=conservative_gap_fill.source_evidence,
        sourceHealth=source_health,
    )


def openai_intelligence_fallback_enabled() -> bool:
    raw_value = os.getenv(
        "ENABLE_WEB_INTELLIGENCE_FALLBACK",
        os.getenv("ENABLE_OPENAI_INTELLIGENCE_FALLBACK", ""),
    )
    return raw_value.strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def should_collect_openai_team_news(
    provider_intelligence: ProviderIntelligenceResult | None,
) -> bool:
    if provider_intelligence is None:
        return True

    return provider_intelligence_allows_openai_news_fallback(provider_intelligence)


def should_collect_conservative_lineups(
    provider_intelligence: ProviderIntelligenceResult | None,
) -> bool:
    if provider_intelligence is None:
        return True

    sides = {lineup.teamSide for lineup in provider_intelligence.lineups}
    return not {"home", "away"}.issubset(sides)


def should_collect_venue_context(request: InternalScrapeRequest) -> bool:
    weather = request.match.weather
    if weather is None:
        return bool(request.match.venue)

    return any(
        value is None
        for value in (
            weather.venueLatitude,
            weather.venueLongitude,
            weather.venueCapacity,
            weather.venueSurface,
            weather.venueAltitudeM,
        )
    )


def provider_intelligence_allows_openai_news_fallback(
    provider_intelligence: ProviderIntelligenceResult,
) -> bool:
    warnings = [warning.lower() for warning in provider_intelligence.warnings]
    has_absence_rows = bool(
        provider_intelligence.homeAbsences or provider_intelligence.awayAbsences
    )
    has_lineup_rows = bool(provider_intelligence.lineups)

    if has_absence_rows:
        return False

    provider_could_not_supply_injuries = any(
        any(
            fragment in warning
            for fragment in (
                "api-football intelligence is unavailable",
                "api-football injury coverage is marked unsupported",
                "api-football returned no injury or suspension rows",
                "api-football intelligence reported an error",
                "api-football intelligence was rejected",
                "api-football intelligence was rate-limited",
                "api-football intelligence could not reach",
                "free plans do not have access",
                "check api_football_key",
            )
        )
        for warning in warnings
    )
    if provider_could_not_supply_injuries:
        return True

    provider_could_not_supply_lineups = any(
        any(
            fragment in warning
            for fragment in (
                "api-football lineup coverage is marked unsupported",
                "api-football returned an empty lineup response",
            )
        )
        for warning in warnings
    )
    return provider_could_not_supply_lineups and not has_lineup_rows


def external_prediction_notes(request: InternalScrapeRequest) -> list[str]:
    provider_context = request.providerContext
    if provider_context is None:
        return []

    notes: list[str] = []
    for source in provider_context.sources:
        prediction = source.externalPrediction
        if (
            not prediction
            or source.dataState != "fresh"
            or not source.externalMatchId
            or str(prediction.get("fixtureId") or "").strip()
            != str(source.externalMatchId).strip()
        ):
            continue

        winner = str(prediction.get("winnerName") or "").strip()
        advice = str(prediction.get("advice") or "").strip()
        if winner or advice:
            detail = f"API-Football external prediction comparison available"
            if winner:
                detail += f": winner lean {winner}"
            if advice:
                detail += f"; advice {advice}"
            notes.append(detail + ".")
        else:
            notes.append("API-Football external prediction comparison available.")

    return dedupe(notes)


def merge_provider_intelligence(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    provider_intelligence: ProviderIntelligenceResult,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot]:
    return (
        merge_team_snapshot(
            home_snapshot,
            provider_intelligence.homeAbsences,
            provider_intelligence.lineups,
            "home",
        ),
        merge_team_snapshot(
            away_snapshot,
            provider_intelligence.awayAbsences,
            provider_intelligence.lineups,
            "away",
        ),
    )


def apply_cached_team_season_xg(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    request: InternalScrapeRequest,
    *,
    include_xg: bool = True,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot, list[str]]:
    provider_context = request.providerContext
    if provider_context is None:
        return home_snapshot, away_snapshot, []

    snapshots = {
        "home": home_snapshot,
        "away": away_snapshot,
    }
    notes: list[str] = []
    used_metric = False

    for metric in provider_context.teamSeasonMetrics:
        if include_xg and metric.source != "api-football-team-statistics":
            snapshots[metric.teamSide] = merge_team_xg_snapshot(
                snapshots[metric.teamSide],
                metric.xgFor,
                metric.xgAgainst,
                xg_source=metric.source,
            )
        if metric.teamProfile:
            snapshots[metric.teamSide] = snapshots[metric.teamSide].model_copy(
                update={"teamProfile": metric.teamProfile}
            )
        if metric.topPlayers:
            snapshots[metric.teamSide] = enrich_absences_from_top_player_signals(
                snapshots[metric.teamSide],
                metric.topPlayers,
            )
        used_metric = True

    if used_metric:
        if include_xg and any(metric.source != "api-football-team-statistics" for metric in provider_context.teamSeasonMetrics):
            notes.append("Cached team-season xG was reused from TeamSeasonMetric.")
        if any(metric.teamProfile is not None for metric in provider_context.teamSeasonMetrics):
            notes.append("Structured season team-profile ratings were reused from TeamSeasonMetric.")
        if any(metric.topPlayers for metric in provider_context.teamSeasonMetrics):
            notes.append("API-Football top-player rankings adjusted absence importance where player names matched.")

    return snapshots["home"], snapshots["away"], notes


def apply_cached_team_context(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    request: InternalScrapeRequest,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot, list[str]]:
    provider_context = request.providerContext
    if provider_context is None:
        return home_snapshot, away_snapshot, []

    notes: list[str] = []
    snapshots = {
        "home": home_snapshot,
        "away": away_snapshot,
    }

    for team_side in ("home", "away"):
        context_snapshot = provider_context.teamContext.get(team_side)
        if context_snapshot is None:
            continue

        snapshots[team_side] = merge_team_context_snapshot(
            snapshots[team_side],
            TeamContextSnapshot(
                teamSide=context_snapshot.teamSide,
                restDays=context_snapshot.restDays,
                motivation=context_snapshot.motivation,
                tacticalNotes=[],
                teamProfile=None,
                competitionState=context_snapshot.competitionState,
            ),
            prefer_match_context=True,
        )

        if is_trusted_rest_days(context_snapshot.restDays):
            notes.append(
                f"{snapshots[team_side].teamName}: structured fixture history set rest days to {context_snapshot.restDays}."
            )
        if context_snapshot.tablePosition is not None and context_snapshot.motivation is not None:
            notes.append(
                f"{snapshots[team_side].teamName}: standings context set motivation to {context_snapshot.motivation:.2f} from position {context_snapshot.tablePosition}."
            )
        if context_snapshot.competitionState is not None:
            pressure_type = context_snapshot.competitionState.pressureType or "unknown"
            notes.append(
                f"{snapshots[team_side].teamName}: structured competition state marked {pressure_type} pressure."
            )

    return snapshots["home"], snapshots["away"], dedupe(notes)


def enrich_absences_from_top_player_signals(
    snapshot: TeamIntelligenceSnapshot,
    top_players: list[ScrapeTopPlayerSignal],
) -> TeamIntelligenceSnapshot:
    if not snapshot.absences or not top_players:
        return snapshot

    signals_by_player: dict[str, list[ScrapeTopPlayerSignal]] = {}
    for signal in top_players:
        signals_by_player.setdefault(normalize_player_key(signal.playerName), []).append(signal)

    enriched_absences = []
    changed = False
    for absence in snapshot.absences:
        signals = signals_by_player.get(normalize_player_key(absence.playerName), [])
        if not signals:
            enriched_absences.append(absence)
            continue

        source_score = max((signal.score or 0.0 for signal in signals), default=0.0)
        scorer_signal = any(signal.kind in {"scorer", "assist"} for signal in signals)
        card_signal = any(signal.kind in {"yellow_card", "red_card"} for signal in signals)
        importance_score = round(max(absence.playerImportanceScore or 0.0, source_score), 4)
        impact_floor = 0.72 if scorer_signal else 0.62 if card_signal else 0.5
        impact_score = round(max(absence.impactScore, impact_floor * max(importance_score, 0.55)), 4)
        tier = absence.keyPlayerTier
        if importance_score >= 0.78:
            tier = "core"
        elif importance_score >= 0.55 and tier in {None, "rotation", "depth"}:
            tier = "important"

        signal_labels = ", ".join(sorted({signal.kind.replace("_", " ") for signal in signals}))
        note = merge_absence_note(
            absence.note,
            f"API-Football top-player signal: {signal_labels}.",
        )
        enriched_absences.append(
            absence.model_copy(
                update={
                    "impactScore": min(impact_score, 0.95),
                    "sourceImpactScore": max(absence.sourceImpactScore or 0.0, source_score),
                    "playerImportanceScore": importance_score,
                    "keyPlayerTier": tier,
                    "note": note,
                }
            )
        )
        changed = True

    if not changed:
        return snapshot

    normalized = normalize_absences(enriched_absences)
    attack_penalty, defense_penalty = calculate_attack_defense_penalties(normalized)
    return snapshot.model_copy(
        update={
            "absences": normalized,
            "availabilityPenalty": calculate_availability_penalty(normalized),
            "attackAvailabilityPenalty": attack_penalty,
            "defenseAvailabilityPenalty": defense_penalty,
            "squadStability": calculate_squad_stability(normalized),
        }
    )


def apply_lineup_history(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    request: InternalScrapeRequest,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot, list[str]]:
    provider_context = request.providerContext
    if provider_context is None:
        return home_snapshot, away_snapshot, []

    lineup_history = provider_context.lineupHistory
    home_appearances = dedupe_lineup_appearances(lineup_history.home)
    away_appearances = dedupe_lineup_appearances(lineup_history.away)
    if not home_appearances and not away_appearances:
        return home_snapshot, away_snapshot, []

    home_snapshot = enrich_team_snapshot_from_lineup_history(home_snapshot, home_appearances)
    away_snapshot = enrich_team_snapshot_from_lineup_history(away_snapshot, away_appearances)

    home_confirmed_gk = extract_confirmed_goalkeeper_from_lineups(
        request, "home",
    )
    away_confirmed_gk = extract_confirmed_goalkeeper_from_lineups(
        request, "away",
    )
    home_snapshot = enrich_snapshot_with_goalkeeper_context(
        home_snapshot, home_appearances, home_confirmed_gk,
    )
    away_snapshot = enrich_snapshot_with_goalkeeper_context(
        away_snapshot, away_appearances, away_confirmed_gk,
    )

    notes = ["Stored lineup-history adjusted lineup confidence, replacement quality, and goalkeeper proxy."]
    if home_snapshot.goalkeeperContext and home_snapshot.goalkeeperContext.expectedStarterName:
        notes.append(
            f"{home_snapshot.teamName} goalkeeper proxy: "
            f"expected {home_snapshot.goalkeeperContext.expectedStarterName}, "
            f"quality {home_snapshot.goalkeeperContext.qualityProxy:.2f}, "
            f"confidence {home_snapshot.goalkeeperContext.dataConfidence:.2f}."
        )
    if away_snapshot.goalkeeperContext and away_snapshot.goalkeeperContext.expectedStarterName:
        notes.append(
            f"{away_snapshot.teamName} goalkeeper proxy: "
            f"expected {away_snapshot.goalkeeperContext.expectedStarterName}, "
            f"quality {away_snapshot.goalkeeperContext.qualityProxy:.2f}, "
            f"confidence {away_snapshot.goalkeeperContext.dataConfidence:.2f}."
        )

    return home_snapshot, away_snapshot, notes


def extract_confirmed_goalkeeper_from_lineups(
    request: InternalScrapeRequest,
    side: str,
) -> list[str] | None:
    provider_context = request.providerContext
    if provider_context is None:
        return None

    for source in provider_context.sources:
        if source.provider != "api-football":
            continue
        external_id = str(source.externalMatchId or "").strip()
        if not external_id:
            continue

        try:
            from scraper_app.services.provider_intelligence import (
                api_football_get,
                configured_api_key,
            )
            api_key = configured_api_key()
            if not api_key:
                return None

            payload = api_football_get(
                "/fixtures/lineups",
                {"fixture": external_id},
                api_key=api_key,
            )
            response = payload.get("response")
            if not isinstance(response, list):
                return None

            for item in response:
                if not isinstance(item, dict):
                    continue
                team = item.get("team")
                if not isinstance(team, dict):
                    continue
                team_id = str(team.get("id") or "").strip()
                team_name = str(team.get("name") or "").strip()
                match_side = None
                if side == "home":
                    if team_id == request.match.homeTeam.id or team_name.lower() == request.match.homeTeam.name.lower():
                        match_side = "home"
                else:
                    if team_id == request.match.awayTeam.id or team_name.lower() == request.match.awayTeam.name.lower():
                        match_side = "away"
                if match_side != side:
                    continue

                start_xi = item.get("startXI")
                if not isinstance(start_xi, list):
                    continue

                gk_names: list[str] = []
                for entry in start_xi:
                    if not isinstance(entry, dict):
                        continue
                    player = entry.get("player")
                    if not isinstance(player, dict):
                        continue
                    pos = str(player.get("pos") or "").strip()
                    name = str(player.get("name") or "").strip()
                    if pos == "G" and name:
                        gk_names.append(name)
                return gk_names if gk_names else None
        except Exception:
            return None

    return None


def dedupe_lineup_appearances(
    appearances: list[ScrapeLineupAppearance],
) -> list[ScrapeLineupAppearance]:
    deduped: dict[tuple[str | None, str, str], ScrapeLineupAppearance] = {}
    for appearance in appearances:
        key = (
            appearance.matchId,
            appearance.matchDate,
            appearance.playerName.lower(),
        )
        existing = deduped.get(key)
        if existing is None or appearance.minutesPlayed > existing.minutesPlayed:
            deduped[key] = appearance
    return sorted(deduped.values(), key=lambda appearance: appearance.matchDate, reverse=True)


def dedupe(items: list[str]) -> list[str]:
    return list(dict.fromkeys(items))


def has_grounded_availability_evidence(
    provider_intelligence: ProviderIntelligenceResult | None,
    team_news: TeamNewsResult | None,
    conservative_gap_fill: ConservativeGapFillResult,
) -> bool:
    if provider_intelligence and (
        provider_intelligence.homeAbsences
        or provider_intelligence.awayAbsences
        or "api-football:injuries" in provider_intelligence.provenance
    ):
        return True

    if team_news and team_news.sourceDomains:
        blocking_fragments = (
            " failed:",
            "invalid json",
            "did not return a usable result",
            "returned no search results",
        )
        if not any(
            fragment in warning.lower()
            for warning in team_news.warnings
            for fragment in blocking_fragments
        ):
            return True

    return any(
        evidence.signal == "team-news"
        for evidence in conservative_gap_fill.source_evidence
    )


def merge_team_news(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    team_news: TeamNewsResult,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot]:
    return (
        merge_team_snapshot(home_snapshot, team_news.homeAbsences, team_news.lineups, "home"),
        merge_team_snapshot(away_snapshot, team_news.awayAbsences, team_news.lineups, "away"),
    )


def merge_team_snapshot(
    snapshot: TeamIntelligenceSnapshot,
    absences,
    lineups: list[TeamNewsLineup],
    team_side: str,
) -> TeamIntelligenceSnapshot:
    lineup_update = next(
        (lineup for lineup in lineups if lineup.teamSide == team_side),
        None,
    )
    tactical_notes = snapshot.tacticalNotes
    if lineup_update:
        tactical_notes = dedupe(snapshot.tacticalNotes + lineup_update.tacticalNotes)

    merged_absences = normalize_absences(absences if absences else snapshot.absences)
    attack_penalty, defense_penalty = calculate_attack_defense_penalties(merged_absences)
    return snapshot.model_copy(
        update={
            "absences": merged_absences,
            "availabilityPenalty": calculate_availability_penalty(merged_absences),
            "attackAvailabilityPenalty": attack_penalty,
            "defenseAvailabilityPenalty": defense_penalty,
            "squadStability": calculate_squad_stability(merged_absences),
            "lineupConfidence": lineup_update.lineupConfidence
            if lineup_update and lineup_update.lineupConfidence is not None
            else snapshot.lineupConfidence,
            "rotationRisk": lineup_update.rotationRisk
            if lineup_update and lineup_update.rotationRisk is not None
            else snapshot.rotationRisk,
            "tacticalNotes": tactical_notes,
        }
    )


def merge_lineup_summaries(
    inferred_lineups: list[str],
    web_lineups: list[TeamNewsLineup],
) -> list[str]:
    explicit_lineups = [
        lineup.summary.strip() for lineup in web_lineups if lineup.summary.strip()
    ]
    return dedupe(explicit_lineups + inferred_lineups)


def merge_team_xg(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    team_xg: TeamXgResult,
    *,
    xg_source: str = "parallel-search-deepseek",
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot]:
    return (
        merge_team_xg_snapshot(
            home_snapshot,
            team_xg.homeXgFor,
            team_xg.homeXgAgainst,
            xg_source=xg_source,
        ),
        merge_team_xg_snapshot(
            away_snapshot,
            team_xg.awayXgFor,
            team_xg.awayXgAgainst,
            xg_source=xg_source,
        ),
    )


def merge_team_xg_snapshot(
    snapshot: TeamIntelligenceSnapshot,
    xg_for: float | None,
    xg_against: float | None,
    *,
    xg_source: str = "parallel-search-deepseek",
) -> TeamIntelligenceSnapshot:
    if xg_for is None or xg_against is None:
        return snapshot

    return snapshot.model_copy(
        update={
            "xgFor": round(xg_for, 4),
            "xgAgainst": round(xg_against, 4),
            "xgDiff": round(xg_for - xg_against, 4),
            "xgSource": xg_source,
        }
    )


def merge_conservative_xg(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    gap_fill: ConservativeGapFillResult,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot, list[str]]:
    snapshots = {
        "home": home_snapshot,
        "away": away_snapshot,
    }
    notes: list[str] = []
    for metric in gap_fill.xg_metrics:
        snapshots[metric.team_side] = merge_team_xg_snapshot(
            snapshots[metric.team_side],
            metric.xg_for,
            metric.xg_against,
            xg_source="provider",
        )
        notes.append(
            f"{metric.team_name} xG/xGA gap-fill used {metric.source} ({metric.sample_size or 'unknown'} matches)."
        )

    return snapshots["home"], snapshots["away"], dedupe(notes)


def merge_conservative_lineups(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    gap_fill: ConservativeGapFillResult,
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot]:
    return (
        merge_team_snapshot(home_snapshot, [], gap_fill.lineups, "home"),
        merge_team_snapshot(away_snapshot, [], gap_fill.lineups, "away"),
    )


def source_evidence_notes(gap_fill: ConservativeGapFillResult) -> list[str]:
    notes: list[str] = []
    for evidence in gap_fill.source_evidence:
        side = f" {evidence.teamSide}" if evidence.teamSide else ""
        notes.append(
            f"Conservative gap-fill source for {evidence.signal}{side}: {evidence.provider} {evidence.sourceUrl}."
        )
    return dedupe(notes)


def apply_preloaded_form_xg(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
    form_snapshots: list[TeamFormSnapshot],
) -> tuple[TeamIntelligenceSnapshot, TeamIntelligenceSnapshot, list[str]]:
    snapshots = {
        "home": home_snapshot,
        "away": away_snapshot,
    }
    used_xg = False

    for form_snapshot in form_snapshots:
        if form_snapshot.xgFor is None or form_snapshot.xgAgainst is None:
            continue

        snapshots[form_snapshot.homeAwayFlag] = merge_team_xg_snapshot(
            snapshots[form_snapshot.homeAwayFlag],
            form_snapshot.xgFor,
            form_snapshot.xgAgainst,
            xg_source=form_snapshot.xgSource or "provider",
        )
        used_xg = True

    notes = (
        ["Preloaded current-season xG was reused from the Node sync layer."]
        if used_xg
        else []
    )
    return snapshots["home"], snapshots["away"], notes


def has_current_season_xg_coverage(
    home_snapshot: TeamIntelligenceSnapshot,
    away_snapshot: TeamIntelligenceSnapshot,
) -> bool:
    return all(
        snapshot.xgFor is not None and snapshot.xgAgainst is not None
        for snapshot in (home_snapshot, away_snapshot)
    )


def merge_team_context_snapshot(
    snapshot: TeamIntelligenceSnapshot,
    context_snapshot: TeamContextSnapshot | None,
    *,
    prefer_match_context: bool,
) -> TeamIntelligenceSnapshot:
    if context_snapshot is None:
        return snapshot

    updates: dict[str, object] = {}

    if context_snapshot.teamProfile:
        updates["teamProfile"] = merge_team_profile_snapshot(
            snapshot.teamProfile,
            context_snapshot.teamProfile,
        )

    if is_trusted_rest_days(context_snapshot.restDays) and (
        snapshot.restDays is None or prefer_match_context
    ):
        updates["restDays"] = context_snapshot.restDays

    if context_snapshot.motivation is not None and (
        snapshot.motivation == 0.0 or prefer_match_context
    ):
        updates["motivation"] = context_snapshot.motivation

    if context_snapshot.competitionState is not None:
        updates["competitionState"] = context_snapshot.competitionState

    if context_snapshot.tacticalNotes:
        updates["tacticalNotes"] = dedupe(
            snapshot.tacticalNotes + context_snapshot.tacticalNotes
        )

    if not updates:
        return snapshot

    return snapshot.model_copy(update=updates)


def merge_team_profile_snapshot(current_profile, fallback_profile):
    if is_neutral_team_profile(current_profile):
        return fallback_profile

    return current_profile.model_copy(
        update={
            "tempoRating": fallback_profile.tempoRating
            if is_replaceable_team_profile_value(
                current_profile.tempoRating,
                baseline=LOW_CONFIDENCE_TEAM_PROFILE_BASELINES["tempoRating"],
            )
            else current_profile.tempoRating,
            "aggressionRating": fallback_profile.aggressionRating
            if is_replaceable_team_profile_value(
                current_profile.aggressionRating,
                baseline=LOW_CONFIDENCE_TEAM_PROFILE_BASELINES["aggressionRating"],
            )
            else current_profile.aggressionRating,
            "setPieceRating": fallback_profile.setPieceRating
            if is_replaceable_team_profile_value(
                current_profile.setPieceRating,
                baseline=LOW_CONFIDENCE_TEAM_PROFILE_BASELINES["setPieceRating"],
            )
            else current_profile.setPieceRating,
            "crossingReliance": fallback_profile.crossingReliance
            if current_profile.crossingReliance == 0.5
            else current_profile.crossingReliance,
            "aerialReliance": fallback_profile.aerialReliance
            if current_profile.aerialReliance == 0.5
            else current_profile.aerialReliance,
            "shortPassingReliance": fallback_profile.shortPassingReliance
            if current_profile.shortPassingReliance == 0.5
            else current_profile.shortPassingReliance,
        }
    )


def is_replaceable_team_profile_value(value: float, *, baseline: float) -> bool:
    return value == 0.5 or abs(value - baseline) <= 1e-6


def is_trusted_rest_days(value: int | None) -> bool:
    return value is not None and 0 <= value <= MAX_TRUSTED_REST_DAYS


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    dlat = radians(lat2 - lat1)
    dlon = radians(lon2 - lon1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon / 2) ** 2
    return r * (2 * asin(sqrt(clamp(a))))


def clamp(value: float) -> float:
    return max(-1.0, min(1.0, value))


def normalize_place(value: str | None) -> str:
    return (value or "").strip().lower()


def resolve_city_coordinate(city: str | None) -> tuple[float, float] | None:
    normalized = normalize_place(city)
    if not normalized:
        return None
    if normalized in CITY_COORDINATES:
        return CITY_COORDINATES[normalized]
    for city_name, coordinate in CITY_COORDINATES.items():
        if city_name in normalized:
            return coordinate
    return None


def resolve_team_home_coordinate(team_name: str | None) -> tuple[float, float] | None:
    normalized = normalize_place(team_name)
    if not normalized:
        return None
    override_city = TEAM_HOME_CITY_OVERRIDES.get(normalized)
    if override_city:
        return CITY_COORDINATES.get(override_city)
    for city_name, coordinate in CITY_COORDINATES.items():
        if city_name in normalized:
            return coordinate
    return None


def estimate_travel_distance_km(
    request: InternalScrapeRequest,
    side: str,
    team_name: str | None,
) -> float:
    if side == "home":
        return 0.0
    venue_coordinate = resolve_city_coordinate(request.match.venueCity)
    team_coordinate = resolve_team_home_coordinate(team_name)
    if venue_coordinate is None or team_coordinate is None:
        return 0.0
    return haversine_km(
        team_coordinate[0],
        team_coordinate[1],
        venue_coordinate[0],
        venue_coordinate[1],
    )


def estimate_travel_timezone_hours(
    request: InternalScrapeRequest,
    side: str,
    team_name: str | None,
) -> tuple[float | None, float | None]:
    if side == "home":
        return 0.0, 0.0
    venue_coordinate = resolve_city_coordinate(request.match.venueCity)
    team_coordinate = resolve_team_home_coordinate(team_name)
    if venue_coordinate is None or team_coordinate is None:
        return None, None
    delta_hours = (venue_coordinate[1] - team_coordinate[1]) / 15.0
    return abs(delta_hours), max(delta_hours, 0.0)


def inferred_recent_match_counts(rest_days: int | None) -> tuple[int, int]:
    if rest_days is None:
        return 1, 2
    if rest_days <= 3:
        return 2, 4
    if rest_days <= 5:
        return 2, 3
    if rest_days <= 9:
        return 1, 2
    return 1, 1


def attach_travel_load(
    snapshot: TeamIntelligenceSnapshot,
    request: InternalScrapeRequest,
    side: str,
) -> TeamIntelligenceSnapshot:
    from scraper_app.models import TravelLoad

    provider_context = request.providerContext
    if provider_context is None:
        return snapshot.model_copy(update={"travelLoad": None})

    team_context = provider_context.teamContext.get(side)
    if team_context is None:
        return snapshot.model_copy(update={"travelLoad": None})

    rest_days = team_context.restDays if team_context.restDays is not None else snapshot.restDays
    away_streak = 0
    distance_km = estimate_travel_distance_km(request, side, team_context.teamName or snapshot.teamName)
    time_zones_crossed, eastward_hours = estimate_travel_timezone_hours(
        request,
        side,
        team_context.teamName or snapshot.teamName,
    )
    matches_7d, matches_14d = inferred_recent_match_counts(rest_days)
    midweek_load = 0.0
    continental_load = 0.0
    if rest_days is not None and rest_days <= 4:
        midweek_load = min(1.0, (4 - rest_days) / 3.0)

    travel_stress_index = round(
        min(
            0.10 * log1p(max(distance_km, 0.0) / 250.0)
            + 0.08 * away_streak
            + 0.14 * max(matches_7d - 1, 0)
            + 0.08 * max(matches_14d - 2, 0)
            + 0.10 * midweek_load
            + 0.06 * continental_load,
            0.45,
        ),
        4,
    )
    congestion_index = round(
        min(
            max(matches_7d - 1, 0) * 0.6 + max(matches_14d - 2, 0) * 0.4,
            1.0,
        ),
        4,
    )

    travel_load = TravelLoad(
        distanceKm=round(distance_km, 2),
        awayStreak=away_streak,
        matchesLast7Days=matches_7d,
        matchesLast14Days=matches_14d,
        midweekLoad=round(midweek_load, 2),
        continentalLoad=round(continental_load, 2),
        travelStressIndex=travel_stress_index,
        congestionIndex=congestion_index,
        timeZonesCrossed=round(time_zones_crossed, 2) if time_zones_crossed is not None else None,
        eastwardHours=round(eastward_hours, 2) if eastward_hours is not None else None,
    )
    return snapshot.model_copy(update={"travelLoad": travel_load})


def attach_tactical_matchup(
    snapshot: TeamIntelligenceSnapshot,
    opponent: TeamIntelligenceSnapshot,
) -> TeamIntelligenceSnapshot:
    from scraper_app.models import TacticalMatchup

    home_profile = snapshot.teamProfile
    away_profile = opponent.teamProfile

    tempo_mismatch = min(abs(home_profile.tempoRating - away_profile.tempoRating), 1.0)
    crossing_arial_edge = (
        home_profile.crossingReliance * 0.7
        + home_profile.aerialReliance * 0.3
        - away_profile.aerialReliance * 0.55
        - away_profile.crossingReliance * 0.2
    )
    crossing_arial_edge = max(-1.0, min(1.0, crossing_arial_edge))
    aggression_edge = max(
        -1.0,
        min(1.0, home_profile.aggressionRating - away_profile.aggressionRating),
    )
    short_passing_tempo_fit = (
        home_profile.shortPassingReliance * (1 - away_profile.tempoRating)
        - away_profile.shortPassingReliance * (1 - home_profile.tempoRating)
    )
    short_passing_tempo_fit = max(-0.5, min(0.5, short_passing_tempo_fit))
    set_piece_arial_edge = (
        home_profile.setPieceRating * 0.65
        + home_profile.aerialReliance * 0.35
        - away_profile.setPieceRating * 0.4
        - away_profile.aerialReliance * 0.2
    )
    set_piece_arial_edge = max(-1.0, min(1.0, set_piece_arial_edge))

    profile_value = (
        abs(home_profile.tempoRating - 0.5)
        + abs(home_profile.aggressionRating - 0.5)
        + abs(home_profile.setPieceRating - 0.5)
        + abs(home_profile.crossingReliance - 0.5)
        + abs(home_profile.aerialReliance - 0.5)
        + abs(home_profile.shortPassingReliance - 0.5)
    ) / 3.0
    matchup_confidence = min(max(profile_value, 0.0), 1.0)

    tactical_matchup = TacticalMatchup(
        tempoMismatch=round(tempo_mismatch, 4),
        crossingAerialEdge=round(crossing_arial_edge, 4),
        aggressionEdge=round(aggression_edge, 4),
        shortPassingTempoFit=round(short_passing_tempo_fit, 4),
        setPieceAerialEdge=round(set_piece_arial_edge, 4),
        matchupConfidence=round(matchup_confidence, 4),
    )
    return snapshot.model_copy(update={"tacticalMatchup": tactical_matchup})


def attach_regime_state(
    snapshot: TeamIntelligenceSnapshot,
) -> TeamIntelligenceSnapshot:
    from scraper_app.models import RegimeState

    lineup_continuity = snapshot.squadStability
    rotation_shift = snapshot.rotationRisk
    xg_reversion = 0.0
    if snapshot.xgDiff is not None:
        xg_reversion = max(-0.5, min(0.5, snapshot.xgDiff * 0.1))

    continuity = lineup_continuity
    rotation = rotation_shift
    instability = 1.0 - continuity * (1 - 0.6 * rotation)
    instability = max(0.0, min(1.0, instability))

    decay_weight = 1.0

    regime_state = RegimeState(
        lineupContinuity=round(continuity, 4),
        rotationShift=round(rotation, 4),
        xgResultsReversion=round(xg_reversion, 4),
        regimeInstabilityIndex=round(instability, 4),
        decayWeight=round(decay_weight, 4),
    )
    return snapshot.model_copy(update={"regimeState": regime_state})

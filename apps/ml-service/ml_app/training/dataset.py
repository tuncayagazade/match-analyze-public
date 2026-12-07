"""Load and prepare the exported historical training dataset.

The dataset CSV is produced by ``npm run train:export`` (see
``infra/scripts/export-training-dataset.ts``). Every odds column is a raw
decimal price. De-vigging and source selection happen here, with Shin, power,
and proportional baselines retained side by side. All engineered columns are
strictly pre-match: targets stay in ``TARGET_COLUMNS`` and are never allowed
into feature builds.
"""

from __future__ import annotations

import warnings

import numpy as np
import pandas as pd

TARGET_COLUMNS = [
    "home_goals",
    "away_goals",
    "ht_home_goals",
    "ht_away_goals",
    "home_shots",
    "away_shots",
    "home_sot",
    "away_sot",
    "home_corners",
    "away_corners",
    "home_fouls",
    "away_fouls",
    "home_yellows",
    "away_yellows",
    "home_reds",
    "away_reds",
    "home_cards",
    "away_cards",
]

# Preference order for building one canonical market probability per phase.
PRE_1X2_SOURCE_ORDER = ["mavg", "bbav", "pinn", "b365", "cons"]
CLOSE_1X2_SOURCE_ORDER = ["mavg", "pinn", "b365", "cons"]
PRE_OU_SOURCE_ORDER = ["mavg", "bbav", "pinn", "b365", "cons"]
CLOSE_OU_SOURCE_ORDER = ["mavg", "pinn", "b365", "cons"]
PRE_BTTS_SOURCE_ORDER = ["mavg", "pinn", "b365", "cons"]
CLOSE_BTTS_SOURCE_ORDER = ["mavg", "pinn", "b365", "cons"]

HORIZON_PHASES = ("opening", "movement", "pre", "close")
PHASE_TO_HORIZON = {
    "opening": "opening",
    "movement": "movement",
    "pre": "preclose",
    "close": "closing",
}
DEVIG_METHODS = ("power", "shin", "proportional")
REAL_BOOK_SOURCES = ("b365", "pinn", "bfe")
AGGREGATE_SOURCE_KEYS = {"mavg", "mmax", "bbav", "bbmx", "cons"}
PINNACLE_STALE_CUTOFF = pd.Timestamp("2025-07-23T00:00:00Z")

LEAGUE_GROUPS = {
    "Premier League": "big5",
    "La Liga": "big5",
    "Serie A": "big5",
    "Bundesliga": "big5",
    "Ligue 1": "big5",
    "Championship": "second",
    "Serie B": "second",
    "Segunda Division": "second",
    "2. Bundesliga": "second",
    "Ligue 2": "second",
    "Super Lig": "other_top",
    "Eredivisie": "other_top",
    "Primeira Liga": "other_top",
    "UEFA Champions League": "uefa",
    "UEFA Europa League": "uefa",
}

LEAGUE_GROUP_ORDER = ["big5", "second", "other_top", "uefa", "other"]


def shin_devig_matrix(odds: np.ndarray) -> np.ndarray:
    """Vectorized Shin de-vig for an (n, k) matrix of decimal odds.

    Rows with any missing/invalid price come back as NaN. Mirrors
    ``ml_app.services.market_math.shin_devig_from_implied``.
    """

    odds = np.asarray(odds, dtype=float)
    implied = np.where(odds > 1.0, 1.0 / odds, np.nan)
    valid = ~np.isnan(implied).any(axis=1)
    result = np.full_like(implied, np.nan)
    if not valid.any():
        return result

    imp = implied[valid]
    overround = imp.sum(axis=1, keepdims=True)
    normalized = imp / overround

    needs_shin = overround[:, 0] > 1.0
    out = normalized.copy()
    if needs_shin.any():
        sub = imp[needs_shin]
        over = overround[needs_shin]
        z_low = np.zeros((sub.shape[0], 1))
        z_high = np.full((sub.shape[0], 1), 0.999)
        best = sub / over
        for _ in range(60):
            z_mid = (z_low + z_high) / 2
            probs = (
                np.sqrt(z_mid * z_mid + (4 * (1 - z_mid) * sub * sub) / over) - z_mid
            ) / (2 * (1 - z_mid))
            probs = np.clip(probs, 0.0, None)
            total = probs.sum(axis=1, keepdims=True)
            ok = total[:, 0] > 0
            best[ok] = probs[ok] / total[ok]
            go_up = total[:, 0] > 1.0
            z_low = np.where(go_up[:, None], z_mid, z_low)
            z_high = np.where(go_up[:, None], z_high, z_mid)
        out[needs_shin] = best

    result[valid] = out
    return result


def proportional_devig_matrix(odds: np.ndarray) -> np.ndarray:
    """Multiplicative/proportional de-vig for an ``(n, k)`` odds matrix."""

    odds = np.asarray(odds, dtype=float)
    implied = np.where(odds > 1.0, 1.0 / odds, np.nan)
    valid = ~np.isnan(implied).any(axis=1)
    result = np.full_like(implied, np.nan)
    if valid.any():
        rows = implied[valid]
        total = rows.sum(axis=1, keepdims=True)
        positive = total[:, 0] > 0
        normalized = np.full_like(rows, np.nan)
        normalized[positive] = rows[positive] / total[positive]
        result[valid] = normalized
    return result


def power_devig_matrix(odds: np.ndarray) -> np.ndarray:
    """Power de-vig, solving ``sum((1 / odds_j) ** k) = 1`` per row."""

    odds = np.asarray(odds, dtype=float)
    implied = np.where(odds > 1.0, 1.0 / odds, np.nan)
    valid = ~np.isnan(implied).any(axis=1)
    result = np.full_like(implied, np.nan)
    if not valid.any():
        return result

    rows = np.clip(implied[valid], 1e-12, 1.0 - 1e-12)
    low = np.full((rows.shape[0], 1), 0.01)
    high = np.full((rows.shape[0], 1), 20.0)
    for _ in range(80):
        exponent = (low + high) / 2.0
        total = np.power(rows, exponent).sum(axis=1, keepdims=True)
        # Increasing k decreases the sum because every implied probability is < 1.
        low = np.where(total > 1.0, exponent, low)
        high = np.where(total > 1.0, high, exponent)
    powered = np.power(rows, (low + high) / 2.0)
    powered /= powered.sum(axis=1, keepdims=True)
    result[valid] = powered
    return result


def devig_matrix(odds: np.ndarray, method: str) -> np.ndarray:
    if method == "power":
        return power_devig_matrix(odds)
    if method == "shin":
        return shin_devig_matrix(odds)
    if method in {"proportional", "multiplicative"}:
        return proportional_devig_matrix(odds)
    raise ValueError(f"Unsupported de-vig method: {method}")


def derive_season(dates: pd.Series, seasons: pd.Series) -> pd.Series:
    """European season year (year of the August that starts it)."""

    fallback = dates.dt.year - (dates.dt.month < 8).astype(int)
    numeric = pd.to_numeric(seasons, errors="coerce")
    return numeric.fillna(fallback).astype(int)


def first_available(frame: pd.DataFrame, columns: list[str]) -> pd.Series:
    """Row-wise first non-null value across ``columns`` (missing cols skipped)."""

    present = [column for column in columns if column in frame.columns]
    if not present:
        return pd.Series(np.nan, index=frame.index)
    return frame[present].bfill(axis=1).iloc[:, 0]


def build_market_probabilities(frame: pd.DataFrame) -> pd.DataFrame:
    # The wide audit contract intentionally adds many provenance columns.
    # Suppress pandas' fragmentation warning locally and compact once at the
    # end; callers receive a normal contiguous frame.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", pd.errors.PerformanceWarning)
        return _build_market_probabilities(frame)


def _build_market_probabilities(frame: pd.DataFrame) -> pd.DataFrame:
    """Attach fair probabilities, source provenance, and safe microstructure.

    A canonical triplet always comes from one complete source/capture. The
    exploratory de-vig methods are stored side-by-side; legacy ``phase_p_*``
    columns remain the Shin baseline so existing reports do not silently
    change. Football-Data Pinnacle rows at/after the published stale cutoff
    remain in the raw export for audit, but cannot become a baseline or a
    real-book microstructure input.
    """

    out = frame.copy()
    dates = (
        pd.to_datetime(out["date"], utc=True, errors="coerce")
        if "date" in out.columns
        else pd.Series(pd.NaT, index=out.index, dtype="datetime64[ns, UTC]")
    )

    def source_usable(phase: str, prefix: str, src: str) -> pd.Series:
        usable = pd.Series(True, index=out.index, dtype=bool)
        quality_column = f"{phase}_{prefix}_source_quality_{src}"
        if quality_column not in out.columns:
            quality_column = f"{phase}_source_quality_{src}"
        if quality_column in out.columns:
            quality = out[quality_column].fillna("unknown").astype(str).str.lower()
            usable &= ~quality.str.startswith("excluded_")
        if src == "pinn":
            provider_column = f"{phase}_{prefix}_provider_{src}"
            if provider_column not in out.columns:
                provider_column = f"{phase}_provider_{src}"
            if provider_column in out.columns:
                football_data = (
                    out[provider_column].fillna("").astype(str).str.lower().str.startswith("football-data-co-uk:")
                )
            else:
                # Legacy wide exports were entirely historical Football-Data rows.
                football_data = pd.Series(True, index=out.index, dtype=bool)
            usable &= ~(football_data & (dates >= PINNACLE_STALE_CUTOFF))
        return usable

    def selected_metadata(phase: str, prefix: str, source: pd.Series, field: str) -> pd.Series:
        values = pd.Series(np.nan, index=out.index, dtype=object)
        for src in set(source.unique()) - {"none"}:
            column = f"{phase}_{prefix}_{field}_{src}"
            generic_column = f"{phase}_{field}_{src}"
            mask = source == src
            if column in out.columns:
                values.loc[mask] = out.loc[mask, column]
            elif generic_column in out.columns:
                values.loc[mask] = out.loc[mask, generic_column]
            elif field == "bookmaker":
                values.loc[mask] = src
            elif field == "is_aggregate":
                values.loc[mask] = src in AGGREGATE_SOURCE_KEYS
        return values

    def triplet_columns(
        phase: str, order: list[str]
    ) -> tuple[pd.Series, pd.Series, pd.Series, pd.Series]:
        home = pd.Series(np.nan, index=out.index, dtype=float)
        draw = pd.Series(np.nan, index=out.index, dtype=float)
        away = pd.Series(np.nan, index=out.index, dtype=float)
        source = pd.Series("none", index=out.index, dtype=object)
        chosen = pd.Series(False, index=out.index, dtype=bool)
        for src in order:
            columns = [f"{phase}_1x2_{selection}_{src}" for selection in ("home", "draw", "away")]
            if not all(column in out.columns for column in columns):
                continue
            complete = out[columns].notna().all(axis=1) & source_usable(phase, "1x2", src) & ~chosen
            if complete.any():
                home.loc[complete] = out.loc[complete, columns[0]].to_numpy(float)
                draw.loc[complete] = out.loc[complete, columns[1]].to_numpy(float)
                away.loc[complete] = out.loc[complete, columns[2]].to_numpy(float)
                source.loc[complete] = src
            chosen |= complete
        return home, draw, away, source

    selected_triplets: dict[str, np.ndarray] = {}
    for phase in HORIZON_PHASES:
        order = CLOSE_1X2_SOURCE_ORDER if phase == "close" else PRE_1X2_SOURCE_ORDER
        home, draw, away, source = triplet_columns(phase, order)
        odds = np.column_stack([home.to_numpy(float), draw.to_numpy(float), away.to_numpy(float)])
        selected_triplets[phase] = odds
        for method in DEVIG_METHODS:
            fair = devig_matrix(odds, method)
            for index, selection in enumerate(("home", "draw", "away")):
                out[f"{phase}_{method}_p_{selection}"] = fair[:, index]
        for selection in ("home", "draw", "away"):
            out[f"{phase}_p_{selection}"] = out[f"{phase}_shin_p_{selection}"]
        out[f"{phase}_1x2_source"] = source
        out[f"{phase}_baseline_source"] = selected_metadata(
            phase, "1x2", source, "provider"
        ).fillna("unknown")
        out[f"{phase}_baseline_bookmaker"] = selected_metadata(
            phase, "1x2", source, "bookmaker"
        ).fillna(source)
        aggregate = selected_metadata(phase, "1x2", source, "is_aggregate")
        out[f"{phase}_baseline_is_aggregate"] = aggregate.fillna(
            source.isin(AGGREGATE_SOURCE_KEYS)
        ).astype(bool)
        quality = selected_metadata(phase, "1x2", source, "source_quality")
        quality = quality.where(quality.notna(), "legacy_export")
        out[f"{phase}_source_quality"] = quality

        observed = pd.to_datetime(
            selected_metadata(phase, "1x2", source, "observed_at"),
            utc=True,
            errors="coerce",
        )
        if phase == "pre":
            observed = observed.fillna(dates - pd.Timedelta(days=1))
        elif phase == "close":
            observed = observed.fillna(dates - pd.Timedelta(minutes=5))
        out[f"{phase}_odds_observed_at"] = observed
        out[f"{phase}_forecast_as_of"] = observed
        out[f"{phase}_lead_minutes"] = (dates - observed).dt.total_seconds() / 60.0
        horizon = pd.Series(PHASE_TO_HORIZON[phase], index=out.index, dtype=object)
        if phase == "pre":
            provider = out[f"{phase}_baseline_source"].astype(str).str.lower()
            reconstructed = out[f"{phase}_source_quality"].astype(str).str.contains(
                "weekly|legacy_export", regex=True
            )
            horizon.loc[provider.str.startswith("football-data-co-uk:") | reconstructed] = (
                "weekly_preclose"
            )
        out[f"{phase}_horizon"] = horizon

    def binary_probability(
        prefix: str,
        phase: str,
        yes_key: str,
        no_key: str,
        order: list[str],
        market_key: str,
    ) -> None:
        yes = pd.Series(np.nan, index=out.index, dtype=float)
        no = pd.Series(np.nan, index=out.index, dtype=float)
        source = pd.Series("none", index=out.index, dtype=object)
        chosen = pd.Series(False, index=out.index, dtype=bool)
        for src in order:
            yes_column = f"{phase}_{prefix}_{yes_key}_{src}"
            no_column = f"{phase}_{prefix}_{no_key}_{src}"
            if yes_column not in out.columns or no_column not in out.columns:
                continue
            complete = (
                out[yes_column].notna()
                & out[no_column].notna()
                & source_usable(phase, prefix, src)
                & ~chosen
            )
            yes.loc[complete] = out.loc[complete, yes_column].to_numpy(float)
            no.loc[complete] = out.loc[complete, no_column].to_numpy(float)
            source.loc[complete] = src
            chosen |= complete
        odds = np.column_stack([yes.to_numpy(float), no.to_numpy(float)])
        for method in DEVIG_METHODS:
            out[f"{phase}_{method}_p_{market_key}"] = devig_matrix(odds, method)[:, 0]
        out[f"{phase}_p_{market_key}"] = out[f"{phase}_shin_p_{market_key}"]
        out[f"{phase}_{prefix}_source"] = source
        out[f"{phase}_{prefix}_baseline_source"] = selected_metadata(
            phase, prefix, source, "provider"
        ).fillna("unknown")
        out[f"{phase}_{prefix}_baseline_bookmaker"] = selected_metadata(
            phase, prefix, source, "bookmaker"
        ).fillna(source)
        binary_aggregate = selected_metadata(phase, prefix, source, "is_aggregate")
        out[f"{phase}_{prefix}_baseline_is_aggregate"] = binary_aggregate.fillna(
            source.isin(AGGREGATE_SOURCE_KEYS)
        ).astype(bool)
        binary_quality = selected_metadata(phase, prefix, source, "source_quality")
        out[f"{phase}_{prefix}_source_quality"] = binary_quality.where(
            binary_quality.notna(), "legacy_export"
        )
        observed = pd.to_datetime(
            selected_metadata(phase, prefix, source, "observed_at"),
            utc=True,
            errors="coerce",
        )
        if phase == "pre":
            observed = observed.fillna(dates - pd.Timedelta(days=1))
        elif phase == "close":
            observed = observed.fillna(dates - pd.Timedelta(minutes=5))
        out[f"{phase}_{prefix}_odds_observed_at"] = observed
        out[f"{phase}_{prefix}_forecast_as_of"] = observed
        out[f"{phase}_{prefix}_lead_minutes"] = (
            dates - observed
        ).dt.total_seconds() / 60.0
        horizon = pd.Series(PHASE_TO_HORIZON[phase], index=out.index, dtype=object)
        if phase == "pre":
            provider = out[f"{phase}_{prefix}_baseline_source"].astype(str).str.lower()
            reconstructed = out[f"{phase}_{prefix}_source_quality"].astype(str).str.contains(
                "weekly|legacy_export", regex=True
            )
            horizon.loc[
                provider.str.startswith("football-data-co-uk:") | reconstructed
            ] = "weekly_preclose"
        out[f"{phase}_{prefix}_horizon"] = horizon

    for phase in HORIZON_PHASES:
        ou_order = CLOSE_OU_SOURCE_ORDER if phase == "close" else PRE_OU_SOURCE_ORDER
        btts_order = CLOSE_BTTS_SOURCE_ORDER if phase == "close" else PRE_BTTS_SOURCE_ORDER
        binary_probability("ou25", phase, "over", "under", ou_order, "over25")
        binary_probability("btts", phase, "yes", "no", btts_order, "btts")

    # Safe same-time microstructure: complete independent real books only.
    real_book_probs: list[np.ndarray] = []
    for src in REAL_BOOK_SOURCES:
        columns = [f"pre_1x2_{selection}_{src}" for selection in ("home", "draw", "away")]
        if not all(column in out.columns for column in columns):
            real_book_probs.append(np.full((len(out), 3), np.nan))
            continue
        odds = out[columns].to_numpy(float)
        fair = power_devig_matrix(odds)
        usable = source_usable("pre", "1x2", src).to_numpy()
        fair[~usable] = np.nan
        real_book_probs.append(fair)

    stacked = np.stack(real_book_probs, axis=1)
    complete_books = np.isfinite(stacked).all(axis=2)
    book_count = complete_books.sum(axis=1)
    loo_values = np.full((len(out), len(REAL_BOOK_SOURCES)), np.nan)
    for book_index in range(len(REAL_BOOK_SOURCES)):
        other = stacked.copy()
        other[:, book_index, :] = np.nan
        other_count = np.isfinite(other).sum(axis=1)
        other_sum = np.nansum(other, axis=1)
        other_mean = np.divide(
            other_sum,
            other_count,
            out=np.full_like(other_sum, np.nan),
            where=other_count > 0,
        )
        valid = complete_books[:, book_index] & (book_count > 1) & np.isfinite(other_mean).all(axis=1)
        loo_values[valid, book_index] = np.abs(
            stacked[valid, book_index, :] - other_mean[valid]
        ).mean(axis=1)
    loo_count = np.isfinite(loo_values).sum(axis=1)
    loo_dispersion = np.divide(
        np.nansum(loo_values, axis=1),
        loo_count,
        out=np.full(len(out), np.nan),
        where=loo_count > 0,
    )
    loo_dispersion[book_count < 2] = np.nan
    out["pre_realbook_loo_dispersion"] = loo_dispersion
    out["pre_realbook_count"] = book_count

    exchange = stacked[:, REAL_BOOK_SOURCES.index("bfe"), :]
    retail = stacked[:, :2, :]
    retail_count = np.isfinite(retail).sum(axis=1)
    retail_mean = np.divide(
        np.nansum(retail, axis=1),
        retail_count,
        out=np.full((len(out), 3), np.nan),
        where=retail_count > 0,
    )
    exchange_valid = np.isfinite(exchange).all(axis=1) & np.isfinite(retail_mean).all(axis=1)
    exchange_divergence = np.full(len(out), np.nan)
    exchange_divergence[exchange_valid] = np.abs(
        exchange[exchange_valid] - retail_mean[exchange_valid]
    ).mean(axis=1)
    out["pre_exchange_book_divergence"] = exchange_divergence

    pre_power = np.column_stack(
        [out[f"pre_power_p_{selection}"].to_numpy(float) for selection in ("home", "draw", "away")]
    )
    movement_power = np.column_stack(
        [out[f"movement_power_p_{selection}"].to_numpy(float) for selection in ("home", "draw", "away")]
    )
    hours = (
        out["pre_odds_observed_at"] - out["movement_odds_observed_at"]
    ).dt.total_seconds().to_numpy(float) / 3600.0
    velocity_valid = (
        np.isfinite(pre_power).all(axis=1)
        & np.isfinite(movement_power).all(axis=1)
        & np.isfinite(hours)
        & (hours > 0)
    )
    velocity = np.full(len(out), np.nan)
    velocity[velocity_valid] = np.abs(
        pre_power[velocity_valid] - movement_power[velocity_valid]
    ).mean(axis=1) / hours[velocity_valid]
    out["pre_movement_velocity"] = velocity

    # Legacy names remain runtime-compatible, but now point to the corrected
    # real-book-only construction instead of aggregate pseudo-book dispersion.
    out["pre_home_disagreement"] = out["pre_realbook_loo_dispersion"]
    out["pre_book_count"] = out["pre_realbook_count"]
    pre_odds = selected_triplets["pre"]
    with np.errstate(divide="ignore", invalid="ignore"):
        raw_overround = (1.0 / pre_odds).sum(axis=1)
    out["pre_overround"] = np.where(np.isfinite(raw_overround), raw_overround, np.nan)
    return out.copy()


def add_schedule_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Rest days and 30-day congestion per side, computed within the dataset.

    Cross-competition fixtures missing from the dataset make these lower
    bounds; they are still informative and strictly pre-match.
    """

    out = frame.copy()
    out["home_rest_days"] = np.nan
    out["away_rest_days"] = np.nan
    out["home_matches_30d"] = 0.0
    out["away_matches_30d"] = 0.0

    last_played: dict[str, pd.Timestamp] = {}
    recent: dict[str, list[pd.Timestamp]] = {}

    home_rest = np.full(len(out), np.nan)
    away_rest = np.full(len(out), np.nan)
    home_congestion = np.zeros(len(out))
    away_congestion = np.zeros(len(out))

    dates = out["date"].to_numpy()
    home_keys = out["home_key"].to_numpy()
    away_keys = out["away_key"].to_numpy()

    for i in range(len(out)):
        date = pd.Timestamp(dates[i])
        for key, rest_arr, cong_arr in (
            (home_keys[i], home_rest, home_congestion),
            (away_keys[i], away_rest, away_congestion),
        ):
            previous = last_played.get(key)
            if previous is not None:
                rest_arr[i] = min((date - previous).days, 60)
            window = recent.setdefault(key, [])
            cutoff = date - pd.Timedelta(days=30)
            while window and window[0] < cutoff:
                window.pop(0)
            cong_arr[i] = len(window)
        for key in (home_keys[i], away_keys[i]):
            last_played[key] = date
            recent.setdefault(key, []).append(date)

    out["home_rest_days"] = home_rest
    out["away_rest_days"] = away_rest
    out["home_matches_30d"] = home_congestion
    out["away_matches_30d"] = away_congestion
    return out


def add_form_availability(frame: pd.DataFrame) -> pd.DataFrame:
    """Attach the earliest defensible availability time for stored form.

    Historical ``TeamForm.syncedAt`` records when the import materialized the
    row, commonly at the current kickoff. The feature itself only uses prior
    matches, so the last prior team kickoff is the auditable availability
    lower bound. Exported values are retained when valid; legacy CSVs are
    reconstructed chronologically here.
    """

    out = frame.copy()
    last_played: dict[str, pd.Timestamp] = {}
    home_available = np.full(len(out), np.datetime64("NaT", "ns"), dtype="datetime64[ns]")
    away_available = np.full(len(out), np.datetime64("NaT", "ns"), dtype="datetime64[ns]")
    dates = pd.to_datetime(out["date"], utc=True, errors="coerce")
    for i, (date, home, away) in enumerate(
        zip(dates, out["home_key"], out["away_key"], strict=False)
    ):
        home_previous = last_played.get(str(home))
        away_previous = last_played.get(str(away))
        if home_previous is not None:
            home_available[i] = home_previous.tz_convert(None).to_datetime64()
        if away_previous is not None:
            away_available[i] = away_previous.tz_convert(None).to_datetime64()
        if not pd.isna(date):
            last_played[str(home)] = date
            last_played[str(away)] = date

    derived_home = pd.to_datetime(home_available, utc=True)
    derived_away = pd.to_datetime(away_available, utc=True)
    for side, derived in (("home", derived_home), ("away", derived_away)):
        column = f"{side}_form_available_at"
        exported = (
            pd.to_datetime(out[column], utc=True, errors="coerce")
            if column in out.columns
            else pd.Series(pd.NaT, index=out.index, dtype="datetime64[ns, UTC]")
        )
        # Reject current/future timestamps as availability evidence and fall
        # back to the deterministic prior-match reconstruction.
        valid = exported.notna() & (exported < dates)
        out[column] = exported.where(valid, pd.Series(derived, index=out.index))
    if "form_availability_quality" not in out.columns:
        out["form_availability_quality"] = "derived_last_prior_match"
    return out


def point_in_time_mask(
    frame: pd.DataFrame,
    phase: str,
    *,
    market: str = "winner",
    feature_available_columns: tuple[str, ...] = (),
) -> pd.Series:
    """Rows satisfying ``feature.available_at <= as_of < kickoff``."""

    if phase not in HORIZON_PHASES:
        raise ValueError(f"Unsupported horizon phase: {phase}")
    prefix = {"winner": None, "over25": "ou25", "btts": "btts"}.get(market)
    if market not in {"winner", "over25", "btts"}:
        raise ValueError(f"Unsupported market: {market}")
    time_prefix = f"{phase}_{prefix}" if prefix else phase
    as_of = pd.to_datetime(
        frame[f"{time_prefix}_forecast_as_of"], utc=True, errors="coerce"
    )
    kickoff = pd.to_datetime(frame.get("kickoff_at", frame["date"]), utc=True, errors="coerce")
    observed = pd.to_datetime(
        frame[f"{time_prefix}_odds_observed_at"], utc=True, errors="coerce"
    )
    valid = as_of.notna() & observed.notna() & (observed <= as_of) & (as_of < kickoff)
    for column in feature_available_columns:
        if column not in frame.columns:
            valid &= False
            continue
        available = pd.to_datetime(frame[column], utc=True, errors="coerce")
        valid &= available.notna() & (available <= as_of)
    return valid


def information_time_audit(
    frame: pd.DataFrame, *, market: str = "winner"
) -> dict[str, dict[str, int]]:
    """Coverage and chronology violations by exported information horizon."""

    prefix = {"winner": None, "over25": "ou25", "btts": "btts"}.get(market)
    if market not in {"winner", "over25", "btts"}:
        raise ValueError(f"Unsupported market: {market}")
    report: dict[str, dict[str, int]] = {}
    for phase in HORIZON_PHASES:
        time_prefix = f"{phase}_{prefix}" if prefix else phase
        as_of = pd.to_datetime(
            frame[f"{time_prefix}_forecast_as_of"], utc=True, errors="coerce"
        )
        kickoff = pd.to_datetime(frame.get("kickoff_at", frame["date"]), utc=True, errors="coerce")
        observed = pd.to_datetime(
            frame[f"{time_prefix}_odds_observed_at"], utc=True, errors="coerce"
        )
        baseline_column = (
            f"{phase}_power_p_home"
            if market == "winner"
            else f"{phase}_power_p_{market}"
        )
        has_baseline = frame[baseline_column].notna()
        report[phase] = {
            "rows": int(has_baseline.sum()),
            "missingObservedAt": int((has_baseline & observed.isna()).sum()),
            "observedAfterAsOf": int((has_baseline & (observed > as_of)).sum()),
            "asOfAtOrAfterKickoff": int((has_baseline & (as_of >= kickoff)).sum()),
            "formAvailableAfterAsOf": int(
                (
                    has_baseline
                    & (
                        (pd.to_datetime(frame["home_form_available_at"], utc=True, errors="coerce") > as_of)
                        | (pd.to_datetime(frame["away_form_available_at"], utc=True, errors="coerce") > as_of)
                    )
                ).sum()
            ),
        }
    return report


def horizon_view(
    frame: pd.DataFrame,
    *,
    phase: str,
    market: str = "winner",
    devig_method: str = "power",
) -> pd.DataFrame:
    """Return one auditable ``market x horizon`` training view.

    Closing columns are never copied into an earlier view. They remain on the
    parent frame solely for CLV/stretch-reference evaluation.
    """

    if phase not in HORIZON_PHASES:
        raise ValueError(f"Unsupported horizon phase: {phase}")
    if devig_method not in DEVIG_METHODS:
        raise ValueError(f"Unsupported de-vig method: {devig_method}")
    view = frame.copy()
    if market == "winner":
        probability_columns = [
            f"{phase}_{devig_method}_p_{selection}" for selection in ("home", "draw", "away")
        ]
        source_prefix = "baseline"
        for selection, column in zip(("home", "draw", "away"), probability_columns, strict=True):
            view[f"baseline_p_{selection}"] = view[column]
    elif market in {"over25", "btts"}:
        prefix = "ou25" if market == "over25" else "btts"
        view["baseline_p_yes"] = view[f"{phase}_{devig_method}_p_{market}"]
        source_prefix = f"{prefix}_baseline"
    else:
        raise ValueError(f"Unsupported market: {market}")

    market_time_prefix = phase if market == "winner" else f"{phase}_{prefix}"
    view["forecast_as_of"] = view[f"{market_time_prefix}_forecast_as_of"]
    view["kickoff_at"] = view.get("kickoff_at", view["date"])
    view["lead_minutes"] = view[f"{market_time_prefix}_lead_minutes"]
    view["horizon"] = view[f"{market_time_prefix}_horizon"]
    view["odds_observed_at"] = view[f"{market_time_prefix}_odds_observed_at"]
    view["baseline_source"] = view.get(
        f"{phase}_{source_prefix}_source", view[f"{phase}_baseline_source"]
    )
    view["baseline_bookmaker"] = view.get(
        f"{phase}_{source_prefix}_bookmaker", view[f"{phase}_baseline_bookmaker"]
    )
    view["baseline_is_aggregate"] = view.get(
        f"{phase}_{prefix}_baseline_is_aggregate",
        view[f"{phase}_baseline_is_aggregate"],
    ) if market != "winner" else view[f"{phase}_baseline_is_aggregate"]
    view["source_quality"] = view.get(
        f"{phase}_{source_prefix.replace('_baseline', '')}_source_quality",
        view[f"{phase}_source_quality"],
    )
    view["devig_method"] = devig_method
    view["market"] = market
    return view


def load_dataset(path: str) -> pd.DataFrame:
    frame = pd.read_csv(path, low_memory=False)
    if frame.empty:
        raise ValueError(f"Training dataset at {path} is empty.")

    frame["date"] = pd.to_datetime(frame["date"], utc=True, format="ISO8601")
    if "kickoff_at" in frame.columns:
        frame["kickoff_at"] = pd.to_datetime(
            frame["kickoff_at"], utc=True, errors="coerce", format="ISO8601"
        ).fillna(frame["date"])
    else:
        frame["kickoff_at"] = frame["date"]
    frame = frame.sort_values(["date", "match_id"], kind="mergesort").reset_index(drop=True)
    frame = frame.copy()
    frame["season"] = derive_season(frame["date"], frame.get("season"))
    frame["league"] = frame["league"].fillna("Unknown")
    frame["league_group"] = frame["league"].map(LEAGUE_GROUPS).fillna("other")

    frame["home_key"] = frame["home_team_id"].fillna(frame["league"] + ":" + frame["home_team"])
    frame["away_key"] = frame["away_team_id"].fillna(frame["league"] + ":" + frame["away_team"])

    for side in ("home", "away"):
        source_column = f"{side}_xg_source"
        if source_column not in frame.columns:
            frame[source_column] = "legacy_unverified_proxy"
        frame[source_column] = frame[source_column].fillna("unknown")
    frame["true_xg_available"] = (
        frame["home_xg_source"].eq("provider") & frame["away_xg_source"].eq("provider")
    )
    # Actual same-match lineup appearances are post-match facts. Until a
    # timestamped expected/confirmed-XI history exists, this family is
    # explicitly unavailable and cannot enter candidate feature tables.
    frame["lineup_point_in_time_status"] = "unavailable"

    frame = add_form_availability(frame)
    frame = build_market_probabilities(frame)
    frame = add_schedule_features(frame)

    goals_known = frame["home_goals"].notna() & frame["away_goals"].notna()
    frame["target_winner"] = np.select(
        [
            goals_known & (frame["home_goals"] > frame["away_goals"]),
            goals_known & (frame["home_goals"] == frame["away_goals"]),
            goals_known & (frame["home_goals"] < frame["away_goals"]),
        ],
        [0, 1, 2],
        default=-1,
    )
    total_goals = frame["home_goals"] + frame["away_goals"]
    frame["target_over25"] = np.where(goals_known, (total_goals >= 3).astype(float), np.nan)
    frame["target_btts"] = np.where(
        goals_known,
        ((frame["home_goals"] > 0) & (frame["away_goals"] > 0)).astype(float),
        np.nan,
    )
    frame = add_market_surprise_features(frame)

    chronology = frame["date"].to_numpy()
    if len(chronology) > 1 and (chronology[1:] < chronology[:-1]).any():
        raise ValueError("Dataset is not chronologically ordered after sort; check export.")
    return frame


def add_market_surprise_features(
    frame: pd.DataFrame,
    *,
    half_life_days: float = 390.0,
    prior_matches: float = 8.0,
) -> pd.DataFrame:
    """Build shrunk team states from prior market forecast errors only.

    Each row reads team state before that row's outcome is applied. Rows with
    the same timestamp are read as one batch and updated only after every row
    in the batch has been scored, so simultaneous fixtures cannot leak into
    one another. Closing power probabilities are preferred for past matches;
    the past preclose power baseline is used only when closing prices are
    unavailable.
    """

    if half_life_days <= 0:
        raise ValueError("half_life_days must be positive")
    if prior_matches < 0:
        raise ValueError("prior_matches cannot be negative")

    out = frame.copy()
    required = {
        "date",
        "home_key",
        "away_key",
        "target_winner",
        "pre_power_p_home",
        "pre_power_p_draw",
        "pre_power_p_away",
    }
    missing = sorted(required - set(out.columns))
    if missing:
        raise ValueError(f"Market-surprise features require columns: {missing}")

    n = len(out)
    strength_edge = np.zeros(n, dtype=float)
    draw_mean = np.zeros(n, dtype=float)
    support = np.zeros(n, dtype=float)
    home_win_state = np.zeros(n, dtype=float)
    away_win_state = np.zeros(n, dtype=float)
    home_draw_state = np.zeros(n, dtype=float)
    away_draw_state = np.zeros(n, dtype=float)
    states: dict[object, dict[str, object]] = {}

    def decayed_state(
        team: object, as_of: pd.Timestamp
    ) -> tuple[float, float, float, float, float]:
        state = states.get(team)
        if state is None:
            return 0.0, 0.0, 0.0, 0.0, 0.0
        last_date = state["date"]
        elapsed_days = max((as_of - last_date).total_seconds() / 86400.0, 0.0)
        decay = 0.5 ** (elapsed_days / half_life_days)
        weight = float(state["weight"]) * decay
        denominator = prior_matches + weight
        if denominator <= 0:
            return 0.0, 0.0, 0.0, 0.0, 0.0
        return (
            float(state["strength_sum"]) * decay / denominator,
            float(state["draw_sum"]) * decay / denominator,
            float(state["win_pearson_sum"]) * decay / denominator,
            float(state["draw_pearson_sum"]) * decay / denominator,
            weight,
        )

    dates = pd.to_datetime(out["date"], utc=True, errors="coerce")
    for as_of, positions in out.groupby(dates, sort=False).indices.items():
        timestamp = pd.Timestamp(as_of)
        pending: list[tuple[object, float, float, float, float]] = []
        for position in positions:
            row = out.iloc[position]
            (
                home_strength,
                home_draw,
                home_win_pearson,
                home_draw_pearson,
                home_support,
            ) = decayed_state(row["home_key"], timestamp)
            (
                away_strength,
                away_draw,
                away_win_pearson,
                away_draw_pearson,
                away_support,
            ) = decayed_state(row["away_key"], timestamp)
            strength_edge[position] = home_strength - away_strength
            draw_mean[position] = 0.5 * (home_draw + away_draw)
            support[position] = np.log1p(min(home_support, away_support))
            home_win_state[position] = home_win_pearson
            away_win_state[position] = away_win_pearson
            home_draw_state[position] = home_draw_pearson
            away_draw_state[position] = away_draw_pearson

            outcome = int(row["target_winner"])
            if outcome < 0:
                continue
            close = np.array(
                [
                    row.get("close_power_p_home", np.nan),
                    row.get("close_power_p_draw", np.nan),
                    row.get("close_power_p_away", np.nan),
                ],
                dtype=float,
            )
            pre = np.array(
                [
                    row["pre_power_p_home"],
                    row["pre_power_p_draw"],
                    row["pre_power_p_away"],
                ],
                dtype=float,
            )
            market = close if np.isfinite(close).all() else pre
            if not np.isfinite(market).all() or market.sum() <= 0:
                continue
            market = market / market.sum()
            signed_result = 1.0 if outcome == 0 else -1.0 if outcome == 2 else 0.0
            strength_innovation = signed_result - (market[0] - market[2])
            draw_innovation = (1.0 if outcome == 1 else 0.0) - market[1]
            draw_scale = max(np.sqrt(market[1] * (1.0 - market[1])), 0.12)
            draw_pearson = float(np.clip(draw_innovation / draw_scale, -3.0, 3.0))
            home_win_innovation = (1.0 if outcome == 0 else 0.0) - market[0]
            away_win_innovation = (1.0 if outcome == 2 else 0.0) - market[2]
            home_win_scale = max(np.sqrt(market[0] * (1.0 - market[0])), 0.12)
            away_win_scale = max(np.sqrt(market[2] * (1.0 - market[2])), 0.12)
            home_win_pearson = float(
                np.clip(home_win_innovation / home_win_scale, -3.0, 3.0)
            )
            away_win_pearson = float(
                np.clip(away_win_innovation / away_win_scale, -3.0, 3.0)
            )
            pending.extend(
                [
                    (
                        row["home_key"],
                        strength_innovation,
                        draw_innovation,
                        home_win_pearson,
                        draw_pearson,
                    ),
                    (
                        row["away_key"],
                        -strength_innovation,
                        draw_innovation,
                        away_win_pearson,
                        draw_pearson,
                    ),
                ]
            )

        for team, strength_innovation, draw_innovation, win_pearson, draw_pearson in pending:
            (
                old_strength,
                old_draw,
                old_win_pearson,
                old_draw_pearson,
                old_weight,
            ) = decayed_state(team, timestamp)
            # Recover the decayed sufficient statistics before appending the
            # new innovation. Multiple same-time matches, if present, receive
            # no feature access to each other but are all retained afterward.
            old_denominator = prior_matches + old_weight
            states[team] = {
                "strength_sum": old_strength * old_denominator + strength_innovation,
                "draw_sum": old_draw * old_denominator + draw_innovation,
                "win_pearson_sum": old_win_pearson * old_denominator + win_pearson,
                "draw_pearson_sum": old_draw_pearson * old_denominator + draw_pearson,
                "weight": old_weight + 1.0,
                "date": timestamp,
            }

    out["market_surprise_strength_edge"] = strength_edge
    out["market_surprise_draw_mean"] = draw_mean
    out["market_surprise_support"] = support
    out["market_surprise_v2_home_win"] = home_win_state
    out["market_surprise_v2_away_win"] = away_win_state
    out["market_surprise_v2_home_draw"] = home_draw_state
    out["market_surprise_v2_away_draw"] = away_draw_state
    return out


def eligible_mask(frame: pd.DataFrame, *, require_market: bool = True) -> pd.Series:
    mask = frame["target_winner"] >= 0
    if require_market:
        mask &= frame["pre_p_home"].notna() & frame["pre_p_draw"].notna() & frame["pre_p_away"].notna()
    return mask


def assert_no_target_columns(feature_names: list[str]) -> None:
    """Guard: refuse any feature drawn from post-match columns."""

    leaked = sorted(set(feature_names) & set(TARGET_COLUMNS))
    if leaked:
        raise ValueError(f"Feature set contains post-match target columns: {leaked}")

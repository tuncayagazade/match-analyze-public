"""Runtime lookup of offline-fitted team ratings (no-odds fallback prior).

The offline pipeline (Phase A) fits time-decayed Dixon-Coles attack/defence
ratings over the full historical database and publishes them as
``artifacts/ratings/default.json``. At 100k-row walk-forward scale the
ratings-only model scored log loss 1.0123 vs climatology 1.0715 vs market
0.9972 — far stronger than last-5 form when no market exists. This module
maps live team names onto snapshot entries (conservatively: unmatched teams
simply no-op), applies the same half-life staleness decay used in training,
and produces rating-implied lambdas plus a reliability weight.

The market-anchored path is untouched: ratings only steer matches without
real market odds.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timezone
from math import exp, log
from typing import Any

from ml_app.models import InternalPredictRequest
from ml_app.services.artifacts import artifact_root, load_cached_json

DEFAULT_HALF_LIFE_DAYS = 390.0
WARMUP_MATCHES = 12.0
MAX_RATINGS_WEIGHT = 0.75

# Leading/trailing corporate tokens that carry no identity.
STRIP_TOKENS = {
    "fc", "cf", "afc", "cfc", "jk", "sk", "bc", "ac", "as", "ss", "ssc", "us",
    "sc", "sl", "cp", "osc", "rc", "rcd", "cd", "ud", "sd", "bk", "if", "fk",
    "ogc", "acf", "vfb", "vfl", "tsg", "sv", "calcio", "club", "clube", "1",
}

# Long provider-style slug -> football-data short slug used in the snapshot.
# Conservative, explicit list; anything absent falls back to suffix stripping
# and then to "no match" (which keeps the existing behavior).
TEAM_ALIASES: dict[str, str] = {
    "manchester-united": "man-united",
    "manchester-city": "man-city",
    "nottingham-forest": "nottm-forest",
    "sheffield-wednesday": "sheffield-weds",
    "west-bromwich-albion": "west-brom",
    "west-bromwich": "west-brom",
    "wolverhampton-wanderers": "wolves",
    "wolverhampton": "wolves",
    "tottenham-hotspur": "tottenham",
    "brighton-hove-albion": "brighton",
    "brighton-and-hove-albion": "brighton",
    "athletic-club": "ath-bilbao",
    "athletic-bilbao": "ath-bilbao",
    "atletico-madrid": "ath-madrid",
    "atletico-de-madrid": "ath-madrid",
    "club-atletico-de-madrid": "ath-madrid",
    "real-betis": "betis",
    "real-betis-balompie": "betis",
    "real-sociedad": "sociedad",
    "real-sociedad-de-futbol": "sociedad",
    "espanyol": "espanol",
    "rcd-espanyol": "espanol",
    "rcd-espanyol-de-barcelona": "espanol",
    "rayo-vallecano": "vallecano",
    "rayo-vallecano-de-madrid": "vallecano",
    "celta-vigo": "celta",
    "celta-de-vigo": "celta",
    "rc-celta": "celta",
    "deportivo-la-coruna": "la-coruna",
    "deportivo-alaves": "alaves",
    "saint-etienne": "st-etienne",
    "as-saint-etienne": "st-etienne",
    "paris-saint-germain": "paris-sg",
    "psg": "paris-sg",
    "olympique-marseille": "marseille",
    "olympique-de-marseille": "marseille",
    "olympique-lyonnais": "lyon",
    "olympique-lyon": "lyon",
    "stade-rennais": "rennes",
    "stade-rennais-fc-1901": "rennes",
    "stade-brestois": "brest",
    "stade-brestois-29": "brest",
    "stade-de-reims": "reims",
    "rc-strasbourg-alsace": "strasbourg",
    "eintracht-frankfurt": "ein-frankfurt",
    "ac-milan": "milan",
    "hertha-berlin": "hertha",
    "borussia-monchengladbach": "mgladbach",
    "monchengladbach": "mgladbach",
    "gladbach": "mgladbach",
    "bayern-munchen": "bayern-munich",
    "fc-bayern-munchen": "bayern-munich",
    "borussia-dortmund": "dortmund",
    "bayer-leverkusen": "leverkusen",
    "bayer-04-leverkusen": "leverkusen",
    "1-fc-koln": "fc-koln",
    "koln": "fc-koln",
    "1-fsv-mainz-05": "mainz",
    "fsv-mainz-05": "mainz",
    "mainz-05": "mainz",
    "tsg-hoffenheim": "hoffenheim",
    "tsg-1899-hoffenheim": "hoffenheim",
    "hertha-bsc": "hertha",
    "fc-schalke-04": "schalke-04",
    "1-fc-union-berlin": "union-berlin",
    "1-fc-heidenheim-1846": "heidenheim",
    "1-fc-nurnberg": "nurnberg",
    "fortuna-dusseldorf": "fortuna-dusseldorf",
    "spvgg-greuther-furth": "greuther-furth",
    "internazionale": "inter",
    "inter-milan": "inter",
    "fc-internazionale-milano": "inter",
    "ac-milan": "milan",
    "hellas-verona": "verona",
    "sporting-cp": "sp-lisbon",
    "sporting-lisbon": "sp-lisbon",
    "sporting-clube-de-portugal": "sp-lisbon",
    "sc-braga": "sp-braga",
    "sporting-braga": "sp-braga",
    "vitoria-guimaraes": "guimaraes",
    "vitoria-sc": "guimaraes",
    "pacos-de-ferreira": "pacos-ferreira",
    "psv": "psv-eindhoven",
    "az": "az-alkmaar",
    "nec": "nijmegen",
    "nec-nijmegen": "nijmegen",
    "rkc-waalwijk": "waalwijk",
    "ado-den-haag": "den-haag",
    "fortuna-sittard": "for-sittard",
    "go-ahead-eagles": "go-ahead-eagles",
    "istanbul-basaksehir": "buyuksehyr",
    "istanbul-buyuksehir": "buyuksehyr",
    "basaksehir": "buyuksehyr",
    "besiktas-jk": "besiktas",
    "galatasaray-sk": "galatasaray",
    "fenerbahce-sk": "fenerbahce",
}


def slugify(value: str) -> str:
    """Mirror of slugify in packages/db/src/historical-import.ts."""

    normalized = unicodedata.normalize("NFKD", value)
    cleaned = re.sub(r"[^\w\s-]", "", normalized, flags=re.ASCII)
    return re.sub(r"[_\s-]+", "-", cleaned.strip().lower())


def stripped_slug(slug: str) -> str:
    tokens = [token for token in slug.split("-") if token]
    while tokens and tokens[0] in STRIP_TOKENS:
        tokens = tokens[1:]
    while tokens and tokens[-1] in STRIP_TOKENS:
        tokens = tokens[:-1]
    return "-".join(tokens)


def load_ratings_snapshot() -> dict[str, Any]:
    return load_cached_json(artifact_root() / "ratings" / "default.json", {})


_INDEX_CACHE: tuple[int, dict[str, str]] | None = None


def snapshot_index(snapshot: dict[str, Any]) -> dict[str, str]:
    """slug -> full team key. Ambiguous stripped slugs are dropped."""

    global _INDEX_CACHE
    if _INDEX_CACHE is not None and _INDEX_CACHE[0] == id(snapshot):
        return _INDEX_CACHE[1]

    teams = (snapshot.get("dixonColes") or {}).get("teams") or {}
    index: dict[str, str] = {}
    ambiguous: set[str] = set()

    def register(slug: str, key: str) -> None:
        if not slug or slug in ambiguous:
            return
        existing = index.get(slug)
        if existing is not None and existing != key:
            ambiguous.add(slug)
            index.pop(slug, None)
            return
        index[slug] = key

    # Full slugs first: a stripped variant must never displace or poison a
    # slug that exists verbatim in the snapshot (e.g. "ac-milan" stripping to
    # "milan" while a real "milan" entry exists).
    for key in teams:
        slug = key.rsplit(":", 1)[-1] if ":" in key else key
        register(slug, key)
    full_slugs = set(index) | set(ambiguous)
    for key in teams:
        slug = key.rsplit(":", 1)[-1] if ":" in key else key
        stripped = stripped_slug(slug)
        if stripped and stripped != slug and stripped not in full_slugs:
            register(stripped, key)

    _INDEX_CACHE = (id(snapshot), index)
    return index


def resolve_team_key(name: str, team_id: str | None, snapshot: dict[str, Any]) -> str | None:
    """Collect every plausible snapshot hit for this team, then keep the entry
    with the largest match support. The snapshot contains duplicate identities
    from different source files (e.g. ``milan`` from Serie A CSVs vs
    ``ac-milan`` from UEFA files); support-based selection always lands on the
    well-fed one."""

    teams = (snapshot.get("dixonColes") or {}).get("teams") or {}
    if not teams:
        return None
    index = snapshot_index(snapshot)

    candidate_keys: list[str] = []

    def add(key: str | None) -> None:
        if key is not None and key in teams and key not in candidate_keys:
            candidate_keys.append(key)

    if team_id:
        add(team_id if team_id in teams else None)
        id_slug = slugify(team_id.rsplit(":", 1)[-1])
        add(index.get(id_slug))

    slug = slugify(name or "")
    if slug:
        stripped = stripped_slug(slug)
        for candidate in (
            slug,
            TEAM_ALIASES.get(slug),
            stripped,
            TEAM_ALIASES.get(stripped),
        ):
            if candidate:
                add(index.get(candidate))

    if not candidate_keys:
        return None
    return max(
        candidate_keys,
        key=lambda key: int((teams.get(key) or {}).get("matches", 0) or 0),
    )


@dataclass
class RatingsPrior:
    home_lambda: float
    away_lambda: float
    weight: float
    home_matches: int
    away_matches: int
    max_staleness_days: float
    league_source: str
    version: str


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def league_parameters(snapshot: dict[str, Any], league: str) -> tuple[float, float, float, str]:
    leagues = (snapshot.get("dixonColes") or {}).get("leagues") or {}
    entry = leagues.get(league)
    if isinstance(entry, dict):
        return (
            float(entry.get("logHomeGoals", log(1.45))),
            float(entry.get("logAwayGoals", log(1.15))),
            float(entry.get("homeAdvantage", 0.0)),
            "league",
        )
    total = 0.0
    weighted_home = 0.0
    weighted_away = 0.0
    weighted_adv = 0.0
    for value in leagues.values():
        if not isinstance(value, dict):
            continue
        matches = max(float(value.get("matches", 0.0)), 0.0)
        if matches <= 0:
            continue
        total += matches
        weighted_home += matches * float(value.get("logHomeGoals", log(1.45)))
        weighted_away += matches * float(value.get("logAwayGoals", log(1.15)))
        weighted_adv += matches * float(value.get("homeAdvantage", 0.0))
    if total <= 0:
        return log(1.45), log(1.15), 0.0, "default"
    return weighted_home / total, weighted_away / total, weighted_adv / total, "global-average"


def decayed_rating(entry: dict[str, Any], kickoff: datetime | None, half_life_days: float) -> tuple[float, float, float]:
    attack = float(entry.get("attack", 0.0))
    defense = float(entry.get("defense", 0.0))
    last_seen = parse_iso(entry.get("lastSeen"))
    staleness = 0.0
    if kickoff is not None and last_seen is not None and kickoff > last_seen:
        staleness = (kickoff - last_seen).total_seconds() / 86400.0
        factor = 0.5 ** (staleness / half_life_days)
        attack *= factor
        defense *= factor
    return attack, defense, staleness


def build_ratings_prior(request: InternalPredictRequest) -> RatingsPrior | None:
    snapshot = load_ratings_snapshot()
    if not snapshot:
        return None
    teams = (snapshot.get("dixonColes") or {}).get("teams") or {}

    home_key = resolve_team_key(request.match.homeTeam.name, request.match.homeTeam.id, snapshot)
    away_key = resolve_team_key(request.match.awayTeam.name, request.match.awayTeam.id, snapshot)
    if home_key is None or away_key is None or home_key == away_key:
        return None
    home_entry = teams.get(home_key)
    away_entry = teams.get(away_key)
    if not isinstance(home_entry, dict) or not isinstance(away_entry, dict):
        return None

    options = ((snapshot.get("dixonColes") or {}).get("options") or {})
    half_life = float(options.get("halfLifeDays", DEFAULT_HALF_LIFE_DAYS)) or DEFAULT_HALF_LIFE_DAYS
    kickoff = parse_iso(request.match.kickoffAt)

    home_attack, home_defense, home_staleness = decayed_rating(home_entry, kickoff, half_life)
    away_attack, away_defense, away_staleness = decayed_rating(away_entry, kickoff, half_life)

    log_home_goals, log_away_goals, home_advantage, league_source = league_parameters(
        snapshot, request.match.league
    )
    home_lambda = exp(log_home_goals + home_advantage + home_attack - away_defense)
    away_lambda = exp(log_away_goals + away_attack - home_defense)

    home_matches = int(home_entry.get("matches", 0) or 0)
    away_matches = int(away_entry.get("matches", 0) or 0)
    support = float(min(home_matches, away_matches))
    weight = min(support / (support + WARMUP_MATCHES), MAX_RATINGS_WEIGHT) if support > 0 else 0.0
    if weight <= 0:
        return None

    return RatingsPrior(
        home_lambda=float(min(max(home_lambda, 0.2), 4.5)),
        away_lambda=float(min(max(away_lambda, 0.15), 4.2)),
        weight=round(weight, 4),
        home_matches=home_matches,
        away_matches=away_matches,
        max_staleness_days=round(max(home_staleness, away_staleness), 1),
        league_source=league_source,
        version=str(snapshot.get("generatedAt", "unknown")),
    )

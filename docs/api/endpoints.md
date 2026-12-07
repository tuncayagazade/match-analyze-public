# API Endpoints

## Public auth routes

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/refresh`
- `POST /api/auth/logout`

`POST /api/auth/register` now accepts the public user fields only. Client-supplied `role` values are rejected so admin access can only come from seeded local data.

## Authenticated app routes

- `GET /api/matches/search?q=&league=&date=`
- `GET /api/matches/:matchId`
- `POST /api/analysis/start`
- `GET /api/analysis/:jobId/status`
- `GET /api/analysis/:jobId/result`
- `GET /api/odds/:matchId`
- `GET /api/historical/similar/:matchId`
- `GET /api/predictions/:matchId`

## Admin routes

All admin routes require a valid authenticated admin session.

- `GET /api/admin/scrape-targets`
- `PUT /api/admin/scrape-targets`
- `GET /api/admin/source-health`
- `GET /api/admin/model-metrics`
- `GET /api/admin/system-status`

## Response highlights

- `GET /api/matches/search` and `GET /api/matches/:matchId` now return provider-backed source metadata: `provider`, `externalMatchId`, `lastSyncedAt`, and `dataState`.
- With a free `FOOTBALL_DATA_API_KEY`, `GET /api/matches/search` can sync real upcoming fixtures for the existing `football-data.org` competition set.
- With `API_FOOTBALL_KEY`, `GET /api/matches/search` now prioritizes API-Football for Turkey, Portugal, and the Netherlands, and still uses API-Football as a live fallback when `football-data.org` does not return a usable fixture.
- `GET /api/analysis/:jobId/result` now returns `sourceCoverage` and `dataFreshness` in addition to the prediction summary, markets, and warnings.
- `GET /api/admin/scrape-targets`, `GET /api/admin/source-health`, `GET /api/admin/model-metrics`, and `GET /api/admin/system-status` now share validated contracts with the web client.
- `GET /api/admin/system-status` returns a `checkedAt` timestamp plus normalized dependency records with `healthy`, `degraded`, or `down` status for PostgreSQL, Redis, scraper service, ML service, and queue counts.
- In pure blank-key local mode, seeded `demo-local` matches are returned normally while non-demo live match sync requests return a `503` error with a stable `LIVE_SYNC_NOT_CONFIGURED` code.

## Error response shape

Local-facing errors now use one consistent response envelope:

```json
{
  "message": "Validation failed.",
  "code": "VALIDATION_FAILED",
  "issues": {
    "formErrors": [],
    "fieldErrors": {
      "email": ["Invalid email address"]
    }
  }
}
```

Validation failures include `issues`. Auth, access, and runtime errors return the same `message` and optional `code` fields without the validation payload.

## Internal routes

- `POST /internal/scrape/intelligence`
- `POST /internal/scrape/odds`
  - Live odds priority is now: scraper adapters, The Odds API, API-Football bookmaker odds for API-Football-backed fixtures, then OpenAI live-web fallback for missing 1X2 coverage.
- `POST /internal/scrape/referee-profile`
  - Optional OpenAI web-search enrichment for referee season profiles. The worker uses this only as a cacheable fallback when persisted local match-stat samples are insufficient; uncited or missing fields remain neutral and emit warnings.
- `POST /internal/predict`
- `POST /internal/explain`

All internal request bodies now include normalized match context: kickoff, teams, venue, structured persisted weather, provider metadata, and preloaded form snapshots.

`POST /internal/predict` also accepts richer recent team-event history fields when present: fouls, yellow cards, red cards, and the existing corners/cards/shots fields. It can also receive an optional `refereeProfile` with sample size, fouls per match, cards/yellow/red cards per match, penalties per match, VAR moments per match, home penalty share, home foul/card differential, shrinkage weight, warning text, and source URLs. Missing values are neutral.

## SSE contract

- Event name: `analysis.status`
- Terminal names: `analysis.completed`, `analysis.failed`
- Payload shape:

```json
{
  "jobId": "job_123",
  "stage": "odds",
  "state": "running",
  "progress": 60,
  "message": "Scraping and aggregating odds.",
  "updatedAt": "2026-03-26T12:00:00.000Z",
  "warnings": []
}
```

## Analysis result additions

```json
{
  "sourceCoverage": {
    "baseData": "fresh",
    "form": "fresh",
    "intelligence": "partial",
    "odds": "partial"
  },
  "dataFreshness": {
    "provider": "api-football",
    "lastSyncedAt": "2026-03-26T12:00:00.000Z",
    "weatherSyncedAt": "2026-03-26T12:01:00.000Z",
    "formSyncedAt": "2026-03-26T12:01:00.000Z",
    "intelligenceCollectedAt": "2026-03-26T12:02:00.000Z",
    "oddsCollectedAt": "2026-03-26T12:02:30.000Z"
  }
}
```

Prediction payloads now expose first-pass prediction-gap feature summary fields when the data exists:

- `weatherConfidence`, `weatherGoalAdjustment`, `weatherCornerAdjustment`, `weatherCardAdjustment`
- `refereeCardAdjustment`, `refereeSampleSize`, `refereeFoulsPerMatch`, `refereePenaltiesPerMatch`, `refereeHomeBiasAdjustment`, `disciplineYellowCardsTotal`, `disciplineRedCardHazard`
- `marketMovementStrength`, `bookmakerDisagreement`, `marketMomentumHome`, `marketMomentumDraw`, `marketMomentumAway`
- `homeXiStrengthDelta`, `awayXiStrengthDelta`

The generic `markets` object can also include `yellow_cards_total` and `red_card_hazard` alongside the existing published totals.

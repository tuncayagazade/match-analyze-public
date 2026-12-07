# Match Analyze Platform

Local-first monorepo for a sports match prediction and analysis platform. The current default local experience is the seeded `demo-local` workflow, which runs with blank paid provider keys and includes a deterministic local admin account plus a local-only admin UI at `/admin`.

## Workspace layout

```text
apps/
  api/              Express API gateway
  worker/           BullMQ orchestration worker
  scraper-service/  FastAPI scraper service
  ml-service/       FastAPI ML + explanation service
  web/              React frontend shell
  e2e/              Playwright browser automation
packages/
  config/           Shared environment + constants
  contracts/        Shared Zod schemas and types
  db/               Prisma schema and repositories
infra/
  docker/           Compose and service Dockerfiles
  nginx/            Reverse proxy config
  scripts/          Helper scripts
docs/
  api/              Endpoint docs
  qa/               Local demo checklists
```

## What is included

- Workspace configuration and shared TypeScript base config
- Node API with auth, match sync, analysis, admin, and SSE routes
- Provider-backed live match sync using API-Football and OpenWeatherMap adapters
- BullMQ worker pipeline with Redis pub/sub status publishing and persisted live-context requirements
- Prisma schema covering auth, jobs, match-source sync metadata, historical data, odds, predictions, and admin metadata
- FastAPI scraper and ML services consuming normalized match context across internal contracts
- React frontend flows for search, match detail, analysis, auth, and local admin management
- Docker Compose wiring for local development
- Local verification tooling for Python tests, TypeScript tests, API smoke coverage, and Playwright browser E2E

## Local demo accounts

- Standard user: create one from the register page
- Seeded admin: `admin@demo.local` / `DemoAdmin123!`

The public register contract no longer accepts a `role`, so local admin access comes from seeded data only.

The Compose stack binds its published ports to loopback and uses demo credentials for development. Keep this stack local.

## Recommended bootstrap

Use the Windows bootstrap script to prepare the workspace dependencies, repo Python environment, and Prisma artifacts in one pass:

```powershell
powershell -ExecutionPolicy Bypass -File .\infra\scripts\bootstrap.ps1
```

If your PowerShell execution policy blocks `npm.ps1`, use `npm.cmd` for manual commands in this README.

## First run

1. Copy [`.env.example`](.env.example) to `.env`.
2. Leave `PARALLEL_API_KEY`, `API_FOOTBALL_KEY`, and `OPENWEATHERMAP_KEY` blank for provider-free demo data. Set `DEEPSEEK_API_KEY` before running a complete analysis; the final explanation stage intentionally has no fallback.
3. Optional for real upcoming fixtures from free and paid providers: set `FOOTBALL_DATA_API_KEY` for the existing free `football-data.org` path and set `API_FOOTBALL_KEY` for API-Football-backed leagues. The app keeps `football-data.org` first for most supported leagues, but now prioritizes API-Football for Turkey, Portugal, and the Netherlands, while still using API-Football as a fallback if `football-data.org` does not return a usable fixture.
4. Optional for live web-enriched injuries, suspensions, lineup news, team xG gaps, and cacheable referee-profile gaps: set `PARALLEL_API_KEY`. Parallel Search retrieves URL-backed excerpts from the configured domain allowlists, then DeepSeek V4 Pro structures only that evidence into the existing schemas. Feature-changing enrichment is accepted only when Parallel returns an allowed source URL; model-authored impact, lineup-confidence, motivation, tactical, and team-profile scores are not used as prediction inputs. API-Football-backed absences, lineups, team profiles, and structured rest/motivation context suppress redundant web-intelligence calls. Referee search output is stored with source URLs and only used as a small shrinkage-weighted residual. The final analysis summary is a separate DeepSeek Responses API call using `DEEPSEEK_ANALYSIS_MODEL=deepseek-v4-pro` with `DEEPSEEK_ANALYSIS_REASONING_EFFORT=high`; it can surface a conservative value-bet or no-play recommendation from existing model probabilities and analyzed odds. There is no alternate model or deterministic runtime fallback. For live odds on analysis runs, set `ODDS_API_KEY`; if The Odds API does not return complete markets and the fixture is API-Football-backed, the scraper falls back to API-Football bookmaker odds before using Parallel Search for missing 1X2 pricing.
5. Optional conservative scraper gap-fill: set `ENABLE_CONSERVATIVE_SCRAPER_GAP_FILL=true` to use allowed gap-only sources for missing xG, UEFA API-like lineup feeds, Overpass venue metadata, and Open Topo Data altitude. Leave it `false` for no live gap-fill fetches.
6. Install workspace dependencies:

```powershell
npm.cmd install
```

7. Create the repo Python environment and install the Python service test dependencies:

```powershell
py -3 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -e .\apps\scraper-service[dev] -e .\apps\ml-service[dev]
```

Optional browser E2E setup: install Playwright-managed Chromium only if you plan to run `npm.cmd run test:e2e` or the full `npm.cmd run verify:local`. It is not required to run the prediction model, API, web app, or Docker stack:

```powershell
npx playwright install chromium
```

8. Generate Prisma artifacts:

```powershell
npm.cmd run db:generate
```

9. Build and start the local stack:

```powershell
& 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' compose -f .\infra\docker\docker-compose.yml up --build -d
```

The Docker stack publishes its own PostgreSQL on `localhost:55445` so it does not collide with a host PostgreSQL already using `5432` or Windows-reserved local port ranges.

10. Reset and reseed the local demo database:

```powershell
& 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' compose -f .\infra\docker\docker-compose.yml exec -T api npm run db:reset --workspace @match-analyze/db
```

11. Run the local verification entrypoint:

```powershell
npm.cmd run verify:local
```

`verify:local` checks API and web reachability first, then runs scraper pytest, ML pytest, contracts tests, web tests, API tests with live demo-stack smoke coverage, and Playwright E2E against the running Docker stack.
If you see a child-process `EPERM` error while running Node-based checks, rerun the command from a normal local terminal outside restrictive PowerShell or sandbox policies.

12. Open [http://localhost:5173](http://localhost:5173) and complete the [demo checklist](docs/qa/demo-mode-checklist.md).

When `FOOTBALL_DATA_API_KEY` is configured, the home page can pull real upcoming matches for the existing `football-data.org` competitions. When `API_FOOTBALL_KEY` is configured, Turkey, Portugal, and Netherlands searches are routed through API-Football first so those leagues can use the paid provider path without changing the rest of the search flow. To stay inside provider limits, use one supported league filter at a time rather than broad all-league live searches.

## Optional historical import

To add historical similarity data, obtain CSVs you are authorized to use, place them in `data/historical`, and import them into PostgreSQL. The repository includes the importer and its tests.

```powershell
npm run db:import:historical -- --dir "data/historical"
```

To regenerate only historical team-form features after form logic changes, without rewriting existing match, stats, or odds rows:

```powershell
npm run db:import:historical -- --dir "data/historical" --forms-only
```

If one league family is already loaded and you only want the others, you can skip it explicitly:

```powershell
npm run db:import:historical -- --dir "data/historical" --skip-league-group premier-league
```

This import is separate from `db:reset`, keeps historical rows out of the normal home-page search, and in this workspace loaded:

- 104,602 historical matches
- 209,204 derived team-form rows
- 5,250,143 imported odds snapshots

Imported rows are still available through direct match lookup and the historical similarity pipeline. The command was rerun in this workspace and the counts stayed flat, so the import path is verified as idempotent.

The historical importer already recognizes football-data.co.uk folders for Portugal (`P1` / Primeira Liga) and the Netherlands (`N1` / Eredivisie), so the remaining work for those leagues is supplying the source files and running the same import command later.

## Optional free-data refresh

To refresh the zero-cost live-analysis cache with free public sources:

```powershell
npm.cmd run free-data:refresh
```

What it does:

- refreshes current-season team xG from free public Understat league pages where supported
- refreshes recent lineup-history from football-data.org unfolded match payloads when `FOOTBALL_DATA_API_KEY` is configured
- stores both in PostgreSQL so the analysis worker can reuse them locally without paid feeds

Notes:

- Understat refresh currently supports the mapped major competitions in the free-data client
- lineup-history refresh needs a free `football-data.org` token in `.env`
- lineup-history refresh is incremental now, so repeated runs move through a small team budget instead of retrying the whole league at once
- you can scope the refresh if needed:

```powershell
npm.cmd run free-data:refresh -- --competitions PL,PD --season 2025
```

- for quota-safe lineup progression, narrow the league set and cap the teams per run:

```powershell
npm.cmd run free-data:refresh -- --competitions PL --lineup-teams 2
```

## Reset local demo state

If you want to return to a known-good local state, rerun:

```powershell
powershell -ExecutionPolicy Bypass -File .\infra\scripts\bootstrap.ps1 -ResetOnly
& 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' compose -f .\infra\docker\docker-compose.yml up -d
& 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' compose -f .\infra\docker\docker-compose.yml exec -T api npm run db:reset --workspace @match-analyze/db
```

If you also need the project's Playwright browser E2E tests on a fresh machine, rerun:

```powershell
npx playwright install chromium
```

The seeded `demo-local` matches should then reappear on the home page and work end to end.

If `FOOTBALL_DATA_API_KEY` is configured, the search page can also sync real upcoming fixtures for the configured leagues and store them locally in PostgreSQL.

## Local URLs

- Web: [http://localhost:5173](http://localhost:5173)
- Admin UI: [http://localhost:5173/admin](http://localhost:5173/admin)
- API health: [http://localhost:4000/health](http://localhost:4000/health)
- Scraper health: [http://localhost:8001/health](http://localhost:8001/health)
- ML health: [http://localhost:8002/health](http://localhost:8002/health)
- Nginx: [http://localhost:8080](http://localhost:8080)

## Local signoff path

1. Use the home page to register a normal demo user and walk through match search, match detail, and analysis.
2. Confirm a non-demo live match request returns the expected `503` local-provider configuration error.
3. Sign in as `admin@demo.local` and open `/admin`.
4. Confirm scrape targets, source health, model metrics, and system status render correctly.
5. Toggle a scrape target and confirm the refreshed admin state matches the change.

## What is deferred beyond local-ready demo

- Real sportsbook or site scrapers and anti-bot infrastructure
- Broader live intelligence and odds adapters beyond the current adapter handoff
- Trained ML models, persistent feature generation, and model lifecycle tooling
- Production hardening for secrets, observability, CI, and deployment workflows

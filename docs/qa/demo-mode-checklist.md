# Demo-Mode QA Checklist

This checklist is for the local blank-key flow backed by seeded `demo-local` matches. It covers the regular user flow plus the seeded local admin flow.

## Preconditions

- Docker stack is running via `docker compose -f infra/docker/docker-compose.yml up --build -d`
- Database has been reset and seeded via `docker compose -f infra/docker/docker-compose.yml exec -T api npm run db:reset --workspace @match-analyze/db`
- Web is available at `http://localhost:5173`
- API is available at `http://localhost:4000`
- Playwright Chromium has been installed locally at least once via `npx playwright install chromium`
- Paid keys remain blank in `.env`, so the seeded `demo-local` matches are the expected local source of truth
- The deterministic local admin credentials are `admin@demo.local` / `DemoAdmin123!`

## Manual User Flow

- [ ] Open `http://localhost:5173`
- [ ] Confirm seeded `demo-local` matches appear on the home page
- [ ] Register a new user account
- [ ] Refresh the page and confirm the session restores correctly
- [ ] Log out and confirm the UI returns to anonymous mode
- [ ] Log back in and open a seeded demo match
- [ ] Confirm source metadata, venue/weather, and team-form sections render for the demo match
- [ ] Start analysis and confirm progress advances to completion
- [ ] Confirm the final dashboard renders match, intelligence, odds, historical, prediction, explanation, coverage, and freshness panels
- [ ] Confirm a direct request for a non-demo live match returns the expected `503` provider-configuration error
- [ ] While signed in as a normal user, open `http://localhost:5173/admin` directly and confirm access is denied or redirected cleanly

## Manual Admin Flow

- [ ] Sign out of the normal user session if needed
- [ ] Sign in as `admin@demo.local`
- [ ] Confirm the Admin navigation link appears in the main shell
- [ ] Open `http://localhost:5173/admin`
- [ ] Confirm the page renders four panels: Scrape Targets, Source Health, Model Metrics, and Local System Status
- [ ] Confirm the system-status panel reports PostgreSQL, Redis, scraper service, ML service, and queue health
- [ ] Edit an existing scrape target or create a local-only target
- [ ] Toggle a scrape target off and back on
- [ ] Confirm the refreshed admin list reflects the updated target state

## Executed Verification In This Workspace

- [x] API smoke flow executed against the live Docker stack: register, refresh, logout, search, match detail, analysis start, status polling, and final result retrieval
- [x] Non-demo live match lookup returned the expected `503` configuration error when `API_FOOTBALL_KEY` was blank
- [x] Python service pytest suites passed locally after package isolation
- [x] TypeScript tests for contracts, web, and API passed locally
- [x] Playwright E2E passed locally for the user flow, error flow, and admin flow
- [x] Browser-driven visual spot-check completed for the home, analysis, and admin pages using captured local Playwright screenshots

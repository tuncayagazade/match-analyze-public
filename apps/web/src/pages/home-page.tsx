import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { MatchContext, MatchSearchNotice, ProviderBudget } from "@match-analyze/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useNavigate } from "react-router-dom";
import { ApiError, apiClient } from "../api/client";
import { useAuth } from "../auth/auth-context";
import { MatchCard } from "../components/match-card";
import { MotionItem, MotionReveal, MotionStagger } from "../components/motion-primitives";
import { Alert, Badge, Button, Card, CardDescription, CardTitle, Label, Select, Spinner, StatTile } from "../components/ui";
import { buildAnalysisPath, buildLoginRedirect, buildMatchAnalyzeIntentPath, buildMatchPath } from "../lib/navigation";

export const supportedUpcomingLeagues = [
  "Premier League",
  "La Liga",
  "Serie A",
  "Bundesliga",
  "Ligue 1",
  "Turkish League",
  "Primeira Liga",
  "Eredivisie",
  "UEFA Champions League",
  "UEFA Europa League",
  "FIFA World Cup"
] as const;
const supportedUpcomingLeagueLabel = supportedUpcomingLeagues.join(", ");
export const supportedUpcomingLeagueGroups = [
  {
    key: "domestic",
    label: "Domestic Leagues",
    eyebrow: "National circuits",
    description: "Weekend title pressure",
    leagues: [
      "Premier League",
      "La Liga",
      "Serie A",
      "Bundesliga",
      "Ligue 1",
      "Turkish League",
      "Primeira Liga",
      "Eredivisie"
    ]
  },
  {
    key: "european",
    label: "European Nights",
    eyebrow: "Continental stage",
    description: "Floodlights and knockout weight",
    leagues: ["UEFA Champions League", "UEFA Europa League"]
  },
  {
    key: "international",
    label: "International Stage",
    eyebrow: "Global finals",
    description: "Tournament pressure and neutral venues",
    leagues: ["FIFA World Cup"]
  }
] as const;
export const defaultUpcomingLeague = "Premier League";

type LeagueGroupTone = (typeof supportedUpcomingLeagueGroups)[number]["key"];
type LeagueAccent = "domestic" | "champions" | "europa" | "worldcup";
type LeaguePresentationEntry = {
  region: string;
  note: string;
  accent: LeagueAccent;
};

const leaguePresentation: Record<string, LeaguePresentationEntry> = {
  "Premier League": { region: "England", note: "Velocity and transitions", accent: "domestic" },
  "La Liga": { region: "Spain", note: "Control and technical rhythm", accent: "domestic" },
  "Serie A": { region: "Italy", note: "Structure and tactical detail", accent: "domestic" },
  Bundesliga: { region: "Germany", note: "Vertical pressure and tempo", accent: "domestic" },
  "Ligue 1": { region: "France", note: "Athletic range and space", accent: "domestic" },
  "Turkish League": { region: "Turkey", note: "Heat, edge, crowd force", accent: "domestic" },
  "Primeira Liga": { region: "Portugal", note: "Compact shapes and craft", accent: "domestic" },
  Eredivisie: { region: "Netherlands", note: "Open lanes and high volume", accent: "domestic" },
  "UEFA Champions League": { region: "Europe", note: "Elite continental nights", accent: "champions" },
  "UEFA Europa League": { region: "Europe", note: "Knockout edge and orange fire", accent: "europa" },
  "FIFA World Cup": { region: "World", note: "Global finals and neutral pressure", accent: "worldcup" }
};

export function HomePage() {
  const navigate = useNavigate();
  const auth = useAuth();
  const [league, setLeague] = useState(defaultUpcomingLeague);
  const [date, setDate] = useState("");
  const [todayAnchor, setTodayAnchor] = useState(() => new Date());
  const [selectedFixtureId, setSelectedFixtureId] = useState("");
  const [fixtureMode, setFixtureMode] = useState<"upcoming" | "demo">("upcoming");
  const [isFixtureMenuOpen, setIsFixtureMenuOpen] = useState(false);
  const [selectedMatchIds, setSelectedMatchIds] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [heroLoaded, setHeroLoaded] = useState(false);
  const upcomingLeagueRecognized = isSupportedLeagueFilter(league);
  const todayValue = getTodayDateValue(todayAnchor);

  const matchesQuery = useQuery({
    queryKey: ["matches", fixtureMode, league, date],
    queryFn: () => apiClient.searchMatches({ league: league || undefined, date: date || undefined }),
    placeholderData: (previousData) => previousData,
    refetchInterval: fixtureMode === "upcoming" && upcomingLeagueRecognized ? 60_000 : false,
    refetchOnWindowFocus: fixtureMode === "upcoming"
  });

  const providerBudgetQuery = useQuery({
    queryKey: ["provider-budget"],
    queryFn: () => apiClient.getProviderBudget(),
    refetchInterval: 5_000
  });

  const startAnalysis = useMutation({
    mutationFn: async (matchId: string) => auth.runWithAccessToken((token) => apiClient.startAnalysis({ matchId }, token)),
    onMutate: () => setActionError(null),
    onSuccess: ({ jobId }, matchId) => {
      const match = matches.find((candidate) => candidate.matchId === matchId);
      const analysisContext =
        match === undefined
          ? { matchId }
          : {
              matchId,
              homeTeamName: match.homeTeam.name,
              awayTeamName: match.awayTeam.name,
              league: match.league,
              kickoffAt: match.kickoffAt
            };

      navigate(buildAnalysisPath(jobId), { state: { analysisContext } });
    },
    onError: (error, matchId) => {
      if (error instanceof ApiError && error.statusCode === 401) {
        navigate(buildLoginRedirect(buildMatchAnalyzeIntentPath(matchId)));
        return;
      }
      setActionError(error instanceof Error ? error.message : "Could not start analysis.");
    }
  });

  const matches = matchesQuery.data?.items ?? [];
  const searchNotice = matchesQuery.data?.notice ?? null;
  const providerMatches = matches.filter((match) => match.source.provider !== "demo-local");
  const demoMatches = matches.filter((match) => match.source.provider === "demo-local");
  const displayedMatches = fixtureMode === "upcoming" ? providerMatches : demoMatches;
  const chooserMatches = selectedFixtureId ? displayedMatches.filter((match) => match.matchId === selectedFixtureId) : displayedMatches;
  const selectedMatches = useMemo(
    () => selectedMatchIds.map((matchId) => chooserMatches.find((match) => match.matchId === matchId)).filter(Boolean) as MatchContext[],
    [chooserMatches, selectedMatchIds]
  );
  const boardMatches = selectedMatches.length > 0 ? selectedMatches : chooserMatches;
  const primarySelectedMatch = selectedMatches[0] ?? null;
  const shouldWaitForLeagueChoice = fixtureMode === "upcoming" && !upcomingLeagueRecognized;
  const showingUpcomingEmptyGuide =
    fixtureMode === "upcoming" &&
    upcomingLeagueRecognized &&
    displayedMatches.length === 0 &&
    !matchesQuery.isLoading &&
    !matchesQuery.error;
  const providerBudget = providerBudgetQuery.data;
  const budgetTone = getBudgetTone(providerBudget, providerBudgetQuery.isLoading, Boolean(providerBudgetQuery.error));
  const providerBudgetBadgeLabel = providerBudgetQuery.isLoading ? "Reading" : providerBudgetQuery.error ? "Unavailable" : providerBudget?.configured ? `${providerBudget.remainingRequests} left` : "Token missing";
  const providerBudgetCountLabel = providerBudgetQuery.isLoading ? ".../8" : providerBudget?.configured ? `${providerBudget.remainingRequests}/${providerBudget.maxRequests}` : "--/8";
  const demoLeagueOptions = useMemo(() => Array.from(new Set(demoMatches.map((match) => match.league))).sort((left, right) => left.localeCompare(right)), [demoMatches]);
  const dateOptions = useMemo(() => buildUpcomingDateOptions(todayAnchor), [todayAnchor]);
  const fixtureOptions = useMemo(
    () => displayedMatches.map((match) => ({ value: match.matchId, label: `${match.homeTeam.name} vs ${match.awayTeam.name} - ${match.league} - ${formatKickoffDay(match.kickoffAt)}` })),
    [displayedMatches]
  );

  useEffect(() => {
    if ((matchesQuery.isFetched && !matchesQuery.isFetching) || matchesQuery.error) {
      const timer = window.setTimeout(() => setHeroLoaded(true), 300);
      return () => window.clearTimeout(timer);
    }
  }, [matchesQuery.error, matchesQuery.isFetched, matchesQuery.isFetching]);

  // `displayedMatches` is a fresh array on every render, so this must return the
  // identical reference when nothing was actually pruned or React re-renders forever.
  useEffect(() => {
    setSelectedMatchIds((current) => {
      const next = current.filter((matchId) => displayedMatches.some((match) => match.matchId === matchId));
      return next.length === current.length ? current : next;
    });
  }, [displayedMatches]);

  useEffect(() => {
    const timer = window.setTimeout(() => setTodayAnchor(new Date()), millisecondsUntilNextDayBoundary());
    return () => window.clearTimeout(timer);
  }, [todayAnchor]);

  useEffect(() => {
    if (fixtureMode === "upcoming" && isPastUpcomingDateFilter(date, todayValue)) setDate("");
  }, [date, fixtureMode, todayValue]);

  useEffect(() => {
    if (selectedFixtureId && !displayedMatches.some((match) => match.matchId === selectedFixtureId)) setSelectedFixtureId("");
  }, [displayedMatches, selectedFixtureId]);

  const handleAnalyze = (matchId: string) => {
    if (auth.status === "bootstrapping") return;
    if (auth.status !== "authenticated") {
      navigate(buildLoginRedirect(buildMatchAnalyzeIntentPath(matchId)));
      return;
    }
    startAnalysis.mutate(matchId);
  };

  const clearSelection = () => setSelectedMatchIds([]);
  const toggleMatchSelection = (matchId: string) => {
    setSelectedMatchIds((current) => current.includes(matchId) ? current.filter((id) => id !== matchId) : [...current, matchId]);
  };

  return (
    <div className="space-y-8 pb-6">
      <section className="relative overflow-hidden border-b border-white/6 px-4 pb-10 pt-4 sm:px-6 lg:px-8">
        <MotionReveal className="page-shell" delay={0.05}>
          <div className="relative overflow-hidden rounded-[var(--radius-shell)] border border-white/8 bg-[linear-gradient(180deg,rgba(15,14,12,0.84),rgba(7,7,6,0.98))] px-6 py-8 shadow-[0_40px_120px_rgba(0,0,0,0.34)] sm:px-8 sm:py-9 lg:px-10">
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(199,251,69,0.12),transparent_22rem)]" />
            <div className="absolute right-[-10rem] top-[-8rem] h-[24rem] w-[24rem] rounded-full bg-[radial-gradient(circle,rgba(199,251,69,0.12),transparent_70%)] blur-3xl" />
            <AnimatePresence>{!heroLoaded && matchesQuery.isLoading && displayedMatches.length === 0 ? <HeroLoader /> : null}</AnimatePresence>
            <div className="relative z-[1]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="broadcast-pill"><span className="broadcast-dot broadcast-dot-live" /><span className="terminal-mono text-[11px] text-[var(--color-copy)]">Broadcast Noir Desk</span></span>
                  <span className="terminal-mono text-[11px] uppercase tracking-[0.22em] text-[var(--color-soft)]">{fixtureMode === "upcoming" ? "Provider-backed upcoming fixtures" : "Repeatable demo sandbox"}</span>
                </div>
                <Badge tone={matchesQuery.isFetching ? "warning" : "fresh"}>{matchesQuery.isFetching ? "Refreshing board" : "Board stable"}</Badge>
              </div>
              <div className="mt-7 grid gap-8 xl:grid-cols-[1.2fr_0.8fr] xl:items-start">
                <div className="max-w-3xl space-y-4">
                  <p className="intel-kicker">Home board</p>
                  <h1 className="max-w-3xl text-[2rem] font-semibold leading-[0.96] text-[var(--color-ink)] sm:text-[2.75rem] sm:leading-[0.94] md:text-[3.75rem]">Read the board like a late-night match desk, then launch analysis in one move.</h1>
                  <p className="max-w-xl text-[0.95rem] leading-7 text-[var(--color-copy)]">Choose one live league, keep the demo slate for sandboxing, and build a shortlist before opening the full verdict workspace. The board stays focused, premium, and rate-limit aware.</p>
                </div>
                <div className="broadcast-panel relative rounded-[var(--radius-card)] p-5">
                  <div className="absolute inset-0 rounded-[var(--radius-card)] bg-[radial-gradient(circle_at_top_right,rgba(199,251,69,0.12),transparent_50%)]" />
                  <div className="relative">
                    <p className="terminal-mono ui-eyebrow">Board focus</p>
                    <h2 className="ui-title-lg mt-3">
                      {primarySelectedMatch
                        ? `${primarySelectedMatch.homeTeam.name} vs ${primarySelectedMatch.awayTeam.name}`
                        : fixtureMode === "upcoming"
                          ? "Pick a lead fixture"
                          : "Demo slate armed"}
                    </h2>
                    <p className="ui-subtitle max-w-md">
                      {primarySelectedMatch
                        ? `${primarySelectedMatch.league} is pinned as the lead card. Open the fixture sheet to widen the shortlist or jump straight into the match workspace.`
                        : fixtureMode === "upcoming"
                          ? "Use the fixture sheet to pin one upcoming match, then let the board below compare it against the rest of your shortlist."
                          : "Sandbox mode keeps the home board stable for rehearsals, quick UI checks, and repeatable flow testing."}
                    </p>
                    <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
                      <SummaryTile
                        label="Primary"
                        value={primarySelectedMatch ? primarySelectedMatch.league : "Unset"}
                        body={primarySelectedMatch ? "Lead fixture is locked on the board." : "Choose one in the fixture sheet."}
                      />
                      <SummaryTile
                        label="Workflow"
                        value={primarySelectedMatch ? "Armed" : "Waiting"}
                        body={primarySelectedMatch ? "Open match or run analysis next." : "Shortlist first, analysis second."}
                      />
                    </div>
                  </div>
                </div>
              </div>
              <div className="mt-7 flex flex-wrap gap-2.5">
                <Button size="md" onClick={() => setIsFixtureMenuOpen(true)}>Open Fixture Sheet</Button>
                <button className="terminal-mono inline-flex h-11 items-center rounded-full border border-[var(--color-line)] bg-white/[0.04] px-5 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-copy)] transition hover:bg-white/[0.08]" onClick={() => setFixtureMode((current) => current === "upcoming" ? "demo" : "upcoming")} type="button">{fixtureMode === "upcoming" ? "Switch To Demo" : "Switch To Upcoming"}</button>
              </div>
              <div className="mt-7 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
                <HeroStat label="Visible now" value={String(boardMatches.length)} body={selectedMatches.length > 0 ? "Filtered to your shortlist." : "Live board count."} />
                <HeroStat label="Selection" value={String(selectedMatches.length)} body={primarySelectedMatch ? "Primary fixture locked." : "No shortlist built yet."} />
                <HeroStat label="Board pulse" value={matchesQuery.isFetching ? "Live" : "Stable"} body={matchesQuery.isFetching ? "Refreshing fixture feed." : "Ready for the next pick."} />
                <HeroStat label="Session" value={auth.status === "authenticated" ? "Signed in" : auth.status === "bootstrapping" ? "Restoring" : "Guest"} body={auth.status === "authenticated" ? auth.user?.email ?? "Authenticated" : "Sign in to launch analysis."} />
              </div>
              <div className="mt-7 border-t border-white/6 pt-5">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                  {supportedUpcomingLeagueGroups.map((group) => (
                    <div key={group.label} className="flex flex-wrap items-center gap-2">
                      <span className="terminal-mono ui-eyebrow shrink-0">{group.label}</span>
                      {group.leagues.map((leagueName) => (
                        <button
                          key={leagueName}
                          className={`terminal-mono inline-flex h-9 items-center rounded-full border px-3.5 text-[11px] font-semibold uppercase leading-none tracking-[0.13em] transition ${fixtureMode === "upcoming" && league === leagueName ? "border-[rgba(199,251,69,0.28)] bg-[rgba(199,251,69,0.14)] text-[var(--color-ink)]" : "border-[var(--color-line)] bg-white/[0.04] text-[var(--color-copy)] hover:bg-white/[0.07]"}`}
                          onClick={() => { setFixtureMode("upcoming"); setLeague(leagueName); }}
                          type="button"
                        >
                          {leagueName}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </MotionReveal>
      </section>

      <div className="page-shell space-y-6 px-4 sm:px-6 lg:px-8">
        {/* MotionReveal leaves a residual transform, which creates a stacking
            context the card's own z-index cannot escape. The league picker's
            popover therefore has to be lifted at this level, or the board
            section below (later in document order) paints over it. */}
        <MotionReveal className="relative z-20" delay={0.08}>
          <Card className="overflow-visible">
            <div className="grid gap-5 xl:grid-cols-[1.35fr_0.65fr]">
              <div className="relative z-10 space-y-6">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <p className="intel-kicker mb-2">Control strip</p>
                    <CardTitle>Choose the exact slate you want on the board.</CardTitle>
                    <CardDescription>Mode, league, date, and fixture in one place.</CardDescription>
                  </div>
                  <div className="inline-flex h-11 shrink-0 items-center rounded-full border border-[var(--color-line)] bg-white/[0.04] p-1">
                    <button className={`terminal-mono h-10 rounded-full px-4 text-[11.5px] font-semibold uppercase tracking-[0.13em] transition ${fixtureMode === "upcoming" ? "bg-[var(--color-signal)] text-[#111109]" : "text-[var(--color-copy)]"}`} onClick={() => { setFixtureMode("upcoming"); setLeague((current) => isSupportedLeagueFilter(current) ? current : defaultUpcomingLeague); }} type="button">Upcoming</button>
                    <button className={`terminal-mono h-10 rounded-full px-4 text-[11.5px] font-semibold uppercase tracking-[0.13em] transition ${fixtureMode === "demo" ? "bg-[var(--color-signal)] text-[#111109]" : "text-[var(--color-copy)]"}`} onClick={() => { setFixtureMode("demo"); setLeague(""); setDate(""); setSelectedFixtureId(""); }} type="button">Demo</button>
                  </div>
                </div>
                <div className="grid gap-3 md:grid-cols-3">
                  <Field label="Fixture" id="fixture-picker"><Select id="fixture-picker" value={selectedFixtureId} onChange={(event) => setSelectedFixtureId(event.target.value)}><option value="">{shouldWaitForLeagueChoice ? "Choose a league first" : fixtureOptions.length > 0 ? "Choose a fixture" : "No fixtures available"}</option>{fixtureOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</Select></Field>
                  <Field label="League" id="league-filter">
                    {fixtureMode === "upcoming" ? (
                      <LeaguePicker
                        id="league-filter"
                        value={league}
                        groups={supportedUpcomingLeagueGroups}
                        onChange={setLeague}
                      />
                    ) : (
                      <Select id="league-filter" value={league} onChange={(event) => setLeague(event.target.value)}>
                        <option value="">All demo leagues</option>
                        {demoLeagueOptions.map((leagueName) => (
                          <option key={leagueName} value={leagueName}>
                            {leagueName}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  <Field label="Date" id="date-filter"><Select id="date-filter" value={date} onChange={(event) => setDate(event.target.value)}><option value="">Any upcoming date</option>{dateOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</Select></Field>
                </div>
              </div>
              <div className="ui-panel flex flex-col p-4">
                <div className="flex items-start justify-between gap-3"><div><p className="intel-kicker mb-2">Live provider budget</p><p className="text-[2rem] font-semibold leading-none text-[var(--color-ink)]">{providerBudgetCountLabel}</p></div><Badge tone={budgetTone}>{providerBudgetBadgeLabel}</Badge></div>
                <p className="ui-help mt-3">{providerBudgetQuery.isLoading ? "Reading the current free-tier window." : providerBudgetQuery.error ? "Could not read the provider budget right now." : providerBudget?.configured ? `Used ${providerBudget.usedRequests} calls in the last ${providerBudget.windowSeconds}s. Resets in ${providerBudget.resetsInSeconds}s.` : "Add FOOTBALL_DATA_API_KEY and/or API_FOOTBALL_KEY in the local env file to enable live upcoming fixtures."}</p>
                <div className="mt-auto flex flex-wrap gap-2 pt-4">
                  <Button variant="secondary" size="sm" onClick={() => { setLeague(fixtureMode === "upcoming" ? defaultUpcomingLeague : ""); setDate(""); setSelectedFixtureId(""); clearSelection(); }}>Clear Filters</Button>
                </div>
              </div>
            </div>
          </Card>
        </MotionReveal>
        {actionError ? <Alert title="Analysis could not start" tone="danger">{actionError}</Alert> : null}
        {matchesQuery.error ? <Alert title="Search failed" tone="danger">{matchesQuery.error instanceof Error ? matchesQuery.error.message : "Could not load matches."}</Alert> : null}
        {fixtureMode === "upcoming" && !upcomingLeagueRecognized ? <Alert title="Choose one league to load upcoming matches" tone="info">Upcoming match sync is rate-limited on purpose. Pick exactly one of these leagues: {supportedUpcomingLeagueLabel}.</Alert> : null}

        <MotionReveal delay={0.12}>
          <section className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="min-w-0">
              <p className="intel-kicker mb-2">Board status</p>
              <h2 className="ui-title-lg">{selectedMatches.length > 0 ? `${selectedMatches.length} fixture${selectedMatches.length === 1 ? "" : "s"} armed for the board` : fixtureMode === "upcoming" ? "Upcoming match board" : "Demo sandbox board"}</h2>
              <p className="ui-subtitle max-w-2xl">{selectedMatches.length > 0 ? "Only shortlisted fixtures are shown here so the board stays sharp and comparable." : fixtureMode === "upcoming" ? "League-first browsing keeps the live board focused and inside the free provider budget." : "Demo mode keeps the local slate ready for repeatable checks and UI testing."}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {matchesQuery.isFetching ? <Spinner label="Refreshing fixtures..." /> : null}
              {primarySelectedMatch ? <Button variant="secondary" size="sm" onClick={() => navigate(buildMatchPath(primarySelectedMatch.matchId))}>Open Primary Fixture</Button> : null}
              <Button variant="secondary" size="sm" onClick={() => setIsFixtureMenuOpen(true)}>{selectedMatches.length > 0 ? "Edit Fixture Sheet" : "Open Fixture Sheet"}</Button>
            </div>
          </section>
        </MotionReveal>

        {shouldWaitForLeagueChoice ? <GuideCard title="Choose a league to unlock upcoming fixtures." body={`Pick ${supportedUpcomingLeagueLabel} and the board will load the upcoming slate for that competition.`} /> : null}
        {showingUpcomingEmptyGuide ? (
          <GuideCard
            title={searchNotice?.title ?? "No upcoming matches returned for this league right now."}
            body={
              searchNotice?.body ??
              "Your selected league was queried safely, but the provider returned no upcoming fixtures in the current window."
            }
            {...(searchNotice?.details ? { details: searchNotice.details } : {})}
          />
        ) : null}

        {boardMatches.length === 0 && !matchesQuery.isLoading && !showingUpcomingEmptyGuide && !shouldWaitForLeagueChoice ? <Card><CardTitle>{selectedMatches.length > 0 ? "No selected fixtures remain" : "No matches found"}</CardTitle><CardDescription>{selectedMatches.length > 0 ? "Your selected fixtures no longer match the current chooser settings. Reopen the fixture sheet or clear the selection." : "Choose another fixture, league, or date option to reset the board."}</CardDescription></Card> : null}
        {matchesQuery.isLoading && boardMatches.length === 0 ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{Array.from({ length: 6 }, (_, index) => <FixtureSkeleton key={index} />)}</div> : null}
        {boardMatches.length > 0 ? <MotionStagger className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{boardMatches.map((match) => <MotionItem key={match.matchId}><MatchCard match={match} onAnalyze={handleAnalyze} onToggleSelection={toggleMatchSelection} isSelected={selectedMatchIds.includes(match.matchId)} analyzeBusy={startAnalysis.isPending && startAnalysis.variables === match.matchId} analyzeDisabled={auth.status === "bootstrapping"} /></MotionItem>)}</MotionStagger> : null}

        <BoardFooter />
      </div>

      <AnimatePresence>
        {isFixtureMenuOpen ? (
          <motion.div className="fixed inset-0 z-30 flex items-end justify-center bg-[rgba(0,0,0,0.72)] p-4 backdrop-blur sm:items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <motion.section className="broadcast-sheet relative max-h-[88vh] w-full max-w-6xl overflow-hidden rounded-[2.4rem]" initial={{ y: 28, opacity: 0, scale: 0.985 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ y: 18, opacity: 0, scale: 0.99 }} transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}>
              <div className="grid gap-0 lg:grid-cols-[0.8fr_1.2fr]">
                <div className="border-b border-white/8 bg-white/[0.03] px-6 py-6 lg:border-b-0 lg:border-r lg:border-white/8 sm:px-8">
                  <p className="intel-kicker">Fixture sheet</p>
                  <h3 className="mt-3 text-3xl font-semibold text-[var(--color-ink)]">Compose the exact board you want.</h3>
                  <p className="mt-3 text-sm leading-7 text-[var(--color-muted)]">Choose one fixture or build a compact stack. The board below only shows what you arm here.</p>
                  <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
                    <SummaryTile label="Available now" value={String(displayedMatches.length)} body="Visible fixtures in the current mode." />
                    <SummaryTile label="Chosen" value={String(selectedMatches.length)} body="Shortlisted for the board." />
                    <SummaryTile label="Mode" value={fixtureMode === "upcoming" ? "Upcoming" : "Demo"} body={fixtureMode === "upcoming" ? "Provider-backed list." : "Local sandbox slate."} />
                  </div>
                  {primarySelectedMatch ? <div className="broadcast-panel mt-6 rounded-[1.7rem] p-5"><p className="intel-kicker">Primary fixture</p><p className="mt-3 text-2xl font-semibold text-[var(--color-ink)]">{primarySelectedMatch.homeTeam.name} vs {primarySelectedMatch.awayTeam.name}</p><p className="mt-2 text-sm text-[var(--color-muted)]">{primarySelectedMatch.league}</p><div className="mt-5 flex flex-wrap gap-3"><Button variant="secondary" size="sm" onClick={() => navigate(buildMatchPath(primarySelectedMatch.matchId))}>Open Match</Button><Button size="sm" onClick={() => { setIsFixtureMenuOpen(false); handleAnalyze(primarySelectedMatch.matchId); }}>Analyze Primary</Button></div></div> : null}
                  <div className="mt-6 flex flex-wrap gap-3"><Button variant="secondary" size="sm" onClick={() => setSelectedMatchIds(displayedMatches.map((match) => match.matchId))}>Select All Visible</Button><Button variant="ghost" size="sm" onClick={clearSelection}>Clear</Button><Button size="sm" onClick={() => setIsFixtureMenuOpen(false)}>Done</Button></div>
                </div>
                <div className="max-h-[80vh] overflow-y-auto px-6 py-6 sm:px-8">
                  {displayedMatches.length === 0 ? <div className="rounded-[1.8rem] border border-dashed border-[var(--color-line)] bg-white/[0.03] px-5 py-6"><p className="text-lg font-semibold text-[var(--color-ink)]">No fixtures available for selection yet.</p><p className="mt-3 text-sm leading-7 text-[var(--color-muted)]">Adjust the chooser strip or switch modes, then reopen the sheet once fixtures are visible.</p></div> : <MotionStagger className="space-y-3">{displayedMatches.map((match) => { const isSelected = selectedMatchIds.includes(match.matchId); const captureLabel = sheetOddsCaptureLabel(match); return <MotionItem key={match.matchId}><button className={`w-full rounded-[1.7rem] border px-5 py-5 text-left transition ${isSelected ? "border-[rgba(199,251,69,0.24)] bg-[rgba(199,251,69,0.11)] shadow-[0_18px_36px_rgba(0,0,0,0.22)]" : "border-[var(--color-line)] bg-white/[0.03] hover:bg-white/[0.06]"}`} onClick={() => toggleMatchSelection(match.matchId)} type="button"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-[var(--color-soft)]">{match.league}</p><h4 className="mt-3 text-2xl font-semibold text-[var(--color-ink)]">{match.homeTeam.name} vs {match.awayTeam.name}</h4><p className="mt-3 text-sm leading-7 text-[var(--color-muted)]">{match.source.provider === "demo-local" ? "Sandbox fixture with seeded timing." : "Provider-backed upcoming fixture ready for live analysis."}</p><div className="mt-4 flex flex-wrap gap-2"><Badge tone={match.oddsCapture?.isPrecaptured ? "fresh" : "neutral"}>{captureLabel}</Badge></div></div><div className={`flex min-w-[5rem] items-center justify-center rounded-full border px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.18em] ${isSelected ? "border-[rgba(199,251,69,0.3)] bg-[var(--color-signal)] text-[#111109]" : "border-[var(--color-line)] bg-white/[0.04] text-[var(--color-copy)]"}`}>{isSelected ? "On Board" : "Add"}</div></div></button></MotionItem>; })}</MotionStagger>}
                </div>
              </div>
            </motion.section>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function BoardFooter() {
  return (
    <footer className="mt-6 flex flex-col gap-2 border-t border-white/6 pt-6 sm:flex-row sm:items-center sm:justify-between">
      <p className="terminal-mono ui-eyebrow">Match Analyze / Broadcast noir desk</p>
      <p className="ui-help">Fixture data is provider-backed and rate-limit aware. Demo mode stays local.</p>
    </footer>
  );
}
function HeroLoader() { return <motion.div className="app-loader z-10" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}><div className="app-loader-wordmark"><p className="terminal-mono text-[11px] uppercase tracking-[0.26em] text-[var(--color-signal)]">Live fixture board</p><h2 className="text-3xl font-semibold text-[var(--color-ink)]">Tuning the match slate</h2><div className="app-loader-bar" /></div></motion.div>; }
function Field({ label, id, children }: { label: string; id: string; children: ReactNode }) { return <div><Label htmlFor={id}>{label}</Label>{children}</div>; }
function sheetOddsCaptureLabel(match: MatchContext) {
  const capture = match.oddsCapture;
  if (!capture || capture.snapshotCount === 0) return "No Precap";
  if (capture.phases.includes("closing")) return "Closing Odds";
  if (capture.phases.includes("preclose")) return "Preclose Odds";
  if (capture.phases.includes("movement")) return "Movement Odds";
  if (capture.phases.includes("opening")) return "Opening Odds";
  return "Odds Stored";
}
function GuideCard({
  title,
  body,
  details
}: {
  title: string;
  body: string;
  details?: MatchSearchNotice["details"];
}) {
  return (
    <Card className="rounded-[2rem]">
      <p className="intel-kicker">Upcoming guide</p>
      <h3 className="mt-3 text-3xl font-semibold text-[var(--color-ink)]">{title}</h3>
      <p className="mt-3 max-w-3xl text-sm leading-7 text-[var(--color-muted)]">{body}</p>
      {details && details.length > 0 ? (
        <div className="mt-5 space-y-3 rounded-[1.45rem] border border-[var(--color-line)] bg-white/[0.03] px-4 py-4">
          <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
            Exact provider messages
          </p>
          <div className="space-y-2">
            {details.map((detail) => (
              <p
                className="rounded-[1rem] border border-white/6 bg-black/[0.16] px-3 py-3 text-sm leading-6 text-[var(--color-copy)]"
                key={detail}
              >
                {detail}
              </p>
            ))}
          </div>
        </div>
      ) : null}
    </Card>
  );
}
function SummaryTile({ label, value, body }: { label: string; value: string; body: string }) { return <StatTile helper={body} label={label} size="sm" value={value} />; }
function HeroStat({ label, value, body }: { label: string; value: string; body: string }) { return <StatTile helper={body} label={label} value={value} />; }
function FixtureSkeleton() { return <div className="fixture-skeleton h-[16rem] rounded-[var(--radius-card)] p-5"><div className="h-full rounded-[var(--radius-panel)] border border-white/6 bg-[rgba(0,0,0,0.12)]" /></div>; }

function LeaguePicker({
  id,
  value,
  groups,
  onChange
}: {
  id: string;
  value: string;
  groups: typeof supportedUpcomingLeagueGroups;
  onChange: (value: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const selectedGroup = groups.find((group) => group.leagues.includes(value as never)) ?? null;
  const selectedPresentation = leaguePresentation[value] ?? null;
  const selectedAccent =
    selectedPresentation?.accent ??
    (selectedGroup?.key === "international" ? "worldcup" : selectedGroup?.key === "european" ? "champions" : "domestic");

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleEscape);
    };
  }, [isOpen]);

  return (
    <div className={`league-picker ${isOpen ? "league-picker--open" : ""}`.trim()} ref={containerRef}>
      <button
        aria-controls={`${id}-menu`}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        className={`league-picker-trigger ${selectedGroup ? `league-picker-trigger--${selectedGroup.key}` : ""} ${selectedGroup ? `league-picker-trigger--accent-${selectedAccent}` : ""}`.trim()}
        id={id}
        onClick={() => setIsOpen((current) => !current)}
        type="button"
      >
        {selectedPresentation ? (
          <LeagueLogo
            className="league-picker-trigger-glyph"
            tone={selectedGroup?.key ?? "domestic"}
            accent={selectedAccent}
          />
        ) : null}
        <div className="league-picker-copy">
          <span className="league-picker-label">
            {selectedGroup ? selectedGroup.eyebrow : "Choose a league"}
          </span>
          <span className="league-picker-value">{value || "Choose a league"}</span>
          <span className="league-picker-meta">
            {selectedPresentation
              ? `${selectedPresentation.region} / ${selectedPresentation.note}`
              : "Open the live board by choosing a competition"}
          </span>
        </div>
        <span className="league-picker-arrow" aria-hidden="true" />
      </button>

      <AnimatePresence>
        {isOpen ? (
          <motion.div
            animate={{ opacity: 1, y: 0, scale: 1 }}
            className="league-picker-menu"
            exit={{ opacity: 0, y: -10, scale: 0.98 }}
            id={`${id}-menu`}
            initial={{ opacity: 0, y: -14, scale: 0.985 }}
            role="listbox"
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="league-picker-menu-shell">
              {groups.map((group) => (
                <section className={`league-picker-group league-picker-group--${group.key}`} key={group.label}>
                  <div className="league-picker-group-header">
                    <div className="league-picker-group-heading">
                      <LeagueLogo
                        className="league-picker-group-glyph"
                        tone={group.key}
                        accent={group.key === "international" ? "worldcup" : group.key === "european" ? "champions" : "domestic"}
                      />
                      <div>
                      <p className="league-picker-group-eyebrow">{group.eyebrow}</p>
                      <h4 className="league-picker-group-title">{group.label}</h4>
                      </div>
                    </div>
                    <p className="league-picker-group-description">{group.description}</p>
                  </div>
                  <div className="league-picker-group-grid">
                    {group.leagues.map((leagueName) => {
                      const presentation = leaguePresentation[leagueName];
                      const isSelected = leagueName === value;

                      return (
                        <button
                          aria-selected={isSelected}
                          className={`league-picker-option league-picker-option--accent-${presentation?.accent ?? "domestic"} ${isSelected ? "league-picker-option--selected" : ""}`.trim()}
                          key={leagueName}
                          onClick={() => {
                            onChange(leagueName);
                            setIsOpen(false);
                          }}
                          role="option"
                          type="button"
                        >
                          <LeagueLogo
                            className="league-picker-option-glyph"
                            tone={group.key}
                            accent={
                              presentation?.accent ??
                              (group.key === "international" ? "worldcup" : group.key === "european" ? "champions" : "domestic")
                            }
                          />
                          <div>
                            <p className="league-picker-option-region">{presentation?.region ?? "Competition"}</p>
                            <p className="league-picker-option-name">{leagueName}</p>
                            <p className="league-picker-option-note">{presentation?.note ?? "Live league feed"}</p>
                          </div>
                          <span className="league-picker-option-mark">{isSelected ? "Live" : "Pick"}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function LeagueLogo({
  tone,
  accent,
  className
}: {
  tone: LeagueGroupTone;
  accent?: LeagueAccent;
  className?: string;
}) {
  const glyphAccent = accent ?? (tone === "international" ? "worldcup" : tone === "european" ? "champions" : "domestic");

  return (
    <span
      aria-hidden="true"
      className={`league-glyph league-glyph--${glyphAccent} ${className ?? ""}`.trim()}
    >
      <span className="league-glyph-ring" />
      <span className="league-glyph-core" />
      <span className="league-glyph-mark league-glyph-mark--fallback" />
    </span>
  );
}

function isSupportedLeagueFilter(value: string) {
  const normalized = value.trim().toLowerCase();
  return supportedUpcomingLeagues.some((league) => league.toLowerCase() === normalized);
}

export function buildUpcomingDateOptions(anchor = new Date()) {
  return Array.from({ length: 7 }, (_, index) => {
    const value = new Date(anchor);
    value.setHours(0, 0, 0, 0);
    value.setDate(value.getDate() + index);
    return {
      value: toLocalDateValue(value),
      label: index === 0 ? "Today" : index === 1 ? "Tomorrow" : value.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })
    };
  });
}

export function getTodayDateValue(now = new Date()) {
  const value = new Date(now);
  value.setHours(0, 0, 0, 0);
  return toLocalDateValue(value);
}

export function isPastUpcomingDateFilter(selectedDate: string, todayDate: string) {
  return Boolean(selectedDate) && selectedDate < todayDate;
}

function millisecondsUntilNextDayBoundary(now = new Date()) {
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  return Math.max(1_000, next.getTime() - now.getTime());
}

function toLocalDateValue(value: Date) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatKickoffDay(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Kickoff TBA";
  return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function getBudgetTone(budget?: ProviderBudget, isLoading = false, hasError = false) {
  if (isLoading) return "neutral" as const;
  if (hasError || !budget?.configured) return "warning" as const;
  if (budget.remainingRequests <= 1) return "partial" as const;
  if (budget.remainingRequests <= 3) return "stale" as const;
  return "fresh" as const;
}

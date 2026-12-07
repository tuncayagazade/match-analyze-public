import { type FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/auth-context";
import { MotionItem, MotionReveal, MotionStagger } from "../components/motion-primitives";
import { Alert, Badge, Button, Input, Label, Spinner } from "../components/ui";
import { buildAdminPath, buildLoginRedirect, buildRegisterRedirect, resolveRedirectTarget } from "../lib/navigation";

const loginSignals = [
  {
    label: "Board state",
    value: "Live",
    body: "Provider-backed fixtures stay rate-aware while the slate refreshes in the background."
  },
  {
    label: "Confidence rail",
    value: "Fresh",
    body: "Coverage, odds basis, and explanation stay visible before you launch the full verdict."
  },
  {
    label: "Session path",
    value: "Safe",
    body: "Refresh-token auth returns you to the exact match or analysis route you meant to open."
  }
];

const previewProbabilities = [
  { label: "Arsenal", value: "54%", width: "54%" },
  { label: "Draw", value: "25%", width: "25%" },
  { label: "Chelsea", value: "21%", width: "21%" }
];

const quickFacts = [
  { label: "Kickoff", value: "20:45", body: "Premier League desk" },
  { label: "Odds basis", value: "Live", body: "Market-first prior" },
  { label: "Warnings", value: "02", body: "Actionable only" }
];

export function LoginPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTarget = resolveRedirectTarget(location.search, "/");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (auth.status === "authenticated") {
      navigate(redirectTarget, { replace: true });
    }
  }, [auth.status, navigate, redirectTarget]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      await auth.login({ email, password });
      navigate(redirectTarget, { replace: true });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Login failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <MotionReveal delay={0.04}>
      <section className="login-stage rounded-[2.5rem] px-6 py-6 sm:px-8 sm:py-8 lg:px-10 lg:py-10">
        <div className="login-stage-grid grid gap-8 xl:grid-cols-[1.08fr_0.92fr] xl:items-start">
          <div className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="broadcast-pill">
                <span className="broadcast-dot broadcast-dot-live" />
                <span className="terminal-mono text-[11px] text-[var(--color-copy)]">Broadcast auth desk</span>
              </span>
              <Badge tone="fresh">Secure session return</Badge>
            </div>

            <div className="max-w-4xl space-y-5">
              <p className="intel-kicker">Match Analyze</p>
              <h1 className="max-w-4xl text-balance text-5xl font-semibold leading-[0.92] text-[var(--color-ink)] md:text-6xl xl:text-[4.6rem]">
                Sign back into the live verdict desk without losing your place on the board.
              </h1>
              <p className="max-w-2xl text-base leading-7 text-[var(--color-copy)]">
                The login flow now uses the same noir broadcast language as the fixture board and analysis workspace:
                stronger hierarchy, one calm accent, and motion that helps orientation instead of adding noise.
              </p>
            </div>

            <div className="grid gap-4 lg:grid-cols-[1.05fr_0.95fr]">
              <div className="login-visual-shell rounded-[2rem] p-5 sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="intel-kicker">Return target</p>
                    <h2 className="mt-3 text-3xl font-semibold leading-[0.98] text-[var(--color-ink)]">
                      Board to verdict in one handoff.
                    </h2>
                  </div>
                  <span className="terminal-mono rounded-full border border-[rgba(199,251,69,0.22)] bg-[rgba(199,251,69,0.12)] px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--color-signal-strong)]">
                    Session live
                  </span>
                </div>

                <div className="login-orbit mt-6">
                  <div className="login-orbit-ring login-orbit-ring-outer" />
                  <div className="login-orbit-ring login-orbit-ring-inner" />
                  <div className="login-orbit-grid" />
                  <div className="login-orbit-sweep" />
                  <div className="login-orbit-node login-orbit-node-home" />
                  <div className="login-orbit-node login-orbit-node-away" />
                  <div className="login-orbit-node login-orbit-node-ball" />
                  <div className="login-orbit-card">
                    <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-signal)]">
                      Arsenal vs Chelsea
                    </p>
                    <p className="mt-2 text-sm leading-6 text-[var(--color-copy)]">
                      Freshness-aware signals, odds basis, and explanation blocks stay chained to the same workflow after auth.
                    </p>
                  </div>
                </div>

                <div className="mt-6 space-y-3">
                  {previewProbabilities.map((item) => (
                    <div className="broadcast-panel rounded-[1.35rem] px-4 py-3" key={item.label}>
                      <div className="flex items-center justify-between gap-3 text-sm text-[var(--color-copy)]">
                        <span>{item.label}</span>
                        <span className="font-semibold text-[var(--color-ink)]">{item.value}</span>
                      </div>
                      <div className="login-probability-track mt-3">
                        <span className="login-probability-fill" style={{ width: item.width }} />
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <MotionStagger className="grid gap-4">
                {quickFacts.map((item) => (
                  <MotionItem key={item.label}>
                    <div className="broadcast-panel rounded-[1.7rem] px-5 py-5">
                      <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
                        {item.label}
                      </p>
                      <p className="mt-3 text-3xl font-semibold leading-none text-[var(--color-ink)]">{item.value}</p>
                      <p className="mt-3 text-sm leading-6 text-[var(--color-muted)]">{item.body}</p>
                    </div>
                  </MotionItem>
                ))}
              </MotionStagger>
            </div>

            <MotionStagger className="grid gap-3">
              {loginSignals.map((signal) => (
                <MotionItem key={signal.label}>
                  <div className="login-signal-row rounded-[1.5rem] px-4 py-4 sm:px-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
                          {signal.label}
                        </p>
                        <p className="mt-2 text-lg font-semibold text-[var(--color-ink)]">{signal.value}</p>
                      </div>
                      <div className="login-signal-marker" aria-hidden="true" />
                    </div>
                    <p className="mt-3 max-w-2xl text-sm leading-7 text-[var(--color-copy)]">{signal.body}</p>
                  </div>
                </MotionItem>
              ))}
            </MotionStagger>
          </div>

          <div className="space-y-5">
            <div className="login-auth-panel rounded-[2rem] p-6 sm:p-7">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="intel-kicker">Secure login</p>
                  <h2 className="mt-3 text-3xl font-semibold leading-[1] text-[var(--color-ink)]">
                    Authenticate and continue.
                  </h2>
                </div>
                <span className="terminal-mono rounded-full border border-[var(--color-line)] bg-white/[0.04] px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--color-copy)]">
                  Redirect aware
                </span>
              </div>

              <p className="mt-4 text-sm leading-7 text-[var(--color-muted)]">
                Sign in to restore your selected route, keep the board context intact, and jump straight back into the
                match intelligence flow.
              </p>

              {auth.status === "bootstrapping" ? (
                <div className="broadcast-panel mt-8 rounded-[1.6rem] px-5 py-5">
                  <p className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-soft)]">
                    Session restore
                  </p>
                  <div className="mt-4">
                    <Spinner label="Checking for an existing session..." />
                  </div>
                </div>
              ) : (
                <form className="mt-8 space-y-5" onSubmit={handleSubmit}>
                  <div>
                    <Label htmlFor="login-email">Email</Label>
                    <Input
                      id="login-email"
                      autoComplete="email"
                      className="login-input"
                      placeholder="operator@clubintel.io"
                      type="email"
                      value={email}
                      onChange={(event) => setEmail(event.target.value)}
                    />
                  </div>

                  <div>
                    <Label htmlFor="login-password">Password</Label>
                    <Input
                      id="login-password"
                      autoComplete="current-password"
                      className="login-input"
                      placeholder="Minimum 8 characters"
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </div>

                  {error ? (
                    <Alert title="Login failed" tone="danger">
                      {error}
                    </Alert>
                  ) : null}

                  <Button busy={isSubmitting} className="w-full justify-center" disabled={isSubmitting} size="lg" type="submit">
                    Sign in to Match Analyze
                  </Button>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-[var(--color-muted)]">
                    <span>Need access first?</span>
                    <Link
                      className="terminal-mono text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-signal)] transition hover:text-[var(--color-ink)]"
                      to={buildRegisterRedirect(redirectTarget)}
                    >
                      Create account
                    </Link>
                  </div>
                </form>
              )}
            </div>

            <div className="broadcast-panel rounded-[1.8rem] p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="intel-kicker">Local QA access</p>
                  <h3 className="mt-3 text-2xl font-semibold text-[var(--color-ink)]">Seeded admin route for demos and signoff.</h3>
                </div>
                <Badge tone="neutral">Local only</Badge>
              </div>

              <div className="login-admin-credentials mt-5 rounded-[1.4rem] px-4 py-4">
                <p className="font-semibold text-[var(--color-ink)]">admin@demo.local</p>
                <p className="mt-1 text-sm text-[var(--color-muted)]">DemoAdmin123!</p>
              </div>

              <div className="mt-5 flex flex-wrap gap-3">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setEmail("admin@demo.local");
                    setPassword("DemoAdmin123!");
                  }}
                  type="button"
                >
                  Fill admin login
                </Button>
                <Link to={buildLoginRedirect(buildAdminPath())}>
                  <Button size="sm" type="button">
                    Open admin login
                  </Button>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </MotionReveal>
  );
}

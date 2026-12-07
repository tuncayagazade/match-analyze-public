import { type FormEvent, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/auth-context";
import { Alert, Button, Card, CardDescription, CardTitle, Input, Label, Spinner } from "../components/ui";
import { buildLoginRedirect, resolveRedirectTarget } from "../lib/navigation";

export function RegisterPage() {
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
      await auth.register({ email, password });
      navigate(redirectTarget, { replace: true });
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Registration failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[0.95fr_1.05fr]">
      <Card className="terminal-login-page relative isolate overflow-hidden">
        <div className="terminal-grid-overlay absolute inset-0" aria-hidden="true" />
        <div className="terminal-grid-glow absolute inset-x-0 top-0 h-72" aria-hidden="true" />
        <div className="relative">
          <p className="intel-kicker">First Session</p>
          <h1 className="terminal-display mt-4 text-4xl font-semibold leading-tight text-white md:text-5xl">
            Create your operator account and return straight to the board.
          </h1>
          <p className="mt-4 max-w-xl text-base leading-7 text-slate-300">
            Registration keeps the same secure session flow as login, then hands you back to the match or analysis
            route you originally opened.
          </p>
        </div>
      </Card>

      <Card className="max-w-2xl">
        <CardTitle>Create account</CardTitle>
        <CardDescription>
          Accounts use the same refresh-token session flow as login. After signup, the app redirects back to the
          page you intended to visit.
        </CardDescription>

        {auth.status === "bootstrapping" ? (
          <div className="mt-6">
            <Spinner label="Checking for an existing session..." />
          </div>
        ) : (
          <form className="mt-6 space-y-5" onSubmit={handleSubmit}>
            <div>
              <Label htmlFor="register-email">Email</Label>
              <Input
                id="register-email"
                autoComplete="email"
                placeholder="you@example.com"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="register-password">Password</Label>
              <Input
                id="register-password"
                autoComplete="new-password"
                placeholder="Minimum 8 characters"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>

            {error ? (
              <Alert title="Registration failed" tone="danger">
                {error}
              </Alert>
            ) : null}

            <Button busy={isSubmitting} disabled={isSubmitting} type="submit">
              Create account
            </Button>

            <p className="text-sm text-[var(--color-muted)]">
              Already have an account?{" "}
              <Link className="font-semibold text-teal-200" to={buildLoginRedirect(redirectTarget)}>
                Sign in instead
              </Link>
              .
            </p>
          </form>
        )}
      </Card>
    </div>
  );
}

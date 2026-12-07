import { Link } from "react-router-dom";
import { Card, CardDescription, CardTitle } from "../components/ui";

export function NotFoundPage() {
  return (
    <Card className="max-w-3xl">
      <p className="intel-kicker">404</p>
      <CardTitle className="mt-4">That page is not part of the current match workflow.</CardTitle>
      <CardDescription>
        Head back to the fixture search and start from a live match, or reopen an existing analysis job URL.
      </CardDescription>
      <Link
        className="terminal-mono mt-6 inline-flex rounded-full border border-teal-500/18 px-4 py-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-200 transition hover:border-teal-400/40 hover:bg-white/8 hover:text-white"
        to="/"
      >
        Go to home
      </Link>
    </Card>
  );
}

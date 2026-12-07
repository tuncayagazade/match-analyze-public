import { type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useAuth } from "../auth/auth-context";
import { cn } from "../lib/cn";
import {
  buildAdminPath,
  buildAnalysisArchivePath,
  buildLoginRedirect,
  buildRegisterRedirect
} from "../lib/navigation";
import { Button } from "./ui";

export function AppShell({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const location = useLocation();
  const returnTo = `${location.pathname}${location.search}`;
  const isAuthRoute = location.pathname === "/login" || location.pathname === "/register";
  const isHomeRoute = location.pathname === "/";
  const isArchiveRoute = location.pathname === buildAnalysisArchivePath();
  const isAnalysisRoute = location.pathname.startsWith("/analysis/");
  const loginTickerItems = [
    "Arsenal edge +0.42 xG",
    "Madrid drifted to 1.93",
    "Freshness window 98%",
    "Live odds shaping scoreline prior",
    "Istanbul derby volatility medium"
  ];

  return (
    <div
      className={cn(
        "app-shell-stage min-h-screen",
        (isHomeRoute || isArchiveRoute) && "app-shell-home",
        isAnalysisRoute && "app-shell-analysis"
      )}
    >
      <header
        className={cn(
          "broadcast-header sticky top-0 z-20",
          isHomeRoute || isArchiveRoute
            ? "bg-[rgba(8,8,7,0.52)]"
            : "bg-[rgba(8,8,7,0.8)] shadow-[0_18px_48px_rgba(0,0,0,0.28)]"
        )}
      >
        {isAuthRoute ? (
          <div className="terminal-ticker border-b border-white/5">
            <div className="terminal-ticker-track terminal-mono">
              {[...loginTickerItems, ...loginTickerItems].map((item, index) => (
                <span className="terminal-ticker-item" key={`${item}-${index}`}>
                  {item}
                </span>
              ))}
            </div>
          </div>
        ) : null}

        <div
          className={cn(
            "app-shell-content page-shell flex items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8"
          )}
        >
          <div className="flex items-center gap-6">
            <Link to="/" className="group">
              <p className="terminal-mono text-sm font-semibold uppercase tracking-[0.34em] text-[var(--color-signal)]">
                Match Analyze
              </p>
              <p className="text-[11px] uppercase tracking-[0.18em] text-[var(--color-soft)] transition group-hover:text-[var(--color-copy)]">
                {isAnalysisRoute
                  ? "Live verdict workspace"
                  : isHomeRoute
                    ? "Broadcast-grade football intelligence"
                    : isArchiveRoute
                      ? "Completed verdict archive"
                    : "Live match intelligence and prediction workflow"}
              </p>
            </Link>

            <nav className="hidden items-center gap-4 md:flex">
              <NavLink
                to="/"
                className={({ isActive }) =>
                  isActive
                    ? "terminal-mono text-sm font-semibold uppercase tracking-[0.16em] text-[var(--color-ink)]"
                    : "terminal-mono text-sm uppercase tracking-[0.16em] text-[var(--color-muted)] transition hover:text-[var(--color-copy)]"
                }
              >
                Fixtures
              </NavLink>
              {auth.status === "authenticated" ? (
                <NavLink
                  to={buildAnalysisArchivePath()}
                  className={({ isActive }) =>
                    isActive
                      ? "terminal-mono text-sm font-semibold uppercase tracking-[0.16em] text-[var(--color-ink)]"
                      : "terminal-mono text-sm uppercase tracking-[0.16em] text-[var(--color-muted)] transition hover:text-[var(--color-copy)]"
                  }
                >
                  Archive
                </NavLink>
              ) : null}
              {auth.status === "authenticated" && auth.user?.role === "admin" ? (
                <NavLink
                  to={buildAdminPath()}
                  className={({ isActive }) =>
                    isActive
                      ? "terminal-mono text-sm font-semibold uppercase tracking-[0.16em] text-[var(--color-ink)]"
                      : "terminal-mono text-sm uppercase tracking-[0.16em] text-[var(--color-muted)] transition hover:text-[var(--color-copy)]"
                  }
                >
                  Admin
                </NavLink>
              ) : null}
              {isAnalysisRoute ? (
                <span className="terminal-mono text-sm font-semibold uppercase tracking-[0.16em] text-[var(--color-signal)]">
                  Live Analysis
                </span>
              ) : null}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {auth.status === "authenticated" && auth.user ? (
              <>
                <div className="hidden rounded-full border border-[var(--color-line)] bg-white/[0.04] px-4 py-2 text-sm text-[var(--color-copy)] md:block">
                  {auth.user.email}
                </div>
                <Button variant="secondary" size="sm" onClick={() => void auth.logout()}>
                  Logout
                </Button>
              </>
            ) : auth.status === "bootstrapping" ? (
              <div className="rounded-full border border-[var(--color-line)] bg-white/[0.04] px-4 py-2 text-sm text-[var(--color-copy)]">
                Restoring session...
              </div>
            ) : (
              <>
                {isAuthRoute ? (
                  <>
                    <Link
                      to="/"
                      className="terminal-mono rounded-full border border-[var(--color-line)] bg-transparent px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--color-copy)] transition hover:bg-white/[0.05]"
                    >
                      View Board
                    </Link>
                    <Link to={buildRegisterRedirect(returnTo)}>
                      <Button size="sm">Create Account</Button>
                    </Link>
                  </>
                ) : (
                  <>
                    <Link
                      to={buildLoginRedirect(returnTo)}
                      className="terminal-mono rounded-full px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--color-copy)] transition hover:bg-white/[0.06]"
                    >
                      Login
                    </Link>
                    <Link
                      to={buildLoginRedirect(buildAdminPath())}
                      className="terminal-mono hidden rounded-full border border-[var(--color-line)] bg-white/[0.04] px-4 py-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--color-copy)] transition hover:bg-white/[0.07] md:inline-flex"
                    >
                      Test Admin
                    </Link>
                    <Link to={buildRegisterRedirect(returnTo)}>
                      <Button size="sm">Create Account</Button>
                    </Link>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      <main
        className={cn(
          "app-shell-content",
          isAuthRoute && "min-h-[calc(100vh-7rem)]",
          isHomeRoute || isArchiveRoute
            ? "pb-14"
            : isAnalysisRoute
              ? "page-shell px-4 py-6 sm:px-6 lg:px-8"
              : "page-shell px-4 py-8 sm:px-6 lg:px-8"
        )}
      >
        {children}
      </main>
    </div>
  );
}

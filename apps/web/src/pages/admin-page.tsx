import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Link } from "react-router-dom";
import type { AdminSystemDependency, ScrapeTarget } from "@match-analyze/contracts";
import { apiClient } from "../api/client";
import { useAuth } from "../auth/auth-context";
import { Alert, Badge, Button, Card, CardDescription, CardTitle, Input, Label, Spinner } from "../components/ui";
import { formatRelativeSync } from "../lib/format";
import { buildAdminPath, buildLoginRedirect } from "../lib/navigation";

const targetQueryKey = ["admin", "scrape-targets"];
const sourceHealthQueryKey = ["admin", "source-health"];
const metricsQueryKey = ["admin", "model-metrics"];
const systemStatusQueryKey = ["admin", "system-status"];

export function AdminPage() {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [formNotice, setFormNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const isAdmin = auth.status === "authenticated" && auth.user?.role === "admin";

  const scrapeTargetsQuery = useQuery({
    queryKey: targetQueryKey,
    queryFn: () => auth.runWithAccessToken((token) => apiClient.getScrapeTargets(token)),
    enabled: isAdmin,
    retry: false
  });

  const sourceHealthQuery = useQuery({
    queryKey: sourceHealthQueryKey,
    queryFn: () => auth.runWithAccessToken((token) => apiClient.getSourceHealth(token)),
    enabled: isAdmin,
    retry: false,
    refetchInterval: 15_000
  });

  const modelMetricsQuery = useQuery({
    queryKey: metricsQueryKey,
    queryFn: () => auth.runWithAccessToken((token) => apiClient.getModelMetrics(token)),
    enabled: isAdmin,
    retry: false,
    refetchInterval: 15_000
  });

  const systemStatusQuery = useQuery({
    queryKey: systemStatusQueryKey,
    queryFn: () => auth.runWithAccessToken((token) => apiClient.getSystemStatus(token)),
    enabled: isAdmin,
    retry: false,
    refetchInterval: 15_000
  });

  const upsertTarget = useMutation({
    mutationFn: (target: { key: string; name: string; baseUrl: string; enabled: boolean }) =>
      auth.runWithAccessToken((token) => apiClient.upsertScrapeTarget(target, token)),
    onMutate: () => {
      setFormError(null);
      setFormNotice(null);
    },
    onSuccess: (target) => {
      queryClient.invalidateQueries({ queryKey: targetQueryKey });
      setFormNotice(`Saved target ${target.name}.`);
      if (editingKey === target.key) {
        setEditingKey(target.key);
      } else {
        resetForm();
      }
    },
    onError: (error) => {
      setFormError(error instanceof Error ? error.message : "Could not save scrape target.");
    }
  });

  const healthDependencies = useMemo(() => systemStatusQuery.data?.dependencies ?? [], [systemStatusQuery.data]);

  if (auth.status === "bootstrapping") {
    return (
      <Card>
        <Spinner label="Checking admin session..." />
      </Card>
    );
  }

  if (auth.status === "anonymous") {
    return <Navigate replace to={buildLoginRedirect(buildAdminPath())} />;
  }

  if (!isAdmin) {
    return (
      <Card>
        <Alert title="Admin access required" tone="danger">
          This area is only available to the seeded local admin account. Return to{" "}
          <Link className="font-semibold underline" to="/">
            matches
          </Link>{" "}
          or sign in with `admin@demo.local`.
        </Alert>
      </Card>
    );
  }

  const scrapeTargets = scrapeTargetsQuery.data ?? [];

  return (
    <div className="space-y-8">
      <section className="grid items-start gap-5 lg:grid-cols-[1.2fr_0.8fr]">
        <Card>
          <p className="intel-kicker">Local Admin</p>
          <div className="mt-4 space-y-4">
            <h1 className="text-4xl font-semibold leading-tight text-white">Manage the local demo stack from one page.</h1>
            <p className="max-w-3xl text-base leading-7 text-[var(--color-muted)]">
              This admin surface is tuned for local signoff: scrape targets, source health, model counters, and
              system readiness all stay visible while you exercise the seeded `demo-local` workflow.
            </p>
          </div>
        </Card>

        <Card className="bg-[linear-gradient(180deg,rgba(18,34,58,0.98),rgba(13,23,40,0.98))] text-white">
          <CardTitle className="text-white">Session Snapshot</CardTitle>
          <CardDescription className="text-slate-200">
            Use the seeded admin account to keep QA and browser automation deterministic.
          </CardDescription>
          <dl className="mt-5 space-y-3 text-sm text-slate-200">
            <div className="flex items-center justify-between gap-4">
              <dt>Signed in as</dt>
              <dd className="font-semibold">{auth.user?.email}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>Role</dt>
              <dd className="font-semibold">{auth.user?.role}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt>System checks</dt>
              <dd className="font-semibold">{healthDependencies.length}</dd>
            </div>
          </dl>
        </Card>
      </section>

      <section className="grid items-start gap-5 xl:grid-cols-[1.05fr_0.95fr]">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Scrape Targets</CardTitle>
              <CardDescription>
                Add new targets, edit existing targets, or toggle them on and off for the local stack.
              </CardDescription>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                resetForm();
                setFormNotice(null);
                setFormError(null);
              }}
              type="button"
            >
              New target
            </Button>
          </div>

          <form
            className="mt-6 space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              upsertTarget.mutate({
                key: key.trim().toLowerCase(),
                name: name.trim(),
                baseUrl: baseUrl.trim(),
                enabled
              });
            }}
          >
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <Label htmlFor="target-key">Target key</Label>
                <Input
                  id="target-key"
                  disabled={Boolean(editingKey)}
                  placeholder="bet365"
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="target-name">Display name</Label>
                <Input
                  id="target-name"
                  placeholder="Bet365"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            </div>

            <div>
              <Label htmlFor="target-url">Base URL</Label>
              <Input
                id="target-url"
                placeholder="https://bet365.com"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
            </div>

            <label className="flex items-center gap-3 text-sm font-semibold text-[var(--color-copy)]">
              <input
                checked={enabled}
                className="h-4 w-4 rounded border-teal-500/18 bg-[#071019]"
                onChange={(event) => setEnabled(event.target.checked)}
                type="checkbox"
              />
              Enabled for local runs
            </label>

            {formNotice ? (
              <Alert title="Target saved" tone="info">
                {formNotice}
              </Alert>
            ) : null}

            {formError ? (
              <Alert title="Target update failed" tone="danger">
                {formError}
              </Alert>
            ) : null}

            <Button
              busy={upsertTarget.isPending}
              disabled={upsertTarget.isPending || !key.trim() || !name.trim() || !baseUrl.trim()}
              type="submit"
            >
              {editingKey ? "Save target" : "Create target"}
            </Button>
          </form>

          <div className="mt-6 space-y-3">
            {scrapeTargetsQuery.isLoading ? <Spinner label="Loading scrape targets..." /> : null}

            {scrapeTargetsQuery.error ? (
              <Alert title="Could not load scrape targets" tone="danger">
                {scrapeTargetsQuery.error instanceof Error
                  ? scrapeTargetsQuery.error.message
                  : "Unknown scrape target error."}
              </Alert>
            ) : null}

            {!scrapeTargetsQuery.isLoading && scrapeTargets.length === 0 ? (
              <Card className="border-dashed bg-white/5 p-5">
                <CardTitle>No scrape targets yet</CardTitle>
                <CardDescription>
                  Create the first local target above. Local-ready v1 supports add, edit, enable, and disable.
                </CardDescription>
              </Card>
            ) : null}

            {scrapeTargets.map((target) => (
              <div
                className="flex flex-wrap items-center justify-between gap-4 rounded-[1.5rem] border border-teal-500/14 bg-white/5 px-4 py-4"
                data-testid={`scrape-target-${target.key}`}
                key={target.id}
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-ink">{target.name}</p>
                    <Badge tone={target.enabled ? "fresh" : "warning"}>
                      {target.enabled ? "Enabled" : "Disabled"}
                    </Badge>
                  </div>
                  <p className="mt-1 text-sm text-[var(--color-muted)]">{target.baseUrl}</p>
                  <p className="mt-1 text-xs uppercase tracking-[0.14em] text-[var(--color-soft)]">{target.key}</p>
                </div>
                <div className="flex flex-wrap gap-3">
                  <Button
                    data-testid={`edit-target-${target.key}`}
                    size="sm"
                    type="button"
                    variant="secondary"
                    onClick={() => loadTargetIntoForm(target)}
                  >
                    Edit
                  </Button>
                  <Button
                    busy={upsertTarget.isPending && upsertTarget.variables?.key === target.key}
                    data-testid={`toggle-target-${target.key}`}
                    size="sm"
                    type="button"
                    variant={target.enabled ? "ghost" : "primary"}
                    onClick={() =>
                      upsertTarget.mutate({
                        key: target.key,
                        name: target.name,
                        baseUrl: target.baseUrl,
                        enabled: !target.enabled
                      })
                    }
                  >
                    {target.enabled ? "Disable" : "Enable"}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <CardTitle>Model Metrics</CardTitle>
          <CardDescription>
            Lightweight counters from the API layer help confirm the demo stack is writing predictions and jobs.
          </CardDescription>

          {modelMetricsQuery.isLoading ? <div className="mt-6"><Spinner label="Loading model metrics..." /></div> : null}

          {modelMetricsQuery.error ? (
            <div className="mt-6">
              <Alert title="Could not load model metrics" tone="danger">
                {modelMetricsQuery.error instanceof Error
                  ? modelMetricsQuery.error.message
                  : "Unknown model metrics error."}
              </Alert>
            </div>
          ) : null}

          {modelMetricsQuery.data ? (
            <div className="mt-6 grid gap-4 md:grid-cols-3">
              <MetricCard label="Model version" value={modelMetricsQuery.data.modelVersion} />
              <MetricCard label="Predictions" value={String(modelMetricsQuery.data.predictionCount)} />
              <MetricCard label="Jobs (24h)" value={String(modelMetricsQuery.data.recentJobCount)} />
            </div>
          ) : null}
        </Card>
      </section>

      <section className="grid items-start gap-5 xl:grid-cols-[1fr_1fr]">
        <Card>
          <CardTitle>Source Health</CardTitle>
          <CardDescription>
            In blank-key local mode, this can stay empty until provider-backed sync is attempted.
          </CardDescription>

          {sourceHealthQuery.isLoading ? <div className="mt-6"><Spinner label="Loading source health..." /></div> : null}

          {sourceHealthQuery.error ? (
            <div className="mt-6">
              <Alert title="Could not load source health" tone="danger">
                {sourceHealthQuery.error instanceof Error
                  ? sourceHealthQuery.error.message
                  : "Unknown source health error."}
              </Alert>
            </div>
          ) : null}

          {!sourceHealthQuery.isLoading && (sourceHealthQuery.data?.length ?? 0) === 0 ? (
            <div className="mt-6">
              <Alert title="No source health entries yet" tone="info">
                The local demo stack has not recorded any provider health events yet.
              </Alert>
            </div>
          ) : null}

          <div className="mt-6 space-y-3">
            {(sourceHealthQuery.data ?? []).map((item) => (
              <div
                className="rounded-[1.5rem] border border-teal-500/14 bg-white/5 px-4 py-4"
                key={item.sourceKey}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-ink">{item.sourceKey}</p>
                    <Badge tone={toneForHealth(item.status)}>{formatHealth(item.status)}</Badge>
                  </div>
                  <p className="text-sm text-[var(--color-muted)]">{formatRelativeSync(item.capturedAt)}</p>
                </div>
                <p className="mt-2 text-sm text-[var(--color-muted)]">
                  {item.responseTimeMs !== null ? `${item.responseTimeMs} ms` : "No response time captured"}
                </p>
                {item.errorMessage ? <p className="mt-2 text-sm text-rose-700">{item.errorMessage}</p> : null}
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <CardTitle>Local System Status</CardTitle>
          <CardDescription>
            These probes are local-first and report on the services that matter for the demo signoff flow.
          </CardDescription>

          {systemStatusQuery.isLoading ? <div className="mt-6"><Spinner label="Running local health probes..." /></div> : null}

          {systemStatusQuery.error ? (
            <div className="mt-6">
              <Alert title="Could not load system status" tone="danger">
                {systemStatusQuery.error instanceof Error
                  ? systemStatusQuery.error.message
                  : "Unknown system status error."}
              </Alert>
            </div>
          ) : null}

          {systemStatusQuery.data ? (
            <div className="mt-6 space-y-3">
              {systemStatusQuery.data.dependencies.map((dependency) => (
                <DependencyCard dependency={dependency} key={dependency.key} />
              ))}
            </div>
          ) : null}
        </Card>
      </section>
    </div>
  );

  function loadTargetIntoForm(target: ScrapeTarget) {
    setEditingKey(target.key);
    setKey(target.key);
    setName(target.name);
    setBaseUrl(target.baseUrl);
    setEnabled(target.enabled);
    setFormNotice(null);
    setFormError(null);
  }

  function resetForm() {
    setEditingKey(null);
    setKey("");
    setName("");
    setBaseUrl("");
    setEnabled(true);
  }
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="intel-panel rounded-[1.5rem] p-4">
      <p className="text-xs font-semibold uppercase tracking-[0.22em] text-[var(--color-soft)]">{label}</p>
      <p className="mt-2 text-2xl font-semibold text-ink">{value}</p>
    </div>
  );
}

function DependencyCard({ dependency }: { dependency: AdminSystemDependency }) {
  return (
    <div className="rounded-[1.5rem] border border-teal-500/14 bg-white/5 px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold text-ink">{dependency.label}</p>
          <Badge tone={toneForHealth(dependency.status)}>{formatHealth(dependency.status)}</Badge>
        </div>
        <p className="text-sm text-[var(--color-muted)]">
          {dependency.responseTimeMs !== null ? `${dependency.responseTimeMs} ms` : "No timing captured"}
        </p>
      </div>
      {dependency.detail ? <p className="mt-2 text-sm text-[var(--color-muted)]">{dependency.detail}</p> : null}
      {dependency.stats ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {Object.entries(dependency.stats).map(([key, value]) => (
            <Badge className="normal-case tracking-normal" key={key} tone="neutral">
              {key} {value}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function toneForHealth(status: AdminSystemDependency["status"]) {
  if (status === "healthy") {
    return "fresh" as const;
  }
  if (status === "degraded") {
    return "warning" as const;
  }
  return "partial" as const;
}

function formatHealth(status: AdminSystemDependency["status"]) {
  return status
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

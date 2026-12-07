import type { MatchContext } from "@match-analyze/contracts";
import { Link } from "react-router-dom";
import { formatDataState, formatKickoff, formatRelativeSync, formatSourceProvider } from "../lib/format";
import { buildMatchPath } from "../lib/navigation";
import { Badge, Button, Card } from "./ui";

type MatchCardProps = {
  match: MatchContext;
  onAnalyze: (matchId: string) => void;
  onToggleSelection?: (matchId: string) => void;
  isSelected?: boolean;
  analyzeBusy?: boolean;
  analyzeDisabled?: boolean;
};

export function MatchCard({
  match,
  onAnalyze,
  onToggleSelection,
  isSelected = false,
  analyzeBusy = false,
  analyzeDisabled = false
}: MatchCardProps) {
  const isDemo = match.source.provider === "demo-local";
  const captureLabel = formatOddsCaptureLabel(match.oddsCapture);
  const venueLine = match.venue
    ? `${match.venue}${match.venueCity ? `, ${match.venueCity}` : ""}`
    : null;
  const oddsLine = formatOddsCaptureBody(match);

  return (
    <Card
      className={`broadcast-noise flex h-full flex-col p-0 transition ${
        isSelected ? "border-[rgba(199,251,69,0.28)]" : ""
      }`}
      data-testid={`match-card-${match.matchId}`}
    >
      {/* Header: competition and kickoff are the two facts that identify the card. */}
      <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-4">
        <p className="terminal-mono ui-eyebrow truncate">{match.league}</p>
        <p className="terminal-mono ui-eyebrow shrink-0 text-right text-[var(--color-muted)]">
          {formatKickoff(match.kickoffAt)}
        </p>
      </div>

      {/* Fixture. Home is the anchor, so it carries the weight and the away
          side sits under a thin rule rather than a floating "versus" label. */}
      <div className="px-5">
        <h3 className="truncate text-[1.55rem] font-semibold leading-tight tracking-[-0.035em] text-[var(--color-ink)]">
          {match.homeTeam.name}
        </h3>
        <div className="my-2 flex items-center gap-3">
          <span className="terminal-mono text-[0.66rem] uppercase tracking-[0.24em] text-[var(--color-soft)]">vs</span>
          <span className="ui-divider flex-1" />
        </div>
        <h3 className="truncate text-[1.55rem] font-semibold leading-tight tracking-[-0.035em] text-[var(--color-ink)]">
          {match.awayTeam.name}
        </h3>
      </div>

      {/* Status row. Fixed height keeps every card in the grid aligned. */}
      <div className="mt-4 flex flex-wrap items-center gap-1.5 px-5">
        <Badge tone={isDemo ? "warning" : "fresh"}>{formatSourceProvider(match.source.provider)}</Badge>
        <Badge tone={match.source.dataState}>{formatDataState(match.source.dataState)}</Badge>
        {captureLabel ? (
          <Badge tone={match.oddsCapture?.isPrecaptured ? "fresh" : "neutral"}>{captureLabel}</Badge>
        ) : null}
        {isSelected ? <Badge tone="fresh">On Board</Badge> : null}
      </div>

      {/* Context. Only promoted to a panel when there is something to read;
          empty states stay as one muted line instead of two large voids. */}
      <div className="mt-4 space-y-1.5 px-5">
        <MetaLine label="Venue" value={venueLine ?? "Not captured yet"} muted={!venueLine} />
        <MetaLine label="Odds" value={oddsLine.text} muted={oddsLine.muted} />
        <MetaLine label="Synced" value={formatRelativeSync(match.source.lastSyncedAt)} muted />
      </div>

      {/* One row, no wrapping: the three actions are sized to fit the narrowest
          board column so every card in the grid ends at the same height. */}
      <div className="mt-auto flex items-center gap-1.5 px-5 pb-4 pt-5">
        {onToggleSelection ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onToggleSelection(match.matchId)}
            type="button"
          >
            {isSelected ? "On Board" : "+ Board"}
          </Button>
        ) : null}
        <Link to={buildMatchPath(match.matchId)}>
          <Button variant="ghost" size="sm" type="button">
            Detail
          </Button>
        </Link>
        <Button
          className="ml-auto"
          busy={analyzeBusy}
          disabled={analyzeDisabled}
          size="sm"
          onClick={() => onAnalyze(match.matchId)}
        >
          Analyze
        </Button>
      </div>
    </Card>
  );
}

function MetaLine({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex items-baseline gap-3 text-[0.875rem] leading-6">
      <span className="terminal-mono w-16 shrink-0 text-[0.66rem] uppercase tracking-[0.16em] text-[var(--color-soft)]">
        {label}
      </span>
      <span className={`min-w-0 flex-1 truncate ${muted ? "text-[var(--color-soft)]" : "text-[var(--color-copy)]"}`}>
        {value}
      </span>
    </div>
  );
}

function formatOddsCaptureLabel(oddsCapture: MatchContext["oddsCapture"]) {
  if (!oddsCapture || oddsCapture.snapshotCount === 0) {
    return "No Precap";
  }
  if (oddsCapture.phases.includes("closing")) {
    return "Closing Captured";
  }
  if (oddsCapture.phases.includes("preclose")) {
    return "Preclose Captured";
  }
  if (oddsCapture.phases.includes("movement")) {
    return "Movement Captured";
  }
  if (oddsCapture.phases.includes("opening")) {
    return "Opening Captured";
  }
  return "Odds Captured";
}

function formatOddsCaptureBody(match: MatchContext) {
  const oddsCapture = match.oddsCapture;
  if (match.source.provider === "demo-local") {
    return { text: "Sandbox fixture, no scheduled capture", muted: true };
  }
  if (!oddsCapture || oddsCapture.snapshotCount === 0) {
    return { text: "No snapshot landed yet", muted: true };
  }
  const phases = oddsCapture.phases.length > 0 ? oddsCapture.phases.join(", ") : "unphased";
  return { text: `${oddsCapture.snapshotCount} snapshots (${phases})`, muted: false };
}

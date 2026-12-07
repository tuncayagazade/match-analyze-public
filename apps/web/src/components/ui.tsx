import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  LabelHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes
} from "react";
import { cn } from "../lib/cn";

export type BadgeTone = "neutral" | "fresh" | "stale" | "partial" | "warning";

export function Button({
  className,
  variant = "primary",
  size = "md",
  busy = false,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  busy?: boolean;
}) {
  const isDisabled = busy || props.disabled;

  return (
    <button
      {...props}
      className={cn(
        "terminal-mono inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-full font-semibold uppercase tracking-[0.18em] transition duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
        variant === "primary" &&
          "terminal-button-shimmer relative overflow-hidden border border-[rgba(199,251,69,0.34)] bg-[var(--color-signal)] px-5 text-[#111109] shadow-[0_18px_40px_rgba(199,251,69,0.18)] hover:-translate-y-0.5 hover:bg-[var(--color-signal-strong)] focus-visible:outline-[var(--color-signal)]",
        variant === "secondary" &&
          "border border-[var(--color-line-strong)] bg-white/[0.04] px-5 text-[var(--color-copy)] hover:-translate-y-0.5 hover:border-[rgba(199,251,69,0.22)] hover:bg-white/[0.07] focus-visible:outline-[var(--color-copy)]",
        variant === "ghost" &&
          "bg-transparent px-3 text-[var(--color-copy)] hover:bg-white/[0.06] focus-visible:outline-[var(--color-copy)]",
        variant === "danger" &&
          "border border-[rgba(251,102,116,0.28)] bg-[rgba(251,102,116,0.12)] px-5 text-[var(--color-ink)] hover:bg-[rgba(251,102,116,0.18)] focus-visible:outline-[var(--color-danger)]",
        size === "sm" && "h-10 text-[11.5px]",
        size === "md" && "h-11 text-xs",
        size === "lg" && "h-12 text-[13px]",
        isDisabled && "cursor-not-allowed opacity-60",
        className
      )}
      disabled={isDisabled}
    >
      {busy ? "Working..." : children}
    </button>
  );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        "h-12 w-full rounded-[var(--radius-panel)] border border-[var(--color-line)] bg-[rgba(255,255,255,0.03)] px-4 text-[0.95rem] text-[var(--color-ink)] outline-none transition placeholder:text-[var(--color-soft)] focus:border-[rgba(199,251,69,0.34)] focus:ring-4 focus:ring-[rgba(199,251,69,0.08)]",
        props.className
      )}
    />
  );
}

export function Label(props: LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      {...props}
      className={cn(
        "terminal-mono ui-eyebrow mb-2 block",
        props.className
      )}
    />
  );
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...props}
      className={cn(
        "broadcast-select h-12 w-full rounded-[var(--radius-panel)] border border-[var(--color-line)] bg-[rgba(255,255,255,0.03)] px-4 pr-12 text-[0.95rem] font-medium text-[var(--color-ink)] outline-none transition focus:border-[rgba(199,251,69,0.34)] focus:ring-4 focus:ring-[rgba(199,251,69,0.08)]",
        props.className
      )}
    />
  );
}

export function Card({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("ui-card p-[var(--pad-card)] backdrop-blur", className)}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardTitle({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2 className={cn("ui-title", className)} {...props}>
      {children}
    </h2>
  );
}

export function CardDescription({
  className,
  children,
  ...props
}: HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn("ui-subtitle", className)} {...props}>
      {children}
    </p>
  );
}

export function Badge({
  children,
  tone = "neutral",
  className
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "terminal-mono inline-flex h-7 shrink-0 items-center rounded-full border px-3 text-[11px] font-semibold uppercase leading-none tracking-[0.13em]",
        tone === "neutral" && "border-[var(--color-line)] bg-white/[0.05] text-[var(--color-copy)]",
        tone === "fresh" && "border-[rgba(199,251,69,0.22)] bg-[rgba(199,251,69,0.12)] text-[var(--color-signal-strong)]",
        tone === "stale" && "border-[rgba(249,168,74,0.22)] bg-[rgba(249,168,74,0.12)] text-[#ffd6a5]",
        tone === "partial" && "border-[rgba(251,102,116,0.22)] bg-[rgba(251,102,116,0.12)] text-[#ffd1d7]",
        tone === "warning" && "border-[rgba(255,200,109,0.22)] bg-[rgba(255,200,109,0.12)] text-[#ffe5ba]",
        className
      )}
    >
      {children}
    </span>
  );
}

export function Alert({
  title,
  children,
  tone = "info"
}: {
  title: string;
  children: ReactNode;
  tone?: "info" | "warning" | "danger";
}) {
  return (
    <div
      className={cn(
        "ui-longform rounded-[var(--radius-card)] border p-5 text-[0.95rem] shadow-[0_20px_50px_rgba(0,0,0,0.18)]",
        tone === "info" && "border-[rgba(199,251,69,0.22)] bg-[rgba(199,251,69,0.1)] text-[var(--color-ink)]",
        tone === "warning" && "border-[rgba(249,168,74,0.22)] bg-[rgba(249,168,74,0.1)] text-[#ffe8c8]",
        tone === "danger" && "border-[rgba(251,102,116,0.24)] bg-[rgba(251,102,116,0.12)] text-[#ffd9de]"
      )}
    >
      <p className="terminal-mono ui-eyebrow" style={{ color: "inherit", opacity: 0.75 }}>
        {title}
      </p>
      <div className="mt-2 leading-6">{children}</div>
    </div>
  );
}

export function ProgressBar({
  value,
  label,
  labelClassName
}: {
  value: number;
  label?: string;
  labelClassName?: string;
}) {
  return (
    <div>
      {label ? <p className={cn("mb-2 text-sm font-semibold text-[var(--color-copy)]", labelClassName)}>{label}</p> : null}
      <div className="h-2.5 overflow-hidden rounded-full bg-white/[0.08]">
        <div
          className="h-full rounded-full bg-[linear-gradient(90deg,rgba(199,251,69,0.5),rgba(199,251,69,1),rgba(236,255,180,0.9))] transition-all duration-500"
          style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        />
      </div>
    </div>
  );
}

export function Spinner({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="inline-flex items-center gap-3 text-sm text-[var(--color-muted)]">
      <span className="relative flex h-4 w-4 items-center justify-center">
        <span className="absolute h-4 w-4 rounded-full border border-[rgba(199,251,69,0.28)]" />
        <span className="h-2 w-2 rounded-full bg-[var(--color-signal)] animate-pulse" />
      </span>
      <span>{label}</span>
    </div>
  );
}

/**
 * One tile for every "label / value / helper" readout in the app. Page-local
 * variants (hero stats, market tiles, surface metrics, summary tiles) all
 * differed by a few pixels; routing them through this keeps a single rhythm.
 */
export function StatTile({
  label,
  value,
  helper,
  tone = "neutral",
  size = "md",
  className
}: {
  label: string;
  value: ReactNode;
  helper?: ReactNode;
  tone?: "neutral" | "signal";
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "ui-tile",
        tone === "signal" &&
          "border-[rgba(199,251,69,0.2)] bg-[rgba(199,251,69,0.08)]",
        className
      )}
    >
      <p className={cn("terminal-mono ui-tile-label", tone === "signal" && "text-[rgba(199,251,69,0.8)]")}>
        {label}
      </p>
      <p
        className={cn(
          "ui-tile-value",
          size === "sm" && "ui-tile-value-sm",
          size === "lg" && "text-[1.9rem]"
        )}
      >
        {value}
      </p>
      {helper ? <p className="ui-tile-help">{helper}</p> : null}
    </div>
  );
}

/** A quiet titled block for prose inside a card. */
export function Panel({
  title,
  children,
  className
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("ui-panel-quiet px-4 py-3", className)}>
      {title ? <p className="terminal-mono ui-tile-label">{title}</p> : null}
      <div className={cn("ui-help ui-longform", title && "mt-2")}>{children}</div>
    </div>
  );
}

/**
 * Consistent section header: eyebrow, title, optional description, optional
 * right-aligned actions. Replaces a dozen bespoke header rows.
 */
export function SectionHeading({
  eyebrow,
  title,
  description,
  actions,
  className
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between", className)}>
      <div className="min-w-0">
        {eyebrow ? <p className="terminal-mono ui-eyebrow ui-eyebrow-signal mb-2">{eyebrow}</p> : null}
        <h2 className="ui-title-lg">{title}</h2>
        {description ? <p className="ui-subtitle max-w-2xl">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

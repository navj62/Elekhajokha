"use client";

// Small building blocks shared by the import screens. Built on the app's
// tokens and DetailParts conventions (rounded 24px cards on bg-card, the
// bg-card-alt header band, 44px targets) so the import flow reads as part of
// the same app.

import Link from "next/link";
import { AlertTriangle, ArrowLeft, Info, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export function PageShell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto flex max-w-[900px] flex-col gap-4 pt-4 pb-6 text-foreground lg:gap-6 lg:px-8 lg:pt-8 lg:pb-16">{children}</div>;
}

export function HeaderBand({
  title,
  subtitle,
  backHref,
  backLabel,
  icon,
  aside,
  onBack,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  backHref?: string;
  backLabel?: string;
  icon?: React.ReactNode;
  aside?: React.ReactNode;
  /** Runs before the back link is followed; may call preventDefault (unsaved changes). */
  onBack?: (event: React.MouseEvent<HTMLAnchorElement>) => void;
}) {
  return (
    <section className="flex flex-col gap-4 rounded-[24px] bg-card-alt p-4 md:flex-row md:items-center md:justify-between lg:p-6">
      <div className="flex min-w-0 items-center gap-3">
        {backHref && (
          <Link
            href={backHref}
            onClick={onBack}
            aria-label={backLabel ?? "Back"}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-border bg-card text-foreground transition-colors hover:bg-accent"
          >
            <ArrowLeft size={18} aria-hidden />
          </Link>
        )}
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-[20px] leading-tight font-bold text-foreground lg:text-[26px]">
            {icon}
            <span className="min-w-0 break-words">{title}</span>
          </h1>
          {subtitle && <p className="mt-1 text-[13px] font-medium text-muted-foreground-subtle">{subtitle}</p>}
        </div>
      </div>
      {aside}
    </section>
  );
}

/** A failure the owner should read, with an optional way out. */
export function ErrorNote({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-[12px] bg-risk-critical-surface p-3 text-[13px] text-risk-critical-foreground">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="break-words">{children}</p>
        {action && <div className="mt-2">{action}</div>}
      </div>
    </div>
  );
}

/** Something to know that is not a failure. `tone="check"` is "Needs your check". */
export function InfoNote({ children, tone = "info" }: { children: React.ReactNode; tone?: "info" | "check" }) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-[12px] p-3 text-[13px]",
        tone === "check" ? "bg-risk-medium-surface text-risk-medium-foreground" : "bg-muted text-muted-foreground",
      )}
    >
      {tone === "check" ? <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden /> : <Info size={16} className="mt-0.5 shrink-0" aria-hidden />}
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

/** One choice among several. Never pre-selected by the screens unless the server suggested it. */
export function OptionButton({
  selected,
  onClick,
  disabled,
  children,
}: {
  selected?: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected ?? false}
      className={cn(
        "min-h-11 rounded-[12px] border px-4 py-2 text-left text-[14px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        selected ? "border-primary bg-accent text-foreground" : "border-border bg-card text-foreground hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}

/** A progress bar with its number spelled out (never colour alone). */
export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
        <span className="font-semibold text-foreground">{label}</span>
        <span className="font-bold text-foreground tabular-nums">{value}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className="h-3 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-primary transition-[width] duration-500 ease-out" style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

/** Shown while a change re-stages the import. */
export function Updating({ busy, label = "Updating…" }: { busy: boolean; label?: string }) {
  if (!busy) return null;
  return (
    <p role="status" className="flex items-center gap-2 text-[13px] font-semibold text-muted-foreground">
      <Loader2 size={15} className="animate-spin" aria-hidden /> {label}
    </p>
  );
}

export function FieldLabel({ htmlFor, children, hint }: { htmlFor?: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="block">
      <span className="block text-[13px] font-semibold text-foreground">{children}</span>
      {hint && <span className="block text-[12px] text-muted-foreground-subtle">{hint}</span>}
    </label>
  );
}

/** 44px-tall text input on the app's Input styling. */
export const inputClass = "min-h-11 w-full rounded-[12px] border border-input bg-card px-3 text-[15px] text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 outline-none disabled:opacity-50";

export function Count({ label, value, tone }: { label: string; value: number; tone?: "error" | "check" | "neutral" }) {
  return (
    <div
      className={cn(
        "flex min-w-[96px] flex-1 flex-col rounded-[16px] px-3 py-2",
        tone === "error" && value > 0 && "bg-risk-critical-surface text-risk-critical-foreground",
        tone === "check" && value > 0 && "bg-risk-medium-surface text-risk-medium-foreground",
        (!tone || tone === "neutral" || value === 0) && "bg-card text-foreground",
      )}
    >
      <span className="text-[20px] leading-tight font-bold tabular-nums">{value.toLocaleString("en-IN")}</span>
      <span className="text-[12px] font-semibold opacity-80">{label}</span>
    </div>
  );
}

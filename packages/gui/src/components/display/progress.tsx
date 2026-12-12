/* OneGUI · 进度与加载反馈（Progress / Ring / Skeleton / Spinner） */
import type { ReactNode } from "react";
import { useOneGUILocale } from "../../locale.js";
import { baseDomProps, cx, one, type OGSize, type OneBase } from "../kit.js";

/* ── Progress ───────────────────────────────────────────────────────── */

export interface ProgressProps extends OneBase {
  value: number;
  tone?: "accent" | "brand" | "error" | "warning" | "success" | "info";
  size?: "sm" | "md" | "lg";
  label?: ReactNode;
  showValue?: boolean;
}

export function Progress({ value, tone = "accent", size = "md", label, showValue, className, ...base }: ProgressProps): ReactNode {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const cssTone = tone === "accent" || tone === "brand" ? undefined : tone;
  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-progress-block", className)}>
      {label || showValue ? (
        <div className="og-progress-head">
          <span className="og-progress-label">{label}</span>
          {showValue ? <span className="og-progress-pct">{Math.round(pct)}%</span> : null}
        </div>
      ) : null}
      <div
        className={cx(one("progress").size(size).tone(cssTone).toString())}
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="og-progress-fill" data-og-dynamic="progress" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/* ── Ring ───────────────────────────────────────────────────────────── */

export interface RingProps extends OneBase {
  value: number;
  size?: "sm" | "md" | "lg";
  tone?: "accent" | "brand" | "error" | "warning" | "success" | "info";
  children?: ReactNode;
}

const RING_SIZE = { sm: 28, md: 40, lg: 56 } as const;
const RING_STROKE = { sm: 3, md: 4, lg: 5 } as const;

export function Ring({ value, size = "md", tone = "accent", children, className, ...base }: RingProps): ReactNode {
  const pct = Math.max(0, Math.min(1, value));
  const d = RING_SIZE[size];
  const sw = RING_STROKE[size];
  const r = (d - sw) / 2;
  const c = 2 * Math.PI * r;
  const cssTone = tone === "accent" || tone === "brand" ? undefined : tone;
  return (
    <span
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx(one("ring").tone(cssTone).toString(), className)}
      role="progressbar"
      aria-valuenow={Math.round(pct * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <svg width={d} height={d} viewBox={`0 0 ${d} ${d}`} aria-hidden="true">
        <circle className="og-ring-track" cx={d / 2} cy={d / 2} r={r} fill="none" strokeWidth={sw} />
        <circle
          className="og-ring-fill"
          cx={d / 2}
          cy={d / 2}
          r={r}
          fill="none"
          strokeWidth={sw}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
        />
      </svg>
      {children ? <span className="og-ring-content">{children}</span> : null}
    </span>
  );
}

/* ── Skeleton ───────────────────────────────────────────────────────── */

export type SkeletonSize = "xs" | "sm" | "md" | "lg" | "xl" | "full";

export interface SkeletonProps extends OneBase {
  width?: SkeletonSize;
  height?: SkeletonSize;
  radius?: "sm" | "md" | "full";
  lines?: number;
  circle?: boolean;
}

export function Skeleton({ width = "full", height = "sm", radius = "sm", lines, circle, className, ...base }: SkeletonProps): ReactNode {
  if (lines && lines > 1) {
    return (
      <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-skeleton-lines", className)} aria-hidden="true">
        {Array.from({ length: lines }, (_, i) => (
          <span
            key={i}
            className={cx("og-skeleton", `og-skeleton--w-${i === lines - 1 ? "lg" : "full"}`, `og-skeleton--h-${height}`, `og-skeleton--r-${circle ? "full" : radius}`)}
          />
        ))}
      </div>
    );
  }
  return (
    <span
      {...baseDomProps(base as Record<string, unknown>)}
      aria-hidden="true"
      className={cx(
        "og-skeleton",
        circle ? "og-skeleton--w-lg" : `og-skeleton--w-${width}`,
        `og-skeleton--h-${height}`,
        `og-skeleton--r-${circle ? "full" : radius}`,
        circle ? "og-skeleton--circle" : "",
        className,
      )}
    />
  );
}

/* ── Spinner ────────────────────────────────────────────────────────── */

export interface SpinnerProps extends OneBase {
  size?: OGSize;
  inverse?: boolean;
}

export function Spinner({ size = "md", inverse, className, ...base }: SpinnerProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <span
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx("og-spinner", size !== "md" ? `og-spinner--${size}` : "", inverse ? "og-spinner--inverse" : "", className)}
      role="status"
      aria-label={base["aria-label"] ?? guiText("gui.status.loading")}
    />
  );
}

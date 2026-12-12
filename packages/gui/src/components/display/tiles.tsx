/* OneGUI · 入口块与统计块（Tile / StatTile） */
import type { ReactNode } from "react";
import { baseDomProps, cx, normalizeTone, one, type OneBase } from "../kit.js";
import type { AvatarTone } from "./media.js";

/* ── Tile ───────────────────────────────────────────────────────────── */

export interface TileProps extends OneBase {
  icon?: ReactNode;
  label: ReactNode;
  sub?: ReactNode;
  badge?: ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}

export function Tile({ icon, label, sub, badge, active, disabled, onClick, className, ...base }: TileProps): ReactNode {
  return (
    <button
      type="button"
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx(one("tile").state("active", active).state("disabled", disabled).toString(), className)}
      disabled={disabled}
      onClick={onClick}
    >
      {icon ? (
        <span className="og-tile-icon">
          {icon}
          {badge ? <span className="og-tile-badge">{badge}</span> : null}
        </span>
      ) : null}
      <span className="og-tile-label">{label}</span>
      {sub ? <span className="og-tile-sub">{sub}</span> : null}
    </button>
  );
}

/* ── StatTile ───────────────────────────────────────────────────────── */

export interface StatTileProps extends OneBase {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  hint?: ReactNode;
  tone?: AvatarTone;
  onClick?: () => void;
}

export function StatTile({ label, value, unit, hint, tone, onClick, className, ...base }: StatTileProps): ReactNode {
  const cssTone = tone === "brand" ? "accent" : normalizeTone(tone);
  return (
    <div
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx(one("stat").tone(cssTone).state("interactive", Boolean(onClick)).toString(), className)}
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      } : undefined}
    >
      <span className="og-stat-label">{label}</span>
      <span className="og-stat-value">
        {value}
        {unit ? <span className="og-stat-unit">{unit}</span> : null}
      </span>
      {hint ? <span className="og-stat-hint">{hint}</span> : null}
    </div>
  );
}

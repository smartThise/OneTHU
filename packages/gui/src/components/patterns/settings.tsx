/* OneGUI · 设置列表（SettingsList / SettingsRow） */
import type { ReactNode } from "react";
import { IconChevronRight } from "../icons.js";
import { baseDomProps, cx, one, type OneBase } from "../kit.js";
import { Card } from "../surface.js";

export interface SettingsListProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  title?: ReactNode;
  sub?: ReactNode;
  headAside?: ReactNode;
  children: ReactNode;
}

export function SettingsList({ title, sub, headAside, children, className, ...base }: SettingsListProps): ReactNode {
  return (
    <Card {...base} flush className={cx("og-settings", className)}>
      {title || headAside ? (
        <div className="og-settings-head">
          <span className="og-settings-title">{title}</span>
          {headAside ? <span className="og-settings-sub">{headAside}</span> : null}
        </div>
      ) : null}
      {sub ? <div className="og-settings-sub og-settings-sub--lead">{sub}</div> : null}
      {children}
    </Card>
  );
}

export interface SettingsRowProps extends Pick<OneBase, "id" | "scope" | "className" | "titleAttr" | "aria-label" | "data-testid"> {
  icon?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  /** 右侧只读值 */
  value?: ReactNode;
  /** 右侧控件（Switch / Select / Segment…） */
  control?: ReactNode;
  caret?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
}

export function SettingsRow({
  icon, title, sub, value, control, caret, onClick, disabled, danger, className, ...base
}: SettingsRowProps): ReactNode {
  return (
    <div
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx(
        one("settings-row").state("danger", danger).state("disabled", disabled).toString(),
        onClick ? "og-settings-row--interactive" : "",
        className,
      )}
      onClick={disabled ? undefined : onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick && !disabled ? 0 : undefined}
      aria-disabled={disabled || undefined}
      onKeyDown={onClick && !disabled ? (e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      } : undefined}
    >
      {icon ? <span className="og-settings-row-icon" aria-hidden="true">{icon}</span> : null}
      <span className="og-settings-row-main">
        <span className="og-settings-row-title">{title}</span>
        {sub ? <span className="og-settings-row-sub">{sub}</span> : null}
      </span>
      {value !== undefined && value !== null ? <span className="og-settings-row-value">{value}</span> : null}
      {control ? <span className="og-settings-row-control">{control}</span> : null}
      {caret ? <IconChevronRight size="sm" className="og-row-caret" /> : null}
    </div>
  );
}

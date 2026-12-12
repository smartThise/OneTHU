/* OneGUI · 状态横幅、装配卡与数据列表（Banner / SectionCard / LoadingBlock / DataList / DataRow） */
import type { ReactNode } from "react";
import { useOneGUILocale } from "../../locale.js";
import { IconBtn } from "../button.js";
import { IconX } from "../icons.js";
import { baseDomProps, cx, one, type OneBase } from "../kit.js";
import { List, Row } from "../list.js";
import { Card } from "../surface.js";
import { Section } from "../text.js";

/* ── 状态横幅 ───────────────────────────────────────────────────────── */

export interface BannerProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  tone?: "info" | "warning" | "error" | "success";
  title?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  children?: ReactNode;
}

export function Banner({ tone = "info", title, icon, action, onDismiss, className, children, ...base }: BannerProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <div
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx(one("banner").tone(tone).toString(), className)}
      role={tone === "error" ? "alert" : "status"}
    >
      {icon !== undefined ? <span className="og-banner-icon" aria-hidden="true">{icon}</span> : null}
      <div className="og-banner-main">
        {title ? <span className="og-banner-title">{title}</span> : null}
        {children ?? null}
      </div>
      {action ? <div className="og-banner-action">{action}</div> : null}
      {onDismiss ? (
        <IconBtn label={guiText("gui.action.close")} variant="ghost" size="sm" onClick={onDismiss} icon={<IconX size="sm" />} />
      ) : null}
    </div>
  );
}

/* ── 装配块：带标题的卡片（今日课程 / 待办 / 最近文件…） ─────────────── */

export interface SectionCardProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  title: ReactNode;
  sub?: ReactNode;
  aside?: ReactNode;
  pad?: "sm" | "md" | "lg";
  flush?: boolean;
  children: ReactNode;
}

export function SectionCard({ title, sub, aside, pad = "md", flush, className, children, ...base }: SectionCardProps): ReactNode {
  return (
    <Card {...base} pad={pad} flush={flush} className={className}>
      <Section title={title} hint={sub} aside={aside} />
      {children}
    </Card>
  );
}

/* ── 加载块：骨架行 ─────────────────────────────────────────────────── */

export interface LoadingBlockProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  rows?: number;
}

export function LoadingBlock({ rows = 3, className, ...base }: LoadingBlockProps): ReactNode {
  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-loading", className)} aria-busy="true" aria-live="polite">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="og-loading-row">
          <span className="og-loading-avatar og-skeleton" />
          <span className="og-loading-lines">
            <span className="og-loading-line og-skeleton" />
            <span className={cx("og-loading-line og-skeleton", i % 2 === 0 ? "og-loading-line--short" : "og-loading-line--mid")} />
          </span>
        </div>
      ))}
    </div>
  );
}

/* ── 常用列表卡：Card + List + Row 的组合（云盘/作业/通知/邮件共用） ─── */

export interface DataListProps<T> extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  items: T[];
  keyOf: (item: T) => string;
  render: (item: T) => ReactNode;
  empty?: ReactNode;
  divided?: boolean;
}

export function DataList<T>({ items, keyOf, render, empty, divided, className, ...base }: DataListProps<T>): ReactNode {
  if (items.length === 0 && empty) return <>{empty}</>;
  return (
    <Card {...base} flush className={cx("og-datalist", className)}>
      <List divided={divided}>
        {items.map((item) => (
          <div key={keyOf(item)} className="og-datalist-item">
            {render(item)}
          </div>
        ))}
      </List>
    </Card>
  );
}

/** 列表里的一行（DataList 的标准行，等价于 Row flush） */
export function DataRow(props: Parameters<typeof Row>[0]): ReactNode {
  return <Row {...props} flush />;
}

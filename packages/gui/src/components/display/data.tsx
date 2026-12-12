/* OneGUI · 结构化数据展示（Table / Accordion / Timeline）
 *
 * 修复：
 *   - Table 修正 col.align="left" 被误映射为 center 的缺陷；
 *   - Accordion 改为真正的 AccordionContext（单子节点 / Fragment / 自定义包装均生效）；
 *   - Timeline 拥有独立 .og-timeline-sub，不再借用 Accordion 类名。
 */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { IconChevronRight } from "../icons.js";
import { baseDomProps, cx, type OneBase } from "../kit.js";

/* ── Table ──────────────────────────────────────────────────────────── */

export interface TableColumn<T> {
  key: string;
  title: ReactNode;
  width?: string;
  align?: "left" | "right" | "center";
  mono?: boolean;
  render?: (row: T, index: number) => ReactNode;
  value?: (row: T) => ReactNode;
}

export interface TableProps<T> extends OneBase {
  columns: TableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  empty?: ReactNode;
  dense?: boolean;
}

function alignClass(align?: "left" | "right" | "center"): string {
  if (align === "right") return "og-table__right";
  if (align === "center") return "og-table__center";
  if (align === "left") return "og-table__left";
  return "";
}

export function Table<T>({ columns, rows, rowKey, onRowClick, empty, dense, className, ...base }: TableProps<T>): ReactNode {
  if (rows.length === 0 && empty) return <>{empty}</>;
  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-table-wrap", className)}>
      <table className={cx("og-table", dense ? "og-table--dense" : "")}>
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key} style={col.width ? { width: col.width } : undefined} className={alignClass(col.align) || undefined}>
                {col.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={rowKey(row)}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={onRowClick ? "og-table__clickable" : undefined}
            >
              {columns.map((col) => (
                <td key={col.key} className={cx(col.mono ? "og-table__num" : "", alignClass(col.align))}>
                  {col.render ? col.render(row, i) : col.value ? col.value(row) : null}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Accordion ──────────────────────────────────────────────────────── */

interface AccordionContextValue {
  openKeys: readonly string[];
  toggle: (id: string) => void;
}

const AccordionContext = createContext<AccordionContextValue | null>(null);

export interface AccordionItemProps {
  id: string;
  title: ReactNode;
  sub?: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
  /** 单独使用时可显式受控；放在 Accordion 内时自动走 Context */
  open?: boolean;
  onToggle?: (id: string) => void;
}

export function AccordionItem({ id, title, sub, trailing, children, open: openProp, onToggle: onToggleProp }: AccordionItemProps): ReactNode {
  const ctx = useContext(AccordionContext);
  const open = openProp !== undefined ? openProp : ctx ? ctx.openKeys.includes(id) : false;
  const handleToggle = (): void => {
    if (ctx) ctx.toggle(id);
    onToggleProp?.(id);
  };
  return (
    <div className={cx("og-accordion-item", open ? "is-open" : "")}>
      <button type="button" className="og-accordion-head" aria-expanded={open} onClick={handleToggle}>
        <span className="og-accordion-main">
          <span className="og-accordion-title">{title}</span>
          {sub ? <span className="og-accordion-sub">{sub}</span> : null}
        </span>
        {trailing}
        <span className="og-accordion-caret" aria-hidden="true">
          <IconChevronRight size="sm" />
        </span>
      </button>
      <div className="og-accordion-body" inert={!open} aria-hidden={!open}>
        <div>
          <div className="og-accordion-content">{children}</div>
        </div>
      </div>
    </div>
  );
}

export interface AccordionProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  defaultOpenKeys?: string[];
  openKeys?: string[];
  /** 是否允许同时展开多项（默认 true） */
  multiple?: boolean;
  onToggle?: (id: string) => void;
  children: ReactNode;
}

export function Accordion({ defaultOpenKeys = [], openKeys, multiple = true, onToggle, className, children, ...base }: AccordionProps): ReactNode {
  const [inner, setInner] = useState<string[]>(defaultOpenKeys);
  const keys = openKeys ?? inner;
  const toggle = useCallback((id: string): void => {
    if (openKeys === undefined) {
      setInner((prev) => {
        const has = prev.includes(id);
        if (has) return prev.filter((k) => k !== id);
        return multiple ? [...prev, id] : [id];
      });
    }
    onToggle?.(id);
  }, [openKeys, multiple, onToggle]);
  const ctx = useMemo<AccordionContextValue>(() => ({ openKeys: keys, toggle }), [keys, toggle]);
  return (
    <AccordionContext.Provider value={ctx}>
      <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-accordion", className)}>
        {children}
      </div>
    </AccordionContext.Provider>
  );
}

/* ── Timeline ───────────────────────────────────────────────────────── */

export interface TimelineItem {
  id?: string;
  time: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  tone?: "accent" | "brand" | "error" | "warning" | "success" | "info";
  icon?: ReactNode;
}

export function Timeline({
  items, className, ...base
}: { items: TimelineItem[] } & Pick<OneBase, "id" | "scope" | "className" | "data-testid">): ReactNode {
  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-timeline", className)}>
      {items.map((item, i) => {
        const tone = item.tone && item.tone !== "accent" && item.tone !== "brand" ? `og-timeline-item--t-${item.tone}` : "";
        return (
          <div key={item.id ?? i} className={cx("og-timeline-item", tone)}>
            <span className="og-timeline-rail">{item.icon ?? <span className="og-timeline-dot" />}</span>
            <span className="og-timeline-body">
              <span className="og-timeline-head">
                <span className="og-timeline-title">{item.title}</span>
                <span className="og-timeline-time">{item.time}</span>
              </span>
              {item.sub ? <span className="og-timeline-sub">{item.sub}</span> : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

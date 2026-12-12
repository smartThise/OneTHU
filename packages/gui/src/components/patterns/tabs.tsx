/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 页签与分段控件（Tabs / VerticalTabs / Segment）
 *
 * 重组改进：
 *   - useSlidingIndicator 改用 itemRefs Map 按 activeId 寻址，彻底消除渲染期 ref 回调里调 setState；
 *   - 保留 dev3 扣除宿主 clientLeft 边框的精确对齐公式，并由 ResizeObserver + document.fonts.ready 驱动；
 *   - 统一的 roving tabindex 键盘导航（自动跳过 disabled 项、支持 Home/End、切页同步移动焦点）；
 *   - VerticalTabs 补齐 ↑↓ / Home / End 键盘语义。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useOneGUILocale } from "../../locale.js";
import { baseDomProps, cx, scopeProps, type OGSize, type OneBase } from "../kit.js";

/* ── 共享键盘 roving 导航（跳过禁用项并绕回） ──────────────────────────── */

function nextEnabledIndex<T extends { disabled?: boolean }>(items: readonly T[], from: number, dir: 1 | -1): number {
  const n = items.length;
  if (n === 0) return -1;
  let i = from;
  for (let k = 0; k < n; k += 1) {
    i = (i + dir + n) % n;
    if (!items[i]?.disabled) return i;
  }
  return -1;
}

function resolveRovingKey<T extends { disabled?: boolean }>(
  key: string,
  orientation: "horizontal" | "vertical",
  items: readonly T[],
  idx: number,
): number {
  const prevKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
  const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  if (key === "Home") return nextEnabledIndex(items, -1, 1);
  if (key === "End") return nextEnabledIndex(items, 0, -1);
  if (key === nextKey) return nextEnabledIndex(items, idx, 1);
  if (key === prevKey) return nextEnabledIndex(items, idx, -1);
  return -1;
}

/* ── 共享滑动指示器：显式 left/top/width/height（避免 scaleX 压扁圆角与多行跨行拉伸） ── */

function useSlidingIndicator(
  indicatorRef: React.RefObject<HTMLElement | null>,
  itemRefs: React.RefObject<Map<string, HTMLButtonElement>>,
  activeKey: string,
  count: number,
  mode: "line" | "fill" = "fill",
): void {
  const settledRef = useRef(false);

  const apply = useCallback(() => {
    const ind = indicatorRef.current;
    const activeEl = itemRefs.current.get(activeKey) ?? null;
    const host = activeEl?.parentElement;
    if (!ind || !activeEl || !host) return;

    const hostRect = host.getBoundingClientRect();
    const rect = activeEl.getBoundingClientRect();
    if (hostRect.width === 0 || rect.width === 0 || rect.height === 0) {
      ind.style.transform = "none";
      ind.style.left = "0px";
      ind.style.width = "0px";
      return;
    }

    ind.style.transform = "none";
    const jump = !settledRef.current || ind.offsetWidth === 0;
    const setGeom = (): void => {
      const left = rect.left - hostRect.left - host.clientLeft + host.scrollLeft;
      const top = rect.top - hostRect.top - host.clientTop + host.scrollTop;
      ind.style.left = `${left}px`;
      ind.style.width = `${rect.width}px`;
      if (mode === "line") {
        const lineH = ind.offsetHeight || 2;
        ind.style.top = `${top + rect.height - lineH}px`;
        ind.style.bottom = "auto";
      } else {
        ind.style.top = `${top}px`;
        ind.style.height = `${rect.height}px`;
        ind.style.bottom = "auto";
      }
    };
    if (jump) {
      const prevTransition = ind.style.transition;
      ind.style.transition = "none";
      setGeom();
      void ind.getBoundingClientRect();
      ind.style.transition = prevTransition;
      settledRef.current = true;
    } else {
      setGeom();
    }
  }, [indicatorRef, itemRefs, activeKey, mode]);

  useLayoutEffect(apply, [apply, count]);

  useEffect(() => {
    const activeEl = itemRefs.current.get(activeKey) ?? null;
    const host = activeEl?.parentElement;
    const onResize = (): void => apply();
    window.addEventListener("resize", onResize);
    host?.addEventListener("animationend", onResize);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    if (ro && host) ro.observe(host);
    if (ro) {
      for (const el of itemRefs.current.values()) ro.observe(el);
    }

    let alive = true;
    const raf = typeof requestAnimationFrame !== "undefined"
      ? requestAnimationFrame(() => { if (alive) apply(); })
      : 0;
    void document.fonts?.ready?.then(() => { if (alive) apply(); }).catch(() => undefined);

    if (host && activeEl && host.scrollWidth > host.clientWidth + 1) {
      activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }

    return () => {
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      host?.removeEventListener("animationend", onResize);
      ro?.disconnect();
    };
  }, [apply, itemRefs, activeKey, count]);
}

/* ── Tabs ────────────────────────────────────────────────────────────── */

export interface TabItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
}

export interface TabsProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  variant?: "line" | "pill" | "soft" | "segmented";
  sticky?: boolean;
  /** 整行等分（页面级页签）；不传时由内容宽度决定 */
  block?: boolean;
  /** 无可见标题时的 tablist 无障碍名称 */
  ariaLabel?: string;
  /** 仅允许几何/布局透传；外观仍由变体与令牌决定 */
  style?: CSSProperties;
}

export function Tabs({
  items, value, onChange, variant = "line", sticky, block, ariaLabel, style, className, ...base
}: TabsProps): ReactNode {
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  useSlidingIndicator(indicatorRef, itemRefs, value, items.length, variant === "line" ? "line" : "fill");

  const onKey = (e: React.KeyboardEvent, idx: number): void => {
    const nextIdx = resolveRovingKey(e.key, "horizontal", items, idx);
    if (nextIdx < 0) return;
    const nextItem = items[nextIdx];
    if (!nextItem) return;
    e.preventDefault();
    onChange(nextItem.id);
    itemRefs.current.get(nextItem.id)?.focus();
  };

  return (
    <div
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx("og-tabs", variant !== "line" ? `og-tabs--${variant}` : "", block ? "og-tabs--block" : "", sticky ? "og-tabs--sticky" : "", className)}
      style={style}
      role="tablist"
      aria-label={ariaLabel}
    >
      {items.map((item, i) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            disabled={item.disabled}
            className={cx("og-tab", active ? "is-active" : "")}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => onKey(e, i)}
            ref={(el) => {
              if (el) itemRefs.current.set(item.id, el);
              else itemRefs.current.delete(item.id);
            }}
          >
            {item.icon ? <span aria-hidden="true">{item.icon}</span> : null}
            <span>{item.label}</span>
            {item.badge !== undefined ? <span className="og-tab-badge">{item.badge}</span> : null}
          </button>
        );
      })}
      <span ref={indicatorRef} data-og-dynamic="indicator" className="og-tabs-indicator" aria-hidden="true" />
    </div>
  );
}

/* ── VerticalTabs ────────────────────────────────────────────────────── */

export interface VerticalTabsProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
}

export function VerticalTabs({ items, value, onChange, ariaLabel, className, ...base }: VerticalTabsProps): ReactNode {
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const onKey = (e: React.KeyboardEvent, idx: number): void => {
    const nextIdx = resolveRovingKey(e.key, "vertical", items, idx);
    if (nextIdx < 0) return;
    const nextItem = items[nextIdx];
    if (!nextItem) return;
    e.preventDefault();
    onChange(nextItem.id);
    itemRefs.current.get(nextItem.id)?.focus();
  };

  return (
    <div
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx("og-vtabs", className)}
      role="tablist"
      aria-orientation="vertical"
      aria-label={ariaLabel}
    >
      {items.map((item, i) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            disabled={item.disabled}
            className={cx("og-vtab", active ? "is-active" : "")}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => onKey(e, i)}
            ref={(el) => {
              if (el) itemRefs.current.set(item.id, el);
              else itemRefs.current.delete(item.id);
            }}
          >
            {item.icon ? <span aria-hidden="true">{item.icon}</span> : null}
            <span>{item.label}</span>
            {item.badge !== undefined ? <span className="og-tab-badge">{item.badge}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

/* ── Segment ─────────────────────────────────────────────────────────── */

export interface SegmentOption {
  value: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SegmentProps extends Pick<OneBase, "id" | "scope" | "className" | "aria-label" | "data-testid"> {
  options: SegmentOption[];
  value: string;
  onChange: (value: string) => void;
  size?: OGSize;
  block?: boolean;
}

/** Persistent, draggable scroll affordance; rendered only when choices overflow. */
function SegmentScrollIndicator({ scrollRef, count }: { scrollRef: React.RefObject<HTMLDivElement | null>; count: number }): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ x: number; scroll: number } | null>(null);
  const [overflowing, setOverflowing] = useState(false);

  const update = useCallback(() => {
    const el = scrollRef.current;
    const bar = track.current;
    const handle = thumb.current;
    if (!el || !bar || !handle) return;
    const overflow = el.scrollWidth - el.clientWidth;
    setOverflowing(overflow > 2);
    const width = Math.min(bar.clientWidth, Math.max(32, (bar.clientWidth * el.clientWidth) / Math.max(1, el.scrollWidth)));
    handle.style.width = `${width}px`;
    handle.style.left = `${(Math.max(0, el.scrollLeft) / Math.max(1, overflow)) * (bar.clientWidth - width)}px`;
    bar.setAttribute("aria-valuenow", String(Math.round(el.scrollLeft)));
    bar.setAttribute("aria-valuemax", String(Math.max(0, overflow)));
  }, [scrollRef]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    if (ro) {
      ro.observe(el);
      if (track.current) ro.observe(track.current);
      Array.from(el.children).forEach((child) => ro.observe(child));
    }
    el.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      ro?.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [update, count]);

  return (
    <div
      ref={track}
      className="og-segment-scroll"
      data-overflow={overflowing || undefined}
      role="scrollbar"
      aria-label={guiText("gui.segment.scroll")}
      aria-orientation="horizontal"
      aria-valuemin={0}
      tabIndex={overflowing ? 0 : -1}
      onKeyDown={(e) => {
        const el = scrollRef.current;
        if (!el) return;
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        el.scrollLeft = e.key === "Home" ? 0 : e.key === "End" ? el.scrollWidth : el.scrollLeft + (e.key === "ArrowRight" ? 80 : -80);
      }}
      onPointerDown={(e) => {
        const el = scrollRef.current;
        const bar = track.current;
        const handle = thumb.current;
        if (!el || !bar || !handle || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        if (e.target !== handle) {
          el.scrollLeft =
            ((e.clientX - bar.getBoundingClientRect().left - handle.clientWidth / 2) / Math.max(1, bar.clientWidth - handle.clientWidth)) *
            (el.scrollWidth - el.clientWidth);
        }
        drag.current = { x: e.clientX, scroll: el.scrollLeft };
      }}
      onPointerMove={(e) => {
        const el = scrollRef.current;
        const bar = track.current;
        const handle = thumb.current;
        const d = drag.current;
        if (!el || !bar || !handle || !d) return;
        el.scrollLeft = d.scroll + ((e.clientX - d.x) * (el.scrollWidth - el.clientWidth)) / Math.max(1, bar.clientWidth - handle.clientWidth);
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
    >
      <span ref={thumb} data-og-dynamic="indicator" />
    </div>
  );
}

export function Segment({ options, value, onChange, size = "md", block, scope, className, ...base }: SegmentProps): ReactNode {
  const scrollRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  useSlidingIndicator(indicatorRef, itemRefs, value, options.length);

  return (
    <div className={cx("og-segment-overflow", block ? "og-segment-overflow--block" : "")}>
      <div
        ref={scrollRef}
        {...baseDomProps(base as Record<string, unknown>, { omitScope: true })}
        {...scopeProps(scope)}
        className={cx("og-segment", block ? "og-segment--block" : "", size !== "md" ? `og-segment--${size}` : "", className)}
        role="radiogroup"
      >
        {options.map((opt, i) => {
          const active = opt.value === value;
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              disabled={opt.disabled}
              className={cx("og-segment-item", active ? "is-active" : "")}
              onClick={() => onChange(opt.value)}
              onKeyDown={(e) => {
                const nextIdx = resolveRovingKey(e.key, "horizontal", options, i);
                if (nextIdx < 0) return;
                const target = options[nextIdx];
                if (!target) return;
                e.preventDefault();
                onChange(target.value);
                itemRefs.current.get(target.value)?.focus();
              }}
              ref={(el) => {
                if (el) itemRefs.current.set(opt.value, el);
                else itemRefs.current.delete(opt.value);
              }}
            >
              {opt.icon ? <span aria-hidden="true">{opt.icon}</span> : null}
              <span>{opt.label}</span>
            </button>
          );
        })}
        <span ref={indicatorRef} data-og-dynamic="indicator" className="og-segment-indicator" aria-hidden="true" />
      </div>
      <SegmentScrollIndicator scrollRef={scrollRef} count={options.length} />
    </div>
  );
}

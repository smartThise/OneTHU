/* OneGUI · 应用壳（AppShell）+ 导航件（NavRail / TabStrip / MobileTabBar）
 *
 * 重组修复：
 *   - TabStrip 修复拖拽误触点击（pointerup 先清 drag.current 导致 click 永远误判未拖动）并接入 pointer capture；
 *   - MobileTabBar 滑块胶囊改用真实测量位置与宽度 + ResizeObserver，不再写死 / 4 宽度；
 *   - 统一使用库内 IconMore，透传 OneBase 公共属性。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useOneGUILocale } from "../locale.js";
import { useAxes } from "../pipeline/react.js";
import { IconBtn } from "./button.js";
import { IconMore } from "./icons.js";
import { baseDomProps, cx, type OneBase } from "./kit.js";

export interface ShellTab {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  /** 不可关闭（首页） */
  pinned?: boolean;
  badge?: ReactNode;
  onClose?: () => void;
}

export interface NavRailProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  tabs: ShellTab[];
  activeTab: string;
  onSelect: (id: string) => void;
  /** 窄栏模式（悬停展开） */
  narrow?: boolean;
  /** 竖栏底部动作区（复制 / 设置 / 宽窄） */
  actions?: ReactNode;
  brand?: ReactNode;
}

/** 桌面左竖栏：一行一个标签页，激活项是整行胶囊 */
export function NavRail({ tabs, activeTab, onSelect, narrow, actions, brand, className, ...base }: NavRailProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <aside
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx("og-rail", narrow ? "og-rail--narrow" : "", className)}
      aria-label={guiText("gui.tabs.label")}
    >
      {brand ? <div className="og-rail-brand">{brand}</div> : null}
      <div className="og-rail-list" role="tablist" aria-orientation="vertical">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === activeTab}
            title={typeof t.label === "string" ? t.label : undefined}
            className={cx("og-rail-item", t.id === activeTab ? "is-active" : "")}
            onClick={() => onSelect(t.id)}
            onAuxClick={(e) => { if (e.button === 1 && !t.pinned) t.onClose?.(); }}
          >
            {t.icon ? <span className="og-rail-icon" aria-hidden="true">{t.icon}</span> : null}
            <span className="og-rail-label">{t.label}</span>
            {t.badge ? <span className="og-rail-badge">{t.badge}</span> : null}
            {!t.pinned && t.onClose ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label={guiText("gui.tabs.close")}
                className="og-rail-close"
                onClick={(e) => { e.stopPropagation(); t.onClose?.(); }}
              >
                ×
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {actions ? <div className="og-rail-actions">{actions}</div> : null}
    </aside>
  );
}

export interface TabStripProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  tabs: ShellTab[];
  activeTab: string;
  onSelect: (id: string) => void;
  /** 「…」抽屉入口 */
  onMore?: () => void;
  /** 标签条首位之前的动作（复制当前标签页） */
  leading?: ReactNode;
}

/** 横版标签条：可横滑 + 鼠标拖动（拖拽释放后抑制误触点击） */
export function TabStrip({ tabs, activeTab, onSelect, onMore, leading, className, ...base }: TabStripProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; scrollLeft: number; moved: boolean; pointerId: number } | null>(null);
  const suppressClick = useRef(false);

  // 激活项滚进视野（切换标签时不许"看不见当前页"）
  useLayoutEffect(() => {
    const row = rowRef.current;
    const el = row?.querySelector<HTMLElement>(".og-tabitem.is-active");
    if (!row || !el) return;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    if (left < row.scrollLeft) row.scrollLeft = left - 8;
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth + 8;
  }, [activeTab, tabs.length]);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const row = rowRef.current;
    if (!row) return;
    suppressClick.current = false;
    drag.current = { x: e.clientX, scrollLeft: row.scrollLeft, moved: false, pointerId: e.pointerId };
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const row = rowRef.current;
    if (!d || !row) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) > 3) {
      d.moved = true;
      setDragging(true);
      row.setPointerCapture?.(d.pointerId);
    }
    if (d.moved) row.scrollLeft = d.scrollLeft - dx;
  }, []);

  const endDrag = useCallback(() => {
    const d = drag.current;
    if (d?.moved) {
      suppressClick.current = true;
      queueMicrotask(() => { suppressClick.current = false; });
    }
    drag.current = null;
    setDragging(false);
  }, []);

  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-tabstrip", dragging ? "is-dragging" : "", className)}>
      {leading}
      <div
        ref={rowRef}
        className="og-tabstrip-row"
        role="tablist"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === activeTab}
            className={cx("og-tabitem", t.id === activeTab ? "is-active" : "")}
            onClick={(e) => {
              if (suppressClick.current) {
                e.preventDefault();
                return;
              }
              e.stopPropagation();
              onSelect(t.id);
            }}
            onAuxClick={(e) => { if (e.button === 1 && !t.pinned) t.onClose?.(); }}
          >
            {t.icon ? <span className="og-tabitem-icon" aria-hidden="true">{t.icon}</span> : null}
            <span className="og-tabitem-label">{t.label}</span>
            {t.badge ? <span className="og-tab-badge">{t.badge}</span> : null}
            {!t.pinned && t.onClose ? (
              <span
                role="button"
                tabIndex={-1}
                aria-label={guiText("gui.tabs.close")}
                className="og-tabitem-close"
                onClick={(e) => { e.stopPropagation(); t.onClose?.(); }}
              >
                ×
              </span>
            ) : null}
          </button>
        ))}
      </div>
      {onMore ? <IconBtn label={guiText("gui.tabs.all")} size="sm" variant="ghost" onClick={onMore} icon={<IconMore size="sm" />} /> : null}
    </div>
  );
}

export interface MobileTabBarProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  items: ShellTab[];
  active: string;
  onSelect: (id: string) => void;
}

/** 手机底部标签条：最多 5 个，激活项底下一条动态实测宽度的滑动胶囊 */
export function MobileTabBar({ items, active, onSelect, className, ...base }: MobileTabBarProps): ReactNode {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);

  const syncPill = useCallback(() => {
    const row = rowRef.current;
    const pill = pillRef.current;
    const el = row?.querySelector<HTMLElement>(".og-tabbar-item.is-active");
    if (!row || !pill || !el) return;
    const rowRect = row.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    if (rowRect.width === 0) return;
    pill.style.width = `${rect.width}px`;
    pill.style.transform = `translate(${rect.left - rowRect.left}px, -50%)`;
  }, []);

  useLayoutEffect(syncPill, [syncPill, active, items.length]);

  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncPill);
    ro.observe(row);
    return () => ro.disconnect();
  }, [syncPill]);

  return (
    <nav {...baseDomProps(base as Record<string, unknown>)} className={cx("og-tabbar", className)}>
      <span ref={pillRef} className="og-tabbar-pill" data-og-dynamic="indicator" aria-hidden="true" />
      <div ref={rowRef} className="og-tabbar-row" role="tablist">
        {items.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === active}
            className={cx("og-tabbar-item", t.id === active ? "is-active" : "")}
            onClick={() => onSelect(t.id)}
          >
            <span className="og-tabbar-icon" aria-hidden="true">{t.icon}</span>
            <span className="og-tabbar-label">{t.label}</span>
            {t.badge ? <span className="og-tabbar-badge">{t.badge}</span> : null}
          </button>
        ))}
      </div>
    </nav>
  );
}

export interface AppShellProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  tabs: ShellTab[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  /** 桌面布局：rail = 竖栏（宽屏），strip = 顶栏横条 */
  desktopLayout?: "rail" | "strip";
  railNarrow?: boolean;
  onMore?: () => void;
  railActions?: ReactNode;
  tabLeading?: ReactNode;
  /** 顶栏右侧动作（刷新 / 设置 / 页面 ···） */
  actions?: ReactNode;
  brand?: ReactNode;
  /** 壁纸层（玻璃皮肤需要；中性皮肤留空即可） */
  wallpaper?: ReactNode;
  /** 端形态：默认跟管线 platform 轴；预览/内嵌时可以显式指定 */
  platform?: "desktop" | "mobile";
  children?: ReactNode;
}

/**
 * 应用外框：一套 DOM 两种端形态。手机（platform=mobile）自动切成顶栏 + 底部条。
 */
export function AppShell({
  tabs, activeTab, onSelectTab, desktopLayout = "rail", railNarrow, onMore, railActions, tabLeading,
  actions, brand, wallpaper, className, children, platform: platformProp, ...base
}: AppShellProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const axisPlatform = useAxes().platform;
  const platform = platformProp ?? axisPlatform;
  const mobile = platform === "mobile";
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = (): void => setScrolled(window.scrollY > 8);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-shell", mobile ? "og-shell--mobile" : "", className)}>
      {wallpaper}
      {!mobile && desktopLayout === "rail" ? (
        <NavRail tabs={tabs} activeTab={activeTab} onSelect={onSelectTab} narrow={railNarrow} actions={railActions} brand={brand} />
      ) : null}

      <div className="og-shell-main">
        <header className={cx("og-topbar", scrolled ? "is-scrolled" : "")}>
          {mobile ? (
            <button
              type="button"
              className="og-topbar-brand"
              onClick={() => onSelectTab(tabs[0]?.id ?? "")}
              aria-label={guiText("gui.navigation.home")}
            >
              {brand}
            </button>
          ) : desktopLayout === "strip" ? (
            <>
              {tabLeading}
              <TabStrip tabs={tabs} activeTab={activeTab} onSelect={onSelectTab} onMore={onMore} />
            </>
          ) : null}
          {mobile ? <span className="og-topbar-title">{tabs.find((t) => t.id === activeTab)?.label}</span> : null}
          <span className="og-topbar-spring" aria-hidden="true" />
          {actions}
        </header>

        <main className="og-shell-content">{children}</main>

        {mobile && onMore ? (
          <MobileTabBar
            items={tabs.slice(0, 4)}
            active={activeTab}
            onSelect={onSelectTab}
          />
        ) : null}
      </div>
    </div>
  );
}

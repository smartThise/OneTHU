/**
 * 跨平台新一代液态玻璃壳（Apple Tahoe / iOS 26 × Android AGSL × Windows WebGL2）。
 *
 * 两种自适应形态：
 *   1. 桌面宽屏（mode === "desktop"，≥600px，macOS / Windows / Android 横屏）：
 *      - 左侧悬浮内缩液态玻璃侧栏（常用导航 + 完整 TabStrip + 校园服务 + 底部账号/设置）；
 *      - 顶部悬浮液态玻璃工具栏（左侧折叠/标题胶囊 + 居中 OH 胶囊 + 右侧动作胶囊）；
 *      - 底部 100% 纯净留白。
 *   2. 紧凑竖屏（mode === "compact"，macOS 拖窄至 <600px 的 iOS 原生感 / Android 竖屏 / Windows 窄窗）：
 *      - 顶部 iOS 26 悬浮液态玻璃双岛（macOS 桌面自动精确避让左上红黄绿灯，垂直中心对齐 y=31px）+ 滚动淡入居中标题胶囊；
 *      - 底部保留 BottomBar 三胶囊液态坞（标签页 | OH | OneGO!）与紧凑 OneShot 浮岛，全部登记入 Layer 1B 原生/AGSL/WebGL2 融汇层；
 *      - 全站页面卡片、页头、分段栏继续走统一 Layer 1A 玻璃采集器（120 张上限 + 超高卡片视口裁剪）。
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { Btn, IconBtn, IconUser } from "@onethu/gui";
import { t as i18n, useLocale as useUiLocale } from "../../i18n/index.js";
import { NAV } from "../Layout.js";
import { FriendInboxButton } from "../FriendInvitations.js";
import { useContextMenu } from "../ContextMenu.js";
import { MobileFeatureNavigation } from "../MobileFeatureNavigation.js";
import { OhCapsule } from "../explorer/OhCapsule.js";
import { TabStrip } from "../explorer/TabStrip.js";
import { openTabDrawer } from "../explorer/TabDrawer.js";
import { openOneGoSheet } from "../explorer/OneGoSheet.js";
import {
  HOME_TAB_ID,
  activeTabId,
  closeTab,
  duplicateTab,
  focusTab,
  openSettings,
  openTab,
  useExplorerState,
} from "../../state/explorer.js";
import {
  compactPageAllowed,
  navigateSimple,
  useIsSimpleLike,
  useSimpleRoute,
} from "../../state/experienceMode.js";
import {
  pageChromeSnapshot,
  readPageChrome,
  subscribePageChrome,
} from "../../state/pageChrome.js";
import { resolveTabTitle, useTabTitleTick } from "../../state/tabTitles.js";
import { topLevelPage, type Page } from "../../state/app.js";
import { pluginTabsSnapshot, subscribePluginTabs } from "../../plugins/tabs.js";
import {
  isEmbeddedPreviewFrame,
  isMacDesktopHost,
  isTauriDesktopRuntime,
  pushNativeGlassRects,
  toggleMacSidebar,
  useLiquidShellMode,
  useMacNativeGlass,
  useMacNativePills,
  useMacSidebarCollapsed,
  type NativeGlassRect,
} from "../../state/macShell.js";
import {
  IconChevron,
  IconCopyTab,
  IconFist,
  IconHome,
  IconMore,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconSidebarRail,
  IconTabsCards,
} from "../Icons.js";

/** 侧栏首屏固定展示的常用一级页（其余归入「校园服务」折叠组） */
const PINNED_PAGES: ReadonlySet<Page> = new Set([
  "tasks",
  "learn",
  "schedule",
  "xiaoda",
]);

/** Layer 1A 页面顶层玻璃面选择器（四端共享，确保卡片覆盖率 100% 对齐 macOS 横屏） */
const LAYER_1A_CARD_SELECTOR = [
  ".free-item",
  ".explorer-content .workbench-board-head",
  ".explorer-content .og-card",
  ".explorer-content .learn-course-card",
  '.explorer-content .page-anim:is([data-page="tasks"], [data-page^="learn-"]) > .page-head-host > .og-pagehead',
  ".explorer-content .learn-page > .page-head-host > .og-pagehead",
  ".explorer-content .tasks-detail-slot > .page-head-host > .og-pagehead",
  ".explorer-content .tasks-pane-head",
  ".explorer-content .tasks-body .hw-filter-select > .og-input",
  ".explorer-content .tasks-body .hw-filter-clear",
  ".explorer-content .tasks-body .task-stat",
  ".explorer-content .tasks-body .task-entry",
  ".explorer-content .tasks-body .notice-strip",
  ".explorer-content .segmented",
  ".explorer-content .seg-track",
  ".explorer-content .og-tabs--segmented",
  ".explorer-content .og-segment",
  ".explorer-content .search-box",
  ".explorer-content .thos-search",
  ".explorer-content .thos-note",
  ".explorer-content .thos-tabs button:not(.is-active)",
  ".explorer-content .schedule-workspace > .schedule-stage",
].join(", ");

const LAYER_1A_NESTED_EXCLUDE =
  ".free-item, .og-card, .og-pagehead, .segmented, .seg-track, .settings-panel, .vault-manager, .ex-sheet, .dock-panel, .og-panel, .hw-carousel, .homework-carousel-widget, .add-preview-box, .widget-size-box, .add-drawer";

interface PluginNavEntry {
  page: Page;
  label: string;
  icon: (p: { width?: number; height?: number }) => ReactNode;
}

type NavIconComponent = ComponentType<{ width?: number; height?: number }>;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function usePluginEntries(): PluginNavEntry[] {
  const tabs = useSyncExternalStore(subscribePluginTabs, pluginTabsSnapshot, pluginTabsSnapshot);
  return useMemo(
    () =>
      tabs.map((t) => ({
        page: t.pageKey as Page,
        label: t.title,
        icon: ({ width = 16, height = 16 }: { width?: number; height?: number }) => (
          <span
            className="plg-svg-icon"
            dangerouslySetInnerHTML={{
              __html:
                t.iconSvg ??
                '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M6 2.5 4.2 6l-2.4 4.5L6 13.5l3-2 3 2 2.2-3-2.4-4.5L10 2.5l-4 0z"/></svg>',
            }}
            data-icon-w={width}
            data-icon-h={height}
          />
        ),
      })),
    [tabs],
  );
}

function MacPageMoreButton(): ReactNode {
  const uiLocale = useUiLocale();
  void uiLocale;
  const ctx = useContextMenu();
  const chrome = useSyncExternalStore(subscribePageChrome, pageChromeSnapshot, pageChromeSnapshot);
  const hostRef = useRef<HTMLSpanElement | null>(null);
  if (!chrome.hasMenu) return null;
  const onOpen = (): void => {
    const r = hostRef.current?.getBoundingClientRect();
    const items = [...readPageChrome().menu];
    ctx.open({
      x: r ? r.right - r.width / 2 : window.innerWidth - 24,
      y: r ? r.bottom + 6 : 56,
      items,
    });
  };
  return (
    <span ref={hostRef} className="mac-pill-slot">
      <IconBtn
        size="sm"
        label={i18n("components.layout.9f07d2ce4115")}
        icon={<IconMore width={16} height={16} />}
        onClick={onOpen}
      />
    </span>
  );
}

export function MacShellChrome(): ReactNode {
  const uiLocale = useUiLocale();
  void uiLocale;
  const mode = useLiquidShellMode();
  const active = mode !== "off";
  const isDesktop = mode === "desktop";
  const isCompact = mode === "compact";
  const collapsed = useMacSidebarCollapsed();
  const nativeGlass = useMacNativeGlass();
  const nativePills = useMacNativePills();
  const simple = useIsSimpleLike();
  const simpleRoute = useSimpleRoute();
  const explorer = useExplorerState();
  const pluginEntries = usePluginEntries();
  const pageChrome = useSyncExternalStore(subscribePageChrome, pageChromeSnapshot, pageChromeSnapshot);
  useTabTitleTick();

  const [servicesOpen, setServicesOpen] = useState(true);
  const [scrolled, setScrolled] = useState(false);

  // Desktop refs
  const sidebarRef = useRef<HTMLElement | null>(null);
  const toolbarRef = useRef<HTMLElement | null>(null);
  const leftPillRef = useRef<HTMLDivElement | null>(null);
  const titlePillRef = useRef<HTMLDivElement | null>(null);
  const rightPillRef = useRef<HTMLDivElement | null>(null);

  // Compact (iOS 26 / Android / Windows narrow) refs
  const compactBarRef = useRef<HTMLElement | null>(null);
  const compactLeftPillRef = useRef<HTMLDivElement | null>(null);
  const compactTitlePillRef = useRef<HTMLDivElement | null>(null);
  const compactRightPillRef = useRef<HTMLDivElement | null>(null);

  /* 滚动监听：桌面 >36px / 紧凑竖屏 >28px 时顶栏柔和浮现当前页标题胶囊 */
  useEffect(() => {
    if (!active) return;
    const threshold = isCompact ? 28 : 36;
    const onScroll = (): void => setScrolled(window.scrollY > threshold);
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, [active, isCompact]);

  /* 原生桌面快捷键：⌘\ 切侧栏（宽屏） · ⌘T 新建标签 · ⌘W 关闭当前标签（首页不拦截） */
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === "\\" && isDesktop) {
        e.preventDefault();
        toggleMacSidebar();
        return;
      }
      if (simple || isEditableTarget(e.target)) return;
      const lower = e.key.toLowerCase();
      if (lower === "t") {
        e.preventDefault();
        openTab("homepage", null, { forceNew: true });
      } else if (lower === "w") {
        const cur = activeTabId();
        if (cur !== HOME_TAB_ID) {
          e.preventDefault();
          closeTab(cur);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, isDesktop, simple]);

  /* 离开液态壳或关闭原生/计算玻璃时清空旧矩形，避免残留玻璃岛 */
  useEffect(() => {
    if (!active || !nativeGlass) {
      pushNativeGlassRects([]);
    }
  }, [active, nativeGlass]);

  /* 统一跨平台液态玻璃岛实时采集器：
     同步驱动 macOS AppKit 双层 NSGlassEffectContainerView、Android Kotlin AGSL RuntimeShader
     与 Windows WebGL2 GPU 计算引擎（桌面宽屏 + 紧凑竖屏全覆盖，仅对已登记 DOM 打标透底）。 */
  useEffect(() => {
    if (!active || !nativeGlass) return;
    let raf = 0;
    let lastSig = "";
    const tagged = new Set<HTMLElement>();
    const observedCards = new Set<Element>();
    let cardRo: ResizeObserver | null = null;

    const clearTagged = (keep?: Set<HTMLElement>): void => {
      for (const el of Array.from(tagged)) {
        if (!keep || !keep.has(el)) {
          delete el.dataset.macNativeGlassCard;
          tagged.delete(el);
        }
      }
    };

    const syncCardObservers = (nextCards: Set<Element>): void => {
      if (!cardRo) return;
      for (const el of Array.from(observedCards)) {
        if (!nextCards.has(el)) {
          cardRo.unobserve(el);
          observedCards.delete(el);
        }
      }
      for (const el of nextCards) {
        if (!observedCards.has(el)) {
          cardRo.observe(el);
          observedCards.add(el);
        }
      }
    };

    const measure = (
      id: string,
      el: Element | null,
      visible: boolean,
      fallbackRadius: number,
      layer: "chrome" | "card" = "chrome",
    ): NativeGlassRect | null => {
      if (!el || !visible) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 4 || r.height <= 4) return null;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (r.bottom <= -40 || r.top >= vh + 40 || r.right <= -40 || r.left >= vw + 40) return null;
      const cs = window.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return null;
      // macOS 27 NSGlassEffectContainerView 实测缺陷：单个 NSGlassEffectView 高度超过容器高度 vh 时
      // 内部 CASDFElementLayer 会被居中截断并整体下移 (h - vh) / 2。对超出视口高/宽的卡片按可见视口裁剪，
      // 同时在 Android AGSL / Windows WebGL2 上也能减少屏幕外填充，保证四端 100% 像素严丝合缝。
      let x = r.left;
      let y = r.top;
      let width = r.width;
      let height = r.height;
      if (layer === "card") {
        if (height > vh) {
          const top = Math.max(0, r.top);
          const bottom = Math.min(vh, r.bottom);
          y = top;
          height = bottom - top;
        }
        if (width > vw) {
          const left = Math.max(0, r.left);
          const right = Math.min(vw, r.right);
          x = left;
          width = right - left;
        }
        if (width <= 4 || height <= 4) return null;
      }
      const br = parseFloat(cs.borderTopLeftRadius);
      const radius = Number.isFinite(br) ? Math.min(br, Math.min(width, height) / 2) : fallbackRadius;
      return {
        id,
        x: Math.round(x * 2) / 2,
        y: Math.round(y * 2) / 2,
        width: Math.round(width * 2) / 2,
        height: Math.round(height * 2) / 2,
        radius: Math.round(radius * 2) / 2,
        visible: true,
        layer,
      };
    };

    const OVERLAY_CONTAINER_SEL = ".settings-mask, .ex-sheet-mask, .og-modal-mask, .og-select-pop, .og-tooltip";
    const hasFullscreenOverlay = (): boolean =>
      Boolean(document.querySelector(".settings-mask:not(.is-closing), .og-modal-mask"));

    const syncAll = (): void => {
      raf = 0;
      // 设置页或全屏模态遮住主舞台时跳过 120 张底层卡片扫描，避免在设置页滚动/交互时触发回流与 IPC 风暴
      if (hasFullscreenOverlay()) return;
      const isGlassSkin = document.documentElement.dataset.ogSkin === "glass";
      const tagCards = nativePills && isGlassSkin;
      const nextTagged = new Set<HTMLElement>();
      const rects: NativeGlassRect[] = [];

      const pushEl = (
        id: string,
        el: Element | null,
        visible: boolean,
        fallbackRadius: number,
        layer: "chrome" | "card",
        markCard = false,
      ): void => {
        const rect = measure(id, el, visible, fallbackRadius, layer);
        if (!rect) return;
        rects.push(rect);
        if (markCard && tagCards && el instanceof HTMLElement) {
          if (el.dataset.macNativeGlassCard !== "1") el.dataset.macNativeGlassCard = "1";
          nextTagged.add(el);
          tagged.add(el);
        }
      };

      // Layer 1B: 固定悬浮外壳与液态融合胶囊
      const vaultBtn = document.querySelector(".vault-anchor .vault-box-button");
      const refreshBtn = document.querySelector(".hard-refresh-fab:not(.top-fab)");
      const topBtn = document.querySelector(".hard-refresh-fab.top-fab");
      const boardTools = document.querySelector(".board-viewport-tools");
      const scheduleDock = document.querySelector(".schedule-dock");

      if (isDesktop) {
        const capsule = toolbarRef.current?.querySelector(".ohx-capsule") ?? null;
        pushEl("sidebar", sidebarRef.current, !collapsed, 18, "chrome");
        pushEl("toolbar-left", leftPillRef.current, collapsed, 17, "chrome");
        pushEl("toolbar-title", titlePillRef.current, scrolled, 17, "chrome");
        pushEl("toolbar-center", capsule, true, 17, "chrome");
        pushEl("toolbar-right", rightPillRef.current, true, 17, "chrome");
      } else {
        // 紧凑竖屏（macOS 拖窄 iOS 26 原生感 / Android 竖屏 / Windows 窄窗）：
        // 顶栏双岛 + 滚动标题胶囊 + 底部三胶囊液态坞 + OneShot 悬浮胶囊
        const bbarTabs = document.querySelector("#ex-bbar-tabs-btn");
        const bbarOh = document.querySelector(".ex-bbar .ohx-capsule");
        const bbarOneGo = document.querySelector("#ex-bbar-onego-btn");
        const oneShotBar =
          document.querySelector(".oneshot:not(.is-schedule)") ??
          document.querySelector(".oneshot.is-schedule:not(.is-collapsed) .oneshot-slots");
        const oneShotToggle = document.querySelector(".oneshot-schedule-toggle");

        pushEl("ios-top-left", compactLeftPillRef.current, true, 19, "chrome");
        pushEl("ios-top-title", compactTitlePillRef.current, scrolled, 19, "chrome");
        pushEl("ios-top-right", compactRightPillRef.current, true, 19, "chrome");
        pushEl("bbar-tabs", bbarTabs, true, 25, "chrome", true);
        pushEl("bbar-oh", bbarOh, true, 25, "chrome", true);
        pushEl("bbar-onego", bbarOneGo, true, 25, "chrome", true);
        pushEl("oneshot-dock", oneShotBar, true, 19, "chrome", true);
        pushEl("oneshot-toggle", oneShotToggle, true, 18, "chrome", true);
      }

      pushEl("vault-fab", vaultBtn, true, 18, "chrome", isCompact);
      pushEl("refresh-fab", refreshBtn, true, 18, "chrome", isCompact);
      pushEl("top-fab", topBtn, true, 18, "chrome", isCompact);
      pushEl("board-tools", boardTools, true, 18, "chrome", true);
      pushEl("schedule-dock", scheduleDock, true, 18, "chrome", true);

      // Layer 1A: 当前视口内全部直接浮在壁纸上的顶层玻璃面（四端 100% 统一采集）
      const cardCandidates = document.querySelectorAll(LAYER_1A_CARD_SELECTOR);
      const seenCard = new Set<Element>();
      let cardIdx = 0;
      for (const el of cardCandidates) {
        if (cardIdx >= 120) break;
        if (seenCard.has(el)) continue;
        if (el.classList.contains("og-surface--plain")) continue;
        // Compact segments need an opaque track so label contrast is independent of the wallpaper.
        if (isCompact && el.matches(".segmented, .seg-track, .og-tabs--segmented, .og-segment")) continue;
        const parent = el.parentElement;
        if (parent?.closest(LAYER_1A_NESTED_EXCLUDE)) continue;
        const rect = measure(`card-${cardIdx}`, el, true, 18, "card");
        if (!rect) continue;
        seenCard.add(el);
        rects.push(rect);
        if (tagCards && el instanceof HTMLElement) {
          if (el.dataset.macNativeGlassCard !== "1") el.dataset.macNativeGlassCard = "1";
          nextTagged.add(el);
          tagged.add(el);
        }
        cardIdx += 1;
      }

      clearTagged(nextTagged);
      syncCardObservers(seenCard);

      const sig = rects
        .map((r) => `${r.id}:${r.layer ?? "chrome"}:${r.x},${r.y},${r.width},${r.height},${r.radius}`)
        .join("|");
      if (sig === lastSig) return;
      lastSig = sig;
      pushNativeGlassRects(rects);
    };

    const schedule = (): void => {
      if (raf) return;
      raf = window.requestAnimationFrame(syncAll);
    };
    const onScroll = (e: Event): void => {
      const target = e.target;
      if (target instanceof Element && target.closest(OVERLAY_CONTAINER_SEL)) return;
      schedule();
    };
    const onPointerMove = (e: PointerEvent): void => {
      if (e.buttons === 0) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".free-item, .ex-tab.is-dragging, .oneshot")) schedule();
    };

    cardRo = new ResizeObserver(schedule);
    syncAll();
    const ro = new ResizeObserver(schedule);
    for (const el of [
      sidebarRef.current,
      toolbarRef.current,
      leftPillRef.current,
      titlePillRef.current,
      rightPillRef.current,
      compactBarRef.current,
      compactLeftPillRef.current,
      compactTitlePillRef.current,
      compactRightPillRef.current,
    ]) {
      if (el) ro.observe(el);
    }
    const contentEl = document.querySelector(".explorer-content");
    if (contentEl) ro.observe(contentEl);
    const capsuleEl =
      toolbarRef.current?.querySelector(".ohx-capsule") ??
      document.querySelector(".ex-bbar .ohx-capsule");
    if (capsuleEl) ro.observe(capsuleEl);
    const bbarEl = document.querySelector(".ex-bbar");
    if (bbarEl) ro.observe(bbarEl);
    const oneshotEl = document.querySelector(".oneshot");
    if (oneshotEl) ro.observe(oneshotEl);

    const mo = new MutationObserver((records) => {
      if (hasFullscreenOverlay()) return;
      for (const rec of records) {
        if (rec.type === "attributes" && rec.attributeName === "data-mac-native-glass-card") continue;
        if (rec.target instanceof Element && rec.target.closest(OVERLAY_CONTAINER_SEL)) continue;
        schedule();
        return;
      }
    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "data-og-skin", "data-og-skin-level"],
    });
    const rootMo = new MutationObserver(schedule);
    rootMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "data-og-skin",
        "data-og-skin-level",
        "data-mac-native-pills",
        "data-glass-native",
        "data-liquid-shell",
      ],
    });
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("animationend", schedule, { capture: true, passive: true });
    window.addEventListener("transitionend", schedule, { capture: true, passive: true });
    window.addEventListener("load", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    const t1 = window.setTimeout(syncAll, 120);
    const t2 = window.setTimeout(syncAll, 360);
    const t3 = window.setTimeout(syncAll, 900);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      clearTagged();
      cardRo?.disconnect();
      observedCards.clear();
      ro.disconnect();
      mo.disconnect();
      rootMo.disconnect();
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("animationend", schedule, { capture: true });
      window.removeEventListener("transitionend", schedule, { capture: true });
      window.removeEventListener("load", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [active, mode, isDesktop, isCompact, nativeGlass, nativePills, collapsed, scrolled, simple, pageChrome.hasMenu, explorer.activeId]);

  if (!active) return null;

  const activeTabObj = explorer.tabs.find((t) => t.id === explorer.activeId) ?? null;
  const activePage: Page = simple
    ? simpleRoute.page
    : explorer.activeId === HOME_TAB_ID
      ? "homepage"
      : (activeTabObj?.page ?? "homepage");
  const activeTopPage = topLevelPage(activePage);
  const canDup = !simple && explorer.activeId !== HOME_TAB_ID;

  const currentPageTitle = (() => {
    if (activePage === "homepage") return i18n("components.layout.203c08e0d44a");
    if (!simple && activeTabObj) return resolveTabTitle(activeTabObj.page, activeTabObj.params).label;
    const hit = NAV.find((n) => n.page === activeTopPage || n.activePages?.includes(activePage));
    return hit?.label ?? i18n("components.layout.203c08e0d44a");
  })();

  const navVisible = NAV.filter((item) => !simple || compactPageAllowed(item.page));
  const pinnedNav = navVisible.filter((item) => PINNED_PAGES.has(item.page));
  const libraryNav = navVisible.filter((item) => !PINNED_PAGES.has(item.page));

  const goPage = (page: Page): void => {
    if (simple) {
      navigateSimple(page);
      return;
    }
    if (page === "homepage") {
      focusTab(HOME_TAB_ID);
      return;
    }
    openTab(page);
  };

  const inTauri = isTauriDesktopRuntime();
  const isMacHost = isMacDesktopHost();
  const hasMacTrafficLights = inTauri && !isEmbeddedPreviewFrame() && isMacHost;

  /* ── 紧凑竖屏形态（macOS 拖窄 iOS 26 原生 AppKit 感 / Android AGSL / Windows 窄窗 WebGL2） ── */
  if (isCompact) {
    return (
      <>
        <div className="mac-stage-backdrop" aria-hidden="true" />
        <div className="mac-ambient-wash" aria-hidden="true" />
        <div className="mac-edge-fade-top" aria-hidden="true" />
        <div className="mac-edge-fade-bottom" aria-hidden="true" />

        <header
          ref={compactBarRef}
          className="ios-compact-topbar"
          data-tauri-drag-region
          data-mac-lights={hasMacTrafficLights ? "1" : "0"}
        >
          <div className="ios-topbar-left">
            <div ref={compactLeftPillRef} className="ios-pill-group ios-pill-left">
              <MobileFeatureNavigation />
              <IconBtn
                size="sm"
                className="ios-pill-iconbtn"
                label={i18n("components.layout.203c08e0d44a")}
                icon={<IconHome width={17} height={17} />}
                onClick={() => goPage("homepage")}
              />
            </div>
          </div>

          <div className="ios-topbar-center">
            <div ref={compactTitlePillRef} className={"ios-title-pill" + (scrolled ? " is-visible" : "")}>
              <span>{currentPageTitle}</span>
            </div>
          </div>

          <div className="ios-topbar-right">
            <div ref={compactRightPillRef} className="ios-pill-group ios-pill-right">
              <MacPageMoreButton />
              {simple ? (
                <IconBtn
                  size="sm"
                  className="ios-pill-iconbtn"
                  label={i18n("components.layout.f9e31e1d63d5")}
                  titleAttr={i18n("components.layout.f9e31e1d63d5")}
                  icon={<IconRefresh width={16} height={16} />}
                  onClick={() => window.location.reload()}
                />
              ) : (
                <FriendInboxButton />
              )}
              <IconBtn
                size="sm"
                className="ios-pill-iconbtn"
                label={i18n("components.layout.7f1d9dd04cd1")}
                icon={<IconUser size="sm" />}
                onClick={() => openSettings("profile")}
              />
            </div>
          </div>
        </header>
      </>
    );
  }

  /* ── 桌面宽屏形态（macOS Tahoe / Windows Liquid Desktop / Android 横屏平板） ── */
  return (
    <>
      {/* 舞台底板 + 映匣风顶部环境光晕 */}
      <div className="mac-stage-backdrop" aria-hidden="true" />
      <div className="mac-ambient-wash" aria-hidden="true" />

      {/* 渐进柔光滚动边缘 */}
      <div className="mac-edge-fade-top" aria-hidden="true" />
      <div className="mac-edge-fade-bottom" aria-hidden="true" />

      {/* 左侧悬浮内缩液态玻璃侧栏 */}
      <aside
        ref={sidebarRef}
        className="mac-sidebar"
        aria-label={i18n("macShell.sidebarAria")}
        aria-hidden={collapsed}
      >
        <div className="mac-sidebar-head" data-tauri-drag-region>
          {!hasMacTrafficLights ? <span className="mac-sidebar-brand-preview">OneTHU</span> : null}
          <IconBtn
            size="sm"
            className="mac-chrome-iconbtn"
            label={i18n("macShell.hideSidebar")}
            icon={<IconSidebarRail width={16} height={16} />}
            onClick={toggleMacSidebar}
          />
          {!simple ? (
            <IconBtn
              size="sm"
              className="mac-chrome-iconbtn"
              label={i18n("components.explorer.tabstrip.9c5d341609cd")}
              icon={<IconPlus width={15} height={15} />}
              onClick={() => openTab("homepage", null, { forceNew: true })}
            />
          ) : null}
        </div>

        <div className="mac-sidebar-scroll">
          {/* 分区一：常用（Apple Music 顶部主入口节奏） */}
          <section className="mac-sidebar-section" aria-label={i18n("macShell.sectionPinned")}>
            <div className="mac-section-head">
              <span className="mac-section-title">{i18n("macShell.sectionPinned")}</span>
            </div>
            <div className="mac-nav-row">
              <Btn
                variant="ghost"
                size="sm"
                className={"mac-nav-item" + (activePage === "homepage" ? " is-active" : "")}
                icon={<IconHome width={16} height={16} />}
                onClick={() => goPage("homepage")}
              >
                {i18n("components.layout.203c08e0d44a")}
              </Btn>
            </div>
            {pinnedNav.map((item) => {
              const isAct = activeTopPage === item.page || Boolean(item.activePages?.includes(activePage));
              const NavIcon = item.icon as NavIconComponent;
              return (
                <div key={item.page} className="mac-nav-row">
                  <Btn
                    variant="ghost"
                    size="sm"
                    className={"mac-nav-item" + (isAct ? " is-active" : "")}
                    icon={<NavIcon width={16} height={16} />}
                    onClick={() => goPage(item.page)}
                  >
                    {item.label}
                  </Btn>
                </div>
              );
            })}
          </section>

          {/* 分区二：工作区与打开的标签 —— 挂载完整 TabStrip 引擎 */}
          {!simple ? (
            <section className="mac-sidebar-section" aria-label={i18n("macShell.sectionTabs")}>
              <div className="mac-section-head">
                <span className="mac-section-title">
                  {i18n("macShell.sectionTabs")}
                  {explorer.tabs.length > 0 ? ` · ${explorer.tabs.length}` : ""}
                </span>
                <span className="mac-section-ops">
                  <IconBtn
                    size="sm"
                    className="mac-mini-iconbtn"
                    label={i18n("components.explorer.tabstrip.9c5d341609cd")}
                    icon={<IconPlus width={13} height={13} />}
                    onClick={() => openTab("homepage", null, { forceNew: true })}
                  />
                  <span id="ex-bbar-tabs-btn" className="mac-pill-slot">
                    <IconBtn
                      size="sm"
                      className="mac-mini-iconbtn"
                      label={i18n("components.explorer.bottombar.a626aad412b7")}
                      icon={<IconTabsCards width={14} height={14} />}
                      onClick={openTabDrawer}
                    />
                  </span>
                </span>
              </div>
              <TabStrip macSidebar />
            </section>
          ) : null}

          {/* 分区三：校园服务（可折叠收纳） */}
          <section className="mac-sidebar-section" aria-label={i18n("macShell.sectionLibrary")}>
            <div className="mac-section-head">
              <Btn
                variant="ghost"
                size="sm"
                className={"mac-section-toggle" + (servicesOpen ? " is-expanded" : "")}
                iconRight={<IconChevron width={11} height={11} />}
                onClick={() => setServicesOpen((v) => !v)}
              >
                {i18n("macShell.sectionLibrary")}
              </Btn>
            </div>
            {servicesOpen ? (
              <>
                {libraryNav.map((item) => {
                  const isAct = activeTopPage === item.page || Boolean(item.activePages?.includes(activePage));
                  const NavIcon = item.icon as NavIconComponent;
                  return (
                    <div key={item.page} className="mac-nav-row">
                      <Btn
                        variant="ghost"
                        size="sm"
                        className={"mac-nav-item" + (isAct ? " is-active" : "")}
                        icon={<NavIcon width={16} height={16} />}
                        onClick={() => goPage(item.page)}
                      >
                        {item.label}
                      </Btn>
                    </div>
                  );
                })}
                {!simple
                  ? pluginEntries.map((item) => {
                      const isAct = activePage === item.page;
                      const PlgIcon = item.icon;
                      return (
                        <div key={item.page} className="mac-nav-row">
                          <Btn
                            variant="ghost"
                            size="sm"
                            className={"mac-nav-item" + (isAct ? " is-active" : "")}
                            icon={<PlgIcon width={16} height={16} />}
                            onClick={() => goPage(item.page)}
                          >
                            {item.label}
                          </Btn>
                        </div>
                      );
                    })
                  : null}
              </>
            ) : null}
          </section>
        </div>

        {/* 底部固定脚：账号 + 收件箱 + 设置 */}
        <div className="mac-sidebar-foot">
          <div className="mac-sidebar-profile">
            <Btn
              variant="ghost"
              size="sm"
              className="mac-nav-item"
              icon={<IconUser size="sm" />}
              onClick={() => openSettings("profile")}
            >
              {i18n("components.layout.7f1d9dd04cd1")}
            </Btn>
          </div>
          {!simple ? <FriendInboxButton /> : null}
          <IconBtn
            size="sm"
            className="mac-chrome-iconbtn"
            label={i18n("components.explorer.tabstrip.df3d58c7d84b")}
            icon={<IconSettings width={16} height={16} />}
            onClick={() => openSettings("settings")}
          />
        </div>
      </aside>

      {/* 顶部悬浮液态玻璃工具栏（居中悬浮 OH 胶囊，底部 100% 留白） */}
      <header ref={toolbarRef} className="mac-toolbar" data-tauri-drag-region>
        <div className="mac-toolbar-left">
          {collapsed ? (
            <div ref={leftPillRef} className="mac-pill-group">
              <IconBtn
                size="sm"
                label={i18n("macShell.showSidebar")}
                icon={<IconSidebarRail width={16} height={16} />}
                onClick={toggleMacSidebar}
              />
              <IconBtn
                size="sm"
                label={i18n("components.layout.203c08e0d44a")}
                icon={<IconHome width={16} height={16} />}
                onClick={() => goPage("homepage")}
              />
            </div>
          ) : null}
          <div ref={titlePillRef} className={"mac-title-pill" + (scrolled ? " is-visible" : "")}>
            <span>{currentPageTitle}</span>
          </div>
        </div>

        <div className="mac-toolbar-center ex-bbar-center">
          <OhCapsule />
        </div>

        <div className="mac-toolbar-right">
          <div ref={rightPillRef} className="mac-pill-group">
            <MacPageMoreButton />
            {simple ? (
              <IconBtn
                size="sm"
                label={i18n("components.layout.f9e31e1d63d5")}
                titleAttr={i18n("components.layout.f9e31e1d63d5")}
                icon={<IconRefresh width={15} height={15} />}
                onClick={() => window.location.reload()}
              />
            ) : (
              <>
                <span id="ex-bbar-onego-btn" className="mac-pill-slot">
                  <IconBtn
                    size="sm"
                    label="OneGO!"
                    icon={<IconFist width={16} height={16} />}
                    onClick={openOneGoSheet}
                  />
                </span>
                <IconBtn
                  size="sm"
                  label={i18n("components.layout.fb32cf481c29")}
                  icon={<IconCopyTab width={15} height={15} />}
                  disabled={!canDup}
                  onClick={() => duplicateTab(explorer.activeId)}
                />
              </>
            )}
          </div>
        </div>
      </header>
    </>
  );
}

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useFloatingButtonDrag } from "../useFloatingButtonDrag.js";
import { hasCoarsePointer, isPhoneViewport } from "../../state/platform.js";
import { clamp, commitVaultAnchor, DEFAULT_VAULT_ANCHOR, readVaultAnchor, resolveVaultAnchor, saveVaultAnchor, type AnchorRect, type VaultAnchorPreference, type VaultAnchorProfile } from "../../state/vaultAnchor.js";

export const VAULT_OBSTACLES = ".explorer-topbar, .ex-bbar, .onego-bookmarks, .oneshot, .board-viewport-tools, .hard-refresh-fab, .top-fab, [data-oh-drop], .dock-panel, .ex-rail, .mac-sidebar, .mac-toolbar";
type Placement = { left: number; top: number; side: "left" | "right" };
const profileNow = (): VaultAnchorProfile => isPhoneViewport() || (hasCoarsePointer() && Math.min(innerWidth, innerHeight) < 600) ? "phone" : "desktop";

export function visibleVaultObstacles(selector = VAULT_OBSTACLES): AnchorRect[] {
  return [...document.querySelectorAll<HTMLElement>(selector)].flatMap(el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width && rect.height && style.visibility !== "hidden" && style.display !== "none" ? [rect] : [];
  });
}

export function vaultViewport(safe: HTMLElement | null): AnchorRect {
  const view = visualViewport, styles = safe ? getComputedStyle(safe) : null;
  const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0;
  const inset = (name: "paddingTop" | "paddingLeft" | "paddingRight" | "paddingBottom"): number => parseFloat(styles?.[name] ?? "0") || 0;
  const gutter = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--og-vault-anchor-gap")) || 6;
  return { left: left + inset("paddingLeft") + gutter, top: top + inset("paddingTop") + gutter,
    right: left + Math.min(view?.width ?? innerWidth, document.documentElement.clientWidth) - inset("paddingRight") - gutter,
    bottom: top + (view?.height ?? innerHeight) - inset("paddingBottom") - gutter };
}

/** Vault positioning only; pointer behavior is shared with the hard-refresh button. */
export function useVaultAnchor(anchor: RefObject<HTMLDivElement | null>, closeMenu: () => void, receiving = false) {
  const safe = useRef<HTMLSpanElement>(null);
  const [profile, setProfile] = useState(profileNow);
  const [preference, setPreference] = useState<VaultAnchorPreference>(() => readVaultAnchor(profile));
  const [placement, setPlacement] = useState<Placement>({ left: 0, top: 0, side: "right" });
  const [ready, setReady] = useState(false);
  const measureRef = useRef<() => void>(() => {});
  const floating = useFloatingButtonDrag({
    position: placement,
    move: (start, dx, dy, button): Placement => {
      const bounds = vaultViewport(safe.current);
      const width = anchor.current?.offsetWidth ?? button.offsetWidth;
      const height = anchor.current?.offsetHeight ?? button.offsetHeight;
      const reveal = profile === "phone" && preference.collapsed ? Math.min(width / 2, Math.max(0, width - 28)) : 0;
      const left = clamp(start.left + dx, bounds.left - reveal, bounds.right - width + reveal);
      const top = clamp(start.top + dy, bounds.top, bounds.bottom - height);
      return { left, top, side: left + width / 2 < (bounds.left + bounds.right) / 2 ? "left" : "right" };
    },
    onChange: setPlacement,
    onCommit: next => {
      const bounds = vaultViewport(safe.current);
      const width = anchor.current?.offsetWidth ?? 0, height = anchor.current?.offsetHeight ?? 0;
      const preference = commitVaultAnchor(profile, next, bounds, width, height);
      saveVaultAnchor(profile, preference); setPreference(preference);
    },
    onPress: closeMenu,
    onRelease: () => measureRef.current(),
  });
  const { pressedRef } = floating;
  useLayoutEffect(() => {
    let frame = 0;
    const measure = (): void => {
      // Default avoidance must not move a target between pointerdown and up.
      if (!anchor.current || pressedRef.current) return;
      const nextProfile = profileNow();
      if (nextProfile !== profile) { setProfile(nextProfile); setPreference(readVaultAnchor(nextProfile)); return; }
      const rect = anchor.current.getBoundingClientRect();
      const isMacTahoe =
        profile === "desktop" &&
        (document.documentElement.dataset.macShell === "tahoe" ||
          document.documentElement.dataset.winShell === "liquid") &&
        !document.documentElement.classList.contains("is-phone");
      /* macOS 桌面一次性迁移：把历史停在右中部的旧默认值（ratio 0.30–0.50 且贴右边）归位到右下角新默认，
         之后用户任何手动拖拽均永久保留。 */
      const migKey = "onethu.vault-anchor.mac-migrated.v1";
      let activePref = preference;
      if (isMacTahoe) {
        try {
          if (!localStorage.getItem(migKey)) {
            localStorage.setItem(migKey, "1");
            const isLegacyMidRight =
              preference.side === "right" &&
              preference.ratio >= 0.28 &&
              preference.ratio <= 0.52 &&
              (typeof preference.xRatio !== "number" || preference.xRatio >= 0.85);
            if (isLegacyMidRight && (typeof preference.xRatio === "number" || preference.ratio !== DEFAULT_VAULT_ANCHOR.ratio)) {
              const resetPref = { ...DEFAULT_VAULT_ANCHOR };
              saveVaultAnchor(profile, resetPref);
              setPreference(resetPref);
              activePref = resetPref;
            }
          }
        } catch {
          /* ignore storage errors */
        }
      }
      /* macOS 桌面默认态停靠右下角：
         - 普通页紧贴刷新钮正上方；
         - 首页白板右侧已有竖向画布工具条（.board-viewport-tools）时，自动并排落在刷新钮左侧底角，绝不漂到「今日待办」上方遮挡卡片；
         - 用户手动拖拽后完全尊重用户位置。 */
      const isDefaultMac =
        isMacTahoe && typeof activePref.xRatio !== "number" && activePref.side === DEFAULT_VAULT_ANCHOR.side && activePref.ratio === DEFAULT_VAULT_ANCHOR.ratio;
      const bounds = vaultViewport(safe.current);
      const obstacles = visibleVaultObstacles();
      let next: Placement;
      const boardToolsEl = isDefaultMac ? document.querySelector<HTMLElement>(".board-viewport-tools") : null;
      const boardToolsRect = boardToolsEl?.getBoundingClientRect();
      const refreshRect = isDefaultMac ? document.querySelector<HTMLElement>(".hard-refresh-fab")?.getBoundingClientRect() : null;
      const rightEdgeBlocked = Boolean(
        boardToolsRect && boardToolsRect.width > 0 && boardToolsRect.height > 0 && boardToolsRect.right >= bounds.right - 96,
      );
      if (isDefaultMac && rightEdgeBlocked && refreshRect && refreshRect.width > 0 && refreshRect.height > 0) {
        next = {
          left: clamp(refreshRect.left - rect.width - 10, bounds.left, bounds.right - rect.width),
          top: clamp(refreshRect.top + (refreshRect.height - rect.height) / 2, bounds.top, bounds.bottom - rect.height),
          side: "right",
        };
      } else {
        const effectivePref: VaultAnchorPreference = isDefaultMac ? { ...activePref, ratio: 0.96 } : activePref;
        next = resolveVaultAnchor({ ...effectivePref, collapsed: profile === "phone" && effectivePref.collapsed && !receiving }, bounds, rect.width, rect.height, obstacles, 8);
      }
      setPlacement(old => old.left === next.left && old.top === next.top && old.side === next.side ? old : next); setReady(true);
    };
    const schedule = (): void => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    measureRef.current = schedule;
    const resize = new ResizeObserver(schedule);
    const observed = new WeakSet<Element>();
    const observeObstacles = (): void => {
      if (anchor.current && !observed.has(anchor.current)) {
        observed.add(anchor.current);
        resize.observe(anchor.current);
      }
      for (const el of document.querySelectorAll(VAULT_OBSTACLES)) {
        if (!observed.has(el)) {
          observed.add(el);
          resize.observe(el);
        }
      }
    };
    const onMutate = (): void => {
      observeObstacles();
      schedule();
    };
    observeObstacles();
    const mutation = new MutationObserver(onMutate);
    mutation.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    /* .board-viewport-tools 等障碍通过 createPortal(..., document.body) 挂载在 .explorer-shell 之外，
       必须同时监听 document.body 直接子节点，否则进入首页后暂存箱不会重算避让，会叠在 100% 按钮上。 */
    mutation.observe(document.body, { childList: true });
    const shell = document.querySelector(".explorer-shell");
    if (shell) mutation.observe(shell, { childList: true, subtree: true });
    measure(); window.addEventListener("resize", schedule); window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule); window.visualViewport?.addEventListener("scroll", schedule);
    return () => { cancelAnimationFrame(frame); resize.disconnect(); mutation.disconnect(); window.removeEventListener("resize", schedule); window.removeEventListener("scroll", schedule, true); window.visualViewport?.removeEventListener("resize", schedule); window.visualViewport?.removeEventListener("scroll", schedule); };
  }, [profile, preference, anchor, pressedRef, receiving]);
  const reset = (): void => { const next = { ...DEFAULT_VAULT_ANCHOR }; saveVaultAnchor(profile, next); setPreference(next); };
  return { ...floating, safe, placement, ready, moving: floating.dragging, collapsed: profile === "phone" && preference.collapsed && !receiving && !floating.dragging, reset };
}

/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 浮层栈与焦点/滚动契约（所有浮层 + Select 共用唯一真源）
 *
 * 栈里保存各层 id：一次 Esc / 点外只作用于最顶层（模态里开菜单或下拉框时，
 * 按 Esc 只关菜单/下拉，绝不连带关掉外层模态）。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useEffect, useRef, type RefObject } from "react";

const layerStack: string[] = [];

export function layerTop(id: string): boolean {
  return layerStack[layerStack.length - 1] === id;
}

export function useLayer(id: string, open: boolean): void {
  useEffect(() => {
    if (!open) return;
    layerStack.push(id);
    return () => {
      const i = layerStack.lastIndexOf(id);
      if (i >= 0) layerStack.splice(i, 1);
    };
  }, [id, open]);
}

/** Esc 关闭：捕获阶段 + 栈顶判定 */
export function useEscape(open: boolean, id: string, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || !layerTop(id)) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, id, onClose]);
}

/**
 * 点外面即关（捕获阶段 pointerdown）。
 * 可传 ignore（触发元素或 ref）：点在触发器上交由触发器自身决定切换，避免"先关又立刻重开"。
 */
export function useDismiss(
  open: boolean,
  id: string,
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  ignore?: HTMLElement | RefObject<HTMLElement | null> | null,
): void {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent): void => {
      if (!layerTop(id)) return;
      if (!(e.target instanceof Node)) return;
      const el = ref.current;
      if (el && el.contains(e.target)) return;
      const ignored = ignore && "current" in ignore ? ignore.current : ignore;
      if (ignored && ignored.contains(e.target)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, id, ref, onClose, ignore]);
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
}

/** 焦点契约：打开时把焦点送进浮层（保留已有内部焦点），关闭时归还给触发元素 */
export function useLayerFocus(open: boolean, ref: RefObject<HTMLElement | null>, trap?: boolean, layerId?: string): void {
  const owner = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const el = ref.current;
    if (!el) return;
    const active = document.activeElement;
    owner.current = active instanceof HTMLElement ? active : null;
    if (!el.contains(active)) el.focus({ preventScroll: true });
    return () => {
      const back = owner.current;
      const node = ref.current;
      owner.current = null;
      if (!back || !back.isConnected) return;
      if (node && !node.contains(document.activeElement)) return;
      back.focus({ preventScroll: true });
    };
  }, [open, ref]);

  useEffect(() => {
    if (!open || !trap) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Tab" || (layerId && !layerTop(layerId))) return;
      const el = ref.current;
      if (!el) return;
      const list = focusables(el);
      if (list.length === 0) {
        e.preventDefault();
        el.focus({ preventScroll: true });
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !el.contains(active))) {
        e.preventDefault();
        last.focus();
        return;
      }
      if (!e.shiftKey && (active === last || !el.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, ref, trap, layerId]);
}

/* 模态族打开时锁文档滚动：计数叠加，最外层关闭才解锁。走根节点上的类，不写内联样式。 */
let lockCount = 0;

export function useScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    lockCount += 1;
    document.documentElement.classList.toggle("og-scroll-lock", true);
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) document.documentElement.classList.toggle("og-scroll-lock", false);
    };
  }, [active]);
}

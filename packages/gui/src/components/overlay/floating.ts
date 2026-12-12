/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 锚定浮层落位引擎（Menu / ContextMenu / Popover / Tooltip / Select 共用）
 *
 * 优先方向 → 放不下翻转到对面 → 四边夹紧 → 给出可用 maxHeight。
 * 关键不变量：
 *   1. 测量自身布局盒（offsetWidth/Height），不受入场 transform 污染；
 *   2. 退场相位（open=false 但 mounted=true）期间保留最后一次坐标，绝不清空导致退场跳闪；
 *   3. 节点自身尺寸变化由 ResizeObserver 触发重算，不再用无依赖 useLayoutEffect 空转。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { cx, one } from "../kit.js";

/** 锚定族（Menu / ContextMenu / Popover / Tooltip）退场：与 --og-dur-2（200ms）同源 */
export const EXIT_FLOAT_MS = 200;

export type OverlaySide = "top" | "bottom" | "left" | "right";
export type OverlayAlign = "start" | "center" | "end";

/** 锚点矩形：与 DOMRect 结构兼容（ContextMenu 用坐标合成零尺寸矩形） */
export interface RectLike {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/** 锚点：元素、实测矩形，或 null（无锚点时落在视口左上角并夹紧） */
export type OverlayAnchor = HTMLElement | RectLike | null | undefined;

export interface Placement {
  top: number;
  left: number;
  maxHeight: number;
  /** 实际用上的方向（可能被翻转），决定浮层从哪一角展开 */
  side: OverlaySide;
}

/** 离视口四边的最少留白（= --og-space-2） */
const EDGE_MARGIN = 8;
/** 浮层与锚点之间的缝（= --og-space-1） */
const ANCHOR_GAP = 4;

const OPPOSITE: Record<OverlaySide, OverlaySide> = { top: "bottom", bottom: "top", left: "right", right: "left" };
const POINT_RECT: RectLike = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };

export function rectOf(anchor: OverlayAnchor): RectLike {
  if (!anchor) return POINT_RECT;
  if (typeof Element !== "undefined" && anchor instanceof Element) return anchor.getBoundingClientRect();
  return anchor as RectLike;
}

/** 唯一允许的内联样式：浮层几何。带它的节点必须标 data-og-dynamic="overlay" */
export function dynamicStyle(p: Placement | null, minWidth?: number): CSSProperties | undefined {
  if (!p) return undefined;
  return minWidth !== undefined
    ? { top: p.top, left: p.left, maxHeight: p.maxHeight, minWidth }
    : { top: p.top, left: p.left, maxHeight: p.maxHeight };
}

/** 落位：优先 side，放不下翻到对面，最后四边夹紧并给出可用的 maxHeight */
export function placeFixed(rect: RectLike, w: number, h: number, prefer: OverlaySide, align: OverlayAlign): Placement {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const room: Record<OverlaySide, number> = {
    top: rect.top - ANCHOR_GAP - EDGE_MARGIN,
    bottom: vh - rect.bottom - ANCHOR_GAP - EDGE_MARGIN,
    left: rect.left - ANCHOR_GAP - EDGE_MARGIN,
    right: vw - rect.right - ANCHOR_GAP - EDGE_MARGIN,
  };
  const vertical = prefer === "top" || prefer === "bottom";
  const need = vertical ? h : w;
  let side: OverlaySide = prefer;
  if (room[side] < need && room[OPPOSITE[side]] > room[side]) side = OPPOSITE[side];

  const maxHeight = vertical ? Math.max(Math.min(room[side], vh - EDGE_MARGIN * 2), 0) : vh - EDGE_MARGIN * 2;
  const height = Math.min(h, maxHeight);
  const width = Math.min(w, vw - EDGE_MARGIN * 2);

  let top: number;
  let left: number;
  if (side === "bottom" || side === "top") {
    top = side === "bottom" ? rect.bottom + ANCHOR_GAP : rect.top - ANCHOR_GAP - height;
    left = align === "center"
      ? rect.left + rect.width / 2 - width / 2
      : align === "end"
        ? rect.right - width
        : rect.left;
  } else {
    left = side === "right" ? rect.right + ANCHOR_GAP : rect.left - ANCHOR_GAP - width;
    top = align === "start"
      ? rect.top
      : align === "end"
        ? rect.bottom - height
        : rect.top + rect.height / 2 - height / 2;
  }

  top = Math.max(EDGE_MARGIN, Math.min(top, Math.max(EDGE_MARGIN, vh - height - EDGE_MARGIN)));
  left = Math.max(EDGE_MARGIN, Math.min(left, Math.max(EDGE_MARGIN, vw - width - EDGE_MARGIN)));
  return { top: Math.round(top), left: Math.round(left), maxHeight: Math.round(maxHeight), side };
}

export interface FloatingOptions {
  open: boolean;
  /** 退场相位是否仍挂载：退场期间保留最后坐标，卸载后才清零 */
  mounted?: boolean;
  anchor: OverlayAnchor;
  side: OverlaySide;
  align: OverlayAlign;
  /** 内容尺寸会变的东西（items 等）：变了要重新落位 */
  dep?: unknown;
}

/** 锚定落位：量浮层自身尺寸 → 算坐标 → 跟随滚动/缩放/内容尺寸重算 */
export function useFloating(opts: FloatingOptions): { ref: RefObject<HTMLDivElement | null>; placement: Placement | null } {
  const { open, mounted = open, anchor, side, align, dep } = opts;
  const ref = useRef<HTMLDivElement | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);

  const compute = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const next = placeFixed(rectOf(anchor), el.offsetWidth, el.offsetHeight, side, align);
    setPlacement((prev) =>
      prev && prev.top === next.top && prev.left === next.left && prev.maxHeight === next.maxHeight && prev.side === next.side
        ? prev
        : next,
    );
  }, [anchor, side, align]);

  useLayoutEffect(() => {
    if (!open) {
      if (!mounted) setPlacement(null);
      return;
    }
    if (mounted) compute();
  }, [open, mounted, compute, dep]);

  useEffect(() => {
    if (!open || !mounted) return;
    const onMove = (): void => compute();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    const el = ref.current;
    const ro = el && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => compute()) : null;
    if (ro && el) ro.observe(el);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      ro?.disconnect();
    };
  }, [open, mounted, compute]);

  return { ref, placement };
}

/** 浮层类名：定位壳（og-floating）+ 皮肤（og-float / og-tooltip）+ 状态 */
export function floatingClass(p: {
  skin: "float" | "tooltip";
  side?: OverlaySide;
  placed: boolean;
  closing?: boolean;
  className?: string;
}): string {
  return cx(
    one("floating").state("placed", p.placed).toString(),
    one(p.skin).variant(p.side).state("closing", p.closing).toString(),
    p.className,
  );
}

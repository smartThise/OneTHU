import { useLocale as useUiLocale } from "../../i18n/index.js";
/**
 * 手机全屏抽屉的下拉收起把手（两态：全屏 ⟷ 拉下去关闭）。
 *
 * 自写 pointer 事件（Chromium 96 兼容，零主线程回流）：
 *  - 打开即占满全屏，不再卡在 60vh 半屏中间态；
 *  - 按住把手往下拖时，整个面板用 GPU translate3d(0, dy, 0) 1:1 跟手滑下；
 *  - 松手超过自然阈值或向下轻甩 → 沿当前位置顺滑滑出底部并触发 onDismiss；
 *  - 未达阈值 → 弹性回弹到全屏顶部。
 *
 * 使用方：TabDrawer / OneGoSheet / OnePageSurface（OnePage）的手机分支共用一份。
 */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { haptic } from "../../lib/haptics.js";

/** 向下轻甩速度阈值（px/ms） */
const FLING_VY = 0.35;
/** 触发下拉关闭的最小甩动位移（px） */
const FLING_MIN_DY = 24;
/** 拖拉滑出底部动画时长（ms），与 --og-dur-2 对齐 */
const DISMISS_MS = 190;

export interface SheetGripProps {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
}

export interface SheetDrag {
  /** 跟手里的即时下拉偏移（px）；0 = 静息全屏 */
  dragY: number;
  /** 本次手势正在拖把手 */
  dragging: boolean;
  /** 正在播放下拉收起滑出动画 */
  dismissing: boolean;
  /** 直接贴到 sheet 元素的 transform 样式（无手势时为 undefined） */
  style: CSSProperties | undefined;
  /** 摊在把手元素上的处理器 */
  gripProps: SheetGripProps;
}

export function useSheetDrag(
  sheetRef: { current: HTMLElement | null },
  opts: { id: string; onDismiss?: () => void },
): SheetDrag {
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const st = useRef<{ y0: number; lastY: number; lastT: number; vy: number; pointerId: number } | null>(null);
  const dismissTimer = useRef<number | null>(null);
  const onDismissRef = useRef(opts.onDismiss);
  onDismissRef.current = opts.onDismiss;

  useEffect(() => () => {
    if (dismissTimer.current !== null) window.clearTimeout(dismissTimer.current);
  }, []);

  const triggerDismiss = (): void => {
    const dismiss = onDismissRef.current;
    if (!dismiss) {
      setDragY(0);
      setDismissing(false);
      return;
    }
    if (dismissTimer.current !== null) window.clearTimeout(dismissTimer.current);
    setDragging(false);
    setDismissing(true);
    haptic("tick");
    dismissTimer.current = window.setTimeout(() => {
      dismissTimer.current = null;
      setDismissing(false);
      setDragY(0);
      dismiss();
    }, DISMISS_MS);
  };

  const down = (e: ReactPointerEvent<HTMLElement>): void => {
    if (dismissing) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!sheetRef.current) return;
    st.current = {
      y0: e.clientY,
      lastY: e.clientY,
      lastT: performance.now(),
      vy: 0,
      pointerId: e.pointerId,
    };
    setDragging(true);
    setDragY(0);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* 捕获失败也能拖：松手/cancel 仍会到 currentTarget */
    }
  };

  const move = (e: ReactPointerEvent<HTMLElement>): void => {
    const d = st.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const now = performance.now();
    const dt = now - d.lastT;
    if (dt > 0) {
      const inst = (e.clientY - d.lastY) / dt;
      d.vy = d.vy * 0.55 + inst * 0.45;
    }
    d.lastY = e.clientY;
    d.lastT = now;
    const dy = Math.max(0, e.clientY - d.y0);
    setDragY(Math.round(dy));
  };

  const finish = (e: ReactPointerEvent<HTMLElement>): void => {
    const d = st.current;
    if (!d || d.pointerId !== e.pointerId) return;
    st.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    const sheetH = sheetRef.current?.getBoundingClientRect().height || window.innerHeight;
    const dy = Math.max(0, d.lastY - d.y0);
    const shouldDismiss =
      Boolean(onDismissRef.current) &&
      (dy >= Math.min(130, sheetH * 0.2) || (d.vy >= FLING_VY && dy >= FLING_MIN_DY));
    if (shouldDismiss) {
      triggerDismiss();
      return;
    }
    setDragging(false);
    setDragY(0);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>): void => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      triggerDismiss();
    }
  };

  const style: CSSProperties | undefined = dismissing
    ? { transform: "translate3d(0, 100%, 0)" }
    : dragging || dragY > 0
      ? { transform: `translate3d(0, ${dragY}px, 0)` }
      : undefined;

  const gripProps: SheetGripProps = {
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: finish,
    onPointerCancel: finish,
    onKeyDown,
  };
  return { dragY, dragging, dismissing, style, gripProps };
}

/** 44px 触目标的把手：横条 + 中间小把手 pill，摊 useSheetDrag 的 gripProps。 */
export function PhoneSheetGrip({
  label,
  gripProps,
  dragging = false,
}: {
  label: string;
  gripProps: SheetGripProps;
  dragging?: boolean;
}): ReactNode {
  const uiLocale = useUiLocale();
  void uiLocale;

  return (
    <div
      className={"ex-sheet-grip" + (dragging ? " is-drag" : "")}
      role="button"
      aria-label={label}
      tabIndex={0}
      {...gripProps}
    >
      <i className="ex-sheet-grip-pill" aria-hidden="true" />
    </div>
  );
}

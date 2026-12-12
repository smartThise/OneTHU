/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 气泡与浮层面板（Tooltip / Popover）
 *
 * 共用 floating 落位引擎与 layer 栈；Tooltip 补齐 aria-describedby、触屏防滞留与
 * portal 作用域透传；Popover 补齐 start/center/end 三档对齐与平滑退场。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useOneGUILocale } from "../../locale.js";
import { useExitPhase } from "../exit.js";
import { baseDomProps, cx, one, scopeProps, type OneBase } from "../kit.js";
import {
  EXIT_FLOAT_MS, dynamicStyle, floatingClass, useFloating,
  type OverlayAlign, type OverlayAnchor, type OverlaySide,
} from "./floating.js";
import { useDismiss, useEscape, useLayer, useLayerFocus } from "./layer.js";

/** Tooltip 出现的延迟：悬浮不该立刻弹，会变成噪声 */
export const TOOLTIP_DELAY_MS = 320;
const EXIT_TOOLTIP_MS = 140;

/* ── Tooltip ────────────────────────────────────────────────────────────── */

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: OverlaySide;
  /** 悬浮多久才显示（默认 TOOLTIP_DELAY_MS） */
  delay?: number;
  scope?: string;
  className?: string;
  id?: string;
}

/** 提示气泡：悬浮 / 聚焦后延迟出现，Esc、移开、失焦即消失；不吃指针，触摸不滞留 */
export function Tooltip({ content, children, side = "top", delay = TOOLTIP_DELAY_MS, scope, className, id }: TooltipProps): ReactNode {
  const [open, setOpen] = useState(false);
  const { mounted, closing } = useExitPhase(open, EXIT_TOOLTIP_MS);
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const timer = useRef<number | null>(null);
  const layerId = useId();
  const autoTipId = useId();
  const tipId = id ?? autoTipId;
  const { ref, placement } = useFloating({ open, mounted, anchor: hostRef.current, side, align: "center" });

  const clear = useCallback((): void => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const show = useCallback((): void => {
    if (timer.current !== null) return;
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setOpen(true);
    }, delay);
  }, [delay]);
  const hide = useCallback((): void => {
    clear();
    setOpen(false);
  }, [clear]);

  useEffect(() => clear, [clear]);
  useLayer(layerId, open);
  useEscape(open, layerId, hide);

  const hasContent = content !== undefined && content !== null;

  return (
    <>
      <span
        ref={hostRef}
        className={cx("og-tooltip-anchor", className)}
        aria-describedby={open && hasContent ? tipId : undefined}
        onPointerEnter={(e) => {
          if (e.pointerType !== "touch") show();
        }}
        onPointerLeave={hide}
        onFocus={show}
        onBlur={hide}
        onKeyDown={(e) => {
          if (e.key === "Escape") hide();
        }}
      >
        {children}
      </span>
      {mounted && hasContent && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={ref}
              id={tipId}
              {...scopeProps(scope)}
              className={floatingClass({ skin: "tooltip", side: placement?.side, placed: Boolean(placement), closing })}
              role="tooltip"
              data-og-dynamic="overlay"
              style={dynamicStyle(placement)}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/* ── Popover ────────────────────────────────────────────────────────────── */

export interface PopoverProps extends Omit<OneBase, "size"> {
  open: boolean;
  onClose: () => void;
  anchor: OverlayAnchor;
  children?: ReactNode;
  side?: OverlaySide;
  align?: OverlayAlign;
  label?: string;
}

/** 锚定浮层：内容自己管，壳提供浮层面 + 落位 + 点外面 / Esc 关闭 */
export function Popover({
  open, onClose, anchor, children, side = "bottom", align = "start", label, scope, className, ...rest
}: PopoverProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const { mounted, closing } = useExitPhase(open, EXIT_FLOAT_MS);
  const layerId = useId();
  const { ref, placement } = useFloating({ open, mounted, anchor, side, align });

  useLayer(layerId, open);
  useEscape(open, layerId, onClose);
  useDismiss(open, layerId, ref, onClose);
  useLayerFocus(open && mounted, ref);

  if (!mounted || typeof document === "undefined") return null;
  const domAttrs = baseDomProps(rest as Record<string, unknown>, { omitScope: true, omitAriaLabel: true });
  return createPortal(
    <div
      ref={ref}
      {...domAttrs}
      {...scopeProps(scope)}
      className={cx(
        floatingClass({ skin: "float", side: placement?.side, placed: Boolean(placement), closing }),
        one("popover").toString(),
        className,
      )}
      role="dialog"
      aria-label={rest["aria-label"] ?? label ?? guiText("gui.overlay.popover")}
      tabIndex={-1}
      data-og-dynamic="overlay"
      style={dynamicStyle(placement)}
    >
      {children}
    </div>,
    document.body,
  );
}

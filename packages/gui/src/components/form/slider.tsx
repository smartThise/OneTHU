/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 滑条族（Slider / RangeSlider）
 *
 * 修复：
 *   - 配合 CSS 补齐单滑条填充宽度（此前 --og-c-slider-pos 未被 .og-slider-fill 读取）；
 *   - pointer capture 落在轨道 currentTarget 上（而非冒泡子元素 e.target）；
 *   - 步进量化消除浮点漂移（如 step=0.1 的 0.30000000000000004）；
 *   - RangeSlider 补齐双滑块完整键盘操控、format 格式化、is-dragging 状态与越界交错追踪。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useCallback, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useOneGUILocale } from "../../locale.js";
import { baseDomProps, cx, one, type OneBase } from "../kit.js";

function snapStep(n: number, min: number, max: number, step: number): number {
  const raw = Math.round((n - min) / step) * step + min;
  const clamped = Math.max(min, Math.min(max, raw));
  const decimals = (String(step).split(".")[1] ?? "").length;
  return decimals > 0 ? Number(clamped.toFixed(decimals)) : clamped;
}

function useSliderPercent(min: number, max: number) {
  return useCallback((n: number): string => {
    const ratio = max === min ? 0 : (n - min) / (max - min);
    return `${Math.max(0, Math.min(1, ratio)) * 100}%`;
  }, [min, max]);
}

function keyDelta(key: string, current: number, min: number, max: number, step: number): number | undefined {
  const big = step * 10;
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return current + step;
    case "ArrowLeft":
    case "ArrowDown":
      return current - step;
    case "PageUp":
      return current + big;
    case "PageDown":
      return current - big;
    case "Home":
      return min;
    case "End":
      return max;
    default:
      return undefined;
  }
}

/* ── Slider ──────────────────────────────────────────────────────────── */

export interface SliderProps extends OneBase {
  value?: number;
  defaultValue?: number;
  onChange?: (value: number) => void;
  /** 松手时回调（只在提交点触发，用于落盘/请求） */
  onCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  showValue?: boolean;
  format?: (value: number) => string;
}

export function Slider({
  value, defaultValue, onChange, onCommit, min = 0, max = 100, step = 1,
  disabled, showValue, format, className, ...base
}: SliderProps): ReactNode {
  const [inner, setInner] = useState(defaultValue ?? min);
  const current = value ?? inner;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const pct = useSliderPercent(min, max);
  const pos = pct(current);

  const commit = useCallback((n: number, final: boolean) => {
    const v = snapStep(n, min, max, step);
    if (value === undefined) setInner(v);
    onChange?.(v);
    if (final) onCommit?.(v);
  }, [min, max, step, value, onChange, onCommit]);

  const fromEvent = useCallback((clientX: number, final: boolean) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const ratio = (clientX - rect.left) / rect.width;
    commit(min + ratio * (max - min), final);
  }, [commit, min, max]);

  return (
    <div
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx(one("slider").state("disabled", disabled).state("dragging", dragging).toString(), className)}
    >
      <div
        ref={trackRef}
        className="og-slider-track"
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDragging(true);
          fromEvent(e.clientX, false);
        }}
        onPointerMove={(e) => { if (dragging && !disabled) fromEvent(e.clientX, false); }}
        onPointerUp={(e) => { if (!dragging) return; setDragging(false); fromEvent(e.clientX, true); }}
        onPointerCancel={() => setDragging(false)}
      >
        <span
          className="og-slider-fill"
          data-og-dynamic="slider"
          style={{ ["--og-c-slider-pos" as string]: pos } as CSSProperties}
        />
        <span
          className={cx("og-slider-thumb", dragging && "is-dragging")}
          data-og-dynamic="slider"
          style={{ ["--og-c-slider-pos" as string]: pos } as CSSProperties}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={current}
          aria-valuetext={format ? format(current) : undefined}
          aria-label={base["aria-label"]}
          aria-disabled={disabled || undefined}
          onKeyDown={(e) => {
            if (disabled) return;
            const next = keyDelta(e.key, current, min, max, step);
            if (next !== undefined) {
              e.preventDefault();
              commit(next, true);
            }
          }}
        />
      </div>
      {showValue ? <span className="og-slider-value">{format ? format(current) : current}</span> : null}
    </div>
  );
}

/* ── RangeSlider ─────────────────────────────────────────────────────── */

export interface RangeSliderProps extends Omit<SliderProps, "value" | "defaultValue" | "onChange" | "onCommit"> {
  value?: [number, number];
  defaultValue?: [number, number];
  onChange?: (value: [number, number]) => void;
  onCommit?: (value: [number, number]) => void;
}

export function RangeSlider({
  value, defaultValue, onChange, onCommit, min = 0, max = 100, step = 1,
  disabled, showValue, format, className, ...base
}: RangeSliderProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const [inner, setInner] = useState<[number, number]>(defaultValue ?? [min, max]);
  const [a, b] = value ?? inner;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<"a" | "b" | null>(null);
  const pct = useSliderPercent(min, max);

  const commit = useCallback((next: [number, number], final: boolean, dragged?: "a" | "b"): "a" | "b" | undefined => {
    let x = snapStep(next[0], min, max, step);
    let y = snapStep(next[1], min, max, step);
    let nextActive = dragged;
    if (x > y) {
      [x, y] = [y, x];
      if (nextActive) nextActive = nextActive === "a" ? "b" : "a";
    }
    if (value === undefined) setInner([x, y]);
    onChange?.([x, y]);
    if (final) onCommit?.([x, y]);
    return nextActive;
  }, [min, max, step, value, onChange, onCommit]);

  const fromEvent = useCallback((clientX: number): number => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return min;
    return min + ((clientX - rect.left) / rect.width) * (max - min);
  }, [min, max]);

  const pick = useCallback((n: number): "a" | "b" => (Math.abs(n - a) <= Math.abs(n - b) ? "a" : "b"), [a, b]);

  const onThumbKey = (which: "a" | "b") => (e: React.KeyboardEvent): void => {
    if (disabled) return;
    const cur = which === "a" ? a : b;
    const next = keyDelta(e.key, cur, min, max, step);
    if (next === undefined) return;
    e.preventDefault();
    commit(which === "a" ? [next, b] : [a, next], true);
  };

  return (
    <div
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx(one("slider").variant("range").state("disabled", disabled).state("dragging", active !== null).toString(), className)}
    >
      <div
        ref={trackRef}
        className="og-slider-track"
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          const n = fromEvent(e.clientX);
          const which = pick(n);
          const flipped = commit(which === "a" ? [n, b] : [a, n], false, which);
          setActive(flipped ?? which);
        }}
        onPointerMove={(e) => {
          if (!active || disabled) return;
          const n = fromEvent(e.clientX);
          const flipped = commit(active === "a" ? [n, b] : [a, n], false, active);
          if (flipped && flipped !== active) setActive(flipped);
        }}
        onPointerUp={(e) => {
          if (!active) return;
          const n = fromEvent(e.clientX);
          commit(active === "a" ? [n, b] : [a, n], true, active);
          setActive(null);
        }}
        onPointerCancel={() => setActive(null)}
      >
        <span
          className="og-slider-fill"
          data-og-dynamic="slider"
          style={{ ["--og-c-slider-pos-a" as string]: pct(a), ["--og-c-slider-pos-b" as string]: pct(b) } as CSSProperties}
        />
        <span
          className={cx("og-slider-thumb", active === "a" && "is-dragging")}
          data-og-dynamic="slider"
          style={{ ["--og-c-slider-pos" as string]: pct(a) } as CSSProperties}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-valuemin={min}
          aria-valuemax={b}
          aria-valuenow={a}
          aria-valuetext={format ? format(a) : undefined}
          aria-label={guiText("gui.range.lower")}
          aria-disabled={disabled || undefined}
          onKeyDown={onThumbKey("a")}
        />
        <span
          className={cx("og-slider-thumb", active === "b" && "is-dragging")}
          data-og-dynamic="slider"
          style={{ ["--og-c-slider-pos" as string]: pct(b) } as CSSProperties}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-valuemin={a}
          aria-valuemax={max}
          aria-valuenow={b}
          aria-valuetext={format ? format(b) : undefined}
          aria-label={guiText("gui.range.upper")}
          aria-disabled={disabled || undefined}
          onKeyDown={onThumbKey("b")}
        />
      </div>
      {showValue ? (
        <span className="og-slider-value">
          {format ? `${format(a)}–${format(b)}` : `${a}–${b}`}
        </span>
      ) : null}
    </div>
  );
}

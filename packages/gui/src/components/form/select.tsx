/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 自绘单选下拉（Select）
 *
 * 原生 <select> 弹层无法跟随深色与玻璃皮肤，统一由 combobox + portal listbox 承担：
 *   · 接入 OneGUI 共享浮层栈（useLayer / useEscape / useDismiss）：模态内按 Esc 只关下拉；
 *   · 端形态跟随 OneGUI platform 轴（不再组件内重复 matchMedia）；
 *   · 桌面锚定浮层自动上下翻转与视口夹紧，手机切换底部选择面板；
 *   · 完整键盘语义（↑↓ / Home / End 跳过禁用项 / Enter / Space / Esc / 首字跳选）；
 *   · children 仍兼容 <option> / <optgroup>，调用方零改动。
 * ══════════════════════════════════════════════════════════════════════════ */
import {
  Children, Fragment, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useAxes } from "../../pipeline/react.js";
import { IconChevronDown } from "../icons.js";
import { baseDomProps, cx, scopeProps, type OGSize, type OneBase } from "../kit.js";
import { useDismiss, useEscape, useLayer, useScrollLock } from "../overlay/layer.js";
import { InputShell, useFieldContext } from "./field.js";

export interface SelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}

export interface SelectProps extends OneBase {
  /** 兼容原生 select 的 number；onChange 一律回 string */
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (value: string) => void;
  options?: SelectOption[];
  children?: ReactNode;
  placeholder?: string;
  size?: OGSize;
  disabled?: boolean;
  invalid?: boolean;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}

interface SelectEntry {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  group?: ReactNode;
}

/** 从 <option>/<optgroup> 子节点读出扁平选项；分组标签随第一项携带。 */
function flattenSelectChildren(children: ReactNode): SelectEntry[] {
  const out: SelectEntry[] = [];
  const text = (node: ReactNode): string => {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(text).join("");
    return "";
  };
  const visit = (nodes: ReactNode, group?: ReactNode): void => {
    Children.forEach(nodes, (node) => {
      if (!isValidElement(node)) return;
      const props = node.props as Record<string, unknown>;
      if (node.type === Fragment) { visit(props.children as ReactNode, group); return; }
      if (node.type === "optgroup") { visit(props.children as ReactNode, props.label as ReactNode); return; }
      if (node.type !== "option") return;
      const label = props.children as ReactNode;
      const value = props.value !== undefined ? String(props.value) : text(label);
      out.push({ value, label: label ?? value, disabled: Boolean(props.disabled), group });
    });
  };
  visit(children);
  return out;
}

function nextEnabled(entries: readonly SelectEntry[], from: number, dir: 1 | -1): number {
  const n = entries.length;
  if (n === 0) return -1;
  let i = from;
  for (let k = 0; k < n; k += 1) {
    i = (i + dir + n) % n;
    if (!entries[i]?.disabled) return i;
  }
  return -1;
}

export function Select({
  id, value, defaultValue, onChange, options, children, placeholder, size = "md",
  disabled, invalid, scope, className, "aria-labelledby": ariaLabelledBy, ...base
}: SelectProps): ReactNode {
  const field = useFieldContext();
  const autoId = useId();
  const layerId = useId();
  const triggerId = id ?? field?.controlId ?? `og-select-${autoId}`;
  const listId = `${triggerId}-list`;
  const isInvalid = invalid ?? field?.invalid ?? false;
  const phone = useAxes().platform === "mobile";

  const entries: SelectEntry[] = options
    ? options.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled }))
    : flattenSelectChildren(children);

  const [inner, setInner] = useState<string>(() => {
    if (defaultValue !== undefined) return String(defaultValue);
    return entries.find((e) => !e.disabled)?.value ?? "";
  });
  const current = value !== undefined ? String(value) : inner;
  const selected = entries.find((e) => e.value === current) ?? null;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const close = useCallback((focus = false): void => {
    setOpen(false);
    setPos(null);
    if (focus) triggerRef.current?.focus();
  }, []);

  const closeWithFocus = useCallback((): void => close(true), [close]);
  const closeWithoutFocus = useCallback((): void => close(false), [close]);

  const choose = useCallback((entry: SelectEntry): void => {
    if (entry.disabled) return;
    if (value === undefined) setInner(entry.value);
    onChange?.(entry.value);
    close(true);
  }, [close, onChange, value]);

  /* 接入 OneGUI 统一浮层栈：Esc 只关顶层 Select，点外部关闭（排除触发器本身） */
  useLayer(layerId, open);
  useEscape(open, layerId, closeWithFocus);
  useDismiss(open && !phone, layerId, popRef, closeWithoutFocus, triggerRef);
  useScrollLock(open && phone);

  /* 桌面浮层位置：以输入壳矩形为准（与外框左右边精确对齐），空间不足时翻到上方；宽度至少与控件同宽。 */
  const measureDesktop = useCallback((): void => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const box = trigger.closest<HTMLElement>(".og-input") ?? trigger;
    const rect = box.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const estimated = Math.min(280, Math.max(44, entries.length * 36 + 16));
    const flip = below < Math.min(estimated, 180) && above > below;
    const maxHeight = Math.max(120, Math.min(320, flip ? above : below));
    const width = Math.min(window.innerWidth - margin * 2, Math.max(rect.width, 160));
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    const popH = Math.min(popRef.current?.offsetHeight || estimated, maxHeight);
    const top = flip ? Math.max(margin, rect.top - gap - popH) : Math.min(window.innerHeight - margin - 80, rect.bottom + gap);
    setPos({ left: Math.round(left), top: Math.round(top), width: Math.round(width), maxHeight: Math.round(maxHeight) });
  }, [entries.length]);

  useLayoutEffect(() => {
    if (!open || phone) return;
    measureDesktop();
  }, [open, phone, measureDesktop]);

  useEffect(() => {
    if (!open || phone) return;
    const onMove = (): void => measureDesktop();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, phone, measureDesktop]);

  useEffect(() => {
    if (!open) return;
    optionRefs.current[active]?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  const toggleOpen = (): void => {
    if (disabled) return;
    if (open) {
      close(false);
      return;
    }
    const idx = entries.findIndex((e) => e.value === current && !e.disabled);
    setActive(idx >= 0 ? idx : Math.max(0, nextEnabled(entries, -1, 1)));
    setOpen(true);
  };

  const onTriggerKey = (e: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { toggleOpen(); return; }
      const next = nextEnabled(entries, active, e.key === "ArrowDown" ? 1 : -1);
      if (next >= 0) setActive(next);
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      if (!open) return;
      e.preventDefault();
      const next = e.key === "Home" ? nextEnabled(entries, -1, 1) : nextEnabled(entries, 0, -1);
      if (next >= 0) setActive(next);
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!open) { toggleOpen(); return; }
      const entry = entries[active];
      if (entry) choose(entry);
      return;
    }
    if (e.key === "Tab" && open) {
      close(false);
      return;
    }
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const char = e.key.toLowerCase();
      const idx = entries.findIndex((entry) => {
        if (entry.disabled) return false;
        const raw = typeof entry.label === "string" || typeof entry.label === "number" ? String(entry.label) : "";
        return raw.toLowerCase().startsWith(char);
      });
      if (idx >= 0) {
        e.preventDefault();
        if (!open) setOpen(true);
        setActive(idx);
      }
    }
  };

  const optionsList = (): ReactNode => {
    let group: ReactNode | undefined;
    return entries.map((entry, i) => {
      const header = entry.group !== undefined && entry.group !== group ? entry.group : null;
      group = entry.group;
      return (
        <Fragment key={`${entry.value}-${i}`}>
          {header ? <div className="og-select-group" role="presentation">{header}</div> : null}
          <button
            type="button"
            ref={(node) => { optionRefs.current[i] = node; }}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={entry.value === current}
            aria-disabled={entry.disabled || undefined}
            tabIndex={-1}
            className={cx("og-select-opt", i === active && "is-active")}
            disabled={entry.disabled}
            onPointerDown={(event) => event.preventDefault()}
            onPointerEnter={() => { if (!entry.disabled) setActive(i); }}
            onClick={() => choose(entry)}
          >
            <span className="og-select-opt-label">{entry.label}</span>
            {entry.value === current ? <span className="og-select-opt-check" aria-hidden="true">✓</span> : null}
          </button>
        </Fragment>
      );
    });
  };

  const domAttrs = baseDomProps(base as Record<string, unknown>, { omitScope: true, omitAriaLabel: true });

  return (
    <div {...scopeProps(scope)} className={cx("og-select", className)}>
      <InputShell size={size} invalid={isInvalid} disabled={disabled} focused={open}>
        <button
          ref={triggerRef}
          {...domAttrs}
          type="button"
          id={triggerId}
          role="combobox"
          className="og-select-trigger"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && entries[active] ? `${listId}-${active}` : undefined}
          aria-label={base["aria-label"]}
          aria-labelledby={ariaLabelledBy}
          aria-describedby={field?.describedBy}
          aria-invalid={isInvalid || undefined}
          onClick={toggleOpen}
          onKeyDown={onTriggerKey}
        >
          <span className={cx("og-select-value", !selected && "is-placeholder")}>
            {selected ? selected.label : placeholder ?? ""}
          </span>
        </button>
        <IconChevronDown size="sm" className="og-select-caret" />
      </InputShell>
      {open && !phone && pos && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={popRef}
              id={listId}
              {...scopeProps(scope)}
              className="og-select-pop"
              role="listbox"
              aria-labelledby={triggerId}
              data-og-dynamic="overlay"
              style={{ left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.maxHeight }}
            >
              {optionsList()}
            </div>,
            document.body,
          )
        : null}
      {open && phone && typeof document !== "undefined"
        ? createPortal(
            <>
              <div className="og-select-backdrop" onPointerDown={() => close(false)} />
              <div
                ref={popRef}
                id={listId}
                {...scopeProps(scope)}
                className="og-select-sheet"
                role="listbox"
                aria-labelledby={triggerId}
              >
                <div className="og-select-sheet-handle" aria-hidden="true" />
                <div className="og-select-sheet-list">{optionsList()}</div>
              </div>
            </>,
            document.body,
          )
        : null}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 文本与数值输入（Input / TextArea / SearchField / NumberField）
 *
 * 共用 InputShell：边框、底色、聚焦环、尺寸、只读与无效态全部统一。
 * 修复：
 *   - scope 挂在外壳 InputShell 上（而非深埋在内部 <input>），SearchField 透传 scope；
 *   - NumberField 禁用态同步禁用增减按钮、尺寸随 size 档联动、编辑中允许清空/小数点草稿、
 *     不再把非法 prop（onEnter/invalid/titleAttr 等）泄漏到原生 <input>；
 *   - TextArea 补齐 onEnter/onEscape/maxLength 支持与 autoGrow 关闭复位。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useOneGUILocale } from "../../locale.js";
import { IconSearch } from "../icons.js";
import { baseDomProps, cx, type OGSize, type OneBase } from "../kit.js";
import { InputShell, useFieldContext } from "./field.js";

/* ── Input ───────────────────────────────────────────────────────────── */

export interface InputProps extends OneBase {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  onEnter?: (value: string) => void;
  onEscape?: (value: string) => void;
  onFocusChange?: (focused: boolean) => void;
  placeholder?: string;
  type?: "text" | "password" | "email" | "tel" | "url" | "search" | "number" | "date" | "time";
  size?: OGSize;
  disabled?: boolean;
  readOnly?: boolean;
  invalid?: boolean;
  icon?: ReactNode;
  trailing?: ReactNode;
  name?: string;
  inputMode?: "text" | "numeric" | "decimal" | "tel" | "email" | "url" | "search";
  autoComplete?: string;
  autoFocus?: boolean;
  maxLength?: number;
  min?: string | number;
  max?: string | number;
  spellCheck?: boolean;
  /** 键盘处理：用方法语法声明 —— 参数按双变检查，既接受按具体元素注解的处理器，也能上下文推断 */
  onKeyDown?(e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void;
}

export function Input({
  id, value, defaultValue, onChange, onEnter, onEscape, onFocusChange, placeholder, type = "text", size = "md",
  disabled, readOnly, invalid, icon, trailing, scope, className, name, inputMode, autoComplete, autoFocus, maxLength,
  spellCheck, onKeyDown, min, max, ...base
}: InputProps): ReactNode {
  const field = useFieldContext();
  const [focused, setFocused] = useState(false);
  const isInvalid = invalid ?? field?.invalid ?? false;
  const domAttrs = baseDomProps(base as Record<string, unknown>, { omitScope: true });
  return (
    <InputShell size={size} invalid={isInvalid} disabled={disabled} readOnly={readOnly} focused={focused} scope={scope} className={className}>
      {icon ? <span className="og-input-icon" aria-hidden="true">{icon}</span> : null}
      <input
        {...domAttrs}
        id={id ?? field?.controlId}
        className="og-input-el"
        type={type}
        value={value}
        defaultValue={defaultValue}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        name={name}
        inputMode={inputMode}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        maxLength={maxLength}
        min={min}
        max={max}
        spellCheck={spellCheck}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedBy}
        aria-required={field?.required || undefined}
        onChange={(e) => onChange?.(e.target.value)}
        onFocus={() => { setFocused(true); onFocusChange?.(true); }}
        onBlur={() => { setFocused(false); onFocusChange?.(false); }}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === "Enter") onEnter?.((e.target as HTMLInputElement).value);
          if (e.key === "Escape") onEscape?.((e.target as HTMLInputElement).value);
        }}
      />
      {trailing ? <span className="og-input-icon">{trailing}</span> : null}
    </InputShell>
  );
}

/* ── TextArea ────────────────────────────────────────────────────────── */

export interface TextAreaProps extends Omit<InputProps, "type" | "icon" | "inputMode"> {
  rows?: number;
  autoGrow?: boolean;
  maxRows?: number;
  /** 等宽字体（粘贴 Cookie / JSON / 日志这类"机器文本"用） */
  mono?: boolean;
}

export function TextArea({
  id, value, defaultValue, onChange, onEnter, onEscape, onFocusChange, placeholder, size = "md",
  disabled, readOnly, invalid, rows = 4, autoGrow, maxRows, mono, scope, className, name, autoFocus,
  maxLength, spellCheck, onKeyDown, ...base
}: TextAreaProps): ReactNode {
  const field = useFieldContext();
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const isInvalid = invalid ?? field?.invalid ?? false;
  const domAttrs = baseDomProps(base as Record<string, unknown>, { omitScope: true });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!autoGrow) {
      el.style.height = "";
      return;
    }
    el.style.height = "auto";
    const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
    const maxH = (maxRows ?? 12) * lineHeight;
    el.style.height = `${Math.min(el.scrollHeight, maxH)}px`;
  }, [autoGrow, maxRows, value, defaultValue]);

  return (
    <InputShell
      size={size}
      invalid={isInvalid}
      disabled={disabled}
      readOnly={readOnly}
      focused={focused}
      scope={scope}
      className={cx("og-input--area", mono && "og-input--mono", className)}
    >
      <textarea
        ref={ref}
        {...domAttrs}
        id={id ?? field?.controlId}
        className="og-input-el"
        name={name}
        rows={rows}
        value={value}
        defaultValue={defaultValue}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        autoFocus={autoFocus}
        maxLength={maxLength}
        spellCheck={spellCheck}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedBy}
        aria-required={field?.required || undefined}
        onChange={(e) => onChange?.(e.target.value)}
        onFocus={() => { setFocused(true); onFocusChange?.(true); }}
        onBlur={() => { setFocused(false); onFocusChange?.(false); }}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) onEnter?.(e.currentTarget.value);
          if (e.key === "Escape") onEscape?.(e.currentTarget.value);
        }}
      />
    </InputShell>
  );
}

/* ── SearchField ─────────────────────────────────────────────────────── */

export interface SearchFieldProps extends Omit<InputProps, "type" | "icon"> {
  /** 回车提交（搜索"真正生效"的时机由调用方决定） */
  onSearch?: (value: string) => void;
}

export function SearchField({
  onSearch, onEnter, onEscape, value, defaultValue, onChange, size = "md", scope, className, placeholder, ...rest
}: SearchFieldProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const [inner, setInner] = useState(defaultValue ?? "");
  const controlled = value !== undefined;
  const current = controlled ? value : inner;
  const set = useCallback((v: string) => {
    if (!controlled) setInner(v);
    onChange?.(v);
  }, [controlled, onChange]);
  return (
    <Input
      {...rest}
      scope={scope}
      className={cx("og-input--search", className)}
      size={size}
      value={current}
      placeholder={placeholder ?? guiText("gui.search.placeholder")}
      icon={<IconSearch size="sm" />}
      trailing={current && !rest.disabled && !rest.readOnly ? (
        <button
          type="button"
          className="og-input-clear"
          aria-label={guiText("gui.search.clear")}
          onClick={() => { set(""); onSearch?.(""); }}
        >
          ×
        </button>
      ) : null}
      onChange={set}
      onEnter={(v) => { onSearch?.(v); onEnter?.(v); }}
      onEscape={(v) => { set(""); onEscape?.(v); }}
    />
  );
}

/* ── NumberField ─────────────────────────────────────────────────────── */

export interface NumberFieldProps extends Omit<InputProps, "type" | "onChange" | "value" | "defaultValue" | "icon" | "min" | "max"> {
  value?: number;
  defaultValue?: number;
  onChange?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
}

function roundToStep(n: number, step: number): number {
  const decimals = (String(step).split(".")[1] ?? "").length;
  return decimals > 0 ? Number(n.toFixed(decimals)) : n;
}

export function NumberField({
  id, value, defaultValue, onChange, onEnter, onEscape, onFocusChange, min, max, step = 1, unit,
  scope, className, disabled, readOnly, invalid, size = "md", placeholder, name, autoFocus, onKeyDown, ...base
}: NumberFieldProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const field = useFieldContext();
  const [inner, setInner] = useState(defaultValue ?? 0);
  const controlled = value !== undefined;
  const current = controlled ? value : inner;
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const isInvalid = invalid ?? field?.invalid ?? false;

  const clamp = useCallback((n: number) => {
    let v = roundToStep(n, step);
    if (min !== undefined && v < min) v = min;
    if (max !== undefined && v > max) v = max;
    return v;
  }, [min, max, step]);

  const commit = useCallback((n: number) => {
    if (disabled || readOnly) return;
    const v = clamp(n);
    if (!controlled) setInner(v);
    onChange?.(v);
  }, [clamp, controlled, disabled, onChange, readOnly]);

  const atMin = Boolean(disabled || readOnly || (min !== undefined && current <= min));
  const atMax = Boolean(disabled || readOnly || (max !== undefined && current >= max));
  const domAttrs = baseDomProps(base as Record<string, unknown>, { omitScope: true });

  return (
    <div {...baseDomProps({ scope })} className={cx("og-number", size !== "md" ? `og-number--${size}` : "", className)}>
      <button
        type="button"
        className="og-number-btn"
        aria-label={guiText("gui.number.decrease")}
        disabled={atMin}
        aria-disabled={atMin || undefined}
        onClick={() => { setDraft(null); commit(current - step); }}
      >
        −
      </button>
      <InputShell size={size} invalid={isInvalid} disabled={disabled} readOnly={readOnly} focused={focused}>
        <input
          {...domAttrs}
          id={id ?? field?.controlId}
          className="og-input-el"
          type="number"
          inputMode="decimal"
          name={name}
          placeholder={placeholder}
          autoFocus={autoFocus}
          value={draft !== null ? draft : String(current)}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          readOnly={readOnly}
          aria-invalid={isInvalid || undefined}
          aria-describedby={field?.describedBy}
          onChange={(e) => {
            const raw = e.target.value;
            setDraft(raw);
            const n = Number.parseFloat(raw);
            if (!Number.isNaN(n)) commit(n);
          }}
          onFocus={() => {
            setFocused(true);
            setDraft(String(current));
            onFocusChange?.(true);
          }}
          onBlur={() => {
            setFocused(false);
            if (draft !== null) {
              const n = Number.parseFloat(draft);
              if (!Number.isNaN(n)) commit(n);
              setDraft(null);
            }
            onFocusChange?.(false);
          }}
          onKeyDown={(e) => {
            onKeyDown?.(e);
            if (e.defaultPrevented) return;
            if (e.key === "Enter") {
              const n = Number.parseFloat(e.currentTarget.value);
              if (!Number.isNaN(n)) commit(n);
              setDraft(null);
              onEnter?.(e.currentTarget.value);
            }
            if (e.key === "Escape") {
              setDraft(null);
              onEscape?.(e.currentTarget.value);
            }
          }}
        />
        {unit ? <span className="og-input-icon">{unit}</span> : null}
      </InputShell>
      <button
        type="button"
        className="og-number-btn"
        aria-label={guiText("gui.number.increase")}
        disabled={atMax}
        aria-disabled={atMax || undefined}
        onClick={() => { setDraft(null); commit(current + step); }}
      >
        +
      </button>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 选择件（Checkbox / Radio / RadioGroup / Switch）
 *
 * 修复：
 *   - Checkbox 同步原生 input.indeterminate 属性（此前只有 CSS 视觉假象）；
 *   - RadioGroup 建立真正的 RadioGroupContext，value / onChange / name / disabled
 *     自动下发给组内每个 Radio（同时完全兼容独立受控 <Radio>）；
 *   - 统一透传 OneBase 公共属性并接入 FieldContext。
 * ══════════════════════════════════════════════════════════════════════════ */
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { baseDomProps, cx, one, type OneBase } from "../kit.js";
import { useFieldContext } from "./field.js";

/* ── Checkbox ────────────────────────────────────────────────────────── */

export interface CheckboxProps extends OneBase {
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  onChange?: (checked: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  name?: string;
}

export function Checkbox({
  id, checked, defaultChecked, indeterminate, onChange, label, disabled, name, className, ...base
}: CheckboxProps): ReactNode {
  const [inner, setInner] = useState(defaultChecked ?? false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const on = checked ?? inner;

  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);

  return (
    <label
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx(
        one("check").state("checked", on).state("indeterminate", indeterminate).state("disabled", disabled).toString(),
        className,
      )}
    >
      <span className="og-check-box">
        <input
          ref={inputRef}
          id={id}
          name={name}
          type="checkbox"
          checked={on}
          disabled={disabled}
          aria-label={base["aria-label"]}
          onChange={(e) => {
            if (checked === undefined) setInner(e.target.checked);
            onChange?.(e.target.checked);
          }}
        />
      </span>
      {label !== undefined ? <span className="og-check-label">{label}</span> : null}
    </label>
  );
}

/* ── Radio / RadioGroup ──────────────────────────────────────────────── */

interface RadioGroupContextValue {
  name: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

const RadioGroupContext = createContext<RadioGroupContextValue | null>(null);

export interface RadioProps extends OneBase {
  value: string;
  label?: ReactNode;
  disabled?: boolean;
  checked?: boolean;
  onChange?: (value: string) => void;
  name?: string;
}

export function Radio({ id, value, label, disabled, checked, onChange, name, className, ...base }: RadioProps): ReactNode {
  const group = useContext(RadioGroupContext);
  const isChecked = checked !== undefined ? checked : group ? group.value === value : undefined;
  const isDisabled = disabled ?? group?.disabled;
  const radioName = name ?? group?.name;
  const handleChange = (): void => {
    if (isDisabled) return;
    group?.onChange(value);
    onChange?.(value);
  };
  return (
    <label
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx(
        one("check").variant("radio").state("checked", isChecked).state("disabled", isDisabled).toString(),
        className,
      )}
    >
      <span className="og-check-box">
        <input
          id={id}
          type="radio"
          name={radioName}
          value={value}
          checked={isChecked}
          disabled={isDisabled}
          aria-label={base["aria-label"]}
          onChange={handleChange}
        />
      </span>
      {label !== undefined ? <span className="og-check-label">{label}</span> : null}
    </label>
  );
}

export interface RadioGroupProps extends OneBase {
  value: string;
  onChange: (value: string) => void;
  name?: string;
  disabled?: boolean;
  children: ReactNode;
  direction?: "row" | "column";
}

export function RadioGroup({ value, onChange, name, disabled, children, direction = "column", className, ...base }: RadioGroupProps): ReactNode {
  const autoName = useId();
  const groupName = name ?? `og-rg-${autoName}`;
  const ctx = useMemo<RadioGroupContextValue>(
    () => ({ name: groupName, value, disabled, onChange }),
    [groupName, value, disabled, onChange],
  );
  return (
    <RadioGroupContext.Provider value={ctx}>
      <div
        {...baseDomProps(base as Record<string, unknown>)}
        className={cx("og-radiogroup", direction === "row" ? "og-radiogroup--row" : "", className)}
        role="radiogroup"
      >
        {children}
      </div>
    </RadioGroupContext.Provider>
  );
}

/* ── Switch ──────────────────────────────────────────────────────────── */

export interface SwitchProps extends OneBase {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
}

export function Switch({ id, checked, defaultChecked, onChange, disabled, className, ...base }: SwitchProps): ReactNode {
  const field = useFieldContext();
  const [inner, setInner] = useState(defaultChecked ?? false);
  const on = checked ?? inner;
  const toggle = (): void => {
    if (disabled) return;
    if (checked === undefined) setInner(!on);
    onChange?.(!on);
  };
  return (
    <span
      {...baseDomProps(base as Record<string, unknown>)}
      id={id ?? field?.controlId}
      className={cx(one("switch").state("checked", on).state("disabled", disabled).toString(), className)}
      role="switch"
      aria-checked={on}
      aria-disabled={disabled || undefined}
      aria-describedby={field?.describedBy}
      tabIndex={disabled ? -1 : 0}
      onClick={toggle}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          toggle();
        }
      }}
    >
      <span className="og-switch-thumb" />
    </span>
  );
}

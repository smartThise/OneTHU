/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 表单字段与共享输入壳（Field / InputShell）
 *
 * Field 通过 FieldContext 自动把唯一 id、aria-describedby 与 invalid 态传递给子控件：
 * 点击标签文字可真正聚焦控件，读屏器也能朗读提示与报错。
 * InputShell 承载 .og-input 统一外壳与 scope 挂载点。
 * ══════════════════════════════════════════════════════════════════════════ */
import { createContext, useContext, useId, useMemo, type ReactNode } from "react";
import { baseDomProps, cx, one, scopeProps, type OGSize, type OneBase } from "../kit.js";

export interface FieldContextValue {
  controlId: string;
  describedBy?: string;
  invalid: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export function useFieldContext(): FieldContextValue | null {
  return useContext(FieldContext);
}

export interface FieldProps extends OneBase {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  /** 显式关联的控件 id（不传时由 Field 自动生成并经 Context 注入子控件） */
  htmlFor?: string;
  children: ReactNode;
}

export function Field({ label, hint, error, required, htmlFor, className, children, ...base }: FieldProps): ReactNode {
  const autoId = useId();
  const controlId = htmlFor ?? `og-field-${autoId}`;
  const msgId = error || hint ? `${controlId}-msg` : undefined;
  const ctx = useMemo<FieldContextValue>(
    () => ({ controlId, describedBy: msgId, invalid: Boolean(error), required: Boolean(required) }),
    [controlId, msgId, error, required],
  );
  return (
    <FieldContext.Provider value={ctx}>
      <div {...baseDomProps(base)} className={cx("og-field", className)}>
        {label ? (
          <label className="og-field-label" htmlFor={controlId}>
            {label}
            {required ? <span className="og-field-required" aria-hidden="true">*</span> : null}
          </label>
        ) : null}
        {children}
        {error ? (
          <span id={msgId} className="og-field-error" role="alert">{error}</span>
        ) : hint ? (
          <span id={msgId} className="og-field-hint">{hint}</span>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

/* ── 输入壳（Input / TextArea / NumberField / Select 共用） ─────────────── */

export interface InputShellProps {
  size?: OGSize;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  focused?: boolean;
  scope?: string;
  className?: string;
  children: ReactNode;
}

export function InputShell({ size, invalid, disabled, readOnly, focused, scope, className, children }: InputShellProps): ReactNode {
  return (
    <div
      {...scopeProps(scope)}
      className={cx(
        one("input")
          .size(size)
          .state("invalid", invalid)
          .state("disabled", disabled)
          .state("readonly", readOnly)
          .state("focused", focused)
          .toString(),
        className,
      )}
    >
      {children}
    </div>
  );
}

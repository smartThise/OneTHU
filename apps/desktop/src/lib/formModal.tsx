import { Input, Modal, Stack } from "@onethu/gui";
import { Select } from "@onethu/gui";
import { Btn } from "@onethu/gui";
/**
 * 插件通用表单弹窗（Promise 化）——插件经 onethu.ui.form(fields) 弹出结构化
 * 表单收集用户输入，resolve 为键值对象。DOM 覆盖层实现（Tauri WKWebView 的
 * 原生 window.prompt 静默返回 null，同 confirm.tsx 的教训）。
 * <FormModalHost/> 挂在应用根部一次即可。
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useOverlayBack } from "../state/navStack.js";
import { resolveMessage, t, useLocale, type UiText } from "../i18n/index.js";

export interface FormField {
  key: string;
  label: UiText;
  kind?: "text" | "textarea" | "password" | "select" | "date" | "time" | "tags" | "multi-select";
  placeholder?: UiText;
  options?: Array<{ value: string; label: UiText }>;
  /** textarea 行数（缺省 8） */
  rows?: number;
  default?: string;
  required?: boolean;
  /** 字段下方说明文字 */
  hint?: UiText;
  /** 按当前选中的值动态显示说明（如活动模板描述） */
  hintByValue?: Record<string, UiText>;
  /** 选中某个值后自动填充其他字段：{ value: { fieldKey: value } } */
  autoFillByValue?: Record<string, Record<string, string>>;
  /** 学期周历数据（日期字段使用）：用于可视化选择第几周/星期几 */
  weeks?: WeekCalendar[];
}

export interface WeekDayCell {
  ymd: string;
  label: string;
  weekday: string;
  today?: boolean;
  holiday?: boolean;
}
export interface WeekRow {
  week: number;
  current?: boolean;
  exam?: boolean;
  days: WeekDayCell[];
}
export interface WeekCalendar {
  termId?: string;
  name?: string;
  weeks: WeekRow[];
}

type Pending = {
  title: UiText;
  fields: FormField[];
  resolve: (v: Record<string, string> | null) => void;
};

function pad2(n: number): string { return String(n).padStart(2, "0"); }
function ymdLocal(d: Date): string { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function pickerWeekdays(): string[] {
  return [
    t("plugins.form.weekday.sun"),
    t("plugins.form.weekday.mon"),
    t("plugins.form.weekday.tue"),
    t("plugins.form.weekday.wed"),
    t("plugins.form.weekday.thu"),
    t("plugins.form.weekday.fri"),
    t("plugins.form.weekday.sat"),
  ];
}
function weekdayOfYmd(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || "");
  if (!m) return "";
  return pickerWeekdays()[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()] ?? "";
}
const pickerStyle = {
  trigger: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, cursor: "pointer", textAlign: "left", width: "100%" },
  panel: { border: "1px solid var(--border-soft, #e5e7eb)", borderRadius: 12, padding: 10, background: "var(--surface, #fff)", display: "flex", flexDirection: "column", gap: 8 },
  weeks: { display: "grid", gridTemplateColumns: "repeat(8, minmax(0, 1fr))", gap: 4 },
  weekBtn: { position: "relative", border: "1px solid var(--border, #d0d7de)", background: "var(--surface, #fff)", color: "var(--text-2, #50504b)", borderRadius: 7, padding: "5px 2px", fontSize: 11.5, cursor: "pointer" },
  days: { display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 4 },
  dayBtn: { display: "flex", flexDirection: "column", alignItems: "center", gap: 1, padding: "6px 2px", border: "1px solid var(--border, #d0d7de)", borderRadius: 8, background: "var(--surface, #fff)", color: "var(--text-1, #212120)", cursor: "pointer", fontSize: 11 },
  timeGrid: { display: "grid", gridTemplateColumns: "repeat(6, minmax(0, 1fr))", gap: 4 },
  timeBtn: { border: "1px solid var(--border, #d0d7de)", background: "var(--surface, #fff)", color: "var(--text-1, #212120)", borderRadius: 7, padding: "5px 0", fontSize: 12, cursor: "pointer" },
  foot: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 8, borderTop: "1px solid var(--border-soft, #eef1f5)" },
  badge: { fontSize: 9, marginLeft: 2, padding: "0 3px", borderRadius: 4, background: "rgba(217,119,6,.18)", color: "#b45309" },
} satisfies Record<string, React.CSSProperties>;

/** 没有学期周历数据时不猜「第几周」——退回原生日期输入，避免把本周误标成第 1 周。 */
function PlainDateInput({ value, onChange }: { value: string; onChange: (v: string) => void }): ReactNode {
  return <Input type="date" value={value || ""} onChange={onChange} />;
}

function WeekCalendarPicker({ value, onChange, weeks }: { value: string; onChange: (v: string) => void; weeks: WeekCalendar[] }): ReactNode {
  const calendars = weeks;
  const [open, setOpen] = useState(false);
  const [termIdx, setTermIdx] = useState(0);
  const [week, setWeek] = useState(1);
  const today = ymdLocal(new Date());
  const val = value || today;
  const derived = (): { ti: number; wk: number } => {
    for (let i = 0; i < calendars.length; i++) {
      const hit = calendars[i]?.weeks.find((w) => w.days.some((d) => d.ymd === val));
      if (hit) return { ti: i, wk: hit.week };
    }
    for (let i = 0; i < calendars.length; i++) {
      const cur = calendars[i]?.weeks.find((w) => w.current);
      if (cur) return { ti: i, wk: cur.week };
    }
    return { ti: 0, wk: calendars[0]?.weeks[0]?.week ?? 1 };
  };
  const toggle = (): void => {
    if (!open) { const { ti, wk } = derived(); setTermIdx(ti); setWeek(wk); }
    setOpen(!open);
  };
  const cal = calendars[termIdx] || calendars[0];
  const selWeek = cal?.weeks.find((w) => w.week === week) || cal?.weeks[0];
  const wd = weekdayOfYmd(value);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <button type="button" className="input" style={pickerStyle.trigger} onClick={toggle}>
        <span>{value ? `${value}${wd ? ` ${wd}` : ""}` : t("plugins.form.selectDate")}</span><span>▾</span>
      </button>
      {open ? (
        <div style={pickerStyle.panel}>
          {calendars.length > 1 ? (
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              {calendars.map((c, i) => (
                <button key={c.termId || i} type="button" onClick={() => { setTermIdx(i); const cc = calendars[i]; if (cc) setWeek(cc.weeks.find((w) => w.current)?.week ?? cc.weeks[0]?.week ?? 1); }} style={{ ...pickerStyle.weekBtn, ...(i === termIdx ? { background: "var(--primary, #1f6feb)", borderColor: "var(--primary, #1f6feb)", color: "#fff" } : {}) }}>{c.name || c.termId}</button>
              ))}
            </div>
          ) : null}
          <div style={{ fontSize: 12, color: "var(--text-3, #6e7781)" }}>{t("plugins.form.termWeek", { term: cal?.name || "", week: selWeek?.week ?? 1 })}</div>
          <div style={pickerStyle.weeks}>
            {(cal?.weeks || []).map((w) => {
              const active = w.week === week;
              return (
                <button key={w.week} type="button" onClick={() => setWeek(w.week)} style={{ ...pickerStyle.weekBtn, ...(w.current ? { borderColor: "var(--primary, #1f6feb)", fontWeight: 600 } : {}), ...(active ? { background: "var(--primary, #1f6feb)", borderColor: "var(--primary, #1f6feb)", color: "#fff" } : {}) }}>
                  {t("plugins.form.weekLabel", { week: w.week })}{w.exam ? <span style={{ ...pickerStyle.badge, ...(active ? { background: "rgba(255,255,255,.22)", color: "#fff" } : {}) }}>{t("plugins.form.examBadge")}</span> : null}
                </button>
              );
            })}
          </div>
          <div style={pickerStyle.days}>
            {(selWeek?.days || []).map((d) => {
              const active = value === d.ymd;
              return (
                <button key={d.ymd} type="button" onClick={() => { onChange(d.ymd); setOpen(false); }} style={{ ...pickerStyle.dayBtn, ...(d.today && !active ? { borderColor: "var(--primary, #1f6feb)" } : {}), ...(active ? { background: "var(--primary, #1f6feb)", borderColor: "var(--primary, #1f6feb)", color: "#fff" } : {}) }}>
                  <span style={{ fontSize: 10, opacity: 0.78 }}>{weekdayOfYmd(d.ymd) || d.weekday}</span>
                  <strong>{d.label}</strong>
                  {d.today || d.holiday ? <span style={{ ...pickerStyle.badge, ...(active ? { background: "rgba(255,255,255,.22)", color: "#fff" } : {}) }}>{d.today ? t("plugins.form.todayBadge") : t("plugins.form.holidayBadge")}</span> : null}
                </button>
              );
            })}
          </div>
          <div style={pickerStyle.foot}>
            <button type="button" style={pickerStyle.timeBtn} onClick={() => { onChange(today); setOpen(false); }}>{t("plugins.form.today")}</button>
            <span style={{ fontSize: 12, color: "var(--text-3, #6e7781)" }}>{value}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function WeekDatePicker({ value, onChange, weeks }: { value: string; onChange: (v: string) => void; weeks?: WeekCalendar[] }): ReactNode {
  const calendars = (weeks ?? []).filter((c) => c && Array.isArray(c.weeks) && c.weeks.length > 0);
  if (!calendars.length) return <PlainDateInput value={value} onChange={onChange} />;
  return <WeekCalendarPicker value={value} onChange={onChange} weeks={calendars} />;
}

function TimeGridPicker({ value, onChange }: { value: string; onChange: (v: string) => void }): ReactNode {
  const [open, setOpen] = useState(false);
  const [hour, setHour] = useState(21);
  const [minute, setMinute] = useState(0);
  const toggle = (): void => {
    if (!open) {
      const m = /^(\d{1,2}):(\d{2})$/.exec(value || "");
      setHour(m ? Number(m[1]) : 21);
      setMinute(m ? Number(m[2]) : 0);
    }
    setOpen(!open);
  };
  const mins = Array.from({ length: 12 }, (_, i) => i * 5);
  if (minute % 5 && !mins.includes(minute)) mins.push(minute);
  mins.sort((a, b) => a - b);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <button type="button" className="input" style={pickerStyle.trigger} onClick={toggle}>
        <span>{value || t("plugins.form.selectTime")}</span><span>▾</span>
      </button>
      {open ? (
        <div style={pickerStyle.panel}>
          <div style={{ fontSize: 12, color: "var(--text-3, #6e7781)" }}>{t("plugins.form.hour")}</div>
          <div style={pickerStyle.timeGrid}>
            {Array.from({ length: 24 }, (_, hh) => (
              <button key={hh} type="button" onClick={() => setHour(hh)} style={{ ...pickerStyle.timeBtn, ...(hour === hh ? { background: "var(--primary, #1f6feb)", borderColor: "var(--primary, #1f6feb)", color: "#fff" } : {}) }}>{pad2(hh)}</button>
            ))}
          </div>
          <div style={{ fontSize: 12, color: "var(--text-3, #6e7781)" }}>{t("plugins.form.minute")}</div>
          <div style={pickerStyle.timeGrid}>
            {mins.map((mm) => (
              <button key={mm} type="button" onClick={() => { onChange(`${pad2(hour)}:${pad2(mm)}`); setOpen(false); }} style={{ ...pickerStyle.timeBtn, ...(minute === mm ? { background: "var(--primary, #1f6feb)", borderColor: "var(--primary, #1f6feb)", color: "#fff" } : {}) }}>{pad2(mm)}</button>
            ))}
          </div>
          <div style={pickerStyle.foot}>
            <span style={{ fontSize: 12, color: "var(--text-3, #6e7781)" }}>{t("plugins.form.selectedTime", { time: `${pad2(hour)}:${pad2(minute)}` })}</span>
            <button type="button" style={pickerStyle.timeBtn} onClick={() => { onChange(`${pad2(hour)}:${pad2(minute)}`); setOpen(false); }}>{t("plugins.form.confirm")}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function TagInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }): ReactNode {
  const items = String(value ?? "").split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean);
  const [text, setText] = useState("");
  const add = (): void => {
    const item = text.trim().replace(/[,，]/g, "");
    if (!item) return;
    if (!items.includes(item)) onChange([...items, item].join(","));
    setText("");
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {items.length ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
          {items.map((it) => (
            <span key={it} style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 8px", borderRadius: 999, border: "1px solid var(--border, #d0d7de)", background: "var(--surface-2, #f6f8fa)", fontSize: 12 }}>
              {it}
              <button type="button" aria-label={t("plugins.form.removeItem", { item: it })} onClick={() => onChange(items.filter((x) => x !== it).join(","))} style={{ border: "none", background: "transparent", cursor: "pointer", color: "var(--text-3, #6e7781)", padding: 0, lineHeight: 1 }}>×</button>
            </span>
          ))}
        </div>
      ) : null}
      <div style={{ display: "flex", gap: 6 }}>
        <input
          className="input"
          style={{ flex: 1, minWidth: 0 }}
          value={text}
          placeholder={placeholder || t("plugins.form.tagsPlaceholder")}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        />
        <Btn type="button" variant="outline" size="sm" onClick={add}>{t("plugins.form.add")}</Btn>
      </div>
    </div>
  );
}
let pending: Pending | null = null;
const listeners = new Set<() => void>();

export function openFormModal(title: UiText, fields: FormField[]): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    // 新请求顶掉旧请求（旧者按取消结算，防悬挂）
    pending?.resolve(null);
    pending = { title, fields, resolve };
    listeners.forEach((l) => l());
  });
}

export function FormModalHost(): ReactNode {
  useLocale();
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => pending,
    () => null,
  );
  const fields = pending?.fields ?? [];
  const initialDraft = (): Record<string, string> => Object.fromEntries(fields.map((f) => [f.key, f.default ?? (f.kind === "select" ? f.options?.[0]?.value ?? "" : "")]));
  const [draft, setDraft] = useState<Record<string, string>>(initialDraft);
  useEffect(() => { setDraft(initialDraft()); }, [pending]);
  const setField = (f: FormField, value: string): void => {
    setDraft((prev) => {
      const next = { ...prev, [f.key]: value };
      const fill = f.autoFillByValue?.[value];
      if (fill) {
        for (const [k, v] of Object.entries(fill)) {
          if (fields.some((x) => x.key === k)) next[k] = v;
        }
      }
      return next;
    });
  };
  const close = (v: Record<string, string> | null): void => {
    pending?.resolve(v);
    pending = null;
    listeners.forEach((l) => l());
  };
  useOverlayBack("shared-form-modal", Boolean(pending), () => close(null));
  if (!pending) return null;
  const title = resolveMessage(pending.title);
  return (
    <Modal open title={title} onClose={()=>close(null)} className="plg-form-modal" size="md">
      <Stack gap={3}>
        {fields.map((f) => (
          <label key={f.key} className="plg-form-field">
            <span className="plg-form-label">
              {resolveMessage(f.label)}
              {f.required ? <i style={{ color: "var(--red)", fontStyle: "normal" }}> *</i> : null}
            </span>
            {f.kind === "textarea" ? (
              <textarea
                className="input"
                rows={f.rows ?? 8}
                style={{ minHeight: Math.max(140, (f.rows ?? 8) * 21), resize: "vertical" }}
                placeholder={resolveMessage(f.placeholder)}
                value={draft[f.key] ?? ""}
                onChange={(e) => setField(f, e.target.value)}
              />
            ) : f.kind === "select" ? (
              <Select value={draft[f.key] ?? ""} onChange={(value) => setField(f, value)}>{(f.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>{resolveMessage(o.label)}</option>
                ))}</Select>
            ) : f.kind === "date" ? (
              <WeekDatePicker value={draft[f.key] ?? ""} onChange={(v) => setField(f, v)} weeks={f.weeks} />
            ) : f.kind === "time" ? (
              <TimeGridPicker value={draft[f.key] ?? ""} onChange={(v) => setField(f, v)} />
            ) : f.kind === "tags" ? (
              <TagInput value={draft[f.key] ?? ""} onChange={(v) => setField(f, v)} placeholder={resolveMessage(f.placeholder)} />
            ) : f.kind === "multi-select" ? (
              (() => {
                const items = String(draft[f.key] ?? "").split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean);
                const opts = [...(f.options ?? [])];
                for (const it of items) if (!opts.some((o) => o.value === it)) opts.push({ value: it, label: it });
                return (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                    {opts.map((o) => {
                      const active = items.includes(o.value);
                      return (
                        <button
                          key={o.value}
                          type="button"
                          onClick={() => {
                            const next = active ? items.filter((x) => x !== o.value) : [...items, o.value];
                            setField(f, next.join(","));
                          }}
                          style={{
                            border: `1px solid ${active ? "var(--primary, #1f6feb)" : "var(--border, #d0d7de)"}`,
                            background: active ? "var(--primary, #1f6feb)" : "var(--surface, #fff)",
                            color: active ? "var(--on-primary, #fff)" : "var(--text-2, #57606a)",
                            borderRadius: 999, padding: "3px 10px", fontSize: 12, cursor: "pointer",
                          }}
                        >{resolveMessage(o.label)}</button>
                      );
                    })}
                  </div>
                );
              })()
            ) : (
              <Input type={f.kind === "password" ? "password" : "text"} placeholder={resolveMessage(f.placeholder)} value={draft[f.key] ?? ""} onChange={(value) => setField(f, value)} />
            )}
            {(() => {
              const hint = f.hintByValue?.[draft[f.key] ?? ""] ?? f.hint;
              return hint ? <span style={{ fontSize: 12, lineHeight: 1.45, color: "var(--text-3, #6e7781)" }}>{resolveMessage(hint)}</span> : null;
            })()}
          </label>
        ))}
        <div className="plg-form-ops">
          <Btn variant="ghost" onClick={() => close(null)}>{t("common.cancel")}</Btn>
          <Btn variant="solid" tone="brand" onClick={() => {
              for (const f of fields) {
                if (f.required && !String(draft[f.key] ?? "").trim()) return;
              }
              close(draft);
            }}>{t("common.submit")}
          </Btn>
        </div>
      </Stack>
    </Modal>
  );
}

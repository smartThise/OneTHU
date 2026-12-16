/**
 * 插件日历源协议（方案 B）。
 *
 * 插件 activate 时通过 ctx.registerCalendarSource({...}) 注册来源；宿主在打开日程页/
 * 切换日期范围/调用 cal.agenda 时主动调用源提供的 getEvents(range) 读取快照，
 * 在缓存过期或用户刷新时后台调用 refresh(range)；源数据变化后通过 subscribeChange
 * 通知宿主重新拉取。
 *
 * 插件源事件不写入 caldav.local / 邮箱 CalDAV，只由宿主在展示与 cal.agenda 中合并。
 */
import { useEffect, useSyncExternalStore } from "react";

export interface PluginCalendarEvent {
  uid: string;
  sourceId: string;
  sourceTitle: string;
  color?: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  location?: string;
  note?: string;
}

export interface PluginCalendarSourceEventInput {
  uid?: string;
  title: string;
  start: string | number;
  end?: string | number;
  allDay?: boolean;
  location?: string;
  note?: string;
  color?: string;
}

export interface PluginCalendarSourceDef {
  id: string;
  title: string;
  color?: string;
  getEvents(range: { startYmd: string; endYmd: string }): PluginCalendarSourceEventInput[] | Promise<PluginCalendarSourceEventInput[]>;
  refresh?(range: { startYmd: string; endYmd: string; force?: boolean }): void | Promise<void>;
  subscribeChange?(cb: () => void): void | (() => void);
}

interface SourceRecord {
  key: string;
  pluginId: string;
  def: PluginCalendarSourceDef;
  events: PluginCalendarEvent[];
  lastRefreshAt: number;
  refreshing: boolean;
  error: string;
  unsubscribeChange: (() => void) | null;
}

const SOURCE_TIMEOUT_MS = 6000;
const REFRESH_TIMEOUT_MS = 15000;
const FRESH_TTL_MS = 5 * 60_000;
const sources = new Map<string, SourceRecord>();
const listeners = new Set<() => void>();
let snapshotCache: PluginCalendarEvent[] = [];
let currentRange: { startYmd: string; endYmd: string } | null = null;
let inFlight: Promise<void> | null = null;
let queuedRange: { startYmd: string; endYmd: string } | null = null;

const pad = (n: number): string => String(n).padStart(2, "0");
export const ymdOfDate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayStartMs = (ymd: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return Date.now();
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
};
const endOfRange = (ymd: string): number => dayStartMs(ymd) + 86_400_000 - 1;
const defaultRange = (): { startYmd: string; endYmd: string } => {
  const now = new Date();
  return { startYmd: ymdOfDate(now), endYmd: ymdOfDate(new Date(now.getTime() + 60 * 86_400_000)) };
};

function parseTime(v: string | number | undefined): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  const s = String(v ?? "").trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const parts = s.split("-");
    return new Date(Number(parts[0] ?? 0), Number(parts[1] ?? 1) - 1, Number(parts[2] ?? 1)).getTime();
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : NaN;
}

function normalizeEvents(raw: unknown, rec: SourceRecord): PluginCalendarEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginCalendarEvent[] = [];
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i] as Partial<PluginCalendarSourceEventInput> | null;
    if (!e || typeof e !== "object") continue;
    const title = String(e.title ?? "").trim();
    if (!title) continue;
    const startMs = parseTime(e.start);
    if (!Number.isFinite(startMs)) continue;
    const allDay = e.allDay === true;
    let endMs = parseTime(e.end);
    if (!Number.isFinite(endMs) || endMs <= startMs) endMs = startMs + (allDay ? 86_400_000 : 45 * 60_000);
    out.push({
      uid: String(e.uid ?? `${rec.key}:${i}`),
      sourceId: rec.key,
      sourceTitle: rec.def.title || rec.key,
      color: typeof e.color === "string" && e.color ? e.color : rec.def.color,
      title,
      startMs,
      endMs,
      allDay,
      location: e.location ? String(e.location) : undefined,
      note: e.note ? String(e.note) : undefined,
    });
  }
  return out;
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`${label} timeout`)), ms);
    p.then((v) => { window.clearTimeout(timer); resolve(v); },
      (e) => { window.clearTimeout(timer); reject(e); });
  });
}

function rebuildSnapshot(): void {
  const all = [...sources.values()].flatMap((s) => s.events);
  all.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.title.localeCompare(b.title));
  const range = currentRange;
  const filtered = range
    ? all.filter((e) => e.startMs <= endOfRange(range.endYmd) && e.endMs >= dayStartMs(range.startYmd))
    : all;
  snapshotCache = filtered;
}

function emit(): void {
  rebuildSnapshot();
  for (const f of listeners) f();
}

function triggerRefresh(rec: SourceRecord, range: { startYmd: string; endYmd: string }, force: boolean): void {
  if (!rec.def.refresh || rec.refreshing) return;
  if (!force && Date.now() - rec.lastRefreshAt < FRESH_TTL_MS) return;
  rec.refreshing = true;
  const run = async (): Promise<void> => {
    try {
      await withTimeout(Promise.resolve().then(() => rec.def.refresh?.({ ...range, force })), REFRESH_TIMEOUT_MS, `${rec.key} refresh`);
      rec.lastRefreshAt = Date.now();
      const raw = await withTimeout(Promise.resolve().then(() => rec.def.getEvents({ ...range })), SOURCE_TIMEOUT_MS, `${rec.key} getEvents`);
      rec.events = normalizeEvents(raw, rec);
      rec.error = "";
    } catch (e) {
      rec.error = String((e as Error)?.message ?? e);
    } finally {
      rec.refreshing = false;
      if (sources.get(rec.key) === rec) emit();
    }
  };
  void run();
}

async function doSync(opts: { force?: boolean } = {}): Promise<void> {
  const range = currentRange ?? defaultRange();
  if (!currentRange) currentRange = range;
  const list = [...sources.values()];
  if (!list.length) {
    if (snapshotCache.length) emit();
    return;
  }
  await Promise.all(list.map(async (rec) => {
    if (sources.get(rec.key) !== rec) return;
    try {
      const raw = await withTimeout(Promise.resolve().then(() => rec.def.getEvents({ ...range })), SOURCE_TIMEOUT_MS, `${rec.key} getEvents`);
      rec.events = normalizeEvents(raw, rec);
      rec.error = "";
    } catch (e) {
      rec.error = String((e as Error)?.message ?? e);
    }
  }));
  emit();
  for (const rec of list) if (sources.get(rec.key) === rec) triggerRefresh(rec, range, opts.force === true);
}

/** 同步各插件源在指定范围的快照（同时按 TTL 触发后台 refresh） */
export function syncPluginCalendar(startYmd: string, endYmd: string, opts: { force?: boolean } = {}): Promise<void> {
  currentRange = { startYmd, endYmd };
  if (inFlight) {
    queuedRange = { startYmd, endYmd };
    return inFlight;
  }
  inFlight = doSync(opts).finally(() => {
    inFlight = null;
    const q = queuedRange;
    queuedRange = null;
    if (q && (q.startYmd !== currentRange?.startYmd || q.endYmd !== currentRange?.endYmd)) {
      void syncPluginCalendar(q.startYmd, q.endYmd, opts);
    }
  });
  return inFlight;
}

export function ensurePluginCalendarRange(startYmd: string, endYmd: string, opts: { force?: boolean } = {}): Promise<void> {
  if (currentRange && currentRange.startYmd === startYmd && currentRange.endYmd === endYmd && !opts.force) {
    // 同一范围：若源注册新变化或未同步过，仍需取快照；inFlight 会去重
    if (sources.size && inFlight) return inFlight;
  }
  return syncPluginCalendar(startYmd, endYmd, opts);
}

export function pluginCalendarEventsSnapshot(): PluginCalendarEvent[] {
  return snapshotCache;
}

export function subscribePluginCalendar(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function pluginCalendarSourcesSnapshot(): Array<{ key: string; title: string; color?: string; error: string; eventCount: number }> {
  return [...sources.values()].map((r) => ({
    key: r.key, title: r.def.title, color: r.def.color, error: r.error, eventCount: r.events.length,
  }));
}

/** 注册一个插件日历源；返回清理函数 */
export function registerPluginCalendarSource(pluginId: string, def: PluginCalendarSourceDef): () => void {
  const id = String(def?.id ?? "").trim();
  if (!id || typeof def.getEvents !== "function") return () => undefined;
  const key = `plugin:${pluginId}:${id}`;
  const existing = sources.get(key);
  if (existing) {
    try { existing.unsubscribeChange?.(); } catch { /* ignore */ }
  }
  const rec: SourceRecord = {
    key,
    pluginId,
    def: { ...def, id, title: String(def.title || id) },
    events: [],
    lastRefreshAt: 0,
    refreshing: false,
    error: "",
    unsubscribeChange: null,
  };
  if (typeof def.subscribeChange === "function") {
    try {
      const unsub = def.subscribeChange(() => { void syncPluginCalendar(currentRange?.startYmd ?? defaultRange().startYmd, currentRange?.endYmd ?? defaultRange().endYmd); });
      if (typeof unsub === "function") rec.unsubscribeChange = unsub;
    } catch { /* 插件订阅异常不影响其他源 */ }
  }
  sources.set(key, rec);
  const range = currentRange ?? defaultRange();
  void syncPluginCalendar(range.startYmd, range.endYmd);
  return () => unregisterPluginCalendarSource(pluginId, id);
}

export function unregisterPluginCalendarSource(pluginId: string, id?: string): void {
  if (id) {
    const key = `plugin:${pluginId}:${id}`;
    const rec = sources.get(key);
    if (!rec) return;
    try { rec.unsubscribeChange?.(); } catch { /* ignore */ }
    sources.delete(key);
  } else {
    for (const [key, rec] of [...sources.entries()]) {
      if (rec.pluginId !== pluginId) continue;
      try { rec.unsubscribeChange?.(); } catch { /* ignore */ }
      sources.delete(key);
    }
  }
  emit();
}

export function unregisterPluginCalendarSources(pluginId: string): void {
  unregisterPluginCalendarSource(pluginId);
}

/** React hook：订阅某日期范围（YYYY-MM-DD）内的插件日历事件；自动触发同步 */
export function usePluginCalendarEvents(startYmd: string, endYmd: string): PluginCalendarEvent[] {
  const all = useSyncExternalStore(subscribePluginCalendar, pluginCalendarEventsSnapshot, pluginCalendarEventsSnapshot);
  useEffect(() => {
    void ensurePluginCalendarRange(startYmd, endYmd);
  }, [startYmd, endYmd]);
  const from = dayStartMs(startYmd);
  const to = endOfRange(endYmd);
  return all.filter((e) => e.startMs <= to && e.endMs >= from);
}

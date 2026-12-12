import { t as i18n, msg as i18nMsg, useLocale as useUiLocale } from "../i18n/index.js";
/** 校园数据钩子：全部取自 @onethu/core（登录后按学期聚合课程 / 作业 / 通知 / 文件 / 课表 / 用户）。 */
import { CONFIRM_DROP_COURSE, confirmOk, confirmDanger } from "../lib/confirm.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { universalFetch, nativeFetch } from "../lib/transport.js";
import type { XkCourseDetail, ZhjwxkSession, BasicUserInfo, CalendarData, CalendarSemester, CardInfo, CardTransaction, CourseFile, CourseInfo, DeadlineItem, ExamEntry, Homework, NewsItem, Notification, QueueCandidate, ReportRow, ScheduleEntry, SelectedCourse, SemesterInfo, XkCourse, XkFlag, XkLevelTableRow, XkQueueInfo, XkSelectedRow, XkVolInfo } from "@onethu/core";
import {
  fetchXkVolunteerByDept,
  fetchXkVolCourse,
  deptCodeOf,
  matchVolRow,
  normSeq,
  changeXkVolunteer,
  dropXkCourse,
  getQueueStatus,
  getSelectedCourses,
  getXkCourseDetail,
  getXkLevelTable,
  getXkPlan,
  getXkSelectedFull,
  getXkQueueData,
  isAuthError,
  resolveZhjwxkSemester,
  syncZhjwxkSession,
  searchXkCourses,
  semesterFromDate,
  submitXkCourse,
  xkParseDebug,
  // fetchXkRatings,   // 【教评#31冻结】
  // type XkRatingRow,
  type XkVolRow,
} from "@onethu/core";

// 解析取证（教师格"3"悬案）：目录行教师格纯数字 → 原始行 HTML 进日志，一次定位
xkParseDebug.onOddTeacher = (code, seq, teacher, rawRow) => {
  logPageError(`TEACHER-ODD ${code}_${seq}`, new Error(`teacher="${teacher}" rawRow=${rawRow}`));
};
import { http, info, learn, logLine, session, publishSelectionSession, publishSelectionSessionForGateway } from "../lib/clients.js";
import { createXkSessionProvider } from "../lib/xkSession.js";
// lib 管线（2026-09-17 挪移）：日程/用户信息直取上游 thu-info-lib——旧 InfoClient
// 的手搓会话管理（探活/漫游/票信任链）整体退役，登录态由 lib + Rust 原生仓负责。
import { helper as infoHelper } from "../lib/infoLib.js";
import { explainNetworkError } from "../lib/transport.js";
import { softRecover } from "../lib/reload.js";
import { appendSecondarySchedule } from "../lib/scheduleSecondary.js";
import { buildRows, buildSlotIndex, canAdjustZy as canAdjustZyFn, levelTypesOf, parseTimeSlots, planXkDraft, type SlotIndex, type SlotItem, type XkRow, type XkKnote, applyKnote, rememberKnote, isSportsCourse } from "../lib/xklogic.js";
import type { XkPlanItem } from "@onethu/core";
import { useApp } from "./context.js";
import { newsLanguage, newsCacheKey, todayNewsCacheKey } from "../lib/newsLanguage.js";
import { cacheGet, cacheSet, cacheFetch, cacheKeys,
  purgeXkCaches, cacheSeedPreview, isPreviewMode, type CacheEntry } from "./cache.js";
import { useDataScope } from "./dataScope.js";
import { observeCardBalance } from "./cardWarn.js";

/** info/zhjwxk 页内错误落盘（/tmp/onethu-debug.log），解析不匹配时可一轮定位 */
export function logPageError(tag: string, err: unknown): void {
  const detail = err instanceof Error ? err.message + (err.stack ? "" : "") : String(err);
  void logLine("PAGE-ERR " + tag + " " + detail + "\nHTTP " + http.lastDebug).catch(() => undefined);
}

export interface CampusData {
  courses: CourseInfo[];
  homework: Homework[];
  notifications: Notification[];
  files: CourseFile[];
  schedule: ScheduleEntry[];
  user: BasicUserInfo | null;
}

function fmtDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function loadReal(): Promise<CampusData> {
  // R21 分段计时：定位「校内启动 20s」到底吃在哪一段（配合设置页日志导出，免 adb）
  const bootT = performance.now();
  const stage = (label: string): void => {
    void logLine(`LR-STAGE ${label} +${Math.round(performance.now() - bootT)}ms`).catch(() => undefined);
  };
  const semester = await learn.getCurrentSemester();
  stage(`学期=${semester.id}`);
  const courses = await learn.getCourseList(semester.id);
  stage(`课程数=${courses.length}`);
  const ids = courses.map((c) => c.id);
  const start = new Date();
  start.setDate(start.getDate() - 7);
  const end = new Date();
  end.setDate(end.getDate() + 14);
  const from = fmtDate(start);
  const to = fmtDate(end);
  const [homework, notifications, files, schedule, user] = await Promise.all([
    learn.getAllHomework(ids),
    learn.getAllNotifications(ids),
    Promise.all(ids.slice(0, 8).map((id) => learn.getFileList(id).catch(() => [])))
      .then((rs) => rs.flat())
      .catch(() => [] as CourseFile[]),
    (async () => {
      const calendar = cacheGet<CalendarData>("calendar")?.data ?? await cacheFetch("calendar", () => learn.getCalendarData());
      return appendSecondarySchedule(await info.getSchedule(from, to), calendar.firstDay, from, to);
    })().catch(() => [] as ScheduleEntry[]),
    infoHelper.getUserInfo()
      .then((u: { fullName: string; emailName: string }) => ({
        name: u.fullName,
        studentId: "",
        email: u.emailName ? `${u.emailName}@mails.tsinghua.edu.cn` : undefined,
      }))
      .catch(() => null),
  ]);
  stage("并行四路抓取完");
  void logLine(`LR-STAGE 完成 hw=${homework.length} ntf=${notifications.length} files=${files.length}`).catch(() => undefined);
  return { courses, homework, notifications, files, schedule, user };
}

export type DataState = "loading" | "error" | "ready";

/** Home courses share the timetable's primary + secondary source. Learn's
 * availability and its bulk campus cache do not determine whether today has class. */
export function useTodayCourseData() {
  const { preview, cacheGet, cacheFetch } = useDataScope();
  const { status } = useApp();
  const calendar = useCalendar();
  const firstDay = calendar.data?.firstDay;
  const day = fmtDate(new Date()), key = `todaycourses:${day}:${firstDay ?? "pending"}`;
  const seed = preview ? cacheGet<CampusData>("campus")?.data.schedule ?? null : cacheGet<ScheduleEntry[]>(key)?.data ?? null;
  const [data, setData] = useState<ScheduleEntry[] | null>(seed);
  const [state, setState] = useState<DataState>(seed ? "ready" : "loading");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (preview || !firstDay) return;
    setState("loading");setError(null);
    try {
      const rows = await cacheFetch(key, async () => {
        const primary = await info.getSchedule(day, day);
        return appendSecondarySchedule(primary, firstDay, day, day);
      });
      setData(rows);setState("ready");
    } catch (err) {
      logPageError("TODAY-COURSES", err);
      setError(explainNetworkError(err));setState("error");
    }
  }, [preview, key, day, firstDay, status]);
  useEffect(() => {
    if (status !== "ready" || preview) return;
    if (firstDay) void load();
    else if (calendar.state === "error") {
      setError(calendar.error ?? i18n("schedule.secondary.invalidSemester"));setState("error");
    }
  }, [status, preview, firstDay, calendar.state, calendar.error, load]);
  return { data, state, error, reload: firstDay ? load : calendar.reload };
}

const CAMPUS_KEY = "campus";
const CAMPUS_TTL = 3 * 60 * 1000;

export function useCampusData() {
  const { preview, cacheGet, cacheFetch } = useDataScope();
  const { status } = useApp();
  const [data, setData] = useState<CampusData | null>(() => cacheGet<CampusData>(CAMPUS_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<CampusData>(CAMPUS_KEY) ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    try {
      const fresh = await cacheFetch(CAMPUS_KEY, loadReal);
      setData(fresh);
      setState("ready");
      notifyCampusData(fresh);
    } catch (err) {
      // The required Learn reads in loadReal already own their retry.
      logPageError("CAMPUS", err);
      // 已有旧数据（缓存/上次成功）时不闪红：SWR 语义，保留旧值下轮挂载再重验证
      // SWR 语义（极限稳定目标）：已有旧值时刷新失败不闪红，旧数据继续展示——
      // 红条只在「一无所获」时才允许露脸（useWeekSchedule 同款）
      if (data !== null) { setState("ready"); return; }
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status, data]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<CampusData>(CAMPUS_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > CAMPUS_TTL) void load(true);
  }, [status, load]);

  return { data, state, error, reload: load };
}

/* ============ 网络学堂专区数据（learnX 移植页面共用） ============ */

export interface LearnBundle {
  /** 数据所属学期（当前学期或用户选择的历史学期） */
  semester: SemesterInfo;
  courses: CourseInfo[];
  homework: Homework[];
  notifications: Notification[];
  files: CourseFile[];
}

/** 用户选择的学期（null = 跟随当前学期）；模块级共享，切换后清缓存 */
let selectedSemester: string | null = null;
let learnGeneration = 0;
function invalidateLearnSelection(): void {
  learnGeneration++;
}

export function getSelectedSemester(): string | null {
  return selectedSemester;
}

/**
 * 静音区间：后台任务（算小组件内容时复跑原子的 open 闭包取落点）会调到带副作用的原子打开
 * 逻辑，其中最要紧的是切学期——那是用户可见的状态变更，绝不能因为「后台算了一次快照」就发生。
 */
let quietSemester = false;
export function runWithoutSemesterSwitch<T>(fn: () => T): T {
  const prev = quietSemester;
  quietSemester = true;
  try {
    return fn();
  } finally {
    quietSemester = prev;
  }
}

export function setSelectedSemester(id: string | null): void {
  if (quietSemester) return;          // 静音区间内忽略（见 runWithoutSemesterSwitch）
  if (selectedSemester === id) return;
  selectedSemester = id;
  cache = null;
  invalidateLearnSelection();
}

/** 模块级缓存：learn 子页间跳转不重复拉全量数据（切学期/刷新时失效）。
 *  data 记忆最近一次成功结果——返回导航时立即可渲染，避免"课程0作业0通知0"空窗。 */
let cache: { key: string; ts: number; data: LearnBundle } | null = null;
const CACHE_TTL = 5 * 60 * 1000;

/** 提交作业/撤回附件成功后调用：清 learn 缓存，让 reload() 真正重拉
 *  （TTL 内 reload 会直接命中缓存，状态永远不会刷新——mobile 提交后
 *  dispatch(getAssignmentsForCourse) 的对应物）。 */
export function invalidateLearnCache(): void {
  // Keep the last complete snapshot while revalidating; failed requests must
  // not erase known deadlines or make system-calendar consumers infer deletion.
  if (cache) cache.ts = 0;
  invalidateLearnSelection();
}

async function loadLearnBundle(semesterId: string, checkDeadline: () => void): Promise<LearnBundle> {
  const courses = await learn.getCourseList(semesterId);
  checkDeadline();
  const ids = courses.map((c) => c.id);
  const [homework, notifications, files] = await Promise.all([
    learn.getAllHomework(ids),
    learn.getAllNotifications(ids),
    Promise.all(ids.map((id) => learn.getFileList(id).catch(() => [] as CourseFile[])))
      .then((rs) => rs.flat())
      .catch(() => [] as CourseFile[]),
  ]);
  return { semester: { id: semesterId }, courses, homework, notifications, files };
}

/**
 * 网络学堂页面数据源：当前学期（或已选历史学期）的全量课程/作业/通知/文件。
 * loading / error / retry 三态；子页共享缓存，5 分钟内不重复请求。
 */
/* ---------- 模块级快照（灵动岛 / 日历同步等非 React 场景；只读缓存，不触发网络） ---------- */

/* ---------- 变更广播：只在**内容真变了**时才通知 ---------- */

/** 内容签名（djb2 变体；只用来判「变了没有」，非安全用途） */
function sig32(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/**
 * 上次广播过的内容签名（learn / campus / calendar 各一份）。
 *
 * 为什么必须去重：跟随方（系统日历自动同步、云日程自动上云、通知重算）把这里的广播
 * 当作"数据变了"的事件用，而装载其实分两种——真拉到新内容，和每 3 / 30 分钟一次的
 * 静默重校验（内容一模一样）。不去重的话，每次重校验都要重建一遍系统日历载荷
 * （真拉整学期课表 4~5 个请求），最后只能靠载荷指纹把写入挡住；现在广播本身就等于
 * "内容变了"，跟随方可以只认事件。 */
let lastLearnSig: string | null = null;
let lastCampusSig: string | null = null;
let lastCalSig: string | null = null;

const learnListeners = new Set<() => void>();
export function subscribeLearnData(fn: () => void): () => void {
  learnListeners.add(fn);
  return () => {
    learnListeners.delete(fn);
  };
}
function notifyLearnData(): void {
  const d = getLearnSnapshot();
  if (!d) return; // 没有快照 = 没有内容可广播
  const sig = sig32(JSON.stringify(d));
  if (sig === lastLearnSig) return;
  lastLearnSig = sig;
  learnListeners.forEach((fn) => fn());
}

/** 网络学堂当前缓存包（无缓存返回 null；不发起请求） */
export function getLearnSnapshot(): LearnBundle | null {
  return cache?.data ?? null;
}

/* —— 校园数据 / 校历的同类广播（课表自动上云跟随用） —— */
const campusListeners = new Set<() => void>();
export function subscribeCampusData(fn: () => void): () => void {
  campusListeners.add(fn);
  return () => {
    campusListeners.delete(fn);
  };
}
function notifyCampusData(d: CampusData): void {
  const sig = sig32(JSON.stringify(d));
  if (sig === lastCampusSig) return;
  lastCampusSig = sig;
  campusListeners.forEach((fn) => fn());
}
const calendarListeners = new Set<() => void>();
export function subscribeCalendarData(fn: () => void): () => void {
  calendarListeners.add(fn);
  return () => {
    calendarListeners.delete(fn);
  };
}
function notifyCalendarData(): void {
  const d = getCachedCalendar();
  if (!d) return;
  const sig = sig32(JSON.stringify(d));
  if (sig === lastCalSig) return;
  lastCalSig = sig;
  calendarListeners.forEach((fn) => fn());
}

/** 校历当前缓存（无缓存返回 null；不发起请求）——课表自动上云取学期用 */
export function getCalendarSnapshot(): CalendarData | null {
  return cacheGet<CalendarData>(CAL_KEY)?.data ?? null;
}

/** 校园数据快照（课表/作业等；只读缓存，不发起请求） */
export function getCampusSnapshot(): CampusData | null {
  return cacheGet<CampusData>(CAMPUS_KEY)?.data ?? null;
}

/* ---------- learnX 式后台更新：应用存活期间静默保鲜 ----------
 * 作业截止时间 / 提交状态在服务端会变（老师改 DDL、同学代交、自己网页交）；
 * learnX 的做法是后台定期重拉让提醒和日历自动跟上。这里同语义：
 * 30 分钟一轮静默重拉 → 写模块缓存 → notifyLearnData 广播 →
 * 日历同步（systemCal）/ 灵动岛文案 / 挂载中的 learn 页全部自动跟进。
 * 失败完全静默（会话过期先免密重漫游一次），用户打开页面照常走 loading 流程。 */

interface LearnBundleRequest {
  key: string;
  generation: number;
  promise: Promise<LearnBundle>;
}
let learnBundleRequest: LearnBundleRequest | null = null;

async function withLearnDeadline<T>(load: (check: () => void) => Promise<T>): Promise<T> {
  let expired: Error | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = new Error("Learn refresh timed out");
      reject(expired);
    }, 45_000);
  });
  try {
    return await Promise.race([load(() => { if (expired) throw expired; }), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function isCurrentLearnScope(request: LearnBundleRequest): boolean {
  return request.generation === learnGeneration && request.key === (selectedSemester ?? "current");
}

/** Foreground and background refreshes share the same result and deadline. */
function requestLearnBundle(): LearnBundleRequest {
  if (learnBundleRequest && isCurrentLearnScope(learnBundleRequest)) return learnBundleRequest;
  const key = selectedSemester ?? "current";
  const generation = learnGeneration;
  const promise = withLearnDeadline(async checkDeadline => {
    const semester = key !== "current" ? { id: key } : await learn.getCurrentSemester();
    checkDeadline();
    return loadLearnBundle(semester.id, checkDeadline);
  }).then(next => {
    if (isCurrentLearnScope(request)) adoptLearnBundle(key, next);
    return next;
  });
  const request: LearnBundleRequest = { key, generation, promise };
  learnBundleRequest = request;
  const clear = () => { if (learnBundleRequest === request) learnBundleRequest = null; };
  void promise.then(clear, clear);
  return request;
}

/* OneFlow 事件源：只在**数据真的变化**时广播，不能每次静默刷新都发
   （否则「作业截止 / 通知」流程每 30 分钟无条件跑一遍）。
   首次加载只建基线：启动本身由 app-start 事件负责。 */
let lastLearnFlowSig: { hw: string; notice: string } | null = null;
function emitLearnFlowEvents(d: LearnBundle): void {
  const hw = d.homework
    .map((h) => `${h.id}:${h.deadline}:${h.submitted ? 1 : 0}:${h.graded ? 1 : 0}:${String(h.grade ?? "")}`)
    .join("|");
  const notice = d.notifications.map((n) => `${n.id}:${n.hasRead ? 1 : 0}`).join("|");
  const prev = lastLearnFlowSig;
  lastLearnFlowSig = { hw, notice };
  if (!prev) return;
  if (prev.hw !== hw) window.dispatchEvent(new Event("onethu.hw.deadline"));
  if (prev.notice !== notice) window.dispatchEvent(new Event("onethu.notice.update"));
}

function adoptLearnBundle(key: string, d: LearnBundle): void {
  cache = {
    key,
    // 空学期包不配长缓存（与 useLearnData 同规则：会话半死的空列表不毒缓存）
    ts: d.courses.length === 0 ? 0 : Date.now(),
    data: d,
  };
  notifyLearnData();
}

/** 后台静默刷新当前学期 learn 数据（失败返回 null，绝不打扰用户） */
export async function refreshLearnDataSilently(): Promise<LearnBundle | null> {
  const request = requestLearnBundle();
  try {
    const next = await request.promise;
    if (!isCurrentLearnScope(request)) return null;
    emitLearnFlowEvents(next);
    return next;
  } catch {
    return null;
  }
}

let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;

/** 登录后调用：每 30 分钟静默重拉一轮（幂等，重复调用无副作用） */
export function startLearnAutoRefresh(): void {
  if (autoRefreshTimer !== null) return;
  autoRefreshTimer = setInterval(() => {
    void refreshLearnDataSilently();
  }, 30 * 60 * 1000);
}

export function stopLearnAutoRefresh(): void {
  if (autoRefreshTimer !== null) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

export function useLearnData() {
  const { preview, cacheGet } = useDataScope();
  const { status } = useApp();
  const [data, setData] = useState<LearnBundle | null>(() => preview ? cacheGet<LearnBundle>("learn")?.data ?? null : cache?.data ?? null);
  const [state, setState] = useState<DataState>((preview ? cacheGet<LearnBundle>("learn") : cache?.data) ? "ready" : "loading");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    if (preview) return;
    const key = selectedSemester ?? "current";
    const cached = cache?.key === key ? cache : null;
    setError(null);
    if (!force && cached && Date.now() - cached.ts <= CACHE_TTL) {
      setData(cached.data);
      setState("ready");
      return;
    }
    if (force && cached) cached.ts = 0;
    setState("loading");
    if (!cached) setData(null);
    const request = requestLearnBundle();
    try {
      const next = await request.promise;
      if (!isCurrentLearnScope(request)) return;
      setData(next);
      setState("ready");
    } catch (err) {
      if (!isCurrentLearnScope(request)) return;
      logPageError("LEARN", err);
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [preview]);
  const reload = useCallback(() => load(true), [load]);

  useEffect(() => {
    /* 预览模式（抽屉里的组件预览）跳过：这条 hook 是「挂载即拉」，不跳过就会现爬数据 */
    if (status === "ready" && !preview && !isPreviewMode()) void load();
  }, [status, load]);

  // 后台静默刷新（learnX 式）换缓存时，挂载中的页面实时跟进
  useEffect(
    () => {
      if (preview) return;
      return subscribeLearnData(() => {
        const d = getLearnSnapshot();
        if (d) {
          setData((prev) => (prev === d ? prev : d));
          setState("ready");
          setError(null);
        }
      });
    },
    [preview],
  );

  return { data, state, error, reload };
}

/* ============ 学期列表（learnX SemesterSelection） ============ */

/** 学期列表 + 当前学期（用于"最新"标记），三态 */
const SEM_KEY = "semesters";
const SEM_TTL = 30 * 60 * 1000;

export function useSemesters() {
  const { preview, cacheGet, cacheSet } = useDataScope();
  const { status } = useApp();
  const cachedSem = cacheGet<{ list: string[]; current: string | null }>(SEM_KEY)?.data;
  const [list, setList] = useState<string[] | null>(() => cachedSem?.list ?? null);
  const [current, setCurrent] = useState<string | null>(() => cachedSem?.current ?? null);
  const [state, setState] = useState<DataState>(() => (cachedSem ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Promise<[string[], SemesterInfo | null]> | null>(null);

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    if (!pending.current) {
      const request = withLearnDeadline(() => Promise.all([
        learn.getSemesterIdList(),
        learn.getCurrentSemester().catch(() => null),
      ]));
      pending.current = request;
      const clear = () => { if (pending.current === request) pending.current = null; };
      void request.then(clear, clear);
    }
    try {
      const [ids, cur] = await pending.current;
      cacheSet(SEM_KEY, { list: ids, current: cur?.id ?? null });
      setList(ids);
      setCurrent(cur?.id ?? null);
      setState("ready");
    } catch (err) {
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [preview, cacheSet]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<{ list: string[]; current: string | null }>(SEM_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > SEM_TTL) void load(true);
  }, [status, load]);

  return { list, current, state, error, reload: load };
}

/* ============ 选课系统（zhjwxk） ============ */

export interface ZhjwxkData {
  /** p_xnxq 学期串（如 2026-2027-1；xklogin 页提取，失败为兜底推算值） */
  semester: string | null;
  courses: SelectedCourse[];
  queue: QueueCandidate[];
}

/**
 * 选课系统数据源：已选课程（m=yxSearchTab）+ 候补队列（m=dlSearch）。
 * loading / error / retry 三态；accessDenied → AuthRequiredError → 送回登录页。
 */
export function useZhjwxkCourses() {
  const { preview } = useDataScope();
  const { status } = useApp();
  const [data, setData] = useState<ZhjwxkData | null>(null);
  const [state, setState] = useState<DataState>("loading");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (preview) return;
    setState("loading");
    setError(null);
    try {
      const semester = await resolveZhjwxkSemester(xkSession()).catch(() => null);
      const opt = semester ? { semester } : undefined;
      const courses = await getSelectedCourses(xkSession(), opt);
      const queue = await getQueueStatus(xkSession(), opt).catch(() => [] as QueueCandidate[]);
      setData({ semester, courses, queue });
      setState("ready");
    } catch (err) {
      logPageError("ZHJWXK", err);
      // 会话过期（稳定性专项）：softRecover 全链重建 → 原地重取一次；仍败才亮错
      if (isAuthError(err) && (await softRecover("xk-boot"))) {
        try {
          const semester = await resolveZhjwxkSemester(xkSession()).catch(() => null);
          const opt = semester ? { semester } : undefined;
          const courses = await getSelectedCourses(xkSession(), opt);
          const queue = await getQueueStatus(xkSession(), opt).catch(() => [] as QueueCandidate[]);
          setData({ semester, courses, queue });
          setState("ready");
          return;
        } catch { /* 落错误条 */ }
      }
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status]);

  useEffect(() => {
    if (status === "ready" && !preview) void load();
  }, [status, load]);

  return { data, state, error, reload: load };
}

/* ============ 选课工作台（nextthuxk v1.4.9 管线移植） ============ */

/* 暂存 / 草稿 / 自定义占用（nextthuxk §7.4/§5，localStorage 持久化） */
export interface XkStageItem { code: string; seq: string; name: string; teacher: string; time: string; credits: number; flag: XkFlag; zy: number; baseFlag: XkFlag; /** 选课文字说明（外校真实时间载体，预览时间轴解析用） */ note?: string }
export interface XkDraft { name: string; courses: XkStageItem[] }
export interface XkManualEvent { id: string; name: string; code: string; seq: string; time: string; manual: true; credits: number; /** 时钟段占用（时间轴预览用） */ begin?: string; end?: string; day?: number }
const LS = {
  stage: "onethu.xk.stageCart",
  drafts: "onethu.xk.savedDrafts",
  manual: "onethu.xk.manualEvents",
};
function lsGet<T>(key: string, fallback: T): T {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function lsSet(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    /* 忽略配额/隐私模式 */
  }
}

/** 选课会话单例（WeakMap 缓存键必须稳定；凭据来自 CampusSession 内部字段） */
const xkSession=createXkSessionProvider({http,isoFetch:nativeFetch as unknown as typeof universalFetch,
  identity:()=>({...session.xkCredentials,finger3:session.finger3||undefined}),
  onSessionReady:publishSelectionSession});

/** 供 CLI / OH 插件桥复用的共享选课会话（与选课工作台同 WeakMap 键、同原生 nativeFetch 通道） */
export function getSharedXkSession(): ZhjwxkSession {
  return xkSession();
}

/** The gateway reuses the same account-owned selection channel as this page. */
export async function prepareSelectionGatewaySession(): Promise<void> {
  await syncZhjwxkSession(xkSession(), publishSelectionSessionForGateway);
}

/** 学期串缓存（12h）：学期串只在换学期时变；命中省一次 ensure/解析往返 */
const XK_SEM_KEY = "xk:semester";
const XK_SEM_TTL = 12 * 60 * 60 * 1000;
/** 核心数据（已选/候补/队列/方案）持久缓存：按学期键，管线启动 t=0 秒渲右栏（SWR） */
const XK_CORE_KEY = "xk:core";
interface XkCoreSeed {
  selected: XkSelectedRow[];
  candidates: QueueCandidate[];
  queueMap: Record<string, XkQueueInfo>;
  phase: boolean;
  plan: XkPlanItem[];
}

/* ── 一级课表先行管线（levelTable-first）：共享缓存 / 在途去重 / levelFailed 标记 ── */
/** 内存级一级课表缓存（refresh 与目录管线共用一份，小而快，避免同页重复请求） */
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

purgeXkCaches(); // 一次性：清空历轮缓存课表（种子/学期），下次拉取全走实时

let levelCache: { sem: string; at: number; table: Record<string, XkLevelTableRow> } | null = null;
const LEVEL_CACHE_TTL = 5 * 60_000;
/** fresh 重抓的防抖窗口：挂载 refresh 与 loadCatalog 相邻发起时只发一次请求 */
const LEVEL_FRESH_WINDOW = 5_000;
const levelInflight = new Map<string, Promise<Record<string, XkLevelTableRow> | null>>();
/** 一级课表失败/为空的学期（内存标记）：仅这些学期允许全量目录优先（refresh fresh 重抓可自愈解除） */
const levelFailedSems = new Set<string>();

/**
 * 一级课表获取：内存缓存 → 在途共享 → 网络。
 * fresh=true（refresh 用）跳过 levelFailed 标记与长缓存强制重抓（写操作后/换会话自愈），
 * 防抖窗口内仍复用；失败或解析为空（含网格版式页/未开放学期）返回 null 并标记 levelFailed。
 */
async function fetchLevelTable(sem: string, fresh = false): Promise<Record<string, XkLevelTableRow> | null> {
  const hit = levelCache && levelCache.sem === sem ? levelCache : null;
  if (hit && Date.now() - hit.at < (fresh ? LEVEL_FRESH_WINDOW : LEVEL_CACHE_TTL)) return hit.table;
  if (!fresh && levelFailedSems.has(sem)) return null;
  const inflight = levelInflight.get(sem);
  if (inflight) return inflight;
  const run = (async (): Promise<Record<string, XkLevelTableRow> | null> => {
    try {
      const table = await getXkLevelTable(xkSession(), { semester: sem });
      if (Object.keys(table).length === 0) {
        levelFailedSems.add(sem);
        return null;
      }
      levelFailedSems.delete(sem);
      levelCache = { sem, at: Date.now(), table };
      return table;
    } catch (err) {
      levelFailedSems.add(sem);
      logPageError("XK-LEVEL", err);
      // 失登（稳定性专项）：后台触发透明重建，下一轮管线即用活会话（本层只兜类型标签）
      if (isAuthError(err)) void softRecover("xk-level").catch(() => undefined);
      return null;
    } finally {
      levelInflight.delete(sem);
    }
  })();
  levelInflight.set(sem, run);
  return run;
}

/** 志愿检查点（NextTHUxk 2.0 回移，v1.5.0 volNeedsRefresh 本源）：8/12/16/20 点与教务对齐。 */
export const VOL_CHECKPOINTS = [8, 12, 16, 20];

/** 上次同步是否已过期：今天最近的检查点之后没同步过 → 需要刷新 */
export const volNeedsRefresh = (lastSyncMs: number, now = new Date()): boolean => {
  if (!lastSyncMs) return true;
  const passed = VOL_CHECKPOINTS.filter((h) => h <= now.getHours());
  if (!passed.length) return false;
  const latest = new Date(now);
  latest.setHours(passed[passed.length - 1]!, 0, 0, 0);
  return lastSyncMs < latest.getTime();
};

/** 下一个检查点时间（UI 提示用） */
export const nextVolCheckpoint = (now = new Date()): Date => {
  const d = new Date(now);
  const next = VOL_CHECKPOINTS.find((h) => h > now.getHours());
  if (next) d.setHours(next, 0, 0, 0);
  else {
    d.setDate(d.getDate() + 1);
    d.setHours(VOL_CHECKPOINTS[0]!, 0, 0, 0);
  }
  return d;
};

/** 志愿补拉池行（渲染行投影：只拉「正在看的行」涉及的院系——用户定稿：任何数据不整库预爬） */
export interface XkVolPoolRow { code: string; seq: string; department?: string }

export interface XkWorkbench {
  semester: string | null;
  selected: XkSelectedRow[];
  candidates: QueueCandidate[];
  phase: boolean;
  queueMap: Record<string, XkQueueInfo>;
  catalog: XkCourse[];
  volMap: Record<string, XkVolInfo>;
  levelTypes: Record<string, string>;
  coreState: DataState;
  queueState: DataState | "idle";
  /** 志愿数据同步态（检查点 8/12/16/20 驱动 + 挂载即补） */
  volState: DataState | "idle";
  /** 上次志愿同步时间戳（0=未同步） */
  volLastSync: number;
  refreshVol: (pool: XkVolPoolRow[], force?: boolean) => Promise<void>;
  /** 左栏实时搜索（浏览=服务端页取 / 搜索=真页数探测+可加载全部） */
  searchState: DataState | "idle" | "loadingMore";
  /** 服务端搜索原始行池（不含已选/候补兜底行，供 UI 分页与去重判断） */
  searchRaw: XkCourse[];
  searchRows: XkRow[];
  searchPage: number;
  searchHasMore: boolean;
  searchIncomplete: boolean;
  /** 教务底部「共 N 条记录」锁死总数（0=未知） */
  searchTotalRows: number;
  searchTotalPages: number;
  searchRunId: number;
  searchError: string | null;
  newSearch: (meta: XkSearchMeta) => Promise<void>;
  cancelSearch: () => void;
  gotoPage: (page: number, reviewScan?: { matches: (course: XkCourse) => boolean; append: boolean }) => Promise<void>;
  loadAllSearch: () => Promise<void>;
  retrySearch: () => Promise<void>;
  error: string | null;
  busy: string | null;
  toast: string | null;
  /** fresh=true（默认，手动刷新/重试）强抓一级课表自愈；挂载走 false 允许同学期缓存秒渲 */
  refresh: (fresh?: boolean) => Promise<void>;
  submit: (code: string, seq: string, zy: number, flag: XkFlag) => Promise<void>;
  drop: (code: string, seq: string, isQueue: boolean) => Promise<void>;
  changeZy: (code: string, seq: string, zy: number) => Promise<void>;
  setToast: (t: string | null) => void;
  /** 合并行（目录∪志愿∪余量∪已选∪候补，nextthuxk §9 selector join） */
  courses: XkRow[];
  canAdjustZy: (code: string, seq: string, targetZy: number) => boolean;
  stageCart: XkStageItem[];
  addToStage: (row: XkRow, flag: XkFlag, zy: number) => void;
  addManyToStage: (items: XkStageItem[]) => number;
  replaceStageCart: (items: XkStageItem[]) => void;
  removeFromStage: (code: string, seq: string) => void;
  updateStageItem: (code: string, seq: string, patch: { flag?: XkFlag; zy?: number }) => void;
  importStageItem: (item: XkStageItem) => void;
  savedDrafts: XkDraft[];
  saveDraft: (name: string) => void;
  saveItemsAsDraft: (name: string, items: XkStageItem[]) => number;
  deleteDraft: (idx: number) => void;
  removeFromDraft: (idx: number, code: string, seq: string) => void;
  updateDraftPreference: (idx: number, code: string, seq: string, zy: number) => void;
  saveCurrentAsDraft: (name: string) => void;
  exportDraft: (idx: number) => Promise<void>;
  importDraft: () => void;
  submitDraft: (idx: number) => Promise<void>;
  manualEvents: XkManualEvent[];
  addManualEvent: (name: string, day: number, slot: number) => void;
  addManualEventRange: (name: string, day: number, begin: string, end: string) => void;
  removeManualEvent: (id: string) => void;
  clearManualEvents: () => void;
  previewMode: "selected" | "stage" | "draft";
  previewDraftIdx: number;
  setPreview: (mode: "selected" | "stage" | "draft", idx?: number) => void;
  progress: string | null;
  setProgress: (s: string | null) => void;
  refreshQueue: () => Promise<void>;
  previewItems: Array<SlotItem & { time: string }>;
  previewIndex: SlotIndex;
  semesterOverride: string | null;
  setSemesterOverride: (sem: string | null) => Promise<void>;
  semesterOptions: Array<{ value: string; label: string }>;
  plan: XkPlanItem[];
  fetchPlanOfferings: (codes: string[]) => Promise<XkRow[]>;
  loadDetail: (code: string, teacherId?: string) => Promise<XkCourseDetail | null>;
  /** 官方教评（#31 xgpg AJAX，教师粒度 1-7 分分布）；key=课号 */
  // ratings: Record<string, XkRatingRow[]>;   // 【教评#31冻结】
  /** 按课号批量补拉教评（去重缓存 + 顺序节流，UI 只管把可见课号丢进来） */
  // fetchRatings: (codes: string[]) => void;   // 【教评#31冻结】
  /** 单课号直取（简介弹窗用）：缓存命中即时回；null=失败（网络/会话），[]=该课无教评 */
  // getRatings: (code: string) => Promise<XkRatingRow[] | null>;   // 【教评#31冻结】
}

export interface XkSearchMeta {
  /** 课程名关键词（纯数字时归入 kch） */
  kcm: string;
  kch: string;
  teacher: string;
  department: string;
  weekday: string;
  section: string;
  grade: string;
  rxklxm: string;
  kctsm: string;
  onlyAvailable: boolean;
  gradAvail: boolean;
}

/**
 * 选课工作台数据源（nextthuxk v1.4.9 显示规格 §9 reducer 骨架的 hook 形态）：
 * 已选/候补/余量为核心数据（每次刷新拉取）；目录+志愿走模块缓存（SWR 思路）。
 * 写操作串行（token 一次性，v1.3.12 结论），完成后自动刷新已选/候补/余量。
 */
export function useXkWorkbench(): XkWorkbench {
  const uiLocale = useUiLocale();
  const { status } = useApp();
  const [semester, setSemester] = useState<string | null>(null);
  const [semesterOverride, setSemesterOverrideState] = useState<string | null>(null);
  // 官方教评（#31）：课号 → 教师行。localStorage 按学期持久（教评学期内不变），
  // 会话内 tried 集防止空数据课号被反复打；500ms 间隔节流防限流（油猴脚本同款节奏）。
// 【特性冻结 2026-09-10】官方教评（#31）暂停：xgpg 端点对登录会话全 500（无登录态 curl 正常）。（整块注释保留：缓存/节流/熔断/学期失效均就绪）
//   const [ratings, setRatings] = useState<Record<string, XkRatingRow[]>>({});
//   // 教评只覆盖本校课程：外校课号（PK/GPK/BW 前缀或 0000 开头数字段——北大本科
//   // 课在本系统里就是 0000xxxxx 编码）打过去必 500，直接跳过
//   const ratingCovered = (code: string): boolean => {
//     const c = String(code || "");
//     if (!c) return false;
//     if (/^(GPK|PK|BW)/i.test(c)) return false;
//     return !c.startsWith("0000");
//   };
//   const ratingDeadRef = useRef(false);   // 500 熔断（连败≥2）：本会话不再打，下会话自愈
//   const ratingFailStreakRef = useRef(0);
//   const ratingsRef = useRef<Record<string, XkRatingRow[]>>({});
//   const ratingTriedRef = useRef<Set<string>>(new Set());
//   const ratingBusyRef = useRef(false);
//   const ratingQueueRef = useRef<string[]>([]);
//   const semForRatings = semester ?? semesterOverride;
//   useEffect(() => {
//     if (!semForRatings) return;
//     ratingsRef.current = {};
//     ratingTriedRef.current = new Set();
//     try {
//       const saved = localStorage.getItem(`onethu-xk-ratings-${semForRatings}`);
//       if (saved) {
//         const parsed = JSON.parse(saved) as Record<string, XkRatingRow[]>;
//         const keep: Record<string, XkRatingRow[]> = {};
//         for (const [k, v] of Object.entries(parsed)) if (v && v.length) keep[k] = v;   // 空条目（历史毒化）当 miss 重拉
//         ratingsRef.current = keep;
//         setRatings({ ...keep });
//       }
//     } catch { /* 缓存坏 → 空表重拉 */ }
//   }, [semForRatings]);
//   const persistRatings = (): void => {
//     if (!semForRatings) return;
//     try {
//       const keep: Record<string, XkRatingRow[]> = {};
//       for (const [k, v] of Object.entries(ratingsRef.current)) if (v && v.length) keep[k] = v;   // 空结果不落盘：真无教评的课每会话重试 1 次，一次抖动不毒化整学期
//       localStorage.setItem(`onethu-xk-ratings-${semForRatings}`, JSON.stringify(keep));
//     } catch { /* 满 → 弃 */ }
//   };
//   const drainRatingQueue = useCallback(async (): Promise<void> => {
//     if (ratingBusyRef.current) return;
//     ratingBusyRef.current = true;
//     try {
//       for (;;) {
//         const code = ratingQueueRef.current.shift();
//         if (!code) break;
//         try {
//           const rows = await fetchXkRatings(xkSession(), { semester: semForRatings ?? undefined, code });
//           ratingsRef.current[code] = rows;
//           ratingFailStreakRef.current = 0;
//         } catch {
//           ratingTriedRef.current.add(code); // 会话/网络失败：本会话不再打这课号
//           if (++ratingFailStreakRef.current >= 2) {
//             // 连败熔断：500 族错误连着来 = 服务端查询态异常，继续打只会刷爆
//             // 日志并加重服务端负担。清队，本会话静默；下会话自愈重试。
//             ratingDeadRef.current = true;
//             ratingQueueRef.current.length = 0;
//           }
//         }
//         setRatings({ ...ratingsRef.current });
//         await new Promise((r) => setTimeout(r, 500)); // 节流防限流
//       }
//       persistRatings();
//     } finally {
//       ratingBusyRef.current = false;
//     }
//   }, [semForRatings]);
//   const fetchRatings = useCallback((codes: string[]): void => {
//     if (!semForRatings) return; // 学期末就绪不抓（缓存键按学期；就绪后本回调身份变化自动重触发）
//     if (ratingDeadRef.current) return; // 熔断后静默
//     const need = codes.filter((c) => c && ratingCovered(c) && !(c in ratingsRef.current) && !ratingTriedRef.current.has(c) && !ratingQueueRef.current.includes(c));
//     if (!need.length) return;
//     ratingQueueRef.current.push(...need);
//     void drainRatingQueue();
//   }, [drainRatingQueue, semForRatings]);
//   // 单课号直取（弹窗）：不走节流队列（单发无压力），缓存共享；失败返回 null 供 UI 提示
//   const getRatings = useCallback(async (code: string): Promise<XkRatingRow[] | null> => {
//     if (!semForRatings) return null;
//     if (!ratingCovered(code)) return [];
//     if (ratingDeadRef.current) return null;
//     if (code in ratingsRef.current) return ratingsRef.current[code] ?? [];
//     if (ratingTriedRef.current.has(code)) return null;
//     try {
//       const rows = await fetchXkRatings(xkSession(), { semester: semForRatings, code });
//       ratingsRef.current[code] = rows;
//       setRatings({ ...ratingsRef.current });
//       persistRatings();
//       return rows;
//     } catch {
//       ratingTriedRef.current.add(code);
//       return null;
//     }
//   }, [semForRatings]);
  /* ── 管线代数（generation）+ 学期栏唯一真源 ──
   * semBarRef：学期栏当前选中值镜像（唯一真源）。setSemesterOverride 同步写入——select 本帧
   * 即显示新学期、绝不回跳旧值；refresh/loadCatalog/refreshQueue 一切入口都先读它，
   * 绝不基于旧学期继续。
   * genRef：切学期等打断入口 +1；所有在途 level/core/catalog/vol 请求 resolve 后先比对代数，
   * 不一致一律丢弃（旧 semRef/catSemRef 学期比对守卫的统一升级）。
   * pipelineSemRef：最近一次整序管线的学期，识别"新学期开始"再 +1；初始挂载为 null 不算
   * 打断——mount 时 refresh 与 loadCatalog 并发启动，必须共享同一代才能双双生效。 */
  const genRef = useRef(0);
  const semBarRef = useRef<string | null>(null);
  /** 暂存车镜像（commitCore 声明早于 stageCart useState，闭包走 ref；
   *  课余量按需查询集要并入暂存课——插件实锤暂存不在查询集则余量徽章恒空） */
  const stageCartRef = useRef<XkStageItem[]>([]);
  const pipelineSemRef = useRef<string | null>(null);
  /** 同代同学期整序管线在途去重（mount 时 idle 触发与 loadCatalog 竞态只跑一遍全量抓取） */
  const pipelineInflightRef = useRef<{ sem: string; gen: number; promise: Promise<void> } | null>(null);
  /** 核心数据（已选/候补/队列/方案）单写者序号：写后核心刷新永远取代在途管线的核心提交 */
  const coreSeqRef = useRef(0);
  /** 本轮管线启动时右栏是否已有缓存秒渲旧值（true 时 commitCore 失败保旧不闪红） */
  const coreSeededRef = useRef(false);
  /** 两段状态机内部标志：levelRendered = 一级课表 partial 行已提交（catalogState 仍 "loading"，
   *  左栏继续"加载中"）；fullReady = 全量目录已合并（catalogState="ready"，
   *  volNeedsRefresh 后台重校验只允许在此之后启动，且此后绝不用 partial 行降级覆盖全量行）。 */
  const [selected, setSelected] = useState<XkSelectedRow[]>([]);
  const [candidates, setCandidates] = useState<QueueCandidate[]>([]);
  const [phase, setPhase] = useState(false);
  const [queueMap, setQueueMap] = useState<Record<string, XkQueueInfo>>({});
  const [catalog, setCatalog] = useState<XkCourse[]>([]);
  const [volMap, setVolMap] = useState<Record<string, XkVolInfo>>({});
  const [levelTypes, setLevelTypes] = useState<Record<string, string>>({});
  const [coreState, setCoreState] = useState<DataState>("loading");
  const [queueState, setQueueState] = useState<DataState | "idle">("idle");
  const [volState, setVolState] = useState<DataState | "idle">("idle");
  const lastVolSyncRef = useRef(0);
  const volTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const volDeptsRef = useRef<Record<string, number>>({}); // 本会话已拉院系（"ty"=体育）
  const volRetriedRef = useRef<Record<string, number>>({}); // 缺行重拉 "d:院系" / 定向课号 "k:课号"，每会话一次
  const volDataRef = useRef<Record<string, XkVolRow>>({}); // volMap 镜像（回调内判定缺行用）
  const volInflightRef = useRef(false);
  const volPoolRef = useRef<XkVolPoolRow[]>([]); // 最近一次补拉池（检查点 force 重拉用）
  const volPendingRef = useRef<{ pool: XkVolPoolRow[]; force: boolean } | null>(null);
  const refreshVolRef = useRef<(pool: XkVolPoolRow[], force?: boolean) => Promise<void>>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const draftSubmitInFlight = useRef(false);
  const writeInFlight = useRef(false);
  const [toast, setToast] = useState<string | null>(null);

  /** 学期栏唯一真源的同步写入（state + ref 同帧一致，select 不回跳） */
  const setSemBar = useCallback((sem: string | null) => {
    semBarRef.current = sem;
    setSemester(sem);
  }, []);

  /* ── 核心数据提交（右栏数据 = 已选/候补/队列/方案，一级课表兜底）──
   * 单写者（coreSeqRef）：写后核心刷新永远取代在途管线的核心提交，杜绝旧数据覆盖新数据。
   * 失登自愈（稳定性专项 2026-09-11 后）：不整页重载——HttpClient 实例级
   * 透明重放 + softRelogin 单飞重建（60s 热缓存），SWR 保旧/错误条兜底。 */
  /** 一级课表入参改传在途 Promise（2026-09 性能专项）：它只是「已选为空」时的兜底，
   *  99% 场景用不上——懒求值后核心 4 路请求与一级课表抓取并行，右栏刷新省一个串行往返 */
  const commitCore = useCallback(async (sem: string, ltP: Promise<Record<string, XkLevelTableRow> | null> | null, myGen: number): Promise<XkPlanItem[]> => {
    const coreSeq = ++coreSeqRef.current;
    const opt = { semester: sem };
    // 失登自愈（稳定性专项 2026-09-11）：auth 错 → softRecover 全链重建 → 整组
    // 原地重试一次（有界：每轮调用至多一轮）。此前直接 return []——当轮右栏
    // 数据缺失要等下一条管线；会话已能透明重建，原地补齐才是「任何时刻稳定」。
    for (let authRound = 0; authRound < 2; authRound++) {
    try {
      // 课余量改按需逐门查（2026-09-14 对齐插件）：查询集 = 已选+候补+暂存，
      // kyl 只发 p_kch 单课请求（并发 5）。已选/候补两路 promise 共享，队列
      // 路等它们出结果再查——多一个往返，换掉旧版 100+ 页全目录爬。
      const selP = getXkSelectedFull(xkSession(), opt).catch((err: unknown) => { if (isAuthError(err)) throw err; return [] as XkSelectedRow[]; });
      const candP = getQueueStatus(xkSession(), opt).catch((err: unknown) => { if (isAuthError(err)) throw err; return [] as QueueCandidate[]; });
      const queueCodes = async (): Promise<string[]> => {
        const [s2, c2] = await Promise.all([selP, candP]);
        return [...new Set([...s2.map((r) => r.code), ...c2.map((r) => r.code), ...stageCartRef.current.map((x) => x.code)])];
      };
      const [sel, cand, qd, plan] = await Promise.all([
        selP,
        candP,
        queueCodes().then((codes) => getXkQueueData(xkSession(), { ...opt, codes })).catch((err: unknown) => { if (isAuthError(err)) throw err; return { map: {}, phase: false }; }),
        getXkPlan(xkSession(), opt).catch((err: unknown) => { if (isAuthError(err)) throw err; return [] as XkPlanItem[]; }),
      ]);
      if (genRef.current !== myGen || coreSeqRef.current !== coreSeq) return plan; // 已打断/已被更新的核心刷新取代：丢弃
      // 一级课表兜底（v1.4.9）：已选查询拿不到行（选课阶段切换/页面变更）时，
      // 用刚抓的一级课表重建（含课名/教师/学分），不再二次请求——此时才等它
      let selFinal = sel;
      if (!selFinal.length) {
        // 罕见兜底（选课阶段切换/页面变更导致已选查询拿不到行）：此时才按需拉一级课表
        const lt = ltP ? await ltP : await fetchLevelTable(sem, false);
        if (genRef.current !== myGen || coreSeqRef.current !== coreSeq) return plan;
        if (lt) {
          selFinal = Object.entries(lt).map(([k, v]) => {
            const i = k.indexOf("_");
            return { code: k.slice(0, i), seq: k.slice(i + 1) || "0", name: v.name ?? "", teacher: v.teacher ?? "", time: "", credits: v.credits ?? 0, typeLabel: v.typeLabel, typeCode: v.typeCode, zy: 0 };
          });
        }
      }
      setSelected(selFinal);
      setCandidates(cand);
      setQueueMap(qd.map);
      setPhase(qd.phase);
      setPlan(plan);
      setQueueState("ready");
      setCoreState("ready");
      void backfillSelTimes(selFinal); // 已选时间列解析失败者：p_kch 逐门实时回填（后台，不阻塞）
      // 核心数据落持久缓存（下轮挂载/重启 t=0 秒渲右栏）+ 学期串持续保鲜
      cacheSet(`${XK_CORE_KEY}:${sem}`, { selected: selFinal, candidates: cand, queueMap: qd.map, phase: qd.phase, plan });
      cacheSet(XK_SEM_KEY, sem);
      return plan; // ★ 右栏就绪（渲染顺序固定：先右后左）
    } catch (err) {
      if (genRef.current !== myGen || coreSeqRef.current !== coreSeq) return [];
      if (isAuthError(err) && authRound === 0) {
        logPageError("XK-CORE-AUTH", err);
        if (await softRecover("xk-core")) continue;   // 重建成功 → 重试整组
        setCoreState("error");
        setError(explainNetworkError(err));
        return [];
      }
      // 失登不再整页重载（重载=app 重启回首页目录，搜索/培养方案状态全丢——2026-09-03 实录
      // 「课表跳转过一会又刷成首页」）。会话每次调用自动重建（60s 热缓存），SWR 保旧/错误条兜底。
      if (isAuthError(err)) {
        logPageError("XK-CORE-AUTH", err);
        setCoreState("error");
        setError(explainNetworkError(err));
        return [];
      }
      if (coreSeededRef.current) return []; // 秒渲旧值在屏：保旧不闪红（SWR），重试/下轮再验证
      logPageError("ZHJWXK", err);
      setCoreState("error");
      setError(explainNetworkError(err));
      throw err; // 右栏失败：整序管线到此为止，左栏保持 loading（顺序固定）
    }
    }
    return []; // 不可达（try 必 return 或 catch 必 return/throw）——TS 穷尽性兜底
  }, []);

  /** 一级课表到位：课型表 + partial 行立即提交。fullReady 之后（全量行已在）
   *  绝不用 partial 行降级覆盖（写后核心刷新路径），只更新课型表。 */
  /** 一级课表只用于课型标签（必修/限选/任选/体育）；partial 目录行已随批量淘汰一起废弃 */
  const applyLevelTypes = useCallback((lt: Record<string, XkLevelTableRow>) => {
    setLevelTypes(levelTypesOf(lt));
  }, []);

  /**
   * 整序管线（两栏由同一 generation 驱动，渲染顺序固定：先右后左）：
   *   Phase R（右）：一级课表（同学期缓存秒渲 → 网络）→ 核心数据提交 → 右栏就绪；
   *                 catalogState 才翻 "ready"，左栏在此之前只显示加载中；
   *                 失败保留 level 行走可重试 ErrorNote，不白屏。
   * 所有 await resolve 后先比对 generation，不一致一律丢弃；同代同学期在途去重。
   */

  const runPipeline = useCallback((sem: string, freshLevel: boolean): Promise<void> => {
    // 新学期开始 = 打断：代数 +1（初始挂载 pipelineSemRef=null 不算，见上）
    if (pipelineSemRef.current !== null && pipelineSemRef.current !== sem) genRef.current += 1;
    pipelineSemRef.current = sem;
    const myGen = genRef.current;
    const inflight = pipelineInflightRef.current;
    if (inflight && inflight.sem === sem && inflight.gen === myGen) return inflight.promise;
    // 管线启动：复位两段标志；右栏核心种子秒渲（左栏数据源已切换服务端实时搜索）
    // t=0 右栏：上次核心数据秒渲，commitCore 到达后静默覆盖（SWR）
    const coreSeed = cacheGet<XkCoreSeed>(`${XK_CORE_KEY}:${sem}`);
    if (coreSeed) {
      setSelected(coreSeed.data.selected);
      setCandidates(coreSeed.data.candidates);
      setQueueMap(coreSeed.data.queueMap);
      setPhase(coreSeed.data.phase);
      setPlan(coreSeed.data.plan);
      setQueueState("ready");
      setCoreState("ready");
    } else {
      setCoreState("loading");
    }
    coreSeededRef.current = Boolean(coreSeed);
    scheduleVolSync(); // NextTHUxk 2.0：志愿数据检查点同步（挂载即补 + 8/12/16/20 对齐）
    if (coreSeed) void backfillSelTimes(coreSeed.data.selected); // 种子秒渲的时间缺口同样回填
    const entry: NonNullable<typeof pipelineInflightRef.current> = {
      sem,
      gen: myGen,
      promise: (async () => {
        // ── 已选优先（2026-09）：全校一级课表巨型单页不再进挂载路径——
        //  它只值课型标签 + 「已选为空」兜底，后者已改为 commitCore 内按需拉取。
        //  关键路径 = 入口会话链 + 核心 4 路并行，已选/候补/队列/方案最快上屏。
        let plan: XkPlanItem[] = [];
        try {
          plan = await commitCore(sem, null, myGen);
        } catch { return; } // 右栏失败：错误态已在 commitCore 落定
        void plan;
      })(),
    };
    pipelineInflightRef.current = entry;
    return entry.promise.finally(() => {
      if (pipelineInflightRef.current === entry) pipelineInflightRef.current = null;
    });
  }, [commitCore]);

  /** 写操作后的轻量自愈：只重抓核心数据（右栏 4 路并行）；一级课表不进刷新路径。 */
  const refreshCore = useCallback(async () => {
    const sem = semBarRef.current; // 学期栏选中值唯一真源
    if (!sem) return;
    await commitCore(sem, null, genRef.current).catch(() => undefined); // 错误已在 commitCore 落状态
  }, [status, commitCore]);

  /**
   * 数据刷新入口（手动"刷新数据"/挂载）：学期栏当前选中值是唯一真源——入口先读 semBarRef，
   * 绝不基于旧学期继续。fresh=true（默认）强抓一级课表自愈；挂载走 fresh=false 允许同学期缓存秒渲。
   */
  const refresh = useCallback((fresh = true): Promise<void> => {
    const myGen = genRef.current;
    return (async () => {
      let sem = semBarRef.current;
      if (!sem) {
        // 学期串缓存（12h）命中：零网络起步；未命中才走 ensure 解析
        const semHit = cacheGet<string>(XK_SEM_KEY);
        const semFresh = semHit && Date.now() - semHit.at < XK_SEM_TTL ? semHit.data : null;
        sem = semFresh ?? (await resolveZhjwxkSemester(xkSession()).catch(() => semesterFromDate()));
        if (genRef.current !== myGen) return; // 期间已切学期：作废（semBar 已被新入口写入）
        setSemBar(sem);
      }
      await runPipeline(sem, fresh);
    })();
  }, [status, runPipeline, setSemBar]);

  const runWrite = useCallback(
    async (key: string, fn: (semester: string) => Promise<{ ok: boolean; msg: string }>) => {
      const semester = semBarRef.current;
      if (!semester || writeInFlight.current || draftSubmitInFlight.current) return;
      const generation = genRef.current;
      const isCurrent = () => semester === semBarRef.current && generation === genRef.current;
      writeInFlight.current = true;
      setBusy(key);
      setToast(null);
      try {
        const r = await fn(semester);
        if (isCurrent()) setToast(r.msg);
      } catch (err) {
        logPageError("XK-WRITE", err);
        if (isCurrent()) setToast(explainNetworkError(err));
      } finally {
        levelCache = null; // 写操作可能改了一级课表（选上/退掉），refreshCore 内 fresh 重抓
        try { if (isCurrent()) await refreshCore(); }
        finally { writeInFlight.current = false; setBusy(null); }
      }
    },
    [refreshCore],
  );

  const submit = useCallback(
    (code: string, seq: string, zy: number, flag: XkFlag) =>
      runWrite(`submit-${code}-${seq}`, (semester) =>
        submitXkCourse(xkSession(), { semester, code, seq, zy, flag }).then((res) => {
          if (res.ok) void refreshVolRef.current?.(volPoolRef.current, true); // 提交后志愿统计必变，重拉
          return res;
        }),
      ),
    [runWrite],
  );
  const drop = useCallback(
    (code: string, seq: string, isQueue: boolean) =>
      runWrite(`drop-${code}-${seq}`, (semester) => dropXkCourse(xkSession(), { semester, code, seq, isQueue })),
    [runWrite],
  );
  const changeZy = useCallback(
    (code: string, seq: string, zy: number) =>
      runWrite(`zy-${code}-${seq}`, async (semester) => {
        try { return await changeXkVolunteer(xkSession(), { semester, code, seq, zy }); }
        finally { if (semester === semBarRef.current) void refreshVolRef.current?.(volPoolRef.current, true); }
      }),
    [runWrite],
  );

  useEffect(() => {
    if (status === "ready") void refresh(false); // 挂载允许同学期一级课表缓存秒渲
  }, [status, refresh]);

  // ── 暂存 / 草稿 / 自定义占用 / 预览（nextthuxk §5/§7.4）──
  const [stageCart, setStageCart] = useState<XkStageItem[]>(() => lsGet(LS.stage, []));
  stageCartRef.current = stageCart; // 渲染期镜像（ref 写入幂等，无副作用）
  const [savedDrafts, setSavedDrafts] = useState<XkDraft[]>(() => lsGet(LS.drafts, []));
  const [manualEvents, setManualEvents] = useState<XkManualEvent[]>(() => lsGet(LS.manual, []));
  const [plan, setPlan] = useState<XkPlanItem[]>([]);
  const [previewMode, setPreviewMode] = useState<"selected" | "stage" | "draft">("selected");
  const [previewDraftIdx, setPreviewDraftIdx] = useState(0);
  const [progress, setProgress] = useState<string | null>(null);

  // attr 回填（data.js mergeStaticData：培养方案按课号给目录补必修/限选/任选属性）
  const attrMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of plan) if (p.attr && !m.has(p.code)) m.set(p.code, p.attr);
    return m;
  }, [plan]);
  // 只回填空缺：不覆盖一级课表合并（mergeLevelIntoCatalog）已写入的类型属性，
  // 保证"全量目录到达后不丢一级课表 attr/类型信息"，且与提交用 typeCode 口径一致
  /* ── 左栏数据源：服务端实时搜索（kkxxSearch 分页，与批量同端点同解析器）。
   *  两种模式（对齐教务网页行为，用户点哪页爬哪页）：
   *  · 浏览模式（无任何关键词/筛选）：不预取、不追加——点上一页/下一页/跳页才发那 1 个请求；
   *  · 搜索模式（有关键词或筛选）：并行爬前 3 页；≤50 门即全部加载完（照常翻页）；
   *    >50 门列前 3 页并提示「数据不完整」，用户点「加载全部」才爬余下页，完成后 toast 通知。── */
  const [searchRaw, setSearchRaw] = useState<XkCourse[]>([]);

  /** 志愿数据同步（NextTHUxk 2.0 三层兜底回移；fail-soft 不影响选课主链路）：
   *  ① 院系定向增量（force=检查点全量重拉） ② 缺行院系 force 重拉（错页自愈，
   *  每会话一次） ③ 分院页没有 → 逐课 p_kch 定向查询（每课每会话一次）。
   *  阶段门控：队列阶段概率走排队/余量模型，跳过志愿同步（2.0 定稿）。 */
  const refreshVol = useCallback(
    async (poolRows: XkVolPoolRow[], force = false): Promise<void> => {
      if (phase) return;
      const pool = (poolRows.length || !force ? poolRows : volPoolRef.current).filter((r) => r.code);
      if (!pool.length) return;
      if (volInflightRef.current) {
        const pending = volPendingRef.current;
        const merged = new Map<string, XkVolPoolRow>();
        for (const row of [...volPoolRef.current, ...(pending?.pool ?? []), ...pool]) {
          const key = `${row.code}_${row.seq || "0"}`;
          const previous = merged.get(key);
          merged.set(key, previous?.department && !row.department ? previous : row);
        }
        volPendingRef.current = { pool: [...merged.values()], force: force || !!pending?.force };
        return;
      }
      volPoolRef.current = pool;
      const depts = new Set<string>();
      for (const row of pool) {
        const code = deptCodeOf(row.department ?? "");
        if (code && (force || !volDeptsRef.current[code] && !volRetriedRef.current[`d:${code}`])) depts.add(code);
      }
      const hasSports = pool.some((row) => isSportsCourse({ department: row.department }))
        && (force || !volDeptsRef.current.ty && !volRetriedRef.current["s:ty"]);
      const needsMissingRows = pool.some((row) => {
        if (matchVolRow(volDataRef.current, row.code, row.seq)) return false;
        const code = deptCodeOf(row.department ?? "");
        return !volRetriedRef.current[`k:${row.code}`] || !!code && !volRetriedRef.current[`d:${code}`];
      });
      // Merging volunteer rows rerenders both lists. A completed pool must be
      // inert, including its state and timestamp, when that render requests it again.
      if (!force && !depts.size && !hasSports && !needsMissingRows) return;
      volInflightRef.current = true;
      setVolState("loading");
      try {
        const sess = xkSession();
        const sem = semester ?? undefined;
        // ① 院系定向（只拉渲染行涉及的院系）
        const merge = (rows: Record<string, XkVolRow>): void => {
          if (!Object.entries(rows).some(([key, row]) => volDataRef.current[key] !== row)) return;
          volDataRef.current = { ...volDataRef.current, ...rows };
          setVolMap((prev) => ({ ...prev, ...rows })); // 流式：每院系到手即上屏
        };
        if (hasSports) volRetriedRef.current["s:ty"] = 1;
        if (depts.size || hasSports) {
          const got = await fetchXkVolunteerByDept(sess, {
            semester: sem,
            depts: [...depts],
            hasSports,
            doneMap: volDeptsRef.current,
            force,
            onRows: merge,
          });
          merge(got);
        }
        // ② 缺行院系 force 重拉（错页/过滤器丢失自愈；done 已标但行仍缺也要排——
        // 自愈就住在这里，newDepts 为空时它才更要跑，用户十九报 3a 场景）
        const missing = pool.filter((r) => !matchVolRow(volDataRef.current, r.code, r.seq)
          || force && !deptCodeOf(r.department ?? "") && !isSportsCourse({ department: r.department }));
        if (missing.length) {
          const mdepts = new Set<string>();
          for (const r of missing) {
            const dc = deptCodeOf(r.department ?? "");
            if (dc && (force || !volRetriedRef.current[`d:${dc}`])) {
              volRetriedRef.current[`d:${dc}`] = 1;
              mdepts.add(dc);
            }
          }
          if (mdepts.size) {
            const extra = await fetchXkVolunteerByDept(sess, {
              semester: sem,
              depts: [...mdepts],
              hasSports: false,
              doneMap: volDeptsRef.current,
              force: true,
            });
            merge(extra);
          }
          // ③ 分院视图缺行（用户二十报：070 缺心智探秘）→ 逐课 p_kch 定向查询
          const queriedCodes = new Set<string>();
          for (const r of missing) {
            if (matchVolRow(volDataRef.current, r.code, r.seq) && !(force && !deptCodeOf(r.department ?? ""))) continue;
            if (queriedCodes.has(r.code) || !force && volRetriedRef.current[`k:${r.code}`]) continue;
            queriedCodes.add(r.code);
            volRetriedRef.current[`k:${r.code}`] = 1;
            try {
              const m2 = await fetchXkVolCourse(sess, { semester: sem, code: r.code });
              if (Object.keys(m2).length) {
                merge(m2);
              }
            } catch {
              /* 定向查询失败容忍 */
            }
          }
        }
        lastVolSyncRef.current = Date.now();
        setVolState("ready");
      } catch {
        setVolState("error");
      } finally {
        volInflightRef.current = false;
        if (volPendingRef.current) {
          const pending = volPendingRef.current;
          volPendingRef.current = null;
          void refreshVolRef.current?.(pending.pool, pending.force);
        }
      }
    },
    [status, phase, semester],
  )

  /** 检查点调度链：挂载/学期切换即补一次（过期才算），随后对齐下一个 8/12/16/20 点 */
  const scheduleVolSync = useCallback((): void => {
    if (volTimerRef.current) clearTimeout(volTimerRef.current);
    const tick = (): void => {
      void refreshVolRef.current?.(volPoolRef.current, true); // 检查点：force 重拉保数据新鲜
      volTimerRef.current = setTimeout(tick, Math.max(60_000, nextVolCheckpoint().getTime() - Date.now()));
    };
    if (volNeedsRefresh(lastVolSyncRef.current)) void refreshVolRef.current?.(volPoolRef.current, false);
    volTimerRef.current = setTimeout(tick, Math.max(60_000, nextVolCheckpoint().getTime() - Date.now()));
  }, []);

  refreshVolRef.current = refreshVol;
  // 搜索落地失败的自动重试入口（failSearch 引用）
  const refreshRef = useRef<((fresh?: boolean) => Promise<void>) | null>(null);
  refreshRef.current = refresh as unknown as (fresh?: boolean) => Promise<void>;
  const [searchState, setSearchState] = useState<DataState | "idle" | "loadingMore">("idle");
  const [searchPage, setSearchPage] = useState(1);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchIncomplete, setSearchIncomplete] = useState(false);
  const [searchTotalPages, setSearchTotalPages] = useState(0);
  const [searchTotalRows, setSearchTotalRows] = useState(0); // 教务底部「共 N 条记录」锁死值 // 服务端「共 N 页」真值（0=未知）
  const [searchLoadedTo, setSearchLoadedTo] = useState(0); // 搜索模式已连续加载到第几页
  const [searchRunId, setSearchRunId] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const cancelSearch = useCallback(() => {
    ++searchSeqRef.current;
    searchAbortRef.current?.abort();
  }, []);
  const searchMetaRef = useRef<XkSearchMeta | null>(null);
  const searchRows = useMemo(
    () => {
      // knote 记忆 + 回填（NextTHUxk 2.2.1）：凡见过能解析的时间/有效教师就持久
      // 记下，目录没带回的课（已选不在目录）预览不再残缺——ROW-DIAG 悬案收口
      const knote = cacheGet<XkKnote>("xk-knote")?.data ?? {};
      let knDirty = false;
      for (const c of searchRaw) knDirty = rememberKnote(knote, c.code, c.seq, c.teacher, c.time, c.credits) || knDirty;
      for (const s2 of selected) knDirty = rememberKnote(knote, s2.code, s2.seq, s2.teacher, s2.time, s2.credits) || knDirty;
      if (knDirty) cacheSet("xk-knote", knote, true);
      const rows = applyKnote(buildRows(searchRaw, volMap, queueMap, selected, candidates, levelTypes), knote);
      // 教师空值诊断（悬案收口）：搜索格有名字但行上没有 → 覆盖层嫌疑人
      const odd = searchRaw.length > 0 ? rows.filter((r) => r.selected && (!r.teacher || /^\d{1,3}$/.test(r.teacher))).slice(0, 3) : [];
      // 教师空值诊断（悬案收口）：诊断信息误走 PAGE-ERR 通道会被当错误红条吓人
      //（数据实际已到——SEARCH-ROW/XK-PLAN 都正常）——降级为 debug 日志
      for (const r of odd) void logLine(`ROW-DIAG code=${r.c.code}_${r.c.seq} cTeacher="${r.c.teacher}" selTeacher="${r.sel?.teacher ?? ""}" selTime="${r.sel?.time ?? ""}"`).catch(() => undefined);
      return rows;
    },
    [searchRaw, volMap, queueMap, selected, candidates, levelTypes],
  );

  const fetchXkPage = useCallback(
    async (meta: XkSearchMeta, page: number, signal?: AbortSignal) =>
      searchXkCourses(xkSession(), {
        semester: semBarRef.current ?? undefined,
        page,
        signal,
        kch: meta.kch || undefined,
        kcm: meta.kcm || undefined,
        teacher: meta.teacher || undefined,
        department: meta.department || undefined,
        weekday: meta.weekday || undefined,
        section: meta.section || undefined,
        grade: meta.grade || undefined,
        rxklxm: meta.rxklxm || undefined,
        kctsm: meta.kctsm || undefined,
        onlyAvailable: meta.onlyAvailable || undefined,
        gradAvail: meta.gradAvail || undefined,
      }),
    [status],
  );

  const isBrowsingMeta = (meta: XkSearchMeta): boolean =>
    !meta.kch && !meta.kcm && !meta.teacher && !meta.department && !meta.weekday &&
    !meta.section && !meta.grade && !meta.rxklxm && !meta.kctsm && !meta.onlyAvailable && !meta.gradAvail;

  const failSearch = useCallback((err: unknown, seq: number): void => {
    if (seq !== searchSeqRef.current) return;
    const msg = explainNetworkError(err);
    logPageError("XK-SEARCH", err);
    // 落地类失败自动重试一次：首刷撞自愈窗口（16:33/16:48 实录第二波必成），
    // 等 4.2s（选课侧 3s 冷却 + 余量）后自动重跑 refresh——成功则黄条自愈，
    // 不再让用户手动点重试
    // 引导壳型异常页（htmlHead 带 __vpn_hostname_data）同为可自愈态
    if (/登录未落地|恢复冷却中|__vpn_hostname_data/.test(msg)) {
      setTimeout(() => {
        if (seq === searchSeqRef.current) void refreshRef.current?.(false);
      }, 4200);
    }
    // 失登不整页重载：错误条 + 重试（proxyZhjwxkApi 内部已带 relogin 自愈），保住搜索现场
    setSearchError(msg);
    setSearchState("error");
  }, []);

  const newSearch = useCallback(
    async (meta: XkSearchMeta) => {
      searchAbortRef.current?.abort();
      const { signal } = searchAbortRef.current = new AbortController();
      const seq = ++searchSeqRef.current;
      searchMetaRef.current = meta;
      setSearchError(null);
      setSearchRunId((v) => v + 1);
      setSearchState("loading");
      try {
        if (isBrowsingMeta(meta)) {
          // 浏览模式：像教务网页一样只取用户要的那一页（挂载 = 第 1 页）
          const r = await fetchXkPage(meta, 1, signal);
          if (seq !== searchSeqRef.current) return;
          setSearchRaw(r.rows);
          setSearchPage(1);
          setSearchHasMore(r.hasMore);
          setSearchIncomplete(false);
          setSearchTotalRows(r.totalRows ?? 0);
          setSearchTotalPages(r.totalPages ?? 0);
          setSearchError(r.pageKind === "unknown" ? `教务返回异常页（首段: ${r.htmlHead}）` : null);
          setSearchState("ready");
          return;
        }
        // 搜索模式：第 1 页先行（响应自带服务端「共 N 页」真值）→ 并行探测到 min(N,5) 页
        //（用户定稿：探测并行量扩到 100 门；总数与页数直接读服务端标注，不再猜）
        // 路由已在 UI 层完成（课号→meta.kch、课名→meta.kcm）。此处绝不重新推导——
        // 旧代码在这里按「纯数字才算课号」重推，把 UI 已放入的 kch 清空，
        // kch/kcm 双空 = 无过滤 = 教务返回全目录第 1 页（搜课号出一堆无关课的实锤根因）。
        const base = { ...meta };
        const kw = (meta.kcm || "").trim();
        const p1 = await fetchXkPage(base, 1, signal);
        if (seq !== searchSeqRef.current) return;
        // 课程名 0 行且关键词非数字 → 教师名兜底重试一次（搜索框一框三用）
        let head = p1;
        if (p1.pageKind !== "unknown" && p1.rows.length === 0 && kw && !/^\d{4,}$/.test(kw)) {
          const r2 = await fetchXkPage({ ...base, kcm: "", teacher: kw }, 1, signal);
          if (seq !== searchSeqRef.current) return;
          if (r2.rows.length > 0) {
            head = r2;
            Object.assign(base, { kcm: "", teacher: kw });
            searchMetaRef.current = base;
          }
        }
        const tp = head.totalPages ?? 0;
        const locked = head.totalRows ?? 0; // 底部「共 N 条记录」——爬取完整性的锁死基准（用户定稿：先记死再核对）
        // 用户定稿（2026-09 二稿）：<500 门（≤25 页）→ 除首页外全部并发一口气拉完；
        // ≥500 门 → 先探 5 页（100 门）+ 提示条显式加载全部。tp 解析失败保守探 25 页。
        // 课号精确搜（kcm 空 + kch 非空）= 单页语义：结果至多几行在第 1 页。
        // 绝不探测/重爬——课号搜索的深页教务返回无过滤首页课程（2026-09-03 实录：
        // 搜完一会「变回首页课程」），且 25 连发把代理 token 打满、后续搜索全卡死
        const exactCode = !kw && !!(meta.kch || "").trim();
        const probeTo = exactCode || !head.rows.length ? 1 : tp > 0 ? (tp <= 25 ? tp : 5) : 25;
        // 并发 + 20ms 微错峰（裸并发会被教务打挂——40/74 教训）+ 失败单页重试一次
        const crawlRest = (): Promise<Array<typeof head | null>> => Promise.all(Array.from({ length: probeTo - 1 }, (_, i) =>
          (async (): Promise<typeof head | null> => {
            await sleep(i * 20);
            try {
              return await fetchXkPage(base, i + 2, signal);
            } catch {
              await sleep(150);
              if (signal.aborted) return null;
              try { return await fetchXkPage(base, i + 2, signal); } catch { return null; }
            }
          })()));
        let rest = probeTo >= 2 ? await crawlRest() : [];
        if (seq !== searchSeqRef.current) return;
        // 连续合并：遇失败页即停（洞页绝不用后续页顶包）
        const seen = new Set<string>();
        const merged: XkCourse[] = [];
        const absorb = (r: typeof head): void => {
          for (const c of r.rows) {
            const k = `${c.code}_${c.seq || "0"}`;
            if (!seen.has(k)) { seen.add(k); merged.push(c); }
          }
        };
        let okPages = 1;
        const doMerge = (): void => {
          seen.clear();
          merged.length = 0;
          absorb(head);
          okPages = 1;
          for (const r of rest) {
            if (!r || r.rows.length === 0) break;
            absorb(r);
            okPages += 1;
          }
        };
        doMerge();
        // 核对：实得 < 锁死总数 → 整轮重爬，最多重试 2 次（用户定稿）
        let retries = 0;
        while (!exactCode && locked > 0 && merged.length < locked && retries < 2) {
          retries += 1;
          rest = await crawlRest();
          if (seq !== searchSeqRef.current) return;
          doMerge();
        }
        const deficit = locked > 0 ? locked - merged.length : 0;
        const lastFull = rest.length > 0 && rest[rest.length - 1] !== null && rest[rest.length - 1]!.rows.length >= 20;
        setSearchRaw(merged);
        setSearchPage(okPages);
        setSearchLoadedTo(okPages);
        setSearchTotalPages(tp);
        setSearchTotalRows(locked);
        setSearchHasMore(false);
        setSearchIncomplete(deficit > 0 || tp > okPages || (tp === 0 && okPages === probeTo && lastFull)); // 总数核对优先，页数兜底
        setSearchError(head.pageKind === "unknown" ? `教务返回异常页（首段: ${head.htmlHead}）` : null);
        setSearchState("ready");
        if (deficit > 0) setToast(i18n("state.data.5a755838cd1f", { locked: String(locked), length: String(merged.length), deficit: String(deficit) }));
      } catch (err) {
        failSearch(err, seq);
      }
    },
    [status, fetchXkPage, failSearch],
  );

  /** 搜索模式「加载当前关键词全部」：从第 4 页起爬到空页（5 并发池 + 30ms 限速），完成 toast */
  const loadAllSearch = useCallback(async () => {
    if (searchState === "loading" || searchState === "loadingMore") return;
    const meta = searchMetaRef.current;
    if (!meta) return;
    searchAbortRef.current?.abort();
    const { signal } = searchAbortRef.current = new AbortController();
    const seq = ++searchSeqRef.current;
    setSearchState("loadingMore");
    // 路由只做一次：直接透传 meta（旧的重推导会把课号搜索的 kch 清空 → load-all 变全目录爬取）
    const base = { ...meta };
    const seen = new Set(searchRaw.map((c) => `${c.code}_${c.seq || "0"}`));
    const added: XkCourse[] = [];
    const PAGE_POOL = 5;
    const to = searchTotalPages || searchLoadedTo; // 无真值则无处可爬
    const expected = searchTotalRows; // 锁死基准（0=未知，退回旧行为）
    let empty = false;
    let hadFailure = false;
    const grab = async (i: number): Promise<XkCourse[] | null> => {
      await sleep((i % PAGE_POOL) * 30);
      try {
        return (await fetchXkPage(base, i, signal)).rows;
      } catch {
        await sleep(150);
        if (signal.aborted) return null;
        try { return (await fetchXkPage(base, i, signal)).rows; } catch { return null; }
      }
    };
    // 一整轮补爬 [from..to]，合入 seen/added（去重安全，可重复调用）
    const crawlRange = async (from: number): Promise<void> => {
      for (let p = from; p <= to && !empty; p += PAGE_POOL) {
        const hi = Math.min(p + PAGE_POOL - 1, to);
        const results = await Promise.all(Array.from({ length: hi - p + 1 }, (_, i) => grab(p + i)));
        if (seq !== searchSeqRef.current) return;
        for (const rows of results) {
          if (rows === null) { hadFailure = true; continue; } // 失败页：不终止，保持可重试
          if (rows.length === 0) { empty = true; continue; }
          for (const c of rows) {
            const k = `${c.code}_${c.seq || "0"}`;
            if (!seen.has(k)) { seen.add(k); added.push(c); }
          }
        }
      }
    };
    try {
      await crawlRange(searchLoadedTo + 1);
      if (seq !== searchSeqRef.current) return;
      // 核对总数：不足 → 整段重爬，最多重试 2 次（用户定稿）
      let retries = 0;
      while (expected > 0 && seen.size < expected && retries < 2) {
        retries += 1;
        empty = false;
        hadFailure = false;
        await crawlRange(2);
        if (seq !== searchSeqRef.current) return;
      }
      const deficit = expected > 0 ? expected - seen.size : 0;
      setSearchRaw((prev) => [...prev, ...added]);
      if (empty) setSearchLoadedTo(to);
      setSearchIncomplete(deficit > 0 || (hadFailure && !empty)); // 仍缺：横幅留着可再点
      setSearchState("ready");
      if (deficit > 0) {
        setToast(i18n("state.data.4375e66c768d", { expected: String(expected), size: String(seen.size), deficit: String(deficit) }));
      } else {
        setToast(i18n("state.data.c6f1a8749849", { size: String(seen.size) }));
      }
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      // 部分成功也算数：落已加载的行，可再点继续
      if (added.length) {
        setSearchRaw((prev) => [...prev, ...added]);
        setSearchState("ready");
        setToast(i18n("state.data.4c24a526b2a0", { length: String(added.length) }));
      } else {
        failSearch(err, seq);
      }
    }
  }, [status, searchState, searchRaw, searchTotalPages, searchTotalRows, searchLoadedTo, fetchXkPage, failSearch, setToast]);

  /** 浏览模式翻页：用户点哪页爬哪页（1 个请求），绝不预取 */
  const gotoPage = useCallback(
    async (page: number, reviewScan?: { matches: (course: XkCourse) => boolean; append: boolean }) => {
      const meta = searchMetaRef.current;
      if (!meta || page < 1) return;
      searchAbortRef.current?.abort();
      const { signal } = searchAbortRef.current = new AbortController();
      const seq = ++searchSeqRef.current;
      setSearchState("loading");
      try {
        let r = await fetchXkPage(meta, page, signal);
        const added = [...r.rows];
        const hasNext = () => r.hasMore || (r.totalPages ?? 0) > page;
        for (let scanned = 1; reviewScan && r.pageKind !== "unknown" && hasNext()
          && scanned < 5 && !r.rows.some(reviewScan.matches); scanned++) {
          if (signal.aborted) return;
          const next = await fetchXkPage(meta, page + 1, signal);
          if (next.pageKind === "unknown" || !next.rows.length) break;
          page++;
          r = next;
          added.push(...r.rows);
        }
        if (seq !== searchSeqRef.current) return;
        if (r.pageKind === "unknown" || (!r.rows.length && page > 1)) {
          setSearchState("ready");
          setSearchError(i18n("state.data.xkPageUnavailable"));
          return;
        }
        if (reviewScan?.append) {
          setSearchRaw(previous => [...new Map([...previous, ...added].map(course => [
            `${course.code}/${normSeq(course.seq)}`, course,
          ])).values()]);
          setSearchLoadedTo(page);
          setSearchIncomplete(hasNext());
        } else {
          setSearchRaw(r.rows);
        }
        setSearchPage(page);
        setSearchHasMore(r.hasMore);
        setSearchTotalPages(r.totalPages ?? 0);
        setSearchError(null);
        setSearchState("ready");
      } catch (err) {
        if (seq === searchSeqRef.current) {
          setSearchState("ready");
          setSearchError(explainNetworkError(err));
        }
      }
    },
    [status, fetchXkPage],
  );

  const retrySearch = useCallback(async () => {
    if (searchMetaRef.current) await newSearch(searchMetaRef.current);
  }, [newSearch]);

  /* ── 已选课程时间实时回填（修复「全部未知时间」）：
   *  旧全量目录曾顺带提供已选课的时间列；实时化后改为按需精确回填——
   *  对时间列解析失败的已选课，逐门 p_kch 查 kkxxSearch（各 1 个小请求，并行），
   *  结果并入 join 池，课表预览/卡片时间列即恢复真实时间。── */
  const [selDetail, setSelDetail] = useState<Record<string, XkCourse>>({});
  // 候补课目录元数据（按课号逐门单查，非全目录爬）：补行无目录可借时学分/容量/余量全 0（卡片浆糊实录）
  const [candCatalog, setCandCatalog] = useState<XkCourse[]>([]);
  const candBackfillRef = useRef<Set<string>>(new Set());
  const selDetailKeysRef = useRef<Set<string>>(new Set());
  const backfillSelTimes = useCallback(
    async (sel: XkSelectedRow[]) => {
      // 只回填「时间列缺失/解析失败」且尚未回填过的课；5 个一批 + 60ms 间隔，不砸教务
      const need = sel.filter((r) =>
        (r.time && parseTimeSlots(r.time).length === 0 || !r.time) &&
        !selDetailKeysRef.current.has(`${r.code}_${r.seq || "0"}`),
      );
      for (let i = 0; i < need.length; i += 5) {
        await Promise.all(need.slice(i, i + 5).map(async (r) => {
          const key = `${r.code}_${r.seq || "0"}`;
          selDetailKeysRef.current.add(key); // 先占位防重复
          try {
            const res = await searchXkCourses(xkSession(), { semester: semBarRef.current ?? undefined, kch: r.code });
            const hit = res.rows.find((c) => c.code === r.code && (c.seq || "0") === (r.seq || "0") && parseTimeSlots(c.time).length > 0);
            if (hit) setSelDetail((prev) => (prev[key] ? prev : { ...prev, [key]: hit }));
          } catch { /* 回填失败容忍：保持现状 */ }
        }));
        if (i + 5 < need.length) await sleep(60);
      }
    },
    [status],
  );

  const enrichedCatalog = useMemo(
    () => (attrMap.size ? catalog.map((c) => (attrMap.has(c.code) && !c.attr ? { ...c, attr: attrMap.get(c.code)! } : c)) : catalog),
    [catalog, attrMap],
  );
  const courses = useMemo(() => {
    // join 池 = 本地目录（批量已淘汰，恒空）∪ 服务端搜索已浏览页 ∪ 已选时间回填行
    // ∪ 已选/候补自持行。此前已选课的行只能靠「恰好被搜过」进池——点别的搜索
    // 把行挤掉，预览块的行/概率就跟着闪没（用户实录：点上去突然显示概率，点
    // 别的东西一下又不显示）。已选行数据 = 已选 API 行自带字段（最小行，
    // partial 标记让余量按未知宽容）；时间列解析失败者仍由 selDetail 回填行覆盖。
    const selRows: XkCourse[] = selected.map((s) => ({
      department: "", code: s.code, seq: s.seq || "0", name: s.name, credits: s.credits ?? 0,
      teacher: s.teacher ?? "", teacherId: "", capacity: 0, remaining: 0,
      gradCapacity: 0, gradRemaining: 0, time: s.time ?? "", note: "", feature: "",
      grade: "", tongshiGroup: "", attr: "", partial: true,
    }));
    const seen = new Set<string>();
    const all: XkCourse[] = [];
    for (const c of [...enrichedCatalog, ...searchRaw, ...Object.values(selDetail), ...selRows, ...candCatalog]) {
      const k = `${c.code}_${c.seq || "0"}`;
      if (!seen.has(k)) { seen.add(k); all.push(c); }
    }
    return applyKnote(buildRows(all, volMap, queueMap, selected, candidates, levelTypes), cacheGet<XkKnote>("xk-knote")?.data ?? {});
  }, [enrichedCatalog, searchRaw, selDetail, candCatalog, volMap, queueMap, selected, candidates, levelTypes]);
  const canAdjustZy = useCallback(
    (code: string, seq: string, targetZy: number) => canAdjustZyFn(courses, code, seq, targetZy),
    [courses],
  );

  const stageSet = useMemo(() => new Set(stageCart.map((s) => `${s.code}_${s.seq}`)), [stageCart]);
  const addToStage = useCallback((row: XkRow, flag: XkFlag, zy: number) => {
    setStageCart((prev) => {
      if (prev.some((s) => s.code === row.c.code && String(s.seq || "0") === String(row.c.seq || "0"))) {
        setToast(i18n("state.data.867cbd70a5b2"));
        return prev;
      }
      setToast(i18n("state.data.acb8456494a1", { name: String(row.name) }));
      const next = [...prev, { code: row.c.code, seq: row.c.seq, name: row.name, teacher: row.teacher, time: row.time, note: row.c.note ?? "", credits: row.credits, flag, zy, baseFlag: row.flag }];
      lsSet(LS.stage, next);
      return next;
    });
  }, []);
  const removeFromStage = useCallback((code: string, seq: string) => {
    setStageCart((prev) => {
      const next = prev.filter((s) => !(s.code === code && String(s.seq || "0") === String(seq || "0")));
      lsSet(LS.stage, next);
      return next;
    });
  }, []);
  const updateStageItem = useCallback((code: string, seq: string, patch: { flag?: XkFlag; zy?: number }) => {
    setStageCart((prev) => {
      const next = prev.map((s) => (s.code === code && String(s.seq || "0") === String(seq || "0") ? { ...s, ...patch } : s));
      lsSet(LS.stage, next);
      return next;
    });
  }, []);
  const importStageItem = useCallback((item: XkStageItem) => {
    setStageCart((prev) => {
      if (prev.some((s) => s.code === item.code && String(s.seq || "0") === String(item.seq || "0"))) return prev;
      const next = [...prev, item];
      lsSet(LS.stage, next);
      return next;
    });
  }, []);

  const persistDrafts = useCallback((next: XkDraft[]) => {
    setSavedDrafts(next);
    lsSet(LS.drafts, next);
  }, []);
  const saveDraft = useCallback((name: string) => {
    if (!stageCart.length) { setToast(i18n("state.data.654c0455ea1b")); return; }
    persistDrafts((() => {
      const base = savedDrafts.length >= 5 ? savedDrafts.slice(0, 4) : savedDrafts;
      return [...base, { name, courses: stageCart }];
    })());
    setToast(i18n("state.data.4a297091d7e8", { name: String(name) }));
  }, [stageCart, savedDrafts, persistDrafts]);
  /** 将推荐组合等指定课程列表直接保存为草稿并立即切到该草稿预览 */
  const saveItemsAsDraft = useCallback((name: string, items: XkStageItem[]): number => {
    if (!items.length) return -1;
    const base = savedDrafts.length >= 5 ? savedDrafts.slice(0, 4) : savedDrafts;
    const next = [...base, { name, courses: items }];
    persistDrafts(next);
    const idx = next.length - 1;
    setPreviewMode("draft");
    setPreviewDraftIdx(idx);
    setToast(i18n("state.data.4a297091d7e8", { name: String(name) }));
    return idx;
  }, [savedDrafts, persistDrafts]);
  /** 批量加入暂存（自动去重并一次落盘） */
  const addManyToStage = useCallback((items: XkStageItem[]): number => {
    if (!items.length) return 0;
    let added = 0;
    setStageCart((prev) => {
      const merged = [...prev];
      for (const item of items) {
        if (!merged.some((s) => s.code === item.code && String(s.seq || "0") === String(item.seq || "0"))) {
          merged.push(item);
          added += 1;
        }
      }
      lsSet(LS.stage, merged);
      return merged;
    });
    return added;
  }, []);
  /** 整表替换暂存箱（应用算法组合时去重并落盘） */
  const replaceStageCart = useCallback((items: XkStageItem[]) => {
    const deduped: XkStageItem[] = [];
    for (const item of items) {
      if (!deduped.some((s) => s.code === item.code && String(s.seq || "0") === String(item.seq || "0"))) {
        deduped.push(item);
      }
    }
    setStageCart(deduped);
    lsSet(LS.stage, deduped);
  }, []);
  /** 懒加载培养方案课程的开课班次（单课展开或批量展开时按需拉取，按课号缓存不重复请求） */
  const planOfferingsCacheRef = useRef<Map<string, XkCourse[]>>(new Map());
  const fetchPlanOfferings = useCallback(async (codes: string[]): Promise<XkRow[]> => {
    const sem = semBarRef.current ?? semester ?? undefined;
    const uniqueCodes = [...new Set(codes.filter(Boolean))].slice(0, 30);
    const knownByCode = new Map<string, XkCourse[]>();
    for (const c of [...enrichedCatalog, ...searchRaw, ...Object.values(selDetail), ...candCatalog]) {
      if (c.partial) continue;
      const arr = knownByCode.get(c.code) ?? [];
      if (!arr.some((x) => (x.seq || "0") === (c.seq || "0"))) arr.push(c);
      knownByCode.set(c.code, arr);
    }
    const missing = uniqueCodes.filter((code) => !planOfferingsCacheRef.current.has(code) && !(knownByCode.get(code)?.length));
    for (let i = 0; i < missing.length; i += 4) {
      await Promise.all(missing.slice(i, i + 4).map(async (code) => {
        try {
          const res = await searchXkCourses(xkSession(), { semester: sem, kch: code });
          planOfferingsCacheRef.current.set(code, res.rows.filter((r) => r.code === code));
        } catch {
          planOfferingsCacheRef.current.set(code, []);
        }
      }));
      if (i + 4 < missing.length) await sleep(40);
    }
    const collected: XkCourse[] = [];
    const seen = new Set<string>();
    for (const code of uniqueCodes) {
      const rowsForCode = planOfferingsCacheRef.current.get(code) ?? knownByCode.get(code) ?? [];
      for (const c of rowsForCode) {
        const k = `${c.code}_${c.seq || "0"}`;
        if (!seen.has(k)) {
          seen.add(k);
          collected.push(attrMap.has(c.code) && !c.attr ? { ...c, attr: attrMap.get(c.code)! } : c);
        }
      }
    }
    if (!phase && collected.length) {
      await refreshVol(collected.map((c) => ({ code: c.code, seq: c.seq || "0", department: c.department }))).catch(() => undefined);
    }
    return applyKnote(buildRows(collected, volDataRef.current, queueMap, selected, candidates, levelTypes), cacheGet<XkKnote>("xk-knote")?.data ?? {});
  }, [semester, enrichedCatalog, searchRaw, selDetail, candCatalog, attrMap, phase, refreshVol, queueMap, selected, candidates, levelTypes]);
  const deleteDraft = useCallback((idx: number) => {
    persistDrafts(savedDrafts.filter((_, i) => i !== idx));
  }, [savedDrafts, persistDrafts]);
  const removeFromDraft = useCallback((idx: number, code: string, seq: string) => {
    const d = savedDrafts[idx];
    if (!d) return;
    persistDrafts(savedDrafts.map((x, i) => (i === idx ? { ...x, courses: x.courses.filter((c) => !(c.code === code && String(c.seq || "0") === String(seq || "0"))) } : x)));
  }, [savedDrafts, persistDrafts]);
  const saveCurrentAsDraft = useCallback((name: string) => {
    if (!selected.length) { setToast(i18n("state.data.1744c58d26ad")); return; }
    persistDrafts([...savedDrafts, {
      name,
      courses: selected.map((s) => ({
        code: s.code, seq: s.seq, name: s.name, teacher: s.teacher, time: s.time, credits: s.credits,
        flag: (s.typeCode === "006" ? "bx" : s.typeCode === "008" ? "xx" : s.typeCode === "007" ? "rx" : "ty") as XkFlag,
        zy: s.zy || 3, baseFlag: (s.typeCode === "006" ? "bx" : s.typeCode === "008" ? "xx" : s.typeCode === "007" ? "rx" : "ty") as XkFlag,
      })),
    }]);
    setToast(i18n("state.data.993d797826cc", { name: String(name) }));
  }, [selected, savedDrafts, persistDrafts]);
  const updateDraftPreference = useCallback((idx: number, code: string, seq: string, zy: number) => {
    if (draftSubmitInFlight.current || ![1, 2, 3].includes(zy)) return;
    setSavedDrafts(previous => {
      const next = previous.map((draft, index) => index === idx ? {
        ...draft,
        courses: draft.courses.map(course => course.code === code && normSeq(course.seq) === normSeq(seq) ? { ...course, zy } : course),
      } : draft);
      lsSet(LS.drafts, next);
      return next;
    });
  }, []);
  const exportDraft = useCallback(async (idx: number) => {
    const d = savedDrafts[idx];
    if (!d) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify({ v: 1, name: d.name, courses: d.courses }));
      setToast(i18n("state.data.329fbface8f2", { name: String(d.name) }));
    } catch {
      setToast(i18n("state.data.58302b53a63d"));
    }
  }, [savedDrafts]);
  const importDraft = useCallback(() => {
    const raw = globalThis.prompt?.(i18n("state.data.0f1ade7c641d"));
    if (!raw) { setToast(i18n("state.data.a37778f17c5f")); return; }
    try {
      const obj = JSON.parse(raw) as { name?: string; courses?: XkStageItem[] };
      const incoming = obj.courses;
      if (!Array.isArray(incoming)) throw new Error(i18n("state.data.1ad3aeaef070"));
      setStageCart((prev) => {
        const merged = [...prev];
        for (const c of incoming) if (!merged.some((s) => s.code === c.code && String(s.seq || "0") === String(c.seq || "0"))) merged.push(c);
        lsSet(LS.stage, merged);
        setToast(i18n("state.data.315af7fb0ae9", { length: String(incoming.length) }));
        return merged;
      });
    } catch (e) {
      setToast(i18n("state.data.579d5468a97a", { value: String(e instanceof Error ? e.message : String(e)) }));
    }
  }, []);
  /** 差量比较使用教务快照，退选和退出候补全部确认后才开始写入。 */
  const submitDraft = useCallback(async (idx: number) => {
    const draft = savedDrafts[idx];
    if (!draft || busy || writeInFlight.current || draftSubmitInFlight.current) return;
    const semester = semBarRef.current;
    if (!semester || coreState !== "ready") {
      setToast(i18n("state.data.xkDraftNotReady"));
      return;
    }
    const generation = genRef.current;
    const assertSemester = () => {
      if (genRef.current !== generation || semBarRef.current !== semester) {
        throw new Error(i18n("state.data.xkDraftSemesterChanged"));
      }
    };
    const assertSuccess = ({ ok, msg }: { ok: boolean; msg: string }) => {
      if (!ok) throw new Error(msg);
    };
    draftSubmitInFlight.current = true;
    setBusy("promote");
    let started = false;
    try {
      const session = xkSession();
      const [official, waitlist] = await Promise.all([
        getXkSelectedFull(session, { semester, requireTable: true }),
        getQueueStatus(session, { semester }),
      ]);
      assertSemester();
      const { toAdd, toDrop, toDropQueue, adjustments, kept } = planXkDraft(official, waitlist, draft.courses);
      if (toAdd.some(course => official.some(row => row.withdrawLocked && row.code === course.code))) {
        setToast(i18n("pages.zhjwxk.courses.lockedDraftConflict"));
        return;
      }
      if (!toAdd.length && !toDrop.length && !toDropQueue.length && !adjustments.length) {
        setToast(i18n("state.data.4f59a9588280", { name: draft.name }));
        return;
      }
      const lines = [
        i18n("state.data.3361c2cc7a9e", { count: kept }),
        ...adjustments.map(({ course, to }) => i18n("state.data.xkDraftAdjustLine", { name: course.name || course.code, from: course.zy, to })),
        toAdd.length ? i18n("state.data.9d6825c38899", { count: toAdd.length, courses: toAdd.map(c => c.name).join("、") }) : null,
        toDrop.length ? i18n("state.data.661a5ba1d0ca", { count: toDrop.length, courses: toDrop.map(c => c.name).join("、") }) : null,
        toDropQueue.length ? i18n("state.data.xkDraftQueueLine", { count: toDropQueue.length, courses: toDropQueue.map(c => c.name).join("、") }) : null,
      ].filter(Boolean).join("\n");
      if (!(await confirmOk(i18nMsg("state.data.c49ed890d985", { name: draft.name, lines })))) {
        setToast(i18n("state.data.a37778f17c5f"));
        return;
      }
      assertSemester();
      for (const course of toDrop) {
        if (!(await confirmDanger(i18nMsg("state.data.5b1ff08354a0", { name: course.name, code: course.code, value: course.seq || "0" }), CONFIRM_DROP_COURSE))) {
          setToast(i18n("state.data.5e8ccd9c182a", { name: course.name }));
          return;
        }
        assertSemester();
      }
      for (const course of toDropQueue) {
        if (!(await confirmDanger(i18nMsg("state.data.xkDraftExitQueue", { name: course.name }), CONFIRM_DROP_COURSE))) return;
        assertSemester();
      }
      started = true;
      for (const [i, course] of toDrop.entries()) {
        assertSemester();
        setProgress(i18n("state.data.d8141ccb27fe", { value: i + 1, length: toDrop.length, name: course.name }));
        assertSuccess(await dropXkCourse(session, { semester, code: course.code, seq: course.seq, isQueue: false }));
      }
      for (const course of toDropQueue) {
        assertSemester();
        assertSuccess(await dropXkCourse(session, { semester, code: course.code, seq: course.seq, isQueue: true }));
      }
      for (const { course, to } of adjustments) {
        assertSemester();
        setProgress(i18n("state.data.xkDraftAdjustLine", { name: course.name || course.code, from: course.zy, to }));
        assertSuccess(await changeXkVolunteer(session, { semester, code: course.code, seq: course.seq, zy: to }));
      }
      let queued = 0;
      for (const [i, course] of toAdd.entries()) {
        assertSemester();
        setProgress(i18n("state.data.d84b6a7e9fbd", { value: i + 1, length: toAdd.length, name: course.name }));
        const result = await submitXkCourse(session, { semester, code: course.code, seq: course.seq, zy: course.zy || 3, flag: course.flag });
        assertSuccess(result);
        if (result.where === "queue") queued++;
        if (i + 1 < toAdd.length) await new Promise(r => setTimeout(r, 2000));
      }
      setToast(i18n("state.data.xkDraftCompleted", { name: draft.name, added: toAdd.length - queued, queued, dropped: toDrop.length, exited: toDropQueue.length, adjusted: adjustments.length, kept }));
    } catch (err) {
      setToast(i18n("state.data.d92ad0ceef64", { value: err instanceof Error ? err.message : String(err) }));
    } finally {
      try { if (started) await refreshCore(); }
      finally {
        draftSubmitInFlight.current = false;
        setProgress(null);
        setBusy(null);
      }
    }
  }, [savedDrafts, busy, coreState, refreshCore]);

  const addManualEvent = useCallback((name: string, day: number, slot: number) => {
    if (!name.trim()) { setToast(i18n("state.data.88fb2fce716c")); return; }
    const ev: XkManualEvent = { id: `m${Date.now()}`, name: name.trim(), code: `manual-${Date.now()}`, seq: "0", time: `${day}-${slot}(自定义)`, manual: true, credits: 0 };
    setManualEvents((prev) => {
      const next = [...prev, ev];
      lsSet(LS.manual, next);
      return next;
    });
    setToast(i18n("state.data.d7b50ed7e7b5", { value: String(name.trim()) }));
  }, []);
  /** 时钟段占用（时间轴预览）：任意 HH:MM–HH:MM，不占大节槽位 */
  const addManualEventRange = useCallback((name: string, day: number, begin: string, end: string) => {
    if (!name.trim()) { setToast(i18n("state.data.88fb2fce716c")); return; }
    const ev: XkManualEvent = { id: `m${Date.now()}`, name: name.trim(), code: `manual-${Date.now()}`, seq: "0", time: "", manual: true, credits: 0, begin, end, day };
    setManualEvents((prev) => {
      const next = [...prev, ev];
      lsSet(LS.manual, next);
      return next;
    });
    setToast(i18n("state.data.d7b50ed7e7b5", { value: String(name.trim()) }));
  }, []);

  const clearManualEvents = useCallback(() => {
    setManualEvents(() => { lsSet(LS.manual, []); return []; });
  }, []);
  const removeManualEvent = useCallback((id: string) => {
    setManualEvents((prev) => {
      const ev = prev.find((e) => e.id === id);
      const next = prev.filter((e) => e.id !== id);
      lsSet(LS.manual, next);
      if (ev) setToast(i18n("state.data.e6d7b9ff838f", { name: String(ev.name) }));
      return next;
    });
  }, []);

  const setPreview = useCallback((mode: "selected" | "stage" | "draft", idx = 0) => {
    setPreviewMode(mode);
    setPreviewDraftIdx(idx);
  }, []);

  const refreshQueue = useCallback(async () => {
    const myGen = genRef.current; // 期间切学期（generation 变更）则丢弃，防止串课
    setQueueState("loading");
    try {
      const sem = semBarRef.current ?? (await resolveZhjwxkSemester(xkSession()).catch(() => null));
      if (!sem) return;
      const codes = [...new Set([...selected.map((r) => r.code), ...candidates.map((r) => r.code), ...stageCart.map((x) => x.code)])];
      // 渐进上屏：xkqkSearch 首发网格（全量帽/余量+phase）立即 setQueueMap——
      // 条形图先出来，逐门排队数爬完再补第二拍
      const partial = (m: Record<string, import("@onethu/core").XkQueueInfo>, ph: boolean): void => {
        if (genRef.current !== myGen) return;
        setQueueMap(m);
        setPhase(ph);
        setQueueState("ready");
      };
      const qd = await getXkQueueData(xkSession(), { semester: sem, codes, onPartial: partial });
      if (genRef.current !== myGen) return; // 期间已打断：丢弃过期结果
      setQueueMap(qd.map);
      setPhase(qd.phase);
      setQueueState("ready");
      setToast(i18n("state.data.017029db358e", { length: String(Object.keys(qd.map).length), length2: String(candidates.length) }));
    } catch (err) {
      logPageError("XK-QUEUE", err);
      // 失登（稳定性专项）：softRecover 透明重建 → 原地重取一次；仍败才 toast
      if (isAuthError(err) && (await softRecover("xk-queue"))) {
        const codes = [...new Set([...selected.map((r) => r.code), ...candidates.map((r) => r.code), ...stageCart.map((x) => x.code)])];
        const qd = await getXkQueueData(xkSession(), { semester: semBarRef.current ?? semesterFromDate(), codes }).catch(() => null);
        if (qd && genRef.current === myGen) {
          setQueueMap(qd.map);
          setPhase(qd.phase);
          setQueueState("ready");
          setToast(i18n("state.data.017029db358e", { length: String(Object.keys(qd.map).length), length2: String(candidates.length) }));
          return;
        }
      }
      setToast(i18n("state.data.fc8f70858d9c"));
      setQueueState("ready");
    }
  }, [status, candidates, selected, stageCart]);

  const semesterOptions = useMemo(() => {
    const cur = semester ?? semesterFromDate();
    const m = /^(\d{4})-(\d{4})-(\d)$/.exec(cur);
    const opts: Array<{ value: string; label: string }> = [{ value: cur, label: i18n("state.data.2c990a5b9a06", { cur: String(cur) }) }];
    if (m) {
      const y0 = Number(m[1]);
      const s0 = Number(m[3]);
      // 全局学期序号 y*3+(s-1)：一学年 1秋/2春/3夏 顺序递推，跨学年自动进/退位
      const at = (delta: number): { value: string; label: string } => {
        const n = y0 * 3 + (s0 - 1) + delta;
        const y = Math.floor(n / 3);
        const s = (n % 3) + 1;
        const params = { startYear: y, endYear: y + 1 };
        const label = s === 1 ? i18n("state.data.6f0c2bbab1f6", params)
          : s === 2 ? i18n("state.data.606fee690bb1", params) : i18n("state.data.99541445f961", params);
        return { value: `${y}-${y + 1}-${s}`, label };
      };
      // 当前 + 往后 2 个学期（含下学年秋/春，选课系统常提前开放）+ 往回 6 个
      for (let i = 1; i <= 2; i++) opts.push(at(i));
      for (let i = 1; i <= 6; i++) opts.push(at(-i));
    }
    return opts;
  }, [semester, uiLocale]);

  const setSemesterOverride = useCallback(async (sem: string | null) => {
    if (sem && sem !== semBarRef.current) cancelSearch();
    setSemesterOverrideState(sem);
    // ── 打断重启（用户指令：中间一旦被打断都要从头来）──
    // generation+1：在途 level/core/catalog/vol 结果 resolve 后比对代数一律丢弃；
    // pipelineSemRef 预登记目标学期，随后 runPipeline 不再重复 +1（两栏共享同一新代）。
    genRef.current += 1;
    pipelineSemRef.current = sem;
    // 学期栏当前选中值 = 唯一真源：同步写入（本帧 select 即显示新学期，绝不回跳旧值）
    semBarRef.current = sem;
    if (sem) setSemester(sem);
    // 左栏立刻清成空 loading 态（与上面同一批 commit 提交，旧学期数据不多渲染一帧）
    setCatalog([]);
    setVolMap({});
    volDeptsRef.current = {};
    volRetriedRef.current = {};
    volDataRef.current = {};
    lastVolSyncRef.current = 0;
    setLevelTypes({});
    setPlan([]);
    planOfferingsCacheRef.current.clear();
    setQueueMap({});
    setSelected([]);
    setCandidates([]);
    if (sem) {
      await runPipeline(sem, false);
    } else {
      // 回到系统学期：refresh 内解析 p_xnxq 并写回学期栏（带代数检查）
      await refresh(false);
    }
  }, [status, runPipeline, refresh, cancelSearch]);

  const loadDetail = useCallback(async (code: string, teacherId?: string): Promise<XkCourseDetail | null> => {
    // 同课号多班次（不同教师各自 teacherId）必须按 (code, teacherId) 定位——
    // 只按课号 find 恒命中第一行 → 点谁都同一个简介（2026-09-07 用户实录）
    const row = (teacherId
      ? courses.find((r) => r.c.code === code && r.teacherId === teacherId)
      : undefined) ?? courses.find((r) => r.c.code === code) ?? null;
    const tid = row?.teacherId || teacherId || "";
    if (!tid) return null;
    return getXkCourseDetail(xkSession(), { teacherId: tid, code: row?.c.code ?? code }).catch(() => null);
  }, [courses]);

  // 候补课目录元数据回填：每门候补按课号单查一页（1 请求/门，非全目录爬——用户明确否决全量爬），
  // 目录行并入 join 池后 buildRows 自动借出学分/容量/余量/文字说明（插件 allCourses 同效）
  useEffect(() => {
    if (!candidates.length) return;
    // 注意：候补补行本身会让「课号已知」成立——那正是缺元数据的行！
    // 判据必须是「该课号已有真目录数据」（学分>0），否则回填永不触发
    // （2026-09-03 实录：回填上线一小时一个请求都没发，卡片恒 0 学分）
    const withMeta = new Set(courses.filter((r) => r.c.credits > 0 || r.c.capacity > 0).map((r) => r.c.code));
    const todo = candidates.filter((c) => !withMeta.has(c.code) && !candBackfillRef.current.has(c.code));
    if (!todo.length) return;
    for (const c of todo) candBackfillRef.current.add(c.code);
    void (async () => {
      for (const c of todo) {
        try {
          const res = await fetchXkPage({ kcm: "", kch: c.code, teacher: "", department: "", weekday: "", section: "", grade: "", rxklxm: "", kctsm: "", onlyAvailable: false, gradAvail: false }, 1);
          const hit = res.rows.find((r) => r.code === c.code);
          if (hit) setCandCatalog((prev) => (prev.some((x) => x.code === hit.code && String(x.seq || "0") === String(hit.seq || "0")) ? prev : [...prev, hit]));
        } catch { /* 单课补查失败静默：卡片仅缺元数据，不阻塞主数据 */ }
      }
    })();
  }, [status, candidates, courses]);

  /** 当前预览集合的槽位索引（课表网格 + 冲突筛选用） */
  const previewItems = useMemo<Array<SlotItem & { time: string }>>(() => {
    const src2: Array<SlotItem & { time: string }> =
      previewMode === "selected"
        ? [...selected.map((s) => ({ name: s.name, code: s.code, seq: s.seq, time: s.time })), ...candidates.filter((c) => !selected.some((s) => s.code === c.code)).map((c) => ({ name: c.name, code: c.code, seq: c.seq, time: c.time }))]
        : previewMode === "stage"
          ? stageCart.map((s) => ({ name: s.name, code: s.code, seq: s.seq, time: s.time, note: s.note }))
          : (savedDrafts[previewDraftIdx]?.courses ?? []).map((s) => ({ name: s.name, code: s.code, seq: s.seq, time: s.time, note: s.note }));
    const bySection = new Map(courses.map(row => [`${row.c.code}/${normSeq(row.c.seq)}`, row]));
    const resolved = src2.map(item => {
      const section = bySection.get(`${item.code}/${normSeq(item.seq)}`);
      return { ...item, time: section?.time || item.time, note: item.note || section?.note };
    });
    return [...resolved, ...manualEvents];
  }, [previewMode, previewDraftIdx, selected, candidates, stageCart, savedDrafts, manualEvents, courses]);
  const previewIndex = useMemo(() => {
    const idx: SlotIndex = new Map();
    buildSlotIndex(previewItems, idx);
    return idx;
  }, [previewItems]);

  return {
    semester, selected, candidates, phase, queueMap, catalog, volMap, levelTypes,
    coreState, queueState, volState, volLastSync: lastVolSyncRef.current, refreshVol, error, busy, toast,
    refresh, submit, drop, changeZy, setToast, addManualEventRange, cancelSearch,
    courses, canAdjustZy, stageCart, addToStage, addManyToStage, replaceStageCart, removeFromStage, updateStageItem, importStageItem,
    savedDrafts, saveDraft, saveItemsAsDraft, deleteDraft, removeFromDraft, updateDraftPreference, saveCurrentAsDraft, exportDraft, importDraft, submitDraft,
    fetchPlanOfferings,
    manualEvents, addManualEvent, removeManualEvent, clearManualEvents,
    previewMode, previewDraftIdx, setPreview, progress, setProgress, refreshQueue, previewItems, previewIndex, searchTotalRows,
    semesterOverride, setSemesterOverride, semesterOptions, loadDetail, plan,
    // ratings, fetchRatings, getRatings,   // 【教评#31冻结】
    searchState, searchRaw, searchRows, searchPage, searchHasMore, searchIncomplete, searchTotalPages, searchRunId, searchError,
    newSearch, gotoPage, loadAllSearch, retrySearch,
  };
}

/* ============ 信息门户（info 门户核心功能，thu-info-lib 移植） ============ */

export interface CardBundle {
  info: CardInfo;
  transactions: CardTransaction[];
}

/** 成绩单（getReport，thu-info-lib basics.ts 同源解析） */
const REPORT_KEY = "report";
const REPORT_TTL = 10 * 60 * 1000;

/** Pure dataset builder for widget previews. It never touches live stores or emits events. */
export function createPreviewDataset(): ReadonlyMap<string, CacheEntry<unknown>> {
  const entries = new Map<string, CacheEntry<unknown>>();
  const seed = <T,>(key: string, data: T): void => { entries.set(key, { data, at: Number.MAX_SAFE_INTEGER }); };

  /* 成绩单：成绩统计四张 + 成绩明细都读它 */
  const report: ReportRow[] = [
    { name: i18n("state.data.d4fa4ba858a6"), credit: 5, grade: "A", point: 4.0, semester: "2025-2026秋", raw: [] },
    { name: i18n("state.data.b5a0c9e5f04e"), credit: 4, grade: "A-", point: 3.7, semester: "2025-2026秋", raw: [] },
    { name: i18n("state.data.3759fa0fb1c0"), credit: 3, grade: "A", point: 4.0, semester: "2025-2026秋", raw: [] },
    { name: i18n("state.data.f830684c231e"), credit: 3, grade: "B+", point: 3.3, semester: "2024-2025春", raw: [] },
    { name: i18n("state.data.29a6e56cb5af"), credit: 2, grade: "A", point: 4.0, semester: "2024-2025春", raw: [] },
  ];
  seed(REPORT_KEY, report);

  /* 校园卡：数字卡只读 info.balance；生活页校园卡栏目还要读流水 */
  const cardBundle: CardBundle = {
    info: {
      userId: "2023000000",
      userName: "示例同学",
      departmentName: "示例院系",
      /* 示例值刻意取得一眼能认出来（不是真实余额），预览时便于区分「这是示例」 */
      balance: 123.45,
      cardId: "0000000001",
      cardStatus: "正常",
      lastTransactionTimestamp: new Date(),
      maxDailyTransactionAmount: 100,
      maxOneTimeTransactionAmount: 50,
    },
    transactions: [
      { id: "t1", summary: i18n("state.data.444c4d808b3a"), timestamp: new Date(), amount: -12.5, balance: 123.45 },
      { id: "t2", summary: i18n("state.data.b5481d51eb1a"), timestamp: new Date(Date.now() - 86400000), amount: 100, balance: 135.95 },
    ],
  };
  seed("card:1", cardBundle);
  seed("card:30", cardBundle);

  /* 校内数据（campus）：今日概览、下一节课、今日课程、作业/通知/文件入口都读它。
     课表按「今天」生成（dayOfWeek 用真实星期几），否则下一节课/今日课程会空。 */
  const d0 = new Date();
  const wd = d0.getDay() === 0 ? 7 : d0.getDay();
  const ymdOf = (offsetDays: number): string => {
    const d = new Date(d0.getTime() + offsetDays * 86400000);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  };
  const hm = (h: number, m: number): string => String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
  const course = (id: string, name: string, teacher: string, room: string): CourseInfo => ({
    id, name, englishName: name, courseNumber: id, courseIndex: 1, teacherName: teacher, timeAndLocation: [room], url: "",
  });
  const campus: CampusData = {
    courses: [course("c1", "高等数学A(1)", "示例老师", "六教 6A101"), course("c2", "大学物理B(1)", "示例老师", "三教 3200")],
    homework: [
      { id: "h1", courseId: "c1", title: i18n("state.data.49e6ad399f86"), content: "", publishTime: ymdOf(-3), deadline: ymdOf(2) + " 23:59", submitted: false, graded: false, url: "" },
      { id: "h2", courseId: "c2", title: i18n("state.data.c9bb87027880"), content: "", publishTime: ymdOf(-5), deadline: ymdOf(4) + " 23:59", submitted: false, graded: false, url: "" },
      { id: "h3", courseId: "c1", title: i18n("state.data.6fb901c0f8f4"), content: "", publishTime: ymdOf(-8), deadline: ymdOf(-1) + " 23:59", submitted: true, graded: false, url: "" },
    ],
    notifications: [
      { id: "n1", courseId: "c1", title: i18n("state.data.2ac5386c015e"), publisher: "示例老师", publishTime: ymdOf(-1), url: "" },
      { id: "n2", courseId: "c2", title: i18n("state.data.c01840b9fd81"), publisher: "示例老师", publishTime: ymdOf(-3), url: "" },
    ],
    files: [
      { id: "f1", courseId: "c1", title: i18n("state.data.6e0521c2d6bc"), uploadTime: ymdOf(-2) + " 10:00", downloadUrl: "", size: "2.3MB" },
      { id: "f2", courseId: "c2", title: i18n("state.data.1788c736d7b1"), uploadTime: ymdOf(-4) + " 09:00", downloadUrl: "", size: "1.1MB" },
      { id: "f3", courseId: "c1", title: i18n("state.data.76d617dd1e96"), uploadTime: ymdOf(-6) + " 15:00", downloadUrl: "", size: "860KB" },
    ],
    schedule: [
      { courseName: "高等数学A(1)", dayOfWeek: wd, startSection: 1, endSection: 2, location: "六教 6A101", startTime: hm(8, 0), endTime: hm(9, 35), raw: {} },
      { courseName: "大学物理B(1)", dayOfWeek: wd, startSection: 3, endSection: 4, location: "三教 3200", startTime: hm(9, 55), endTime: hm(11, 30), raw: {} },
      { courseName: "程序设计基础", dayOfWeek: wd, startSection: 6, endSection: 6, location: "四教 4101", startTime: hm(13, 30), endTime: hm(14, 15), raw: {} },
    ],
    user: { name: i18n("state.data.f9b45f6b66e0"), studentId: "2023000000", department: "示例院系", email: "demo@mails.tsinghua.edu.cn" },
  };
  seed(CAMPUS_KEY, campus);

  /* 倒计时提醒（deadlines）：日程与提醒卡读它；起止时间要落进「开始前 14 天 ~ 结束前」的窗口里 */
  const deadlines: DeadlineItem[] = [
    { title: i18n("state.data.3efc9adfbfb8"), begin: ymdOf(-2) + " 08:00", end: ymdOf(7) + " 16:00", url: "" },
    { title: i18n("state.data.ce63956984a9"), begin: ymdOf(-1) + " 08:00", end: ymdOf(9) + " 16:00", url: "" },
  ];
  seed(DEADLINES_KEY, deadlines);

  /* Learning fixtures stay inside the preview scope, separate from the module snapshot. */
  const learnSample: LearnBundle = {
    semester: { id: "2025-2026-1" },
    courses: [course("c1", "高等数学A(1)", "示例老师", "六教 6A101"), course("c2", "大学物理B(1)", "示例老师", "三教 3200")],
    homework: campus.homework,
    notifications: campus.notifications,
    files: campus.files,
  };
  seed("learn", learnSample);
  seed(SEM_KEY, { list: [learnSample.semester.id], current: learnSample.semester.id });
  seed("card", cardBundle);
  seed("weeksched", campus.schedule);

  /* 今日预约：座位 + 研讨间各一条（ResvRows 会读 kind/venue/place/start/end） */
  const resv: TodayReservation[] = [
    { key: "seat-demo-1", kind: "seat", venue: "图书馆 北馆", place: "A-12", start: new Date(d0.getTime() + 3600000), end: null, note: i18n("state.data.21c05833ab53") },
    { key: "room-demo-1", kind: "room", venue: "研讨间 4-201", place: "", start: new Date(d0.getTime() + 7200000), end: new Date(d0.getTime() + 10800000), note: "" },
  ];
  seed(TODAYRESV_KEY, resv);

  /* 日程与提醒（今日校历节点）：AgendaWidget 读 name/date/daysUntil */
  const calNodes: TodayCalendarNode[] = [
    { key: "cal-demo-1", name: i18n("state.data.38509e346ecf"), date: new Date(d0.getTime() + 7 * 86400000), daysUntil: 7 },
    { key: "cal-demo-2", name: i18n("state.data.9e6183684b78"), date: new Date(d0.getTime() + 9 * 86400000), daysUntil: 9 },
  ];
  seed(TODAYCAL_KEY, calNodes);

  /* 个人信息（profile）：信息页「个人信息栏目」与学生卡都读它，字段就是 BasicUserInfo */
  const profileSample: BasicUserInfo = {
    name: i18n("state.data.f9b45f6b66e0"),
    studentId: "2023000000",
    gender: "男",
    department: "示例院系",
    major: "示例专业",
    email: "demo@mails.tsinghua.edu.cn",
  };
  seed(PROFILE_KEY, profileSample);

  /* 考试安排（exams）：ExamsTab 按日期分组渲染，给两场不同日期的考试 */
  const exams: ExamEntry[] = [
    { courseName: "高等数学A(1)", date: ymdOf(12), startTime: "14:00", endTime: "16:00", location: "六教 6A101", category: "考试", raw: {} },
    { courseName: "大学物理B(1)", date: ymdOf(15), startTime: "09:00", endTime: "11:00", location: "三教 3200", category: "考试", raw: {} },
  ];
  seed(EXAMS_KEY, exams);

  /* 信息页校历（calendar）：CalendarData；firstDay 取「八周前的周一」，于是当前落在第 9 教学周 */
  const mondayOffset = -(wd - 1);
  const calendar: CalendarData = {
    firstDay: ymdOf(mondayOffset - 56),
    semesterId: "2025-2026-1",
    semesterName: "2025-2026 秋季学期",
    weekCount: 16,
    nextSemesterList: [
      { firstDay: ymdOf(mondayOffset + 70), semesterId: "2025-2026-2", semesterName: "2025-2026 春季学期", weekCount: 16 },
    ],
  };
  seed(CAL_KEY, calendar);

  return entries;
}

/** DEV-only compatibility for existing isolated regression drivers; never used by UI previews. */
export function seedPreviewData(): () => void {
  if (!import.meta.env?.DEV) throw new Error("Fixture seeding is available only in development tests");
  const entries = createPreviewDataset();
  const undo = [...entries].map(([key, entry]) => cacheSeedPreview(key, entry.data));
  const previous = cache;
  const sample = entries.get("learn")!.data as LearnBundle;
  cache = { key: "current", ts: Number.MAX_SAFE_INTEGER, data: sample };
  return () => { for (const restore of undo.reverse()) restore(); cache = previous; };
}

/* 成绩变化事件：useReport 每次真的拿到一份新成绩单时比对签名（首次加载只建基线）。
   OH 的 grades-update 流程因此只在成绩变化时跑，不再跟着 learn 刷新空转。 */
let lastReportSig: string | null = null;

export function useReport() {
  const { preview, cacheGet, cacheFetch } = useDataScope();
  const { status } = useApp();
  const [data, setData] = useState<ReportRow[] | null>(() => cacheGet<ReportRow[]>(REPORT_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<ReportRow[]>(REPORT_KEY) ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    try {
      const rows = await cacheFetch(REPORT_KEY, () => info.getReport());
      const sig = JSON.stringify(rows);
      const prev = lastReportSig;
      lastReportSig = sig;
      setData(rows);
      if (prev !== null && prev !== sig) window.dispatchEvent(new Event("onethu.grades.update"));
      setState("ready");
    } catch (err) {
      logPageError("REPORT", err);
      // SWR 语义（极限稳定目标）：已有旧值时刷新失败不闪红，旧数据继续展示——
      // 红条只在「一无所获」时才允许露脸（useWeekSchedule 同款）
      if (data !== null) return;
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status, data]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<ReportRow[]>(REPORT_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > REPORT_TTL) void load(true);
  }, [status, load]);

  return { data, state, error, reload: load };
}

/** 校园卡余额 + 最近消费（getCardInfo / getCardTransactions 并行 + SWR 缓存） */
const CARD_TTL = 60 * 1000;
/** 旧缓存的硬上限：超过它就不再「静默压着」——R21c 用户实录（部分用户流水滞后 1–6 天，
 *  清数据重登才恢复）就是静默刷新失败 + 旧缓存长期展示造成的。 */
const CARD_HARD_STALE = 6 * 60 * 60 * 1000;

/** localStorage 回灌的 bundle 里 Date 已被 JSON 化成 ISO 字符串——读出处就地复活。
 *  （2026-09-02 白屏事故根因：字符串直进 fmtTime 调 .getMonth() 崩掉整棵 React 树。
 *  new Date(Date 实例) 克隆安全，故对内存/持久化两条路径统一无害。） */
function reviveCardBundle(b: CardBundle): CardBundle {
  return {
    info: {
      ...b.info,
      lastTransactionTimestamp: b.info.lastTransactionTimestamp
        ? new Date(b.info.lastTransactionTimestamp)
        : undefined,
    },
    transactions: (b.transactions ?? []).map((t) => ({ ...t, timestamp: new Date(t.timestamp) })),
  };
}

export function useCard(days = 30) {
  const { preview, cacheGet, cacheSet } = useDataScope();
  const { status } = useApp();
  const cardKey = `card:${days}`;
  const [data, setData] = useState<CardBundle | null>(() => {
    const entry = cacheGet<CardBundle>(cardKey);
    return entry ? reviveCardBundle(entry.data) : null;
  });
  const [state, setState] = useState<DataState>(() => (cacheGet<CardBundle>(cardKey) ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);
  /** 数据时间（缓存写入时刻）：卡页据此显示「更新于 …」——R21c 用户实录：
   *  部分用户被「旧版本测试包的缓存一直压着」，流水滞后 1–6 天且界面上无从察觉。 */
  const [updatedAt, setUpdatedAt] = useState<number | null>(() => cacheGet<CardBundle>(cardKey)?.at ?? null);
  /** 最近一次静默刷新失败的原因：有旧值时 state 不会变 error（SWR 语义），
   *  但用户必须知道「现在看的是旧数据」——否则只能靠清数据自救。 */
  const [refreshError, setRefreshError] = useState<string | null>(null);
  /* 登录态丢失静默自愈：成功清零，同一次失败最多自动恢复 1 次（reload 清零重计） */
  const recover = useRef(0);

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    try {
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - days);
      // 余额与流水并行（此前串行等两跳，页首余额被流水拖慢）
      const [cardInfo, transactions] = await Promise.all([
        infoHelper.getCampusCardInfo(),
        infoHelper.getCampusCardTransactions(fmtDate(start), fmtDate(end), -1 /* CardTransactionType.Any */).catch((err: unknown) => {
          // 余额正常但流水失败时必须有日志可查（此前静默吞掉导致无法诊断）
          logPageError("CARD-TX", err);
          return null; // null = 这次流水没拿到（**不得**当空列表覆盖缓存）
        }),
      ]);
      // R21c 真 bug：此前流水失败会返回 [] 并被 cacheSet 落盘，把此前的真实流水覆盖成
      // 「没有流水」，用户看到的是假的空列表。现在失败保留旧流水并单独报「部分失败」。
      // 旧流水是从 localStorage 读回来的，时间戳是 JSON 化后的字符串，必须就地复活：
      // 否则 CardTab 的 fmtTime 拿到字符串会抛 `d.getMonth is not a function`，整棵树
      // 被根错误边界换掉（2026-09-25 真机实录：流水接口返回错误页时卡片直接变错误页）。
      const prev = cacheGet<CardBundle>(cardKey)?.data ?? null;
      const prevBundle = prev ? reviveCardBundle(prev) : null;
      const mergedTx = transactions ?? prevBundle?.transactions ?? [];
      cacheSet(cardKey, { info: cardInfo, transactions: mergedTx });
      setData({ info: cardInfo, transactions: mergedTx });
      setUpdatedAt(Date.now());
      // 余额预警：任何一次余额刷新（卡页手刷 / 切回本栏重试 / 首页与小组件的静默重验证 /
      // 充值后刷新）都在这里过一遍判定，判定放在取数之后，新增刷新途径无需再接线。
      void observeCardBalance(cardInfo.balance);
      setRefreshError(transactions === null ? i18n("state.data.35552730badd") : null);
      recover.current = 0;
      setState("ready");
    } catch (err) {
      logPageError("CARD", err);
      setRefreshError(explainNetworkError(err));
      // 2026-09-17 定案：剪掉 softRecover/forceEnsure 级联——旧客户端的
      // forceEnsure 是整套 id 舞（表单+check+锚点），失败后连环 public key
      // 风暴把全局会话拖红（真机实录）。lib 钩子失败一律走 SWR 旧值/页内
      // 错误，恢复交给全局看门狗与下次手动刷新。
      // SWR 语义（极限稳定目标）：已有旧值时刷新失败不闪红，旧数据继续展示——
      // 红条只在「一无所获」时才允许露脸（useWeekSchedule 同款）
      if (data !== null) return;
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status, days, data, cardKey]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<CardBundle>(cardKey);
    if (!cached) void load(false);
    // 过期太久（跨天级别的旧缓存）不再静默：静默失败会让旧数据无限压着（用户实录），
    // 这时要走非静默路径——失败就把错误和重试按钮摆出来。
    else if (Date.now() - cached.at > CARD_HARD_STALE) void load(false);
    else if (Date.now() - cached.at > CARD_TTL) void load(true);
  }, [status, load, cardKey]);

  // reload 供重试按钮/切回本栏自动重试使用：清零自愈计数，用户动作可再获一次自动恢复
  const reload = useCallback(() => {
    recover.current = 0;
    return load();
  }, [load]);

  return { data, state, error, reload, updatedAt, refreshError };
}

/* ============ 今日预约（首页聚合卡：图书馆座位 + 研讨间，按「今天」过滤） ============ */

export interface TodayReservation {
  key: string;
  /** seat=图书馆座位（记录只有开始时间），room=研讨间（有起止时段） */
  kind: "seat" | "room";
  /** 场馆：座位=pos 冒号前段；研讨间=kindName */
  venue: string;
  /** 位置：座位号 / 房间名 */
  place: string;
  start: Date;
  /** 座位预约记录无结束时间 */
  end: Date | null;
  /** 附加说明（座位状态 / 研讨间成员数） */
  note?: string;
}

/** "YYYY-MM-DD HH:mm"（getLibBookRecords.time）→ 本地 Date；不匹配返回 null */
function parseYmdHm(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(raw.trim());
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
}

/**
 * 今日预约数据源（首页「今日预约」卡）：图书馆座位（getLibBookRecords）
 * + 研讨间（getLibRoomRecords，core 返回未来 6 天）按今天过滤后按开始时间排序。
 * 两路 allSettled 互相独立：任一失败落日志并按「无预约」处理，不阻塞另一路；
 * 今天没有预约即空列表（卡片整卡不渲染，不占位）。
 */
const TODAYRESV_KEY = "todayresv";
const TODAYRESV_TTL = 2 * 60 * 1000;

export function useTodayReservations() {
  const { preview, cacheGet, cacheSet } = useDataScope();
  const { status } = useApp();
  const [list, setList] = useState<TodayReservation[] | null>(() => cacheGet<TodayReservation[]>(TODAYRESV_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<TodayReservation[]>(TODAYRESV_KEY) ? "ready" : "loading"));

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) setState("loading");
    const [seatRes, roomRes] = await Promise.allSettled([
      info.getLibBookRecords(),
      info.getLibRoomRecords(session.username),
    ]);
    const seats: TodayReservation[] = [];
    if (seatRes.status === "fulfilled") {
      const today = fmtDate(new Date());
      for (const r of seatRes.value) {
        const start = parseYmdHm(r.time);
        if (!start || fmtDate(start) !== today) continue; // 只聚合今天的
        if (/取消|违约|作废/.test(r.status)) continue;
        const idx = r.pos.indexOf(":");
        seats.push({
          key: `seat-${r.id}-${r.time}`,
          kind: "seat",
          venue: (idx >= 0 ? r.pos.slice(0, idx) : r.pos || "图书馆").replace(/-/g, " ").trim(),
          place: idx >= 0 ? r.pos.slice(idx + 1).trim() : "",
          start,
          end: null,
          note: r.status || undefined,
        });
      }
    } else {
      logPageError("TODAY-RESV-SEAT", seatRes.reason);
    }
    const rooms: TodayReservation[] = [];
    if (roomRes.status === "fulfilled") {
      const today = fmtDate(new Date());
      for (const r of roomRes.value) {
        if (r.date !== today) continue;
        if (Number.isNaN(r.begin.getTime())) continue; // 服务端字段缺失 → Invalid Date
        rooms.push({
          key: `room-${r.uuid || r.rsvId}`,
          kind: "room",
          venue: r.kindName || "研讨间",
          place: r.devName,
          start: r.begin,
          end: r.end,
          note: r.members.length > 0 ? `成员 ${r.members.length} 人` : undefined,
        });
      }
    } else {
      logPageError("TODAY-RESV-ROOM", roomRes.reason);
    }
    const merged = [...seats, ...rooms].sort((a, b) => a.start.getTime() - b.start.getTime());
    cacheSet(TODAYRESV_KEY, merged);
    setList(merged);
    setState("ready");
  }, [status]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<TodayReservation[]>(TODAYRESV_KEY);
    if (!cached) {
      // 错峰（2026-09-17）：旧 venue 客户端的 id 舞与登录/漫游抢第一秒会
      // 互相拖死；无缓存时推迟 90s 再首拉（有旧值则照常静默刷新）
      const t = setTimeout(() => void load(false), 90_000);
      return () => clearTimeout(t);
    }
    else if (Date.now() - cached.at > TODAYRESV_TTL) void load(true);
  }, [status, load]);

  return { list, state, reload: load };
}

/* ============ 首页「最近日程」（校历节点：开学/学期结束，取自 learn 校历） ============ */

/** 校历节点（首页「最近日程」行） */
export interface TodayCalendarNode {
  key: string;
  /** 节点名（如 "2025-2026 秋季学期 开学"） */
  name: string;
  /** 节点日期（本地零点） */
  date: Date;
  /** 日历天数差（0=今天，与 Today 页 calDaysUntil 同口径） */
  daysUntil: number;
}

/** "YYYY-MM-DD"（CalendarSemester.firstDay）→ 本地零点 Date；不匹配返回 null */
function parseYmdDate(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.trim());
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** 校历展开为节点（升序）：当前学期 = 开学 + 学期结束（按 firstDay+weekCount 推算，
 *  core 的 weekCount 即由 jssj 推得，误差 ≤ 数日）；未来学期只取开学节点。
 *  OneTHU core 校历只有学期边界（无选课/退课 stage），能给的节点即 开学/结束。 */
function calendarNodes(cal: CalendarData): TodayCalendarNode[] {
  const nodes: TodayCalendarNode[] = [];
  const push = (sem: CalendarSemester, withEnd: boolean) => {
    const start = parseYmdDate(sem.firstDay);
    if (!start) return;
    const nm = sem.semesterName || sem.semesterId;
    nodes.push({ key: `${sem.semesterId}-start`, name: i18n("state.data.14fa0b5c5261", { nm: String(nm) }), date: start, daysUntil: 0 });
    if (withEnd) {
      const end = new Date(start.getTime() + Math.max(1, sem.weekCount || 1) * 7 * 86400000 - 86400000);
      nodes.push({ key: `${sem.semesterId}-end`, name: i18n("state.data.e980f2b04637", { nm: String(nm) }), date: end, daysUntil: 0 });
    }
  };
  push(cal, true);
  for (const sem of cal.nextSemesterList ?? []) push(sem, false);
  const n = new Date();
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  return nodes
    .map((x) => ({
      ...x,
      daysUntil: Math.round((new Date(x.date.getFullYear(), x.date.getMonth(), x.date.getDate()).getTime() - today) / 86400000),
    }))
    .filter((x) => x.daysUntil >= 0)
    .sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * 首页「最近日程」数据源：learn.getCalendarData 展开为未来校历节点（升序，
 * UI 取前 N 条）。失败静默（state="error" 且 nodes=null）：首页该卡整卡隐藏，
 * 不弹错误条。
 */
const TODAYCAL_KEY = "todaycal";
const TODAYCAL_TTL = 30 * 60 * 1000;

export function useTodayCalendar() {
  const { preview, cacheGet, cacheFetch } = useDataScope();
  const { status } = useApp();
  const [nodes, setNodes] = useState<TodayCalendarNode[] | null>(() => cacheGet<TodayCalendarNode[]>(TODAYCAL_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<TodayCalendarNode[]>(TODAYCAL_KEY) ? "ready" : "loading"));

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) setState("loading");
    try {
      const nodes2 = calendarNodes(await cacheFetch(TODAYCAL_KEY, () => infoHelper.getCalendar()));
      setNodes(nodes2);
      setState("ready");
    } catch (err) {
      logPageError("TODAY-CALENDAR", err);
      if (silent && nodes !== null) return;
      setNodes(null);
      setState("error"); // 静默：Today 页据此整卡隐藏
    }
  }, [status, nodes]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<TodayCalendarNode[]>(TODAYCAL_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > TODAYCAL_TTL) void load(true);
  }, [status, load]);

  // 形状消毒：nodes 必须是数组（2026-09-05 实录：cal.nodes 为非数组时
  // Today 卡片 .slice 崩白屏——HMR 保留回退前组件旧 state 的嫌疑最大）。
  // 异形样本落盘诊断通道，抓住真源头。
  if (nodes !== null && !Array.isArray(nodes)) {
    void logLine(
      `TODAYCAL-SHAPE nodes=${typeof nodes} keys=${Object.keys(nodes as object).join("+")} sample=${JSON.stringify(nodes).slice(0, 200)}`,
    ).catch(() => undefined);
  }
  return { nodes: Array.isArray(nodes) ? nodes : null, state, reload: load };
}

/** 非组件场景读校历缓存（系统日历等后台任务用；未加载返回 null） */
export function getCachedCalendar(): CalendarData | null {
  return cacheGet<CalendarData>(CAL_KEY)?.data ?? null;
}

/** 考试安排（zhjw 课表 JSONP 分类「考试」） */
/** 校历（当前 + 未来学期；learn 直连 getCurrentAndNextSemester） */
const CAL_KEY = "calendar";
const CAL_TTL = 30 * 60 * 1000;

export function useCalendar() {
  const { preview, cacheGet, cacheFetch } = useDataScope();
  const { status } = useApp();
  const [data, setData] = useState<CalendarData | null>(() => cacheGet<CalendarData>(CAL_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<CalendarData>(CAL_KEY) ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    try {
      setData(await cacheFetch(CAL_KEY, () => learn.getCalendarData()));
      setState("ready");
      notifyCalendarData();
    } catch (err) {
      logPageError("CALENDAR", err);
      // 失登（稳定性专项）：softRecover 透明重建 → 原地重取一次；仍败才落错误条
      if (isAuthError(err) && (await softRecover("calendar"))) {
        setData(await cacheFetch(CAL_KEY, () => learn.getCalendarData()));
        setState("ready");
        notifyCalendarData();
        return;
      }
      // SWR 语义（极限稳定目标）：已有旧值时刷新失败不闪红，旧数据继续展示——
      // 红条只在「一无所获」时才允许露脸（useWeekSchedule 同款）
      if (data !== null) return;
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status, data]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<CalendarData>(CAL_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > CAL_TTL) void load(true);
  }, [status, load]);

  return { data, state, error, reload: load };
}

/** 某教学周课表（week 从 1 起，按所选学期 firstDay 平移 7 天窗口；info.getSchedule zhjw JSONP） */
const WEEKSCHED_TTL = 10 * 60 * 1000;

/** 周课表缓存合并快照（系统日历 SWR 兜底用）：扫 weeksched:* 合并去重。
 *  semesterId 给定时优先该学期；学期交界期检测可能不一致（systemCal 的
 *  currentSemester 与日程页学期对象各说各话），找不到就放宽到全部周缓存。
 *  返回 null=一个周缓存都没有（真·一无所获，兜底不适用）。 */
export function getWeekSchedSnapshot(semesterId?: string): ScheduleEntry[] | null {
  const seen = new Set<string>();
  const out: ScheduleEntry[] = [];
  let found = false;
  const scan = (prefix: string): void => {
    for (const k of cacheKeys()) {
      if (!k.startsWith(prefix)) continue;
      const hit = cacheGet<ScheduleEntry[]>(k);
      if (!hit) continue;
      found = true;
      for (const e of hit.data) {
        const sig = `${e.courseName}|${e.date ?? ""}|${e.dayOfWeek ?? ""}|${e.startSection ?? ""}|${e.endSection ?? ""}|${e.location ?? ""}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        out.push(e);
      }
    }
  };
  scan("schedwin:");   // 日程页窗口取数（含持久化，重启存活）
  if (semesterId) scan(`weeksched:${semesterId}:`);
  if (!found) scan("weeksched:");
  return found ? out : null;
}

export function useWeekSchedule(semester: CalendarSemester | null, week: number) {
  const { preview, cacheGet, cacheSet } = useDataScope();
  const { status } = useApp();
  const wsKey = semester ? `weeksched:${semester.semesterId}:${week}` : null;
  const [data, setData] = useState<ScheduleEntry[] | null>(
    () => (wsKey ? cacheGet<ScheduleEntry[]>(wsKey)?.data ?? null : null),
  );
  const [state, setState] = useState<DataState | "idle">(() =>
    wsKey && cacheGet<ScheduleEntry[]>(wsKey) ? "ready" : "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (status !== "ready" || preview || !semester || !wsKey) return;
    let cancelled = false;
    const base = new Date(semester.firstDay.replace(/-/g, "/"));
    const start = new Date(base.getTime() + (week - 1) * 7 * 86400000);
    const end = new Date(start.getTime() + 6 * 86400000);
    const cached = cacheGet<ScheduleEntry[]>(wsKey);
    if (cached) {
      // 旧值先亮（切周回来 0ms 上屏）；新鲜则跳过 JSONP 主链，但仍补二级
      //（轻量单页请求）——二级并入曾被 TTL 连坐（05:02 拉过 → 切回不重跑）
      setData(cached.data);
      setState("ready");
      if (Date.now() - cached.at < WEEKSCHED_TTL) return;
    } else {
      setState("loading");
    }
    setError(null);
    info
      .getSchedule(fmtDate(start), fmtDate(end))
      .then((entries) => {
        // 二级课表（实验课）并入：core InfoClient 的 zhjw JSONP 只含一级——
        // lib 的 getSecondarySchedules（portal3rd setInitValue 解析）按周补齐，
        // 失败不连累一级课表（上游 getSchedule = primary + secondary 同构）
        if (!cancelled) {
          cacheSet(wsKey, entries);
          setData(entries);
          setState("ready");
        }
      })
      .catch(async (err: unknown) => {
        logPageError("SCHEDULE", err);
        // 失登（稳定性专项）：softRecover 透明重建 → 原地重取一次；仍败才落错误条
        if (!cancelled && isAuthError(err) && (await softRecover("weeksched"))) {
          const entries = await info
            .getSchedule(fmtDate(start), fmtDate(end))
            .catch(() => null);
          if (entries && !cancelled) {
            cacheSet(wsKey, entries);
            setData(entries);
            setState("ready");
            return;
          }
        }
        if (!cancelled) {
          // 已有旧值（缓存）时不闪红：SWR 语义，保留旧课表
          if (cacheGet<ScheduleEntry[]>(wsKey)) return;
          setError(explainNetworkError(err));
          setState("error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [status, semester, week, nonce, wsKey]);

  return { data, state, error, reload: () => setNonce((n) => n + 1) };
}

const EXAMS_KEY = "exams";
const EXAMS_TTL = 10 * 60 * 1000;

export function useExams() {
  const { preview, cacheGet, cacheSet, cacheFetch } = useDataScope();
  const { status } = useApp();
  const [data, setData] = useState<ExamEntry[] | null>(() => cacheGet<ExamEntry[]>(EXAMS_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<ExamEntry[]>(EXAMS_KEY) ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);
  const examAuthRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stateRef = useRef<DataState>("loading");
  stateRef.current = state;

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    try {
      setData(await cacheFetch(EXAMS_KEY, () => info.getExams()));
      setState("ready");
    } catch (err) {
      logPageError("EXAMS", err);
      // 失登（稳定性专项）：softRecover 透明重建 → 原地重取一次；仍败才落错误条
      if (isAuthError(err) && (await softRecover("exams"))) {
        try {
          setData(await cacheFetch(EXAMS_KEY, () => info.getExams()));
          setState("ready");
          return;
        } catch { /* 二次失败落错误条，绝不逃出 catch 卡死 loading */ }
      }
      // boot 竞态兜底（2026-09-13 凌晨实锤：boot 重登全链成功后 12s，考试首跳
      // 仍落登录超时页——请求与 info roam 并发赛跑，softRecover 又在 20s 节流窗
      // 内被跳过）：认证类失败延迟 1.5s 静默重试一次，会话稳定窗口错开
      if (isAuthError(err)) {
        await new Promise((r) => setTimeout(r, 1500));
        try {
          const retry = await info.getExams();
          setData(retry);
          cacheSet(EXAMS_KEY, retry);
          setState("ready");
          return;
        } catch { /* 仍败走下方错误路径 */ }
      }
      // 自愈闭环（用户实锤「红条停在那不动」）：认证错误终态后 25s 自动再试一
      // 轮——错开 softRecover 节流窗，会话此时多已被 keepalive/softRelogin 修
      // 好，红条自己消失；非认证错误不自动重试（避免对故障服务施压）
      if (isAuthError(err) && !examAuthRetryRef.current) {
        examAuthRetryRef.current = setTimeout(() => {
          examAuthRetryRef.current = null;
          if (stateRef.current === "error") void load(true);
        }, 25_000);
      }
      // SWR 语义（极限稳定目标）：已有旧值时刷新失败不闪红，旧数据继续展示——
      // 红条只在「一无所获」时才允许露脸（useWeekSchedule 同款）
      if (data !== null) return;
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status, data]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<ExamEntry[]>(EXAMS_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > EXAMS_TTL) {
      // boot 竞态错峰（2026-09-13 凌晨实锤：TTL 静默刷新与 boot info roam 并发
      // 赛跑，考试首跳落登录超时页连败两次）：旧值先亮，2.5s 后再静默刷新
      const t = setTimeout(() => void load(true), 2500);
      return () => clearTimeout(t);
    }
  }, [status, load]);

  return { data, state, error, reload: load };
}

/** 校内新闻（getNewsList；page 变化自动重取） */
const NEWS_TTL = 5 * 60 * 1000;

export function useNews(page: number, length = 20) {
  const uiLocale = useUiLocale();
  const language = newsLanguage(uiLocale);
  const { preview: scopedPreview, cacheGet, cacheFetch } = useDataScope();
  const preview = scopedPreview || isPreviewMode();
  const { status } = useApp();
  const newsKey = newsCacheKey(uiLocale, page, length);
  const currentKey = useRef(newsKey);
  currentKey.current = newsKey;
  const [loadedKey, setLoadedKey] = useState(newsKey);
  const [data, setData] = useState<NewsItem[] | null>(() => cacheGet<NewsItem[]>(newsKey)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<NewsItem[]>(newsKey) ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (scopedPreview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    try {
      const rows = await cacheFetch(newsKey, () => info.getNews(page, length, language));
      if (currentKey.current !== newsKey) return;
      setData(rows);
      setLoadedKey(newsKey);
      setState("ready");
    } catch (err) {
      if (currentKey.current !== newsKey) return;
      logPageError("NEWS p" + page, err);
      if (loadedKey === newsKey && data !== null) return;
      setLoadedKey(newsKey);
      setData(null);
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status, page, length, data, loadedKey, newsKey, language]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<NewsItem[]>(newsKey);
    if (cached) {
      setData(cached.data);
      setLoadedKey(newsKey);
      setState("ready");
      setError(null);
    }
    if (!cached) void load(false);
    else if (Date.now() - cached.at > NEWS_TTL) void load(true);
  }, [status, load, newsKey, preview]);

  if (preview) return { data: previewNewsItems(), state: "ready" as const, error: null, reload: load };
  // Hide the previous language/page immediately, before the new effect resolves.
  return { data: loadedKey === newsKey ? data : null, state: loadedKey === newsKey ? state : "loading" as const, error: loadedKey === newsKey ? error : null, reload: load };
}

/** 预览用的新闻示例（today 与 info 两处共用，字段按消费方需要补齐：name/xxid/date/source/topped/channel）。 */
function previewNewsItems(): NewsItem[] {
  return [
    { xxid: "demo-1", name: i18n("state.data.2785db8cbe3a"), date: "2026-10-10", source: "教务处", topped: true, channel: "LM_JWGG", url: "" },
    { xxid: "demo-2", name: i18n("state.data.f820fbf5072a"), date: "2026-10-08", source: "图书馆", channel: "LM_JWGG", url: "" },
    { xxid: "demo-3", name: i18n("state.data.a53fee1c4dbb"), date: "2026-10-06", source: "教学质量评估中心", channel: "LM_JWGG", url: "" },
  ];
}

/* ============ 首页「倒计时提醒」（学校重要事项：选课/退课/推研等，失败静默隐藏） ============ */

/**
 * 首页倒计时数据源（thu-info-app 首页「倒计时提醒」同源：core getDeadlines =
 * info 门户 deadline 接口 /b/info/gxfw/common/deadline/list，djsbt/djskssj/djsjzsj/djsurl）。
 * 返回原始全量列表——时间窗过滤（开始前 14 天 ~ 截止，thu-info home activeEvents
 * 同口径）在 Today 卡片内做。失败静默（state="error"，整卡隐藏）。
 */
const DEADLINES_KEY = "deadlines";
const DEADLINES_TTL = 10 * 60 * 1000;

export function useTodayDeadlines() {
  const { preview, cacheGet, cacheFetch } = useDataScope();
  const { status } = useApp();
  const [list, setList] = useState<DeadlineItem[] | null>(() => cacheGet<DeadlineItem[]>(DEADLINES_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<DeadlineItem[]>(DEADLINES_KEY) ? "ready" : "loading"));

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) setState("loading");
    try {
      const items = await cacheFetch(DEADLINES_KEY, async () => {
        const tt = await infoHelper.getCrTimetable();
        return tt.flatMap((sem) =>
          sem.events.map((e) => ({
            title: e.stage,
            begin: e.begin,
            end: e.end,
            url: e.messages[0],
          })),
        );
      });
      setList(items);
      setState("ready");
    } catch (err) {
      logPageError("TODAY-DEADLINES", err);
      if (silent && list !== null) return;
      setList(null);
      setState("error"); // 静默：Today 页据此整卡隐藏
    }
  }, [status, list]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<DeadlineItem[]>(DEADLINES_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > DEADLINES_TTL) void load(true);
  }, [status, load]);

  return { list, state, reload: load };
}

/* ============ 首页「订阅新闻」（订阅来源优先，回退最新；失败静默隐藏） ============ */

/** 新闻时间倒序比较（NewsTab 订阅动态聚合同语义；解析失败视为最旧） */
function newsTimeOf(s: string | undefined): number {
  if (!s) return 0;
  const t = Date.parse(s.includes(" ") ? s.replace(" ", "T") : s);
  return Number.isNaN(t) ? 0 : t;
}

export interface TodayNewsFeed {
  list: NewsItem[];
  /** from: "subs" = 已订阅来源逐源取数聚合；"latest" = 回退最新新闻 */
  from: "subs" | "latest";
  /** 本次加载时读到的订阅来源数（卡片 aside 展示用） */
  subCount: number;
}

/**
 * 首页新闻卡数据源（与 NewsTab「订阅动态」同一服务端链路）：
 * - 有订阅（localStorage onethu.news.subs，由 Today 页读好传入）：读取服务端条件，
 *   使用合并订阅分页接口按当前界面语言取前 5 条；条件 ID 保持订阅身份，
 *   切换语言后旧缓存标签也能继续匹配。订阅链失败/来源无内容 → 回退最新。
 * - 无订阅：getNews 第 1 页前 5 条（门户顺序 = 置顶 + 最新）。
 * - 失败静默（state="error"，Today 页据此整卡隐藏）。
 */
const TODAYNEWS_TTL = 5 * 60 * 1000;

export function useTodayNewsFeed(subs: string[]) {
  const uiLocale = useUiLocale();
  const language = newsLanguage(uiLocale);
  const { preview: scopedPreview, cacheGet, cacheSet } = useDataScope();
  const preview = scopedPreview || isPreviewMode();
  const { status } = useApp();
  /* 预览模式：直接给示例并跳过加载（键里带订阅集合，种子盖不全） */
  const [data, setData] = useState<TodayNewsFeed | null>(null);
  const [state, setState] = useState<DataState>("loading");

  /** 订阅集合的稳定键：内容不变不重拉（NewsTab feedKey 同款） */
  const subsKey = subs.join("\u0001");
  const feedKey = todayNewsCacheKey(uiLocale, subsKey);
  const currentKey = useRef(feedKey);
  currentKey.current = feedKey;
  const [loadedKey, setLoadedKey] = useState(feedKey);

  const load = useCallback(async (silent = false) => {
    if (scopedPreview) return;
    if (!silent) setState("loading");
    const subList = subsKey ? subsKey.split("\u0001") : [];
    const latest = async (): Promise<TodayNewsFeed> => {
      const items = await info.getNews(1, 20, language);
      return { list: items.slice(0, 5), from: "latest", subCount: subList.length };
    };
    try {
      if (subList.length > 0) {
        // Server conditions are authoritative; localized labels are display metadata.
        const conds: Array<{ id: string; source?: string }> = await info
          .getNewsSubscriptionList(language)
          .catch(() => []);
        // Saved labels can be in the previous language; server condition IDs
        // preserve the same subscriptions across language changes.
        const ids = [...new Set(conds.map((c) => c.id).filter(Boolean))];
        const pooled = ids.length > 0
          ? await info.getNewsListBySubscription(1, undefined, language).catch(() => [])
          : [];
        const seen = new Set<string>();
        const items = pooled
          .sort((a, b) => newsTimeOf(b.date) - newsTimeOf(a.date))
          .filter((n) => (n.xxid ? !seen.has(n.xxid) && seen.add(n.xxid) : true))
          .slice(0, 5);
        if (items.length > 0) {
          const feed = { list: items, from: "subs" as const, subCount: ids.length };
          cacheSet(feedKey, feed);
          if (currentKey.current !== feedKey) return;
          setLoadedKey(feedKey);
          setData(feed);
          setState("ready");
          return;
        }
        // 订阅链失败/来源无内容 → 回退最新新闻（卡片注明）
      }
      const feed = await latest();
      cacheSet(feedKey, feed);
      if (currentKey.current !== feedKey) return;
      setLoadedKey(feedKey);
      setData(feed);
      setState("ready");
    } catch (err) {
      if (currentKey.current !== feedKey) return;
      logPageError("TODAY-NEWS", err);
      if (silent && loadedKey === feedKey && data !== null) return;
      setLoadedKey(feedKey);
      setData(null);
      setState("error"); // 静默：Today 页据此整卡隐藏
    }
  }, [status, subsKey, feedKey, data, loadedKey, language]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<TodayNewsFeed>(feedKey);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > TODAYNEWS_TTL) {
      setLoadedKey(feedKey);
      setData(cached.data);
      setState("ready");
      void load(true);
    } else {
      setLoadedKey(feedKey);
      setData(cached.data);
      setState("ready");
    }
  }, [status, load, feedKey, preview]);

  if (preview) {
    return {
      data: { list: previewNewsItems(), from: "subs", subCount: 3 } as unknown as TodayNewsFeed,
      state: "ready" as const,
      reload: load,
    };
  }
  return { data: loadedKey === feedKey ? data : null, state: loadedKey === feedKey ? state : "loading" as const, reload: load };
}

/** 个人信息（grjbxx HTML 解析） */
const PROFILE_KEY = "profile";
const PROFILE_TTL = 30 * 60 * 1000;

export function useProfile() {
  const { preview, cacheGet, cacheSet } = useDataScope();
  const { status } = useApp();
  const [data, setData] = useState<BasicUserInfo | null>(() => cacheGet<BasicUserInfo>(PROFILE_KEY)?.data ?? null);
  const [state, setState] = useState<DataState>(() => (cacheGet<BasicUserInfo>(PROFILE_KEY) ? "ready" : "loading"));
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (preview) return;
    if (!silent) {
      setState("loading");
      setError(null);
    }
    try {
      const base = await info.getUserInfo();
      // grjbxx JSON 无专业/院系/性别——从教务学籍表（成绩单页首）补齐
      const missing = !base.gender || !base.department || !base.major;
      let merged = base;
      if (missing) {
        const xjxx = await info.getZhjwXjxx().catch(() => null);
        merged = {
          ...base,
          gender: base.gender ?? xjxx?.gender,
          department: base.department ?? xjxx?.department,
          major: base.major ?? xjxx?.major,
        };
      }
      cacheSet(PROFILE_KEY, merged);
      setData(merged);
      setState("ready");
    } catch (err) {
      logPageError("PROFILE", err);
      // SWR 语义（极限稳定目标）：已有旧值时刷新失败不闪红，旧数据继续展示——
      // 红条只在「一无所获」时才允许露脸（useWeekSchedule 同款）
      if (data !== null) return;
      setState("error");
      setError(explainNetworkError(err));
    }
  }, [status, data]);

  useEffect(() => {
    if (status !== "ready" || preview) return;
    const cached = cacheGet<BasicUserInfo>(PROFILE_KEY);
    if (!cached) void load(false);
    else if (Date.now() - cached.at > PROFILE_TTL) void load(true);
  }, [status, load]);

  return { data, state, error, reload: load };
}

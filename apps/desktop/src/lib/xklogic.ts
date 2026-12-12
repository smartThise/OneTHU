import { localizedList as i18nList } from "../i18n/index.js";
import { t as i18n } from "../i18n/index.js";
/**
 * nextthuxk v1.4.9 纯函数层移植（docs/nextthuxk-v149-display-state-spec.md §3/§4/§6）。
 * 全部为纯函数，供 useMemo 使用；语义与插件逐条对齐。
 */
import type { QueueCandidate, XkCourse, XkLevelTableRow, XkQueueInfo, XkSelectedRow, XkVolInfo } from "@onethu/core";
import { buildVolIndex, matchVolIndexed, normSeq, parseVolStr, ZY_LIMITS } from "@onethu/core";

export type XkFlag = "bx" | "xx" | "rx" | "ty";

/* ── §3.1 时间解析 ─────────────────────────────────────────── */
export interface TimeSlot { day: number; slot: number }
const DAY_NAMES = i18nList(["","lib.xklogic.c430f4c12eaa","lib.xklogic.d1378a68e620","lib.xklogic.2961168962be","lib.xklogic.e9d3b01a5a00","lib.xklogic.572388f3b096","lib.xklogic.f9aa11dbb15c","lib.xklogic.ee239f394329"]);
export const SLOT_NAMES = i18nList(["lib.xklogic.dfdf3e83c0bd","lib.xklogic.4df6a2625554","lib.xklogic.5e35c673a5a7","lib.xklogic.749cef85dc5e","lib.xklogic.1eb8d1843c31","lib.xklogic.e7e4b83f7714"]);
const slotsCache = new Map<string, TimeSlot[]>();
export function parseTimeSlots(time: string): TimeSlot[] {
  if (!time) return [];
  const hit = slotsCache.get(time);
  if (hit) return hit;
  const out: TimeSlot[] = [];
  const re = /(\d+)\s*[-–—]\s*(\d+)\s*\([^)]*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(time)) !== null) {
    const day = parseInt(m[1]!), slot = parseInt(m[2]!);
    if (day >= 1 && day <= 7 && slot >= 1 && slot <= 6) out.push({ day, slot });
  }
  slotsCache.set(time, out);
  return out;
}
export const dayName = (d: number): string => DAY_NAMES[d] ?? "";

// Each pair spans the first and last consecutive teaching period in one registration slot.
export const XK_SLOT_RANGE = [
  [480, 575], [590, 735], [810, 905], [920, 1015], [1025, 1120], [1160, 1305],
] as const;

/** 外校钟点解析 v2（北大/北外官方 xlsx 时间描述全格式实证）：
 *  支持周X/星期X、复合日「周二、四」「星期二/星期日」、多段「、;；」分隔、
 *  破折号—–-通吃、全角括号、课级/段级「单周」「双周」、周段「(1-16周)」。
 *  返回钟点块 + 展示标签（单双周/周段）。 */
interface ClockRange { day: number; begin: number; end: number; tag: string }
export function clockRangesOf(note: string, time: string): ClockRange[] {
  const raw = `${note || ""} ${time || ""}`;
  if (!raw.trim()) return [];
  // 归一化：星期→周、全角括号→半角、破折号→-、分号→;
  const s = raw.replace(/星期/g, "周").replace(/（/g, "(").replace(/）/g, ")").replace(/[—–]/g, "-").replace(/；/g, ";").replace(/[{}]/g, "(").replace(/」/g, ")");
  const dayChar = "一二三四五六日天";
  const dayIdx: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 };
  const parityOf = (t: string): string => (/单周/.test(t) ? "单周" : /双周/.test(t) ? "双周" : "");
  // 段级标记：带时间的段内的单双周只管本段；「;单周」独立尾段/全局标记管全部
  const out: ClockRange[] = [];
  let globalParity = "";
  for (const seg of s.split(";")) {
    const re = /((?:周?[一二三四五六日天][、\/,]?)+)\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/g;
    let m: RegExpExecArray | null;
    let segHit = false;
    while ((m = re.exec(seg)) !== null) {
      const days = [...m[1]!].filter((ch) => dayChar.includes(ch)).map((ch) => dayIdx[ch]!);
      const begin = Number(m[2]) * 60 + Number(m[3]);
      const end = Number(m[4]) * 60 + Number(m[5]);
      // 周段：时间后紧邻的 (N-M周)
      const after = seg.slice(m.index + m[0].length, m.index + m[0].length + 12);
      const wk = /\((\d+-\d+周?)\)/.exec(after)?.[1] ?? "";
      const parity = parityOf(seg.slice(m.index));
      if (!parity && !segHit) { /* 段内无标记，稍后回落课级 */ }
      for (const day of days) {
        if (day >= 1 && end > begin) {
          const bits = [parity, wk].filter(Boolean);
          out.push({ day, begin, end, tag: bits.join("·") });
          segHit = true;
        }
      }
    }
    if (!segHit) {
      const p = parityOf(seg);
      if (p) globalParity = p; // 「;单周」独立尾段 → 管全部段
    }
  }
  if (globalParity) for (const r of out) if (!r.tag.includes("周") || /\d+-\d+/.test(r.tag)) r.tag = [globalParity, ...r.tag.split("·").filter((t) => !/^(单周|双周)$/.test(t))].filter(Boolean).join("·");
  return out;
}

/* ── §4.4 课型与志愿名额 ────────────────────────────────────── */
export const typeCodeToFlag = (tc: string): XkFlag =>
  tc === "006" ? "bx" : tc === "008" ? "xx" : tc === "007" ? "rx" : tc === "ty" ? "ty" : "bx";
/** 非全校统一体育课排除（NextTHUxk 2.0 NOT_SPORTS_NAME 回移）：分类页 attr=体育
 *  误标先排除——航空体育/书院专项体育/体育概论等不是志愿意义的体育课（用户实证：
 *  不排除则体育 chip/志愿名额/概率 ty 行全线错）。排除必须先行，attr 短路在前全吃。 */
export const NOT_SPORTS_NAME = /航空体育|书院专项体育|体育(概论|管理|课程与教学论|科技前沿)/;
/** isSportsCourse（data.js 同语义 + 2.0 排除先行） */
export const isSportsCourse = (c: { attr?: string; typeLabel?: string; typeCode?: string; department?: string; name?: string }): boolean => {
  if (NOT_SPORTS_NAME.test(c.name ?? "")) return false;
  return (c.attr ?? "") === "体育" || c.typeLabel === "体育" || c.typeCode === "ty" ||
    (c.department ?? "").includes("体育") || (c.department ?? "").includes("体武") || (c.name ?? "").includes("体育");
};
/** courseFlag：attr 必修/限选/任选/体育 → flag，attr 空（不在培养方案）默认 rx；
 *  attr=体育但命中排除表 → 落回任选（2.0 守卫回移）。 */
export const courseFlagOf = (c: { attr?: string; name?: string }): XkFlag => {
  const a = (c.attr ?? "").trim();
  if (a === "体育") return NOT_SPORTS_NAME.test(c.name ?? "") ? "rx" : "ty";
  return a === "限选" ? "xx" : a === "任选" ? "rx" : a === "必修" ? "bx" : "rx";
};
export const baseFlagOf = (c: { attr?: string; typeLabel?: string; typeCode?: string; department?: string; name?: string }): XkFlag =>
  isSportsCourse(c) ? "ty" : courseFlagOf(c);
export const zyTypeOf = baseFlagOf;
/** allowedFlags：ty→[ty]、bx→[bx,xx,rx]、xx→[xx,rx]、rx→[rx] */
export function allowedFlags(flag: XkFlag): XkFlag[] {
  if (flag === "ty") return ["ty"];
  if (flag === "bx") return ["bx", "xx", "rx"];
  if (flag === "xx") return ["xx", "rx"];
  return ["rx"];
}
export const FLAG_LABELS: Record<XkFlag, string> = { get bx() { return i18n("lib.xklogic.5def9905e85f"); }, get xx() { return i18n("lib.xklogic.4aa68593661e"); }, get rx() { return i18n("lib.xklogic.a0e7e080aa5e"); }, get ty() { return i18n("lib.xklogic.ef7be5be3c13"); } };

/* ── §6 概率模型 ────────────────────────────────────────────── */
export interface VolStrings { volRequired: string; volElective: string; volOptional: string; volSports: string }
export interface ProbResult { prob: number; label: string; percentLabel: string; ratioLabel: string; color: string; bg: string }
const P_GREEN = "#07c160", P_AMBER = "#ff9f1a", P_RED = "#ee4d4d", P_GRAY = "#9aa1ac";
export const probBg = (color: string): string => color + "22";

function probResult(rem: number, applicants: number): ProbResult {
  let prob: number, color: string;
  if (rem <= 0) { prob = 0; color = P_RED; }
  else if (applicants === 0) { prob = 1; color = P_GREEN; }
  else { prob = Math.min(1, rem / applicants); color = prob >= 0.8 ? P_GREEN : prob >= 0.5 ? P_AMBER : P_RED; }
  const r = Math.max(0, Math.round(rem)), a = Math.max(0, Math.round(applicants));
  // 比例标签 = 人数/名额（「2/5」=2人抢5位；用户实锤：与占用条已选/容量同向。
  // 旧版 剩余/人数「5/2」在卡片上读起来像搞反了——2.0 定稿回移）
  return { prob, label: `${Math.round(prob * 100)}%`, percentLabel: `${Math.round(prob * 100)}%`, ratioLabel: `${a}/${r}`, color, bg: probBg(color) };
}

/** calcProb：体育独立级联；必/限/任全局级联（bx→xx→rx 依次扣满三志愿，rx 的 priority 为第 0 志愿） */
export function calcProb(
  cap: number, vol: VolStrings | undefined, flag: XkFlag, zy: number, currentZy?: number,
): ProbResult {
  const unknown = { prob: -1, label: i18n("lib.xklogic.ab9ba6d10394"), percentLabel: "", ratioLabel: "", color: P_GRAY, bg: probBg(P_GRAY) };
  if (!vol || (zy === 0 && flag !== "rx")) return unknown;
  const adjusted = (source: string, track: XkFlag) => {
    const votes = parseVolStr(source);
    if (!votes || currentZy === undefined || track !== flag) return votes;
    const count = (source.trim().replace(/^\(\d+\)/, "").match(/\d+/g) ?? []).length;
    if (zy > 0 && zy < 4 - Math.min(3, count)) return null;
    if (currentZy !== zy && (currentZy === 0 ? track === "rx" : [1, 2, 3].includes(currentZy))) {
      if (currentZy === 0) votes.prefix = Math.max(0, votes.prefix - 1);
      else votes.counts[currentZy - 1] = Math.max(0, (votes.counts[currentZy - 1] ?? 0) - 1);
      if (zy === 0) votes.prefix++;
      else votes.counts[zy - 1] = (votes.counts[zy - 1] ?? 0) + 1;
    }
    return votes;
  };
  // vol 行存在但容量 0：墓碑行已在解析层过滤，走到这里=超载真信号，照算不放无数据
  if (flag === "ty") {
    const arr = adjusted(vol.volSports || "", "ty");
    if (!arr || arr.counts.length < 3) return unknown;
    let rem = cap;
    for (let i = 0; i < zy - 1; i++) rem -= arr.counts[i] ?? 0;
    return probResult(rem, arr.counts[zy - 1] ?? 0);
  }
  const req = adjusted(vol.volRequired || "", "bx");
  const ele = adjusted(vol.volElective || "", "xx");
  const opt = adjusted(vol.volOptional || "", "rx");
  let rem = cap;
  const deductFull = (arr: ReturnType<typeof parseVolStr> | null): void => {
    if (!arr) return;
    for (let i = 0; i < 3; i++) rem -= arr.counts[i] ?? 0;
  };
  const deductTo = (arr: ReturnType<typeof parseVolStr> | null, uptoZy: number, hasPriority: boolean): void => {
    if (!arr) return;
    if (hasPriority) rem -= arr.prefix;
    for (let i = 0; i < uptoZy - 1; i++) rem -= arr.counts[i] ?? 0;
  };
  // 路过段全扣；rx 查询先扣 priority（第 0 志愿）再扣 zy-1 档
  if (flag !== "bx") deductFull(req);
  else { deductTo(req, zy, false); return req ? probResult(rem, req.counts[zy - 1] ?? 0) : unknown; }
  if (flag !== "xx") deductFull(ele);
  else { deductTo(ele, zy, false); return ele ? probResult(rem, ele.counts[zy - 1] ?? 0) : unknown; }
  if (zy === 0) return opt?.prefix ? probResult(rem, opt.prefix) : unknown;
  deductTo(opt, zy, true);
  return opt ? probResult(rem, opt.counts[zy - 1] ?? 0) : unknown;
}

/** 三行概率网格（NextTHUxk 2.0 fullProbGrid 回移，显示侧全开——用户十六报拍板）：
 *  必修/限选/任选 × 1/2/3 志愿全显（志愿统计是全校公开数据，非池内课也能看
 *  别人的竞争）；体育课走体育志愿单行。无数据格灰显，网格永远渲染。 */
export function fullProbGrid(
  cap: number, vol: VolStrings | undefined, isSports: boolean,
): Array<{ flag: XkFlag; cells: ProbResult[] }> {
  const flags: XkFlag[] = isSports ? ["ty"] : ["bx", "xx", "rx"];
  return flags.map((flag) => ({
    flag,
    cells: [1, 2, 3].map((z) => calcProb(cap, vol, flag, z)),
  }));
}

/** 占用对（NextTHUxk 2.0 occupancyOf 逐字）：已报/容量——已满(余0)绝不显示
 *  0/N 竞争宽松（用户实锤「已满却显示 0/80 竞争宽松」）。
 *  预选：志愿报名人数/容量才是竞争信号（课余量在预选没人正式选上 → 恒
 *  0/N「宽松」假象，用户实锤「必 51 却显示 0/100 竞争宽松」）；
 *  补选/排队阶段：课余量=实时已选，与「已满/余0」标签一致（大学物理 80/80 修法）。 */
export function occupancyOf(
  r: { capacity: number; remaining?: number | null; vol?: { capacity: number; applied: number } | null },
  isQueuePhase: boolean,
): { applied: number; cap: number } {
  const cap = Number(r.capacity) || 0;
  const rem = r.remaining;
  if (!isQueuePhase) {
    if (r.vol && Number(r.vol.capacity) > 0) {
      return { applied: Number(r.vol.applied) || 0, cap: Number(r.vol.capacity) };
    }
  }
  if (cap > 0 && rem !== undefined && rem !== null && Number(rem) >= 0) {
    return { applied: Math.max(0, cap - Number(rem)), cap };
  }
  return { applied: (r.vol && Number(r.vol.applied)) || 0, cap: (r.vol && Number(r.vol.capacity)) || cap || 0 };
}

/** 竞争色阶（volColor 逐字）：≤0.8 宽松绿 / ≤1.2 适中黄 / 其余激烈红 */
export function volColor(applied: number, cap: number): { level: "easy" | "medium" | "hard" | "unknown"; color: string; pct: number } {
  if (!cap || cap === 0) return { level: "unknown", color: "#9aa1ac", pct: 0 };
  const ratio = applied / cap;
  if (ratio <= 0.8) return { level: "easy", color: "#07c160", pct: Math.min(ratio * 100, 100) };
  if (ratio < 1) return { level: "medium", color: "#ff9f1a", pct: Math.min(ratio * 100, 100) };
  // 已满/超载一律红（用户令：已满拿红色标出来——扩展原 1.2 阈值对「恰好满」是黄的，改）
  return { level: "hard", color: "#ee4d4d", pct: Math.min(ratio * 100, 100) };
}

/* ── §5 合并行实体 ──────────────────────────────────────────── */
export interface XkRow {
  key: string;
  c: XkCourse;
  vol?: XkVolInfo;
  q?: XkQueueInfo;
  sel?: XkSelectedRow;
  cand?: QueueCandidate;
  selected: boolean;
  isCandidate: boolean;
  available: boolean;
  flag: XkFlag;
  zy: number;
  time: string;
  name: string;
  teacher: string;
  credits: number;
  tongshiGroup: string;
  feature: string;
  grade: string;
  teacherId: string;
  note: string;
}
/* ── 一级课表先行管线（levelTable-first：最小行秒渲染 → 全量目录合并替换）──── */

/** sk 规范键（code_seq0 归一，与 buildRows 同一约定） */
const skKey = (code: string, seq: string): string => `${code}_${seq || "0"}`;

/** 一级课表 → 课型表（与 core parseXkLevelTypes 同语义：code_seq → typeCode） */
export function levelTypesOf(table: Record<string, XkLevelTableRow>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(table)) {
    if (v && typeof v === "object") out[k] = v.typeCode;
  }
  return out;
}

/**
 * 一级课表 → 最小目录行（代码+序号+课程名+类型/属性）。
 * teacher/credits 为列表页邻位尽力提取值，time 恒空（列表版式无时间列），
 * 余量未知 → partial 标记；buildRows 对缺 teacher/time 的行宽容（空串安全）。
 */
export function levelRowsToCatalog(table: Record<string, XkLevelTableRow>): XkCourse[] {
  const out: XkCourse[] = [];
  for (const [key, v] of Object.entries(table)) {
    if (!v || typeof v !== "object") continue;
    const i = key.indexOf("_");
    out.push({
      department: "",
      code: key.slice(0, i),
      seq: key.slice(i + 1) || "0",
      name: v.name ?? "",
      credits: v.credits ?? 0,
      teacher: v.teacher ?? "",
      teacherId: "",
      capacity: 0,
      remaining: 0,
      gradCapacity: 0,
      gradRemaining: 0,
      time: "",
      note: "",
      feature: "",
      grade: "",
      tongshiGroup: "",
      attr: v.attr || (v.typeCode === "ty" ? "体育" : ""),
      partial: true,
    });
  }
  return out;
}

/**
 * 全量目录到达后与一级课表按 sk(code,seq) 合并：
 * 命中行保留一级课表提供的 attr/类型信息（体育行 attr 空 → 按 typeCode 补"体育"）；
 * 一级课表有而全量目录没有的行（候补/特殊课）以最小行保留——类型信息不丢。
 */
export function mergeLevelIntoCatalog(catalog: XkCourse[], table: Record<string, XkLevelTableRow>): XkCourse[] {
  const entries = Object.entries(table).filter(([_, v]) => v && typeof v === "object");
  if (!entries.length) return catalog;
  const seen = new Set(catalog.map((c) => skKey(c.code, c.seq)));
  const merged = catalog.map((c) => {
    const v = table[skKey(c.code, c.seq)];
    if (!v) return c;
    return { ...c, attr: v.attr || (v.typeCode === "ty" ? "体育" : c.attr), partial: false };
  });
  const rest: Record<string, XkLevelTableRow> = {};
  for (const [k, v] of entries) if (!seen.has(k)) rest[k] = v;
  return [...merged, ...levelRowsToCatalog(rest)];
}

export function buildRows(
  catalog: XkCourse[], volMap: Record<string, XkVolInfo>, queueMap: Record<string, XkQueueInfo>,
  selected: XkSelectedRow[], candidates: QueueCandidate[], levelTypes: Record<string, string>,
): XkRow[] {
  // seq 归一：目录 seq 可为空串、已选/一级课表为 "0" —— 统一 code_seq0 键（时间未定假象的根源）
  const sk = (code: string, seq: string): string => `${code}_${seq || "0"}`;
  // 前导零归一键（志愿页 "1" vs 一级课表/搜索行 "01" 两套编号实锤）：班次
  // 匹配/借用一律先用它——同课号多班按课号盲配会把别的班的时间/位次张冠
  // 李戴（课余量模式同课号不同时间的课在预览课表挤一格的根因）
  const skn = (code: string, seq: string): string => `${code}_${String(parseInt(seq, 10) || 0)}`;
  const selByKey = new Map<string, XkSelectedRow>(selected.map((s) => [skn(s.code, s.seq), s]));
  const volIdx = buildVolIndex(volMap);
  // 跨页源（queue 网格 kxh / 一级课表 seq / 已选 seq）课序号前导零互不一致 →
  // 消费侧统一建归一索引再查（与插件 tt-fix2 同族修复：#43 已选标记丢失）
  const queueIdx = new Map(Object.entries(queueMap).map(([k, v]) => [k.replace(/_(\d+)$/, (_, d) => `_${parseInt(d, 10) || 0}`), v] as const));
  const levelIdx = new Map(Object.entries(levelTypes).map(([k, v]) => [k.replace(/_(\d+)$/, (_, d) => `_${parseInt(d, 10) || 0}`), v] as const));
  // 候补三段：精确同班（归一）→ 同课同师 → 课号（两套编号最后的宽容）
  const candBySeq = new Map(candidates.map((s) => [skn(s.code, s.seq), s] as const));
  // 垃圾教师值守卫（已选表解析实锤 teacher="3"、time="龙治铭" 错位）：纯数字/空
  // 不允许参与覆盖或借位——宁缺毋滥，卡片渲染层另有纯数字隐藏守卫
  const goodT = (t?: string): string => (t && !/^\d{1,3}$/.test(t) ? t : "");
  const candByCodeTeacher = new Map(candidates.filter((s) => s.teacher).map((s) => [`${s.code}|${s.teacher}`, s] as const));
  const candByCode = new Map(candidates.map((s) => [s.code, s] as const));
  const rows: XkRow[] = catalog.map((c) => {
    const key = sk(c.code, c.seq);
    const nkey = skn(c.code, c.seq);
    const sel = selByKey.get(nkey);
    const cand = candBySeq.get(nkey) ?? candByCodeTeacher.get(`${c.code}|${c.teacher}`) ?? candByCode.get(c.code);
    // 三段匹配（NextTHUxk 2.0 applyVolunteer 回移）：原始键 → 归一键 → 逐行归一
    // 比对 → 单段回退；多段不盲配（「5/2」张冠李戴事故：拿别的班的容量冒充本班）
    const vol = matchVolIndexed(volIdx, volMap, c.code, c.seq);
    const q = queueIdx.get(nkey) ?? queueMap[key] ?? queueMap[`${c.code}_${c.seq}`];
    const typeCode = sel?.typeCode || levelIdx.get(nkey) || (cand ? "ty" : "");
    return {
      key, c, vol, q, sel, cand,
      selected: !!sel, isCandidate: !!cand,
      // 一级课表最小行（partial）余量未知：按"未知≠已满"宽容处理；全量目录合并后回归真实余量
      available: c.partial ? true : (c.remaining ?? 0) > 0,
      flag: typeCode ? typeCodeToFlag(typeCode) : baseFlagOf(c),
      zy: sel?.zy ?? 0,
      // 已选表时间列常为空/格式异常（"程序设计训练 时间未定"实锤）——解析不出槽位时回退目录时间
      time: sel?.time && parseTimeSlots(sel.time).length ? sel.time : c.time || sel?.time || "",
      name: sel?.name || c.name, teacher: goodT(sel?.teacher) || c.teacher,
      credits: sel?.credits || c.credits, tongshiGroup: c.tongshiGroup, feature: c.feature, grade: c.grade,
      teacherId: c.teacherId, note: c.note,
    } satisfies XkRow;
  });
  // 已选/候补课不在目录（罕见）：补行
  const inCat = new Set(rows.map((r) => r.key));
  const inCatN = new Set(rows.map((r) => skn(r.c.code, r.c.seq)));   // 归一并存：补行判定用归一键（同班不同前导零不再重复补行）
  // 借用三段（同课号不同班挤一格根因）：精确同班（归一）→ 同课同师 → 课号任意班
  const catBySeq = new Map(catalog.map((c) => [skn(c.code, c.seq), c] as const));
  const catByCodeTeacher = new Map(catalog.filter((c) => c.teacher).map((c) => [`${c.code}|${c.teacher}`, c] as const));
  const catByCode = new Map(catalog.map((c) => [c.code, c] as const));
  const borrowCat = (code: string, seq: string, teacher?: string): XkCourse | undefined =>
    catBySeq.get(skn(code, seq)) ?? (teacher ? catByCodeTeacher.get(`${code}|${teacher}`) : undefined) ?? catByCode.get(code);
  for (const s of selected) {
    const key = sk(s.code, s.seq);
    if (inCat.has(key) || inCatN.has(skn(s.code, s.seq))) continue;
    const c0 = borrowCat(s.code, s.seq, s.teacher); // 同课号不同班：借目录元数据（时间等）——先精确同班
    rows.push({
      key, c: { department: c0?.department ?? "", code: s.code, seq: s.seq || "0", name: s.name || c0?.name || "", credits: s.credits || c0?.credits || 0, teacher: goodT(s.teacher) || goodT(c0?.teacher) || "", teacherId: c0?.teacherId ?? "", capacity: c0?.capacity ?? 0, remaining: c0?.remaining ?? 0, gradCapacity: c0?.gradCapacity ?? 0, gradRemaining: c0?.gradRemaining ?? 0, time: s.time && parseTimeSlots(s.time).length ? s.time : c0?.time || s.time || "", note: c0?.note ?? "", feature: c0?.feature ?? "", grade: c0?.grade ?? "", tongshiGroup: c0?.tongshiGroup ?? "", attr: c0?.attr ?? "" },
      selected: true, isCandidate: false, available: false, sel: s,
      flag: typeCodeToFlag(s.typeCode), zy: s.zy, time: s.time && parseTimeSlots(s.time).length ? s.time : c0?.time || s.time || "", name: s.name || c0?.name || "", teacher: goodT(s.teacher) || goodT(c0?.teacher) || "", credits: s.credits || c0?.credits || 0,
      tongshiGroup: c0?.tongshiGroup ?? "", feature: c0?.feature ?? "", grade: c0?.grade ?? "", teacherId: c0?.teacherId ?? "", note: c0?.note ?? "",
    });
  }
  // 候补课不在目录：同样补行（2026-09 实证缺陷：只补已选不补候补 → 不在已加载
  // 目录里的候补课，「我的队列」筛选/预览/行合并全线无行可挂）
  for (const s of candidates) {
    const key = sk(s.code, s.seq);
    if (inCat.has(key) || inCatN.has(skn(s.code, s.seq))) continue;
    const c0 = borrowCat(s.code, s.seq, s.teacher);
    rows.push({
      key, c: { department: c0?.department ?? "", code: s.code, seq: s.seq || "0", name: s.name || c0?.name || "", credits: c0?.credits ?? 0, teacher: goodT(s.teacher) || goodT(c0?.teacher) || "", teacherId: c0?.teacherId ?? "", capacity: c0?.capacity ?? 0, remaining: c0?.remaining ?? 0, gradCapacity: c0?.gradCapacity ?? 0, gradRemaining: c0?.gradRemaining ?? 0, time: s.time && parseTimeSlots(s.time).length ? s.time : c0?.time || s.time || "", note: c0?.note ?? "", feature: c0?.feature ?? "", grade: c0?.grade ?? "", tongshiGroup: c0?.tongshiGroup ?? "", attr: c0?.attr ?? "" },
      selected: false, isCandidate: true, available: false, cand: s,
      flag: (s.typeLabel ?? "").includes("任选") ? "rx" : (s.typeLabel ?? "").includes("限选") ? "xx" : (s.typeLabel ?? "").includes("体育") ? "ty" : "bx", zy: 0, time: s.time && parseTimeSlots(s.time).length ? s.time : c0?.time || s.time || "", name: s.name || c0?.name || "", teacher: goodT(s.teacher) || goodT(c0?.teacher) || "", credits: c0?.credits ?? 0,
      tongshiGroup: c0?.tongshiGroup ?? "", feature: c0?.feature ?? "", grade: c0?.grade ?? "", teacherId: c0?.teacherId ?? "", note: c0?.note ?? "",
    });
  }
  return rows;
}

/* ── §3.1b knote 记忆（NextTHUxk 2.2.1 同款移植）───────────── */
/** 课号_班次 → 见过的有效教师/时间/学分（跨会话持久，调用方落盘） */
export type XkKnote = Record<string, { teacher: string; time: string; credits: number }>;

/** 凡见过能解析的时间/有效教师就记下（垃圾教师值守卫：纯数字不记）。
 *  外校课/已选课的时间只在某次搜索说明列出现过一次也能永远用。 */
export function rememberKnote(
  kn: XkKnote, code: string, seq: string, teacher: string, time: string, credits: number,
): boolean {
  const t = teacher && !/^\d{1,3}$/.test(teacher) ? teacher : "";
  const tOk = !!(time && parseTimeSlots(time).length);
  if (!code || (!t && !tOk)) return false;
  const k = `${code}_${String(parseInt(seq, 10) || 0)}`;
  const ex = kn[k];
  if (ex && ex.teacher === (t || ex.teacher) && ex.time === (time || ex.time)) return false;
  kn[k] = { teacher: t || ex?.teacher || "", time: time || ex?.time || "", credits: credits || ex?.credits || 0 };
  return true;
}

/** knote 回填：三级借行（精确同班→同课同师→课号）都没借到的空教师/时间行
 *  用记忆兜底——已选课不在目录/搜索没带回时预览不再残缺（ROW-DIAG 悬案收口）。 */
export function applyKnote(rows: XkRow[], kn: XkKnote): XkRow[] {
  return rows.map((r) => {
    const k = `${r.c.code}_${String(parseInt(r.c.seq, 10) || 0)}`;
    const hit = kn[k] ?? Object.entries(kn).find(([key]) => key.startsWith(`${r.c.code}_`))?.[1];
    if (!hit) return r;
    const teacher = r.teacher || hit.teacher;
    const time = r.time || hit.time;
    const credits = r.credits || hit.credits;
    if (teacher === r.teacher && time === r.time && credits === r.credits) return r;
    return { ...r, teacher, time, credits, c: { ...r.c, teacher, time, credits } };
  });
}

/* ── §3.2 冲突 ─────────────────────────────────────────────── */
export interface SlotItem {
  name: string;
  code: string;
  seq: string;
  manual?: boolean;
  note?: string;
  day?: number;
  begin?: string;
  end?: string;
}
const clockMinutes = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours! * 60 + minutes!;
};
function slotRanges(item: { time: string; note?: string; day?: number; begin?: string; end?: string }): ClockRange[] {
  if (item.day && item.begin && item.end) {
    const begin = clockMinutes(item.begin);
    const end = clockMinutes(item.end);
    if (begin < end) return [{ day: item.day, begin, end, tag: "" }];
  }
  const slots = parseTimeSlots(item.time);
  if (!slots.length) return clockRangesOf(item.note ?? "", item.time);
  return slots.map(({ day, slot }) => {
    const [begin, end] = XK_SLOT_RANGE[slot - 1]!;
    return { day, begin, end, tag: "" };
  });
}
export type SlotIndex = Map<number, Array<Pick<SlotItem, "name" | "code" | "seq"> & ClockRange>>;
export function buildSlotIndex(items: Array<SlotItem & { time: string }>, out: SlotIndex): void {
  for (const item of items) {
    for (const range of slotRanges(item)) {
      const day = out.get(range.day) ?? [];
      day.push({ ...item, ...range });
      out.set(range.day, day);
    }
  }
}
export interface Conflict { day: number; slot: number; a: string; b: string }
export function detectConflicts(items: Array<SlotItem & { time: string }>): Conflict[] {
  const slotMap = new Map<string, string[]>();
  const out: Conflict[] = [];
  for (const it of items) {
    for (const { day, slot } of parseTimeSlots(it.time)) {
      const k = `${day}|${slot}`;
      const arr = slotMap.get(k) ?? [];
      if (arr.length) out.push({ day, slot, a: arr[0]!, b: it.name });
      arr.push(it.name);
      slotMap.set(k, arr);
    }
  }
  return out;
}
/** findPreviewConflicts：与当前预览集合比对（跳过同 code+seq；按 课名|天|槽 去重） */
export function findPreviewConflicts(
  course: { code: string; seq: string; time: string; name: string; note?: string }, previewIndex: SlotIndex,
): Conflict[] {
  const out: Conflict[] = [];
  const seen = new Set<string>();
  for (const { day, begin, end } of slotRanges(course)) {
    for (const it of previewIndex.get(day) ?? []) {
      if (it.code === course.code && normSeq(it.seq) === normSeq(course.seq)) continue;
      const overlapStart = Math.max(begin, it.begin);
      const overlapEnd = Math.min(end, it.end);
      if (overlapStart >= overlapEnd) continue;
      const slot = XK_SLOT_RANGE.findIndex(([start, finish]) => start < overlapEnd && overlapStart < finish) + 1;
      const dk = `${it.code}|${normSeq(it.seq)}|${day}|${slot}`;
      if (seen.has(dk)) continue;
      seen.add(dk);
      out.push({ day, slot, a: course.name, b: it.name });
    }
  }
  return out;
}

/* ── canAdjustZy（§4.4）────────────────────────────────────── */
export function canAdjustZy(rows: XkRow[], code: string, seq: string, targetZy: number): boolean {
  const key = (r: XkRow) => r.c.code === code && normSeq(r.c.seq) === normSeq(seq);
  const me = rows.find(key);
  if (!me?.selected || me.sel?.priorityVolunteer || ![1, 2, 3].includes(me.zy) || ![1, 2, 3].includes(targetZy) || me.zy === targetZy) return false;
  const zt = me.flag;
  const limit = ZY_LIMITS[zt][targetZy - 1]?.[1] ?? 0;
  if (!Number.isFinite(limit)) return true;
  const count = rows.filter(
    (r) => r.selected && !r.sel?.priorityVolunteer && !key(r) && r.flag === zt && r.zy === targetZy,
  ).length;
  return count < limit;
}

/** 对齐草稿和当前选课状态；已有候补保持原排队位置。 */
export function planXkDraft<T extends Pick<XkSelectedRow, "code" | "seq" | "zy">>(
  selected: XkSelectedRow[], candidates: QueueCandidate[], draft: T[],
) {
  const key = (row: Pick<XkSelectedRow, "code" | "seq">) => `${row.code}/${normSeq(row.seq)}`;
  const draftByKey = new Map(draft.map(course => [key(course), course]));
  const selectedByKey = new Map(selected.map(course => [key(course), course]));
  const queued = new Set(candidates.map(key));
  const toDrop = selected.filter(course => !course.withdrawLocked && !draftByKey.has(key(course)));
  const toDropQueue = candidates.filter(course => !draftByKey.has(key(course)) && !selectedByKey.has(key(course)));
  const toAdd: T[] = [];
  const adjustments: Array<{ course: XkSelectedRow; to: number }> = [];
  for (const [id, item] of draftByKey) {
    const course = selectedByKey.get(id);
    if (course) {
      const target = Number(item.zy) || 3;
      if (!course.priorityVolunteer && [1, 2, 3].includes(course.zy) && [1, 2, 3].includes(target) && course.zy !== target) {
        adjustments.push({ course, to: target });
      }
    } else if (!queued.has(id)) {
      toAdd.push(item);
    }
  }
  // 降志愿先释放名额，同一门课无需退选重选。
  adjustments.sort((a, b) => b.to - a.to);
  return { toAdd, toDrop, toDropQueue, adjustments, kept: draftByKey.size - toAdd.length - adjustments.length + selected.filter(course => course.withdrawLocked && !draftByKey.has(key(course))).length };
}

/* ── 培养方案覆盖检查（render.js checkPlanCoverage 移植）────── */
import type { XkPlanItem } from "@onethu/core";

export interface PlanCoverageItem extends XkPlanItem {
  covered: boolean;
  coveredBy: string;
  /** 体育课组定位：二年级男生/女生xxx项目=体育(3)，秋单春双，至体育(8)；非体育为 null */
  sportsTier: number | null;
}

/** 方案条目 → 体育(N)：条目名直书「体育(3)」；或「二年级男生xxx」+条目学期（秋单春双） */
function planItemTier(name: string, semester: string): number | null {
  const m = /体育\s*[（(](\d)[）)]/.exec(name);
  if (m) return Number(m[1]!);
  return sportsTierByGrade(name, semester);
}

/** 课程名 → 体育(N)：课名「二/三/四年级男生|女生xxx」+当前学期季节（秋单春双），至体育(8)。
 *  方向实证：方案条目是「体育(3)」直书，选课目录里才叫「二年级男生xxx」（2026-09-03 实录）。 */
function sportsTierByGrade(name: string, semester: string): number | null {
  if (!/体育|男生|女生/.test(name)) return null;
  const g = /([一二三四])年级/.exec(name);
  if (!g) return null;
  const grade = ["一", "二", "三", "四"].indexOf(g[1]!) + 1;
  return (grade - 1) * 2 + (semester.includes("春") ? 2 : 1);
}
interface StageLike { code: string; name: string }

export function checkPlanCoverage(
  plan: XkPlanItem[],
  allCourses: XkRow[],
  stageCart: StageLike[],
  drafts: StageLike[][],
  spring = false,
): PlanCoverageItem[] {
  const codes = new Set<string>();
  const detail = new Map<string, { code: string; teacher?: string; name: string }>();
  const collect = (list: Array<{ code: string; teacher?: string; name: string }>): void => {
    for (const c of list) {
      codes.add(c.code);
      if (!detail.has(c.code)) detail.set(c.code, c);
    }
  };
  collect(allCourses.filter((r) => r.selected).map((r) => ({ code: r.c.code, teacher: r.teacher, name: r.name })));
  collect(stageCart);
  for (const d of drafts) collect(d);

  const courseByCode = new Map(allCourses.map((r) => [r.c.code, r] as const));
  const isSports = (code: string): boolean => {
    const c = courseByCode.get(code);
    return !!c && ((c.c.department || "").includes("体育") || (c.c.attr || "") === "体育");
  };
  const isSecondLang = (code: string): boolean => {
    const c = courseByCode.get(code);
    return !!c && (c.name.includes("第二外国语") || c.name.includes("二外"));
  };
  const isAdvEnglish = (code: string): boolean => {
    const c = courseByCode.get(code);
    return !!c && (c.name.includes("进阶读写") || c.name.includes("进阶"));
  };
  const isBasicEnglish = (code: string): boolean => {
    const c = courseByCode.get(code);
    return !!c && (c.name.includes("阅读写作") || c.name.includes("听说交流"));
  };
  const allCodes = [...codes];
  const hasSports = allCodes.some(isSports) || stageCart.some((c) => isSports(c.code));
  // 体育精确定位：同年级的体育课即视为覆盖（专项项目可不同，年级/学期对上即可）
  const season = spring ? "春" : "秋";
  // 不经 isSports 门：已选行常缺院系/属性元数据（catalog 缺页），课名带「年级+男生|女生|体育」即判档
  const sportsCourses = allCodes
    .map((c) => ({ code: c, name: detail.get(c)?.name ?? "", tier: sportsTierByGrade(detail.get(c)?.name ?? "", season) }))
    .filter((c) => c.tier !== null);
  const sportsByTier = (tier: number): string =>
    sportsCourses.filter((c) => c.tier === tier).map((c) => c.name)[0] ?? "";
  const hasSecondLang = allCodes.some(isSecondLang);
  const hasAdvEnglish = allCodes.some(isAdvEnglish);
  const hasBasicEnglish = allCodes.some(isBasicEnglish);

  return plan.map((p) => {
    let covered = codes.has(p.code);
    let coveredBy = covered && detail.get(p.code) ? detail.get(p.code)!.teacher || detail.get(p.code)!.name : "";
    const tier = planItemTier(p.name, p.semester);
    if (!covered && (p.attr === "体育" || p.name.includes("体育") || p.group.includes("体育"))) {
      // 精确定位：体育(3) ↔ 「二年级男生xxx」（当前学期秋单春双）——学期对上才算覆盖
      if (tier) {
        const hit = sportsByTier(tier);
        if (hit) { covered = true; coveredBy = `(${hit})`; }
        else if (hasSports) { covered = true; coveredBy = i18n("lib.xklogic.8a480b042260"); }
      } else if (hasSports) { covered = true; coveredBy = i18n("lib.xklogic.8a480b042260"); }
    }
    if (!covered && /英语\(3\)/.test(p.name)) {
      if (hasAdvEnglish) { covered = true; coveredBy = i18n("lib.xklogic.d78be007f184"); }
      else if (hasSecondLang) { covered = true; coveredBy = i18n("lib.xklogic.2b7a88e2d1e1"); }
    }
    if (!covered && /英语\([12]\)/.test(p.name)) {
      if (hasBasicEnglish) { covered = true; coveredBy = i18n("lib.xklogic.bf81401ed39e"); }
    }
    return { ...p, covered, coveredBy, sportsTier: tier };
  });
}

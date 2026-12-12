/**
 * 选课工作台机械约束组合引擎（纯函数 · 确定性 · 零外部运行依赖）。
 *
 * 包含两套能力：
 *  1. `solveStageCombinations`（核心模式）：
 *     围绕用户「暂存箱」中一股脑加入的全部候选课程/多班次（同课号多班次自动互斥），
 *     结合已选课表/手动占用、必选锁定、总学分上下限、禁早八、禁晚课、留空星期、
 *     仅可选班次等硬约束与多目标评分，毫秒级生成多套零冲突组合方案，并给出不可满足诊断。
 *  2. `buildOhCourseAdvicePrompt`：
 *     把已选课、暂存箱候选池、用户约束与机械算法候选结果打包为高信息密度提示词，
 *     一键交由 OneHand (OH) 做教师/口碑/志愿策略综合建议。
 *  3. `generatePlanCombinations`（兼容保留）：
 *     直接针对培养方案未覆盖课程生成 4 种预设组合。
 */
import type { TimeSlot, XkFlag } from "./xklogic.js";

/** 零依赖大节槽位解析（与 lib/xklogic.ts parseTimeSlots 语义 1:1 对齐，便于 Node 单测直接导入） */
export function parsePlanTimeSlots(time: string): TimeSlot[] {
  if (!time) return [];
  const out: TimeSlot[] = [];
  const re = /(\d+)\s*[-–—]\s*(\d+)\s*\([^)]*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(time)) !== null) {
    const day = parseInt(m[1]!, 10);
    const slot = parseInt(m[2]!, 10);
    if (day >= 1 && day <= 7 && slot >= 1 && slot <= 6) out.push({ day, slot });
  }
  return out;
}

export type PlanComboStrategyId = "core" | "safe" | "no_early" | "compact";

export interface PlanComboPlanItem {
  code: string;
  name: string;
  credits: number;
  attr: string;
  group?: string;
  semester?: string;
}

export interface PlanComboOffering {
  code: string;
  seq: string;
  name: string;
  teacher: string;
  time: string;
  note: string;
  credits: number;
  flag: XkFlag;
  zy?: number;
  remaining: number;
  capacity: number;
  /** 0..1 命中概率；未知时为 -1 */
  prob: number;
  available: boolean;
  /** 可选社区评分 0..5 */
  reviewAvg?: number;
}

export interface PlanComboSolution {
  id: PlanComboStrategyId;
  courses: PlanComboOffering[];
  addedCredits: number;
  requiredCount: number;
  avgProb: number | null;
  earlySessions: number;
  activeDays: number;
  freeWeekdays: number[];
  slotGrid: Array<Array<0 | 1 | 2>>;
  skippedCodes: string[];
}

export interface PlanComboOptions {
  maxAddCredits?: number;
  maxPlanCourses?: number;
  maxNodes?: number;
  maxSectionsPerCourse?: number;
}

/* ══════════ 新一代暂存箱约束组合求解器类型 ══════════ */

export type StageComboObjective = "balanced" | "safe" | "no_early" | "compact" | "max_credits";

export interface StageComboConstraints {
  /** 用户标记为「必选」的课程号（结果中必须每门恰选 1 个班次） */
  requiredCodes?: string[];
  /** 新增学分下限（默认 0） */
  minAddCredits?: number;
  /** 新增学分上限（0 表示不限） */
  maxAddCredits?: number;
  /** 禁止第 1 大节（早八 08:00） */
  avoidEarly?: boolean;
  /** 禁止第 6 大节（晚课 19:20） */
  avoidEvening?: boolean;
  /** 仅保留可选/有余量班次 */
  onlyAvailable?: boolean;
  /** 必须全天空闲的工作日（1=周一 .. 5=周五） */
  freeWeekdays?: number[];
  /** 评分排序目标 */
  objective?: StageComboObjective;
  /** 最多返回多少套互异的零冲突组合（默认 5） */
  topK?: number;
  /** 分支定界最大访问节点（默认 12000，确保 < 20ms） */
  maxNodes?: number;
}

export interface StageComboSolution {
  id: string;
  rank: number;
  objective: StageComboObjective;
  courses: PlanComboOffering[];
  addedCredits: number;
  requiredSatisfied: number;
  avgProb: number | null;
  earlySessions: number;
  eveningSessions: number;
  activeDays: number;
  freeWeekdays: number[];
  slotGrid: Array<Array<0 | 1 | 2>>;
  score: number;
}

export interface StageComboDiagnostic {
  reason: "empty_stage" | "pinned_filtered" | "pinned_conflict" | "no_feasible_combo";
  codes: string[];
  names: string[];
}

export interface StageComboResult {
  solutions: StageComboSolution[];
  diagnostics: StageComboDiagnostic[];
  totalCourses: number;
  survivingCourses: number;
  filteredSections: number;
}

/** 将 (day 1..7, slot 1..6) 映射到 0..41 位索引 */
function slotBit(day: number, slot: number): bigint {
  return 1n << BigInt((day - 1) * 6 + (slot - 1));
}

function slotsMask(slots: readonly TimeSlot[]): bigint {
  let mask = 0n;
  for (const s of slots) {
    if (s.day >= 1 && s.day <= 7 && s.slot >= 1 && s.slot <= 6) {
      mask |= slotBit(s.day, s.slot);
    }
  }
  return mask;
}

function dayMaskFromSlotMask(mask: bigint): number {
  let days = 0;
  for (let d = 0; d < 7; d++) {
    const slice = (mask >> BigInt(d * 6)) & 0x3fn;
    if (slice !== 0n) days |= 1 << d;
  }
  return days;
}

function popcount7(bits: number): number {
  let n = 0;
  for (let i = 0; i < 7; i++) if (bits & (1 << i)) n += 1;
  return n;
}

function isRequiredAttr(attr: string): boolean {
  return attr === "必修" || attr.includes("必修");
}

function isElectiveAttr(attr: string): boolean {
  return attr === "限选" || attr.includes("限选");
}

function priorityTier(item: PlanComboPlanItem): number {
  if (isRequiredAttr(item.attr)) return 3;
  if (isElectiveAttr(item.attr)) return 2;
  return 1;
}

function offeringSafetyScore(o: PlanComboOffering): number {
  if (o.prob >= 0) return o.prob;
  if (o.capacity > 0) {
    if (o.remaining <= 0) return 0.08;
    return Math.min(0.95, 0.45 + 0.5 * (o.remaining / o.capacity));
  }
  return o.available ? 0.65 : 0.2;
}

interface PreparedSection {
  offering: PlanComboOffering;
  slots: TimeSlot[];
  mask: bigint;
  earlyCount: number;
  eveningCount: number;
  safety: number;
  dayBits: number;
}

interface PreparedCourse {
  item: PlanComboPlanItem;
  tier: number;
  sections: PreparedSection[];
}

function prepareSection(offering: PlanComboOffering): PreparedSection {
  const slots = parsePlanTimeSlots(offering.time);
  const mask = slotsMask(slots);
  let earlyCount = 0;
  let eveningCount = 0;
  for (const s of slots) {
    if (s.slot === 1) earlyCount += 1;
    if (s.slot === 6) eveningCount += 1;
  }
  return {
    offering,
    slots,
    mask,
    earlyCount,
    eveningCount,
    safety: offeringSafetyScore(offering),
    dayBits: dayMaskFromSlotMask(mask),
  };
}

function buildGrid(lockedMask: bigint, addedMask: bigint): Array<Array<0 | 1 | 2>> {
  const grid: Array<Array<0 | 1 | 2>> = [];
  for (let day = 1; day <= 7; day++) {
    const row: Array<0 | 1 | 2> = [];
    for (let slot = 1; slot <= 6; slot++) {
      const bit = slotBit(day, slot);
      if ((addedMask & bit) !== 0n) row.push(2);
      else if ((lockedMask & bit) !== 0n) row.push(1);
      else row.push(0);
    }
    grid.push(row);
  }
  return grid;
}

function freeWeekdaysOf(dayBits: number): number[] {
  const free: number[] = [];
  for (let d = 1; d <= 5; d++) {
    if ((dayBits & (1 << (d - 1))) === 0) free.push(d);
  }
  return free;
}

function comboSignature(picked: readonly PreparedSection[]): string {
  return [...picked]
    .map((p) => `${p.offering.code}:${p.offering.seq || "0"}`)
    .sort()
    .join("|");
}

/* ══════════ 暂存箱多约束机械组合求解器 ══════════ */

function scoreStageSection(sec: PreparedSection, objective: StageComboObjective, lockedDayBits: number): number {
  const reviewBonus = sec.offering.reviewAvg ? (sec.offering.reviewAvg - 3.5) * 0.2 : 0;
  const availBonus = sec.offering.available ? 0.5 : -0.8;
  if (objective === "safe") {
    return sec.safety * 4.5 + availBonus + reviewBonus - sec.earlyCount * 0.1;
  }
  if (objective === "no_early") {
    return -sec.earlyCount * 4.0 - sec.eveningCount * 1.2 + sec.safety * 1.4 + availBonus + reviewBonus;
  }
  if (objective === "compact") {
    const newDays = popcount7(sec.dayBits & ~lockedDayBits);
    return -newDays * 3.2 + sec.safety * 1.2 + availBonus + reviewBonus;
  }
  if (objective === "max_credits") {
    return sec.offering.credits * 2.0 + sec.safety * 1.2 + availBonus + reviewBonus;
  }
  return sec.safety * 2.2 + availBonus + reviewBonus - sec.earlyCount * 0.35 - sec.eveningCount * 0.15;
}

interface StageGroup {
  code: string;
  name: string;
  credits: number;
  pinned: boolean;
  sections: PreparedSection[];
}

export function solveStageCombinations(
  candidates: readonly PlanComboOffering[],
  lockedSlots: readonly TimeSlot[],
  constraints: StageComboConstraints = {},
): StageComboResult {
  if (!candidates.length) {
    return {
      solutions: [],
      diagnostics: [{ reason: "empty_stage", codes: [], names: [] }],
      totalCourses: 0,
      survivingCourses: 0,
      filteredSections: 0,
    };
  }

  const requiredSet = new Set(constraints.requiredCodes ?? []);
  const minAddCredits = Math.max(0, constraints.minAddCredits ?? 0);
  const maxAddCredits = Math.max(0, constraints.maxAddCredits ?? 0);
  const avoidEarly = Boolean(constraints.avoidEarly);
  const avoidEvening = Boolean(constraints.avoidEvening);
  const onlyAvailable = Boolean(constraints.onlyAvailable);
  const forbiddenDays = new Set((constraints.freeWeekdays ?? []).filter((d) => d >= 1 && d <= 7));
  const objective: StageComboObjective = constraints.objective ?? "balanced";
  const topK = Math.max(1, Math.min(8, constraints.topK ?? 5));
  const maxNodes = Math.max(500, constraints.maxNodes ?? 12000);

  const lockedMask = slotsMask(lockedSlots);
  const lockedDayBits = dayMaskFromSlotMask(lockedMask);

  // 按课号分组（同课号多班次天然互斥：每门课至多选 1 个班次）
  const rawGroups = new Map<string, { name: string; credits: number; items: PlanComboOffering[] }>();
  for (const c of candidates) {
    if (!c.code) continue;
    const g = rawGroups.get(c.code) ?? { name: c.name, credits: c.credits, items: [] };
    if (!g.items.some((x) => (x.seq || "0") === (c.seq || "0"))) {
      g.items.push(c);
      if (!g.credits && c.credits) g.credits = c.credits;
    }
    rawGroups.set(c.code, g);
  }

  let filteredSections = 0;
  const groups: StageGroup[] = [];
  const blockedPinnedCodes: string[] = [];
  const blockedPinnedNames: string[] = [];

  for (const [code, g] of rawGroups.entries()) {
    const pinned = requiredSet.has(code);
    const surviving: PreparedSection[] = [];
    for (const off of g.items) {
      const sec = prepareSection(off);
      // 硬约束检查：与已选/占用冲突、早八、晚课、留空日、余量
      if (sec.mask !== 0n && (sec.mask & lockedMask) !== 0n) {
        filteredSections += 1;
        continue;
      }
      if (avoidEarly && sec.earlyCount > 0) {
        filteredSections += 1;
        continue;
      }
      if (avoidEvening && sec.eveningCount > 0) {
        filteredSections += 1;
        continue;
      }
      if (onlyAvailable && (!off.available || (off.capacity > 0 && off.remaining <= 0))) {
        filteredSections += 1;
        continue;
      }
      if (forbiddenDays.size > 0 && sec.slots.some((s) => forbiddenDays.has(s.day))) {
        filteredSections += 1;
        continue;
      }
      surviving.push(sec);
    }

    if (!surviving.length) {
      if (pinned) {
        blockedPinnedCodes.push(code);
        blockedPinnedNames.push(g.name);
      }
      continue;
    }

    surviving.sort(
      (a, b) =>
        scoreStageSection(b, objective, lockedDayBits) - scoreStageSection(a, objective, lockedDayBits) ||
        (a.offering.seq || "0").localeCompare(b.offering.seq || "0"),
    );

    groups.push({
      code,
      name: g.name,
      credits: g.credits || surviving[0]!.offering.credits || 0,
      pinned,
      sections: surviving.slice(0, 8),
    });
  }

  if (blockedPinnedCodes.length > 0) {
    return {
      solutions: [],
      diagnostics: [{ reason: "pinned_filtered", codes: blockedPinnedCodes, names: blockedPinnedNames }],
      totalCourses: rawGroups.size,
      survivingCourses: groups.length,
      filteredSections,
    };
  }

  if (!groups.length) {
    return {
      solutions: [],
      diagnostics: [{ reason: "no_feasible_combo", codes: [], names: [] }],
      totalCourses: rawGroups.size,
      survivingCourses: 0,
      filteredSections,
    };
  }

  // 变量顺序：必选课优先 -> 班次最少（MRV）-> 学分高 -> 课号稳定排序
  groups.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      a.sections.length - b.sections.length ||
      b.credits - a.credits ||
      a.code.localeCompare(b.code),
  );

  // 预计算后缀最大可选学分，用于快速剪枝（无法凑够 minAddCredits 时直接回溯）
  const suffixMaxCredits = new Array<number>(groups.length + 1).fill(0);
  for (let i = groups.length - 1; i >= 0; i--) {
    suffixMaxCredits[i] = suffixMaxCredits[i + 1]! + groups[i]!.credits;
  }

  const evaluateSolution = (picked: readonly PreparedSection[], addedMask: bigint): number => {
    if (!picked.length) return -1e9;
    let credits = 0;
    let safetySum = 0;
    let earlySum = 0;
    let eveningSum = 0;
    let reviewSum = 0;
    let availSum = 0;
    for (const sec of picked) {
      credits += sec.offering.credits;
      safetySum += sec.safety;
      earlySum += sec.earlyCount;
      eveningSum += sec.eveningCount;
      if (sec.offering.available) availSum += 1;
      if (sec.offering.reviewAvg) reviewSum += sec.offering.reviewAvg - 3.5;
    }
    const avgSafety = safetySum / picked.length;
    const totalDayBits = dayMaskFromSlotMask(lockedMask | addedMask);
    const activeDays = popcount7(totalDayBits);
    const freeCount = freeWeekdaysOf(totalDayBits).length;

    if (objective === "safe") {
      return picked.length * 42 + credits * 7 + avgSafety * 95 + availSum * 14 + reviewSum * 4 - earlySum * 3;
    }
    if (objective === "no_early") {
      return picked.length * 40 + credits * 7 - earlySum * 38 - eveningSum * 14 + freeCount * 16 + avgSafety * 35;
    }
    if (objective === "compact") {
      return picked.length * 40 + credits * 7 + freeCount * 36 - activeDays * 22 + avgSafety * 30 - earlySum * 4;
    }
    if (objective === "max_credits") {
      return credits * 28 + picked.length * 24 + avgSafety * 26 + availSum * 8 - earlySum * 2;
    }
    // balanced
    return picked.length * 45 + credits * 11 + avgSafety * 50 + availSum * 10 + freeCount * 10 + reviewSum * 5 - earlySum * 8 - eveningSum * 3;
  };

  const bestMap = new Map<string, { score: number; picked: PreparedSection[]; mask: bigint }>();
  let minKeptScore = -Infinity;
  const maxPool = topK * 4;
  let nodes = 0;
  let pinnedAnySatisfied = false;
  const pinnedGroupsCount = groups.filter((g) => g.pinned).length;

  const recordCandidate = (picked: PreparedSection[], mask: bigint, credits: number): void => {
    if (!picked.length) return;
    if (minAddCredits > 0 && credits < minAddCredits) return;
    const score = evaluateSolution(picked, mask);
    if (bestMap.size >= maxPool && score <= minKeptScore) return;
    const sig = comboSignature(picked);
    const prev = bestMap.get(sig);
    if (!prev || score > prev.score) {
      bestMap.set(sig, { score, picked: [...picked], mask });
      if (bestMap.size > maxPool) {
        let worstKey = "";
        let worstVal = Infinity;
        for (const [k, v] of bestMap.entries()) {
          if (v.score < worstVal) {
            worstVal = v.score;
            worstKey = k;
          }
        }
        if (worstKey) bestMap.delete(worstKey);
        minKeptScore = Infinity;
        for (const v of bestMap.values()) if (v.score < minKeptScore) minKeptScore = v.score;
      }
    }
  };

  const current: PreparedSection[] = [];

  const dfs = (idx: number, usedMask: bigint, curCredits: number): void => {
    if (nodes >= maxNodes) return;
    nodes += 1;

    if (idx === pinnedGroupsCount) {
      pinnedAnySatisfied = true;
    }

    if (idx === groups.length) {
      recordCandidate(current, usedMask, curCredits);
      return;
    }

    if (minAddCredits > 0 && curCredits + suffixMaxCredits[idx]! < minAddCredits) {
      return;
    }

    const g = groups[idx]!;
    // 尝试该门课的每一个无冲突班次
    for (const sec of g.sections) {
      if (sec.mask !== 0n && (usedMask & sec.mask) !== 0n) continue;
      const nextCredits = curCredits + sec.offering.credits;
      if (maxAddCredits > 0 && nextCredits > maxAddCredits) continue;
      current.push(sec);
      dfs(idx + 1, usedMask | sec.mask, nextCredits);
      current.pop();
    }

    // 非必选课可跳过，从而探索其他互斥组合
    if (!g.pinned) {
      dfs(idx + 1, usedMask, curCredits);
    }
  };

  dfs(0, 0n, 0);

  if (bestMap.size === 0) {
    const pinnedList = groups.filter((g) => g.pinned);
    if (pinnedList.length > 0 && !pinnedAnySatisfied) {
      return {
        solutions: [],
        diagnostics: [{
          reason: "pinned_conflict",
          codes: pinnedList.map((g) => g.code),
          names: pinnedList.map((g) => g.name),
        }],
        totalCourses: rawGroups.size,
        survivingCourses: groups.length,
        filteredSections,
      };
    }
    return {
      solutions: [],
      diagnostics: [{ reason: "no_feasible_combo", codes: [], names: [] }],
      totalCourses: rawGroups.size,
      survivingCourses: groups.length,
      filteredSections,
    };
  }

  // 过滤掉严格子集（除非子集因早八/空闲日目标得分更高，否则优先多样性且高价值方案）
  const ranked = [...bestMap.values()].sort((a, b) => b.score - a.score);
  const chosen: Array<{ score: number; picked: PreparedSection[]; mask: bigint }> = [];
  for (const item of ranked) {
    if (chosen.length >= topK) break;
    // 保证每套方案与已入选方案至少有 1 门课或 1 个班次差异（signature 已去重）
    chosen.push(item);
  }

  const solutions: StageComboSolution[] = chosen.map((entry, idx) => {
    const addedMask = entry.mask;
    const totalDayBits = dayMaskFromSlotMask(lockedMask | addedMask);
    const knownProbs = entry.picked.map((s) => s.offering.prob).filter((p) => p >= 0);
    const avgProb = knownProbs.length ? knownProbs.reduce((a, b) => a + b, 0) / knownProbs.length : null;
    const sortedCourses = [...entry.picked]
      .sort((a, b) => Number(requiredSet.has(b.offering.code)) - Number(requiredSet.has(a.offering.code)) || b.offering.credits - a.offering.credits || a.offering.code.localeCompare(b.offering.code))
      .map((s) => s.offering);
    return {
      id: `${objective}-${idx + 1}`,
      rank: idx + 1,
      objective,
      courses: sortedCourses,
      addedCredits: entry.picked.reduce((a, s) => a + s.offering.credits, 0),
      requiredSatisfied: entry.picked.filter((s) => requiredSet.has(s.offering.code)).length,
      avgProb,
      earlySessions: entry.picked.reduce((a, s) => a + s.earlyCount, 0),
      eveningSessions: entry.picked.reduce((a, s) => a + s.eveningCount, 0),
      activeDays: popcount7(totalDayBits),
      freeWeekdays: freeWeekdaysOf(totalDayBits),
      slotGrid: buildGrid(lockedMask, addedMask),
      score: Math.round(entry.score),
    };
  });

  return {
    solutions,
    diagnostics: [],
    totalCourses: rawGroups.size,
    survivingCourses: groups.length,
    filteredSections,
  };
}

/* ══════════ OH 智能帮选提示词构造器 ══════════ */

export interface OhCourseAdviceInput {
  semester: string;
  isQueuePhase: boolean;
  selected: Array<{ code: string; seq: string; name: string; teacher: string; time: string; credits: number }>;
  stageCandidates: PlanComboOffering[];
  requiredCodes: string[];
  constraints: StageComboConstraints;
  topSolutions?: StageComboSolution[];
  userNote?: string;
}

const DAY_ZH = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const OBJ_ZH: Record<StageComboObjective, string> = {
  balanced: "均衡优选",
  safe: "稳妥高命中",
  no_early: "轻松少早八",
  compact: "紧凑腾空天",
  max_credits: "学分最大化",
};

export function buildOhCourseAdvicePrompt(input: OhCourseAdviceInput): string {
  const reqSet = new Set(input.requiredCodes);
  const selCr = input.selected.reduce((a, s) => a + (s.credits || 0), 0);
  const lines: string[] = [
    `请帮我分析并制定本学期（${input.semester || "当前学期"}，${input.isQueuePhase ? "补退选/候补队列阶段" : "预选志愿阶段"}）的选课方案与志愿策略：`,
    "",
  ];

  lines.push(`【已选课程（共 ${input.selected.length} 门 / ${selCr} 学分）】`);
  if (!input.selected.length) {
    lines.push("- 暂无已选课程");
  } else {
    for (const s of input.selected.slice(0, 20)) {
      lines.push(`- ${s.name}（${s.code}-${s.seq || "0"}，${s.teacher || "未注教师"}，${s.time || "时间未定"}，${s.credits}学分）`);
    }
  }
  lines.push("");

  // 按课号聚合暂存箱候选池
  const grouped = new Map<string, PlanComboOffering[]>();
  for (const c of input.stageCandidates) {
    const arr = grouped.get(c.code) ?? [];
    arr.push(c);
    grouped.set(c.code, arr);
  }
  lines.push(`【我的暂存箱候选池（共 ${grouped.size} 门课 / ${input.stageCandidates.length} 个候选班次）】`);
  if (!grouped.size) {
    lines.push("- 暂存箱目前为空（请根据我的培养方案和偏好给选课建议）");
  } else {
    for (const [code, secs] of grouped.entries()) {
      const first = secs[0]!;
      const pin = reqSet.has(code) ? "[必选] " : "";
      lines.push(`- ${pin}${first.name}（${code}，${first.credits}学分）：`);
      for (const s of secs.slice(0, 6)) {
        const stat = s.prob >= 0
          ? `命中约${Math.round(s.prob * 100)}%`
          : s.capacity > 0
            ? `余${s.remaining}/${s.capacity}`
            : (s.available ? "可选" : "已满");
        const rev = s.reviewAvg ? `，社区★${s.reviewAvg.toFixed(1)}` : "";
        lines.push(`  · ${s.seq || "0"}班 ${s.teacher || "未知教师"}｜${s.time || "时间未定"}｜${stat}${rev}`);
      }
    }
  }
  lines.push("");

  const c = input.constraints;
  const cBits: string[] = [];
  if (c.minAddCredits || c.maxAddCredits) {
    cBits.push(`新增学分 ${c.minAddCredits || 0}–${c.maxAddCredits || "不限"}`);
  }
  if (c.avoidEarly) cBits.push("不要早八(第1大节)");
  if (c.avoidEvening) cBits.push("不要晚课(第6大节)");
  if (c.onlyAvailable) cBits.push("仅选有余量班次");
  if (c.freeWeekdays?.length) cBits.push(`留空 ${c.freeWeekdays.map((d) => DAY_ZH[d] || "").filter(Boolean).join("、")}`);
  cBits.push(`偏好目标：${OBJ_ZH[c.objective ?? "balanced"]}`);
  lines.push(`【约束条件】${cBits.join("；")}`);
  if (input.userNote?.trim()) {
    lines.push(`【我的补充诉求】${input.userNote.trim()}`);
  }

  if (input.topSolutions?.length) {
    lines.push("");
    lines.push("【机械算法已筛出的前 3 套零冲突组合】");
    for (const sol of input.topSolutions.slice(0, 3)) {
      const probTxt = sol.avgProb !== null ? `，均命中 ${Math.round(sol.avgProb * 100)}%` : "";
      const freeTxt = sol.freeWeekdays.length ? `，空天 ${sol.freeWeekdays.map((d) => DAY_ZH[d]).join("、")}` : "";
      const names = sol.courses.map((x) => `${x.name}(${x.seq || "0"}班/${x.teacher || "?"})`).join(" + ");
      lines.push(`- 方案#${sol.rank}（+${sol.addedCredits}学分，早八${sol.earlySessions}次${probTxt}${freeTxt}）：${names}`);
    }
  }

  lines.push("");
  lines.push("请帮我：1) 对比推荐最合适的一套无冲突组合及备选替换方案；2) 指出哪些课风险较高并给出 1/2/3 志愿分配与保底建议；3) 如有时间、学分或课程负担隐患请直接提醒。");
  return lines.join("\n");
}

/* ══════════ 兼容旧版：直接基于培养方案生成 4 策略组合 ══════════ */

function scoreSectionForStrategy(sec: PreparedSection, strategy: PlanComboStrategyId, lockedDayBits: number): number {
  const reviewBonus = sec.offering.reviewAvg ? (sec.offering.reviewAvg - 3.5) * 0.12 : 0;
  const availBonus = sec.offering.available ? 0.35 : -0.45;
  if (strategy === "safe") {
    return sec.safety * 3.2 + availBonus + reviewBonus - sec.earlyCount * 0.08;
  }
  if (strategy === "no_early") {
    return -sec.earlyCount * 3.0 + sec.safety * 1.1 + availBonus + reviewBonus;
  }
  if (strategy === "compact") {
    const newDays = popcount7(sec.dayBits & ~lockedDayBits);
    return -newDays * 2.4 + sec.safety * 1.0 + availBonus + reviewBonus;
  }
  return sec.safety * 1.8 + availBonus + reviewBonus - sec.earlyCount * 0.25;
}

function solveForStrategy(
  strategy: PlanComboStrategyId,
  courses: PreparedCourse[],
  lockedMask: bigint,
  lockedDayBits: number,
  maxAddCredits: number,
  maxNodes: number,
  allPlanCodes: string[],
): PlanComboSolution | null {
  if (!courses.length) return null;

  const ordered = courses.map((c) => ({
    ...c,
    sections: [...c.sections].sort(
      (a, b) =>
        scoreSectionForStrategy(b, strategy, lockedDayBits) - scoreSectionForStrategy(a, strategy, lockedDayBits) ||
        a.offering.seq.localeCompare(b.offering.seq),
    ),
  }));

  ordered.sort(
    (a, b) =>
      b.tier - a.tier ||
      a.sections.length - b.sections.length ||
      b.item.credits - a.item.credits ||
      a.item.code.localeCompare(b.item.code),
  );

  const maxUnitScore = (c: PreparedCourse): number => {
    const base = c.tier === 3 ? 120 : c.tier === 2 ? 75 : 45;
    return base + c.item.credits * 8 + 45;
  };
  const suffixUpper = new Array<number>(ordered.length + 1).fill(0);
  for (let i = ordered.length - 1; i >= 0; i--) {
    suffixUpper[i] = suffixUpper[i + 1]! + maxUnitScore(ordered[i]!);
  }

  let bestScore = -1e9;
  let bestPick: PreparedSection[] = [];
  let nodes = 0;

  const evaluateLeaf = (picked: PreparedSection[], mask: bigint): number => {
    if (!picked.length) return -1e8;
    let reqN = 0;
    let eleN = 0;
    let optN = 0;
    let credits = 0;
    let safetySum = 0;
    let earlySum = 0;
    let availSum = 0;
    let reviewSum = 0;
    for (const sec of picked) {
      const course = ordered.find((c) => c.item.code === sec.offering.code);
      const tier = course?.tier ?? 1;
      if (tier === 3) reqN += 1;
      else if (tier === 2) eleN += 1;
      else optN += 1;
      credits += sec.offering.credits;
      safetySum += sec.safety;
      earlySum += sec.earlyCount;
      if (sec.offering.available) availSum += 1;
      if (sec.offering.reviewAvg) reviewSum += sec.offering.reviewAvg - 3.5;
    }
    const avgSafety = safetySum / picked.length;
    const totalDayBits = dayMaskFromSlotMask(lockedMask | mask);
    const activeDays = popcount7(totalDayBits);
    const freeCount = freeWeekdaysOf(totalDayBits).length;

    if (strategy === "safe") {
      return reqN * 95 + eleN * 52 + optN * 26 + credits * 4 + avgSafety * 110 + availSum * 14 + reviewSum * 4 - earlySum * 2;
    }
    if (strategy === "no_early") {
      return reqN * 95 + eleN * 52 + optN * 26 + credits * 4 - earlySum * 44 + avgSafety * 35 + freeCount * 10 + reviewSum * 4;
    }
    if (strategy === "compact") {
      return reqN * 95 + eleN * 52 + optN * 26 + credits * 4 + freeCount * 36 - activeDays * 22 + avgSafety * 28 - earlySum * 4;
    }
    return reqN * 130 + eleN * 72 + optN * 36 + credits * 7 + avgSafety * 32 + availSum * 8 + reviewSum * 4 - earlySum * 5;
  };

  const current: PreparedSection[] = [];
  const dfs = (idx: number, usedMask: bigint, curCredits: number, upperAcc: number): void => {
    if (nodes >= maxNodes) return;
    nodes += 1;
    if (idx === ordered.length) {
      const score = evaluateLeaf(current, usedMask);
      if (score > bestScore) {
        bestScore = score;
        bestPick = [...current];
      }
      return;
    }
    if (upperAcc + suffixUpper[idx]! <= bestScore) return;
    const course = ordered[idx]!;
    const unit = maxUnitScore(course);
    for (const sec of course.sections) {
      if (sec.mask !== 0n && (usedMask & sec.mask) !== 0n) continue;
      const nextCredits = curCredits + sec.offering.credits;
      if (maxAddCredits > 0 && nextCredits > maxAddCredits) continue;
      current.push(sec);
      dfs(idx + 1, usedMask | sec.mask, nextCredits, upperAcc + unit);
      current.pop();
    }
    dfs(idx + 1, usedMask, curCredits, upperAcc);
  };

  dfs(0, 0n, 0, 0);
  if (!bestPick.length) return null;

  let addedMask = 0n;
  for (const s of bestPick) addedMask |= s.mask;
  const totalDayBits = dayMaskFromSlotMask(lockedMask | addedMask);
  const pickedCodes = new Set(bestPick.map((s) => s.offering.code));
  const knownProbs = bestPick.map((s) => s.offering.prob).filter((p) => p >= 0);
  const avgProb = knownProbs.length ? knownProbs.reduce((a, b) => a + b, 0) / knownProbs.length : null;
  const sortedPick = [...bestPick].sort((a, b) => {
    const ca = ordered.find((c) => c.item.code === a.offering.code);
    const cb = ordered.find((c) => c.item.code === b.offering.code);
    return (cb?.tier ?? 1) - (ca?.tier ?? 1) || b.offering.credits - a.offering.credits || a.offering.code.localeCompare(b.offering.code);
  });

  return {
    id: strategy,
    courses: sortedPick.map((s) => s.offering),
    addedCredits: bestPick.reduce((a, s) => a + s.offering.credits, 0),
    requiredCount: sortedPick.filter((s) => (ordered.find((c) => c.item.code === s.offering.code)?.tier ?? 1) === 3).length,
    avgProb,
    earlySessions: bestPick.reduce((a, s) => a + s.earlyCount, 0),
    activeDays: popcount7(totalDayBits),
    freeWeekdays: freeWeekdaysOf(totalDayBits),
    slotGrid: buildGrid(lockedMask, addedMask),
    skippedCodes: allPlanCodes.filter((c) => !pickedCodes.has(c)),
  };
}

export function generatePlanCombinations(
  planItems: readonly PlanComboPlanItem[],
  offeringsByCode: ReadonlyMap<string, readonly PlanComboOffering[]>,
  lockedSlots: readonly TimeSlot[],
  options: PlanComboOptions = {},
): PlanComboSolution[] {
  const maxAddCredits = options.maxAddCredits ?? 22;
  const maxPlanCourses = options.maxPlanCourses ?? 12;
  const maxNodes = options.maxNodes ?? 3500;
  const maxSectionsPerCourse = options.maxSectionsPerCourse ?? 6;
  const lockedMask = slotsMask(lockedSlots);
  const lockedDayBits = dayMaskFromSlotMask(lockedMask);

  const uniqueItems: PlanComboPlanItem[] = [];
  const seenCodes = new Set<string>();
  for (const item of planItems) {
    if (!item.code || seenCodes.has(item.code)) continue;
    seenCodes.add(item.code);
    uniqueItems.push(item);
  }

  const allPlanCodes = uniqueItems.map((i) => i.code);
  const preparedAll: PreparedCourse[] = [];
  for (const item of uniqueItems) {
    const rawOfferings = offeringsByCode.get(item.code) ?? [];
    if (!rawOfferings.length) continue;
    const validSections: PreparedSection[] = [];
    for (const offering of rawOfferings) {
      const sec = prepareSection(offering);
      if (sec.mask !== 0n && (sec.mask & lockedMask) !== 0n) continue;
      validSections.push(sec);
    }
    if (!validSections.length) continue;
    validSections.sort(
      (a, b) =>
        Number(b.offering.available) - Number(a.offering.available) ||
        b.safety - a.safety ||
        a.earlyCount - b.earlyCount ||
        a.offering.seq.localeCompare(b.offering.seq),
    );
    preparedAll.push({ item, tier: priorityTier(item), sections: validSections.slice(0, maxSectionsPerCourse) });
  }

  preparedAll.sort(
    (a, b) =>
      b.tier - a.tier ||
      a.sections.length - b.sections.length ||
      b.item.credits - a.item.credits ||
      a.item.code.localeCompare(b.item.code),
  );
  const activeCourses = preparedAll.slice(0, maxPlanCourses);
  if (!activeCourses.length) return [];

  const strategies: PlanComboStrategyId[] = ["core", "safe", "no_early", "compact"];
  const results: PlanComboSolution[] = [];
  const seenSignatures = new Set<string>();

  for (const strategy of strategies) {
    const sol = solveForStrategy(strategy, activeCourses, lockedMask, lockedDayBits, maxAddCredits, maxNodes, allPlanCodes);
    if (!sol) continue;
    const sig = sol.courses.map((c) => `${c.code}:${c.seq}`).sort().join("|");
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);
    results.push(sol);
  }
  return results;
}

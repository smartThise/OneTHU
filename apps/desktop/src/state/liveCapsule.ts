/**
 * Android 原生灵动胶囊（Android 16 Live Updates / 常驻倒计时胶囊）时间线构建器（纯函数，可直测）。
 *
 * 与 notifyPlan.ts 分工：
 *   - notifyPlan.ts 算「未来 7 天哪些整点要弹提醒」；
 *   - liveCapsule.ts 产出未来 48–72 小时「课程起止 + 考试 + 日程 + 未交作业 DDL」结构化快照，
 *     送给 Android 原生 OnethuLiveCapsule.kt 持久化；即使 App 进程退后台或被回收，原生仍能通过
 *     AlarmManager 离线驱动「正在上课进度 / 60 分钟课前倒计时 / 24h 作业 DDL 倒计时 / 下节预告」。
 */
import { parseLearnTime } from "@onethu/core/src/learn/time.js";
import {
  scheduleStart,
  type NotifySettings,
  type PlanEventEntry,
  type PlanHomework,
  type PlanScheduleEntry,
} from "./notifyPlan.js";

export interface LiveCapsuleEvent {
  id: string;
  kind: "class" | "exam" | "event";
  title: string;
  location: string;
  startMs: number;
  endMs: number;
  target: string;
}

export interface LiveCapsuleDdl {
  id: string;
  title: string;
  course: string;
  deadlineMs: number;
  target: string;
}

export interface LiveCapsulePayload {
  enabled: boolean;
  showClass: boolean;
  showDdl: boolean;
  ddlWindowHours: number;
  quietFrom: string;
  quietTo: string;
  clearMute?: boolean;
  events: LiveCapsuleEvent[];
  ddls: LiveCapsuleDdl[];
}

function parseEndMs(e: PlanScheduleEntry, startMs: number): number {
  const date = String(e.date ?? "").trim();
  const endHm = String(e.endTime ?? "").trim().replace("：", ":");
  if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{1,2}:\d{2}$/.test(endHm)) {
    const t = new Date(`${date}T${endHm.length === 4 ? `0${endHm}` : endHm}:00`).getTime();
    if (Number.isFinite(t) && t > startMs) return t;
  }
  return startMs + 95 * 60_000;
}

function clip(s: string | null | undefined, maxLen: number): string {
  const t = String(s ?? "").trim();
  if (!t) return "";
  return t.length > maxLen ? `${t.slice(0, maxLen)}…` : t;
}

export function buildLiveCapsulePayload(input: {
  schedule?: PlanScheduleEntry[] | null;
  events?: PlanEventEntry[] | null;
  homework?: PlanHomework[] | null;
  settings: NotifySettings;
  now: number;
  clearMute?: boolean;
}): LiveCapsulePayload {
  const { settings, now } = input;
  const enabled = settings.enabled === true && settings.liveCapsule !== false;
  const showClass = settings.liveCapsuleClasses !== false;
  const showDdl = settings.liveCapsuleDdl !== false;

  if (!enabled) {
    return {
      enabled: false,
      showClass,
      showDdl,
      ddlWindowHours: 24,
      quietFrom: settings.quietFrom,
      quietTo: settings.quietTo,
      events: [],
      ddls: [],
    };
  }

  const eventHorizon = now + 48 * 3600_000;
  const ddlHorizon = now + 72 * 3600_000;
  const events: LiveCapsuleEvent[] = [];
  const seenEvent = new Set<string>();

  if (showClass) {
    for (const e of input.schedule ?? []) {
      const startMs = scheduleStart(e);
      if (startMs == null) continue;
      const endMs = parseEndMs(e, startMs);
      if (endMs <= now || startMs > eventHorizon) continue;
      const isExam = String(e.category ?? "") === "考试";
      const id = `${isExam ? "exam" : "class"}:${e.date ?? ""}:${startMs}:${clip(e.courseName, 20)}`;
      if (seenEvent.has(id)) continue;
      seenEvent.add(id);
      events.push({
        id,
        kind: isExam ? "exam" : "class",
        title: clip(e.courseName ?? (isExam ? "考试" : "课程"), 22) || "课程",
        location: clip(e.location, 20),
        startMs,
        endMs,
        target: "schedule",
      });
    }

    for (const ev of input.events ?? []) {
      if (ev.allDay) continue;
      if (!Number.isFinite(ev.start)) continue;
      const endMs = Number.isFinite(ev.end) && (ev.end ?? 0) > ev.start ? (ev.end as number) : ev.start + 60 * 60_000;
      if (endMs <= now || ev.start > eventHorizon) continue;
      const id = `event:${ev.uid}:${ev.start}`;
      if (seenEvent.has(id)) continue;
      seenEvent.add(id);
      events.push({
        id,
        kind: "event",
        title: clip(ev.summary, 22) || "日程",
        location: clip(ev.location, 20),
        startMs: ev.start,
        endMs,
        target: "schedule",
      });
    }
    events.sort((a, b) => a.startMs - b.startMs);
  }

  const ddls: LiveCapsuleDdl[] = [];
  const seenDdl = new Set<string>();
  if (showDdl) {
    for (const h of input.homework ?? []) {
      if (h.submitted) continue;
      const d = parseLearnTime(h.deadline);
      if (!d) continue;
      const deadlineMs = d.getTime();
      if (deadlineMs <= now || deadlineMs > ddlHorizon) continue;
      const id = String(h.id ?? "").trim() || `${h.courseName ?? ""}:${h.title ?? ""}:${deadlineMs}`;
      if (seenDdl.has(id)) continue;
      seenDdl.add(id);
      ddls.push({
        id,
        title: clip(h.title, 24) || "作业",
        course: clip(h.courseName, 16),
        deadlineMs,
        target: "learn",
      });
    }
    ddls.sort((a, b) => a.deadlineMs - b.deadlineMs);
  }

  return {
    enabled: true,
    showClass,
    showDdl,
    ddlWindowHours: 24,
    quietFrom: settings.quietFrom,
    quietTo: settings.quietTo,
    ...(input.clearMute ? { clearMute: true } : {}),
    events: events.slice(0, 24),
    ddls: ddls.slice(0, 20),
  };
}

/** 去重签名（排除瞬时 clearMute 标记），避免数据未变化时重复跨桥同步 */
export function liveCapsuleSignature(p: LiveCapsulePayload): string {
  return JSON.stringify({
    enabled: p.enabled,
    showClass: p.showClass,
    showDdl: p.showDdl,
    ddlWindowHours: p.ddlWindowHours,
    quietFrom: p.quietFrom,
    quietTo: p.quietTo,
    events: p.events,
    ddls: p.ddls,
  });
}

#!/usr/bin/env node
/**
 * 插件只读日历源（state/pluginCalendar）纯逻辑护栏。
 *
 * 盯住：事件归一化（缺省结束时间/过滤坏项）、范围过滤、注册后刷新与 TTL/force、
 * subscribeChange 触发重新同步、单个来源异常不影响其他来源、注销清理。
 *
 * 跑法：node --import ./tools/ts-resolve-register.mjs tools/plugin-calendar-test.mjs
 */
globalThis.window = globalThis.window ?? {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
};
const fails = [];
const ok = (c, m) => { if (!c) fails.push(m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P = await import("../apps/desktop/src/state/pluginCalendar.ts");

const hour = 3600_000;
const day = 24 * hour;
let refreshCalls = 0;
let eventsCalls = 0;
let changeCb = null;

/* ① 注册 + 归一化：过滤空标题、补齐缺省结束时间、标注来源 */
const dispose = P.registerPluginCalendarSource("plugin.a", {
  id: "class",
  title: "班级日程",
  color: "#7c3aed",
  getEvents: async () => {
    eventsCalls++;
    return [
      { uid: "e1", title: "主题团日", start: "2026-12-25T19:00:00+08:00", end: "2026-12-25T21:00:00+08:00", location: "大礼堂" },
      { title: "全天", start: "2026-12-28", allDay: true },
      { title: "  ", start: "2026-12-28" },
      { title: "坏时间", start: "not-a-date" },
    ];
  },
  refresh: async () => { refreshCalls++; },
  subscribeChange: (cb) => { changeCb = cb; return () => { changeCb = null; }; },
});
await sleep(60);

let snap = P.pluginCalendarEventsSnapshot();
ok(snap.length === 2, `坏事件应被过滤（剩 2 条，实际 ${snap.length}）`);
ok(snap.every((e) => e.sourceId === "plugin:plugin.a:class" && e.sourceTitle === "班级日程"), "来源 id/title 标注");
ok(snap.every((e) => e.color === "#7c3aed"), "来源颜色回填");
const timed = snap.find((e) => e.uid === "e1");
ok(timed && timed.endMs - timed.startMs === 2 * hour, "显式结束时间保留");
ok(timed?.location === "大礼堂", "地点保留");
const allDay = snap.find((e) => e.title === "全天");
ok(allDay && allDay.allDay === true && allDay.endMs - allDay.startMs === day, "全天事件缺省结束补齐 1 天");
ok(refreshCalls === 1, "注册后后台 refresh 触发一次");

/* ② 日期范围过滤 */
await P.syncPluginCalendar("2026-12-01", "2026-12-10");
ok(P.pluginCalendarEventsSnapshot().length === 0, "范围外事件被过滤");
await P.syncPluginCalendar("2026-12-20", "2026-12-31");
ok(P.pluginCalendarEventsSnapshot().length === 2, "范围内事件可见");

/* ③ refresh TTL 与 force */
const refreshBefore = refreshCalls;
await P.syncPluginCalendar("2026-12-20", "2026-12-31", { force: true });
await sleep(40);
ok(refreshCalls === refreshBefore + 1, "force 触发 refresh");
const afterForce = refreshCalls;
await P.syncPluginCalendar("2026-12-20", "2026-12-31");
await sleep(40);
ok(refreshCalls === afterForce, "TTL 内不重复 refresh");

/* ④ subscribeChange 触发重新同步 */
const eventsBefore = eventsCalls;
changeCb?.();
await sleep(40);
ok(eventsCalls > eventsBefore, "subscribeChange 回调触发重新同步");

/* ⑤ 单个来源异常不影响其他来源 */
const disposeBad = P.registerPluginCalendarSource("plugin.bad", {
  id: "x",
  title: "坏源",
  getEvents: async () => { throw new Error("boom"); },
});
await sleep(40);
const badInfo = P.pluginCalendarSourcesSnapshot().find((s) => s.key === "plugin:plugin.bad:x");
ok(!!badInfo && badInfo.error.includes("boom"), "异常来源错误被记录");
ok(P.pluginCalendarEventsSnapshot().length === 2, "异常来源不影响已注册来源");

/* ⑥ 非法定义与注销清理 */
const noop = P.registerPluginCalendarSource("plugin.none", { id: "", title: "x", getEvents: async () => [] });
ok(typeof noop === "function" && !P.pluginCalendarSourcesSnapshot().some((s) => s.pluginId === "plugin.none"), "非法来源定义被忽略且返回清理函数");

P.unregisterPluginCalendarSource("plugin.a", "class");
ok(!P.pluginCalendarEventsSnapshot().some((e) => e.sourceId === "plugin:plugin.a:class"), "注销单个来源后事件移除");
ok(changeCb === null, "注销时调用 subscribeChange 清理函数");
disposeBad();
dispose();
ok(P.pluginCalendarSourcesSnapshot().length === 0, "全部注销后来源为空");

if (fails.length) {
  console.error("plugin-calendar-test: " + fails.length + " 项失败");
  for (const f of fails) console.error(" ✗ " + f);
  process.exit(1);
}
console.log("plugin-calendar-test: 全部通过");

/**
 * Android 原生灵动胶囊时间线构建器单元测试（纯函数）。
 *
 * 跑法：node --import ./tools/ts-resolve-register.mjs tools/live-capsule-test.mjs
 */

const { buildLiveCapsulePayload, liveCapsuleSignature } = await import(
  "../apps/desktop/src/state/liveCapsule.ts"
);
const { NOTIFY_DEFAULTS } = await import("../apps/desktop/src/state/notifyPlan.ts");

let pass = 0, fail = 0;
const eq = (name, a, b) => {
  if (JSON.stringify(a) === JSON.stringify(b)) pass++;
  else {
    fail++;
    console.error(`✗ ${name}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  }
};
const ok = (name, cond) => eq(name, !!cond, true);

const T = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
const NOW = T(2026, 9, 21, 10, 20); // 周一 10:20

const baseSettings = {
  ...NOTIFY_DEFAULTS,
  enabled: true,
  liveCapsule: true,
  liveCapsuleClasses: true,
  liveCapsuleDdl: true,
};

const cls = (over = {}) => ({
  date: "2026-09-21",
  startTime: "09:50",
  endTime: "11:25",
  courseName: "数据结构",
  location: "六教6A215",
  category: "课程",
  ...over,
});

const hw = (over = {}) => ({
  id: "h1",
  title: "第三章习题",
  courseName: "数据结构",
  deadline: "2026-09-21 23:59:59",
  submitted: false,
  ...over,
});

/* ── 开关控制 ── */
{
  const p = buildLiveCapsulePayload({
    schedule: [cls()],
    homework: [hw()],
    settings: { ...baseSettings, enabled: false },
    now: NOW,
  });
  eq("通知总开关关闭 → enabled=false 且列表清空", { enabled: p.enabled, e: p.events.length, d: p.ddls.length }, { enabled: false, e: 0, d: 0 });
}
{
  const p = buildLiveCapsulePayload({
    schedule: [cls()],
    homework: [hw()],
    settings: { ...baseSettings, liveCapsule: false },
    now: NOW,
  });
  eq("胶囊开关关闭 → enabled=false 且列表清空", { enabled: p.enabled, e: p.events.length, d: p.ddls.length }, { enabled: false, e: 0, d: 0 });
}
{
  const p = buildLiveCapsulePayload({
    schedule: [cls()],
    homework: [hw()],
    settings: { ...baseSettings, liveCapsuleClasses: false },
    now: NOW,
  });
  eq("关闭课程子开关 → 仅保留 DDL", { e: p.events.length, d: p.ddls.length, showClass: p.showClass, showDdl: p.showDdl }, { e: 0, d: 1, showClass: false, showDdl: true });
}
{
  const p = buildLiveCapsulePayload({
    schedule: [cls()],
    homework: [hw()],
    settings: { ...baseSettings, liveCapsuleDdl: false },
    now: NOW,
  });
  eq("关闭 DDL 子开关 → 仅保留课程", { e: p.events.length, d: p.ddls.length, showClass: p.showClass, showDdl: p.showDdl }, { e: 1, d: 0, showClass: true, showDdl: false });
}

/* ── 正在上课 + 即将开考 + 自定义日程 + 过期过滤 ── */
{
  const p = buildLiveCapsulePayload({
    schedule: [
      cls({ date: "2026-09-21", startTime: "08:00", endTime: "09:35", courseName: "已结束的早八" }),
      cls(), // 09:50 - 11:25 正在上课
      cls({ date: "2026-09-21", startTime: "15:20", endTime: "17:00", courseName: "离散数学期中", category: "考试", location: "四教4301" }),
      cls({ date: "2026-09-25", startTime: "10:00", endTime: "11:35", courseName: "超过48小时的课" }),
    ],
    events: [
      { uid: "ev-all", summary: "校庆全天", start: T(2026, 9, 21, 0, 0), allDay: true },
      { uid: "ev-1", summary: "课题组组会", location: "FIT 3-225", start: T(2026, 9, 21, 14, 0), end: T(2026, 9, 21, 15, 0) },
      { uid: "ev-past", summary: "已结束日程", start: T(2026, 9, 21, 8, 0), end: T(2026, 9, 21, 9, 0) },
    ],
    homework: [
      hw({ id: "h-done", submitted: true }),
      hw({ id: "h-past", deadline: "2026-09-21 09:00:00" }),
      hw({ id: "h-far", deadline: "2026-09-28 23:59:59" }),
      hw({ id: "h-2", title: "实验二", deadline: "2026-09-22 18:00:00" }),
      hw({ id: "h-1", title: "实验一", deadline: "2026-09-21 20:00:00" }),
      hw({ id: "h-1", title: "实验一重复", deadline: "2026-09-21 20:00:00" }),
    ],
    settings: baseSettings,
    now: NOW,
  });

  eq("正在上课+组会+考试共 3 条并按 startMs 升序", p.events.map((e) => [e.kind, e.title]), [
    ["class", "数据结构"],
    ["event", "课题组组会"],
    ["exam", "离散数学期中"],
  ]);
  eq("正在上课的起止时间精确", [p.events[0].startMs, p.events[0].endMs], [T(2026, 9, 21, 9, 50), T(2026, 9, 21, 11, 25)]);
  eq("作业过滤已提交/已过期/超72h/去重并按 deadline 升序", p.ddls.map((d) => [d.id, d.title]), [
    ["h-1", "实验一"],
    ["h-2", "实验二"],
  ]);
}

/* ── 缺 endTime 默认 95 分钟 & 签名忽略瞬时 clearMute ── */
{
  const a = buildLiveCapsulePayload({
    schedule: [cls({ endTime: null })],
    homework: [hw()],
    settings: baseSettings,
    now: NOW,
    clearMute: false,
  });
  const b = buildLiveCapsulePayload({
    schedule: [cls({ endTime: null })],
    homework: [hw()],
    settings: baseSettings,
    now: NOW,
    clearMute: true,
  });
  eq("缺 endTime 默认 95 分钟", a.events[0].endMs - a.events[0].startMs, 95 * 60_000);
  eq("clearMute 仅在 true 时写入载荷", [a.clearMute, b.clearMute], [undefined, true]);
  ok("liveCapsuleSignature 忽略瞬时 clearMute", liveCapsuleSignature(a) === liveCapsuleSignature(b));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);

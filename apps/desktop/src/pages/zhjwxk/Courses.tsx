import { getLocale as getUiLocale } from "../../i18n/index.js";
import { labelForId } from "../../i18n/staticLabels.js";
import { t as i18n, rich as i18nRich, msg as i18nMsg, useLocale as useUiLocale } from "../../i18n/index.js";
import {
  Btn,
  Card as OGCard,
  Checkbox,
  Chip,
  Divider,
  Field,
  Grow,
  IconBtn,
  IconX,
  Inline,
  List,
  Modal,
  Progress,
  Row,
  Select,
  Spacer,
  Stack,
  Surface,
  Tag,
  Text,
  TextArea,
  Input,
  Banner,
} from "@onethu/gui";
/**
 * 选课工作台：课程查找与计划管理并排，窄屏切换同一组面板。
 * 搜索和常用筛选常驻，高级筛选、公告与补充详情按需展开。
 * UI 用 OneGUI（Btn/Input/Select/Card/Row/Chip/Tag/Banner/Modal/Text/Inline/Stack/Progress）。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { PageAtomStar } from "../..//components/Collect.js";
import { Card, Empty, ErrorNote, PageHead, SegmentedOverflow, SkeletonRows } from "../../components/Layout.js";
import { IconRefresh } from "../../components/Icons.js";
import { nextVolCheckpoint, useXkWorkbench, type XkSearchMeta, type XkStageItem } from "../../state/data.js";
import { useApp } from "../../state/context.js";
import { matchVolRow, normSeq, ZY_LIMITS, type XkCourse, type XkCourseDetail } from "@onethu/core";   // 【教评#31冻结】XkRatingRow 已注释
import { tbEnsureIndex, tbFetchReviews, tbMatch, tbStars, tbCourseUrl, tbWriteUrl, type TbEntry, type TbReviews } from "../../lib/xkreviews.js";
import { CONFIRM_DROP_COURSE as DROP_CONFIRM, confirmOk, confirmDanger } from "../../lib/confirm.js";
import { openExternal } from "../info/openExternal.js";
import { openOhPanel } from "../../plugins/ohControl.js";
import { ohAsk } from "../../plugins/ChatDock.js";
import {
  allowedFlags, buildRows, calcProb, clockRangesOf, XK_SLOT_RANGE, checkPlanCoverage, dayName, findPreviewConflicts, fullProbGrid, occupancyOf, typeCodeToFlag, volColor,
  FLAG_LABELS, parseTimeSlots, SLOT_NAMES, type PlanCoverageItem, type SlotItem, type XkFlag, type XkRow, zyTypeOf, isSportsCourse } from "../../lib/xklogic.js";
import {
  buildOhCourseAdvicePrompt,
  solveStageCombinations,
  type PlanComboOffering,
  type StageComboConstraints,
  type StageComboObjective,
  type StageComboResult,
  type StageComboSolution,
} from "../../lib/xkPlanCombo.js";

const TS_GROUPS: Array<[string, string]> = [["TS1", "人文课组"], ["TS2", "社科课组"], ["TS3", "艺术课组"], ["TS4", "科学课组"]];
const FEATURES: Array<[string, string]> = [
  ["专题研讨课", "专题研讨课"], ["全外文授课", "全外文授课"], ["外文授课比例≥50%", "双语课(外文≥50%)"], ["外文教材", "双语课(外文教材)"],
  ["实践课", "实践课"], ["实验课", "实验课"], ["挑战性学习", "挑战性学习课程"], ["文化素质核心课", "文化素质核心课"],
  ["文化素质课", "文化素质课"], ["新生研讨课", "新生研讨课"], ["混合式教学", "混合式教学"], ["精品课", "精品课"],
  ["认证外文课", "认证外文课"], ["通识荣誉课", "通识荣誉课"], ["通识选修课", "通识选修课"], ["语言类", "语言类课程"],
  ["通识英语", "通识英语"], ["公共英语", "公共英语"],
];
/* ── 时间轴常量（对齐正式课表 Schedule.tsx；清华节次表）── */
const pvToMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const PV_PX_PER_MIN = 0.60;
const PV_AXIS_BEGIN = 8 * 60;
const PV_AXIS_END = 22 * 60;
const pvHm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const PV_HALF_HOURS: number[] = Array.from({ length: Math.floor((XK_SLOT_RANGE.at(-1)![1] - PV_AXIS_BEGIN) / 30) + 1 }, (_, i) => PV_AXIS_BEGIN + i * 30);
/** 外校课程标注：课号前缀 PK=北大本科、GPK=北大研究生（2026 秋 38 门）、BW=北外（形如 BW3w0007） */
type Origin = "北大" | "北大研" | "北外" | "";
const originOf = (code: string): Origin => (code.startsWith("GPK") ? "北大研" : code.startsWith("PK") ? "北大" : code.startsWith("BW") ? "北外" : "");
/** 来源色 tone（旧暗红 → error 族；旧藏蓝 → info 族；无来源不渲染标签） */
const ORIGIN_TONE: Record<Exclude<Origin, "">, "error" | "info"> = { 北大: "error", 北大研: "error", 北外: "info" };

const fmtVol = (v: string): string => {
  // NextTHUxk 2.0 probability.js 逐字：全零且无优先 → 空（不上屏）；优先 (N) 前缀
  if (!v) return "";
  const priMatch = /^\((\d+)\)/.exec(v);
  const pri = priMatch ? parseInt(priMatch[1] ?? "") : 0;
  const cleaned = v.replace(/^\(\d+\)/, "");
  const parts = cleaned.split(",").map((n) => parseInt(n) || 0);
  if (parts.every((n) => n === 0) && !pri) return "";
  let out = parts.join("/");
  if (pri) out = i18n("pages.zhjwxk.courses.afb7bec1c0e2", { pri: String(pri), out: String(out) });
  return out;
};
const heatTone = (applied: number, cap: number): "success" | "warning" | "error" | undefined =>
  !cap ? undefined : applied / cap <= 0.8 ? "success" : applied / cap <= 1.2 ? "warning" : "error";
/** 概率 tone：与 lib/xklogic.calcProb 的三色门槛一致（≥0.8 绿 / ≥0.5 黄 / 其余红；<0 无数据=弱灰） */
const probTone = (prob: number): "success" | "warning" | "error" | "faint" =>
  prob < 0 ? "faint" : prob >= 0.8 ? "success" : prob >= 0.5 ? "warning" : "error";
/** 竞争色阶 tone：volColor 的 level 四档（easy 绿 / medium 黄 / hard 红 / unknown 弱灰） */
const levelTone = (level: "easy" | "medium" | "hard" | "unknown"): "success" | "warning" | "error" | "faint" =>
  level === "easy" ? "success" : level === "medium" ? "warning" : level === "hard" ? "error" : "faint";
const tbBadge = (r: XkRow): string => {
  const e = tbMatch(r.name, r.teacher);
  return e && e.count > 0 ? `${tbStars(e.avg)} ${e.avg ? e.avg.toFixed(1) : ""}(${e.count})` : "";
};
// 【特性冻结 2026-09-10】官方教评（#31）暂停：xgpg 端点对登录会话全 500。（辅助函数注释保留）
// /* 官方教评（#31）：课号 → 教师行择优（教师命中 → 最大样本），1-7 分制 */
// const xkPick = (rows: XkRatingRow[] | undefined, teacher: string): XkRatingRow | null => {
//   if (!rows || !rows.length) return null;
//   const t = String(teacher || "").trim();
//   if (t) {
//     const hit = rows.find((x) => x.teacher === t) || rows.find((x) => x.teacher.includes(t) || t.includes(x.teacher));
//     if (hit) return hit;
//   }
//   return rows.reduce((best, x) => (x.total > best.total ? x : best), rows[0]!);
// };
// const xkAvgColor = (avg: number): string => (avg >= 6 ? "var(--green)" : avg >= 5 ? "var(--amber)" : "var(--red)");
// const xkBadge = (ratings: Record<string, XkRatingRow[]>, r: XkRow): string => {
//   const m = xkPick(ratings[r.c.code], r.teacher);
//   return m && m.total > 0 ? `教评 ${m.average.toFixed(1)}(${m.total})` : "";
// };
const tbBadgeByName = (name: string, teacher = ""): string => {
  const e = tbMatch(name, teacher);
  return e && e.count > 0 ? `${tbStars(e.avg)} ${e.avg ? e.avg.toFixed(1) : ""}(${e.count})` : "";
};
const itemProb = (wb: ReturnType<typeof useXkWorkbench>, code: string, seq: string, flag: XkFlag, zy: number): { prob: string; color: string; bg: string; probNum: number } => {
  const row = wb.courses.find((r) => r.c.code === code && String(r.c.seq || "0") === String(seq || "0"));
  const vol = matchVolRow(wb.volMap, code, seq || "0") ?? row?.vol;
  const cap = vol ? vol.capacity : row?.c.capacity || 0; // 缺志愿行=无数据，不拿 kkxx 容量造 0/N 宽松（2.0 定稿）
  const p = calcProb(cap, vol, flag, zy);
  return { prob: p.prob < 0 ? i18n("pages.zhjwxk.courses.ab9ba6d10394") : `${p.percentLabel} · ${p.ratioLabel}`, color: p.color, bg: p.bg, probNum: p.prob };
};
/* 跳转/弹窗 opener（module-level 轻通道） */
let _jump = "";
let _jumpChip = "all";
let _jumpSeq = "";   // #23：课表块/暂存/候补点击带课序——高亮与定位到具体班次，不再全课序泛高亮
let _jumpSetter: ((v: string, seq?: string) => void) | null = null;
let _detailOpen: ((code: string, teacherId: string) => void) | null = null;
let _reviewOpen: ((v: { code: string; seq: string; name: string; teacher: string }) => void) | null = null;
const jumpTo = (code: string, chip = "all", seq = ""): void => { _jump = code; _jumpChip = chip; _jumpSeq = String(seq || ""); _jumpSetter?.(code, _jumpSeq); };
/** 培养方案/暂存条目 → 按课号发起真实搜索（切回全部 chip）；回调由主页面注册 */
/** 条目点击统一入口：jumpTo 注入搜索栏（复用已验证 jump 通路 setQuery(jump)）+ 按课号真实搜索 */
const openDetail = (code: string, teacherId: string): void => { _detailOpen?.(code, teacherId); };
const openReviews = (v: { code: string; seq: string; name: string; teacher: string }): void => { _reviewOpen?.(v); };

/* ══════════ 弹窗（OneGUI Modal：遮罩/面板/退场/Esc/滚动锁全部由库承担） ══════════ */

function OfficialVolunteer({ wb, row, compact = false }: { wb: ReturnType<typeof useXkWorkbench>; row: XkRow; compact?: boolean }) {
  if (!row.selected) return null;
  const description = row.sel?.priorityVolunteer
    ? i18n("pages.zhjwxk.courses.priorityVolunteer")
    : row.zy ? i18n("pages.zhjwxk.courses.6dfa4700bf10", { value: FLAG_LABELS[row.flag], zy: row.zy }) : "";
  const targets = row.sel?.priorityVolunteer || !row.zy ? [] : [row.zy - 1, row.zy + 1].filter(rank => rank >= 1 && rank <= 3);
  if (!description && !targets.length) return null;
  return <span className={compact ? "xk-preview-volunteers" : "xk-official-volunteers"} onClick={event => event.stopPropagation()} title={description}>
    {!compact && description && <Tag tone="success">{description}</Tag>}
    {targets.map(rank => {
      const label = i18n("pages.zhjwxk.courses.volunteerDestination", { rank });
      return <Btn key={rank} size="sm" variant="ghost" aria-label={label} titleAttr={label}
        disabled={wb.busy !== null || !wb.canAdjustZy(row.c.code, row.c.seq, rank)}
        onClick={() => void wb.changeZy(row.c.code, row.c.seq, rank)}>{rank < row.zy ? "▲" : "▼"}</Btn>;
    })}
  </span>;
}

function VolunteerOverview({ wb }: { wb: ReturnType<typeof useXkWorkbench> }) {
  const courses = wb.courses.filter(row => row.selected);
  if (!courses.length) return <Text tone="faint">{i18n("pages.zhjwxk.courses.noVolunteerCourses")}</Text>;
  const rankOf = (row: XkRow) => row.sel?.priorityVolunteer ? 0 : row.zy || undefined;
  const rankLabel = (rank: number | undefined) => rank === 0
    ? i18n("pages.zhjwxk.courses.priorityVolunteer")
    : rank === undefined ? i18n("pages.zhjwxk.courses.unknownVolunteerRank")
      : i18n("pages.zhjwxk.courses.volunteerDestination", { rank });
  return <Stack gap={8}>{(["bx", "xx", "rx", "ty"] as const).map(flag => {
    const group = courses.filter(row => (row.sel?.priorityVolunteer ? "rx" : row.flag) === flag);
    if (!group.length) return null;
    const ranks = [...(group.some(row => rankOf(row) === 0) ? [0] : []), 1, 2, 3,
      ...(group.some(row => rankOf(row) === undefined) ? [undefined] : [])];
    return <OGCard key={flag} pad="sm"><Stack gap={8}>
      <Text weight="bold">{FLAG_LABELS[flag]}</Text>
      {ranks.map(rank => {
        const rows = group.filter(row => rankOf(row) === rank);
        const limit = ZY_LIMITS[flag].find(([tier]) => tier === rank)?.[1];
        return <div className="xk-volunteer-tier" key={rank ?? "unknown"}>
          <Inline gap={8}><Text weight="semibold">{rankLabel(rank)}</Text>
            <Text tone="faint">{limit && Number.isFinite(limit) ? `${rows.length}/${limit}` : rows.length}</Text></Inline>
          {rows.map(row => {
            const vol = matchVolRow(wb.volMap, row.c.code, row.c.seq) ?? row.vol;
            return <div className="xk-volunteer-course" key={`${row.c.code}-${row.c.seq}`}>
              <div><Text weight="semibold">{row.name}</Text><Text slot="micro" tone="faint">{row.teacher}</Text></div>
              {rank !== undefined && <Inline gap={4}>{[1, 2, 3].map(target => {
                const value = wb.phase === false ? calcProb(vol?.capacity ?? 0, vol, flag, target, rank) : null;
                return <Btn key={target} size="sm" variant={rank === target ? "tonal" : "outline"} aria-current={rank === target || undefined}
                  disabled={wb.busy !== null || rank === target || !wb.canAdjustZy(row.c.code, row.c.seq, target)}
                  onClick={() => void wb.changeZy(row.c.code, row.c.seq, target)}>
                  <span>{rankLabel(target)}<br /><strong>{value?.percentLabel || "—"}</strong></span>
                </Btn>;
              })}</Inline>}
            </div>;
          })}
        </div>;
      })}
    </Stack></OGCard>;
  })}</Stack>;
}

function DetailModal({ wb, code, tid, onClose }: { wb: ReturnType<typeof useXkWorkbench>; code: string | null; tid: string; onClose: () => void }) {
  const uiLocale = useUiLocale();

  const [data, setData] = useState<XkCourseDetail | null>(null);
  const [loading, setLoading] = useState(false);
  // const [rrows, setRrows] = useState<XkRatingRow[] | null | undefined>(undefined);   // 【教评#31冻结】
  useEffect(() => {
    if (!code) return;
    setLoading(true);
    setData(null);
    void wb.loadDetail(code, tid).then((d) => { setData(d); setLoading(false); });
    // 【教评#31冻结】教评一并拉
    // let alive = true;
    // setRrows(undefined);
    // void wb.getRatings(code).then((v) => { if (alive) setRrows(v); });
    // return () => { alive = false; };
  }, [code, tid]);
  if (!code) return null;
  const order = ["课程编号", "课程名称", "总学时数", "总学分", "课程内容简介", "Course Description", "考核安排", "联系人", "教材及参考书", "上课教师", "选课指导语", "先修要求", "教师教学特色", "Office Hour", "成绩评定标准", "参考书"];
  const entries = data ? Object.entries(data.fields) : [];
  entries.sort((a, b) => {
    const ia = order.indexOf(a[0]), ib = order.indexOf(b[0]);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return (
    <Modal open onClose={onClose} title={i18n("pages.zhjwxk.courses.19368dbee54d")} size="lg" scope="zhjwxk.detail">
      {wb.courses.filter(row => row.c.code === code && row.selected && (!tid || row.teacherId === tid)).map(row => (
        <OfficialVolunteer key={row.key} wb={wb} row={row} />
      ))}
      {/* 【教评#31冻结】教评三态块（整块注释保留，教务修好解开；内联外观已随 UI 收编改为 OG 件）
       {rrows === undefined ? <Text slot="label" tone="faint">正在获取官方教评…</Text> : null}
       {rrows === null ? <Text slot="label" tone="error">官方教评获取未成功（教务登录或网络问题），请稍后重试</Text> : null}
       {rrows && rrows.length > 0 ? (
         <Stack gap={2}>
           <Text slot="label" weight="bold">官方教评 · 选课学生推荐度（1-7 分）</Text>
           {rrows.map((row) => (
             <Stack key={row.teacher + row.total} gap={1}>
               <Inline gap={2} vAlign="baseline">
                 <Text slot="label" weight="semibold">{row.teacher || "（未署名教师）"}</Text>
                 <Text slot="label" tone={row.average >= 6 ? "success" : row.average >= 5 ? "warning" : "error"} weight="bold">{row.average.toFixed(2)} / 7</Text>
                 <Text slot="label" tone="faint">{row.total} 人评分 · 高分率 {(row.highRatio * 100).toFixed(0)}%</Text>
               </Inline>
               <Progress value={row.average / 7} tone={row.average >= 6 ? "success" : row.average >= 5 ? "warning" : "error"} size="sm" />
             </Stack>
           ))}
           <Text slot="micro" tone="faint">数据来自教务 xgpg 学生评教；绿=6/7 分，黄=4/5 分，红=1-3 分</Text>
         </Stack>
       ) : rrows ? <Text slot="label" tone="faint">该课暂无官方教评数据</Text> : null}

      */}
      {loading ? <Empty text={i18n("pages.zhjwxk.courses.ebc1a817b794")} /> : !data ? <Empty text={i18n("pages.zhjwxk.courses.aa7f2e6b23d5")} /> : (
        <Stack gap={1}>
          {entries.map(([k, v]) => (
            <Inline key={k} gap={3} vAlign="start">
              <span style={{ width: 108, flexShrink: 0 }}>
                <Text slot="label" tone="faint" nowrap>{k}</Text>
              </span>
              <span style={{ whiteSpace: "pre-wrap" }}>
                <Text>{v}</Text>
              </span>
            </Inline>
          ))}
        </Stack>
      )}
    </Modal>
  );
}

function ReviewsModal({ code, seq, name, teacher, onClose }: { code: string | null; seq: string; name: string; teacher: string; onClose: () => void }) {
  const uiLocale = useUiLocale();

  const [phase, setPhase] = useState<"loading" | "ready" | "fail">("loading");
  const [entry, setEntry] = useState<TbEntry | null>(null);
  const [data, setData] = useState<TbReviews | null>(null);
  // 匹配只用 props（课名/教师）——依赖行对象引用会被后台数据刷新反复触发（卡死根因）
  const nameKey = `${name}\u0001${teacher}`;
  useEffect(() => {
    if (!code) return;
    setPhase("loading");
    setEntry(null);
    setData(null);
    let alive = true;
    void (async () => {
      try { await tbEnsureIndex(); } catch { /* 索引失败走无匹配分支 */ }
      if (!alive) return;
      const e = tbMatch(name, teacher);
      setEntry(e);
      setPhase("ready");
      if (!e) return;
      try {
        const d = await tbFetchReviews(e.sqid);
        if (!alive) return;
        setData(d);
      } catch { if (alive) { setData({ count: 0, results: [] }); setPhase("fail"); } }
    })();
    return () => { alive = false; };
  }, [code, nameKey, name, teacher]);
  // 未打开时绝不渲染（重写时弄丢的守卫 —— 空态也渲染遮罩且永远关不掉，就是糊脸黑罩的根因）
  if (!code) return null;

  const courseUrl = entry ? tbCourseUrl(entry) : tbCourseUrl(entry!);
  return (
    <Modal open onClose={onClose} title={i18n("pages.zhjwxk.courses.d28b333318b4", { name: String(name) })} scope="zhjwxk.reviews">
      {entry && entry.count ? (
        <Inline gap={2} vAlign="baseline">
          <Text slot="title" tone="warning" weight="bold">{Number(entry.avg).toFixed(1)}</Text>
          <Text tone="warning">{tbStars(entry.avg)}</Text>
          <Text slot="label" tone="faint">{i18nRich("pages.zhjwxk.courses.ef8963e02e96", { count: entry.count, value: entry.kkdw ? ` · ${entry.kkdw}` : "" })}</Text>
        </Inline>
      ) : (
        <Text tone="faint">{i18n("pages.zhjwxk.courses.5bbcf9e26267")}</Text>
      )}
      <Inline gap={2} wrap>
        <Btn variant="outline" href={courseUrl} onClick={(e) => { e.preventDefault(); void openExternal(courseUrl); }}>{i18n("pages.zhjwxk.courses.ccd11f27c335")}</Btn>
        <Btn variant="outline" tone="brand" href={tbWriteUrl(entry)} onClick={(e) => { e.preventDefault(); void openExternal(tbWriteUrl(entry)); }}>{i18n("pages.zhjwxk.courses.cc5250e00330")}</Btn>
      </Inline>
      <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.3a94b84beb0c")}<a className="og-text--t-brand" href={courseUrl} onClick={(e) => { e.preventDefault(); void openExternal(courseUrl); }}>{i18n("pages.zhjwxk.courses.ce1aa25eb717")}</a>{i18n("pages.zhjwxk.courses.99b048211611")}<a className="og-text--t-brand" href="https://creativecommons.org/licenses/by-nc/4.0/deed.zh" onClick={(e) => { e.preventDefault(); void openExternal("https://creativecommons.org/licenses/by-nc/4.0/deed.zh"); }}>CC BY-NC 4.0</a>{i18n("pages.zhjwxk.courses.31ba5905672b")}</Text>
      {entry ? (
        phase === "loading" ? <Empty text={i18n("pages.zhjwxk.courses.0fe3db929495")} /> : phase === "fail" ? <Empty text={i18n("pages.zhjwxk.courses.5739e3851d0e")} /> :
        !data?.results.length ? <Empty text={i18n("pages.zhjwxk.courses.2071a95cf2d7")} /> : (
          <List divided gap={2}>
            {data.results.map((r, i) => (
              <Row key={i} size="sm"
                title={
                  <Inline as="div" gap={2} vAlign="baseline" wrap>
                    <Text tone="warning">{tbStars(r.rating ?? 0)}</Text>
                    <Text weight="bold">{Number(r.rating ?? 0)}</Text>
                    {r.score ? <Chip size="sm">{i18nRich("pages.zhjwxk.courses.55e82546e619", { value: String(r.score).slice(0, 8) })}</Chip> : null}
                  </Inline>
                }
                trailing={<Text slot="micro" tone="faint">{r.created_at ?? ""}</Text>}
              >
                <span style={{ whiteSpace: "pre-wrap" }}>
                  <Text>{String(r.comment ?? "").trim()}</Text>
                </span>
              </Row>
            ))}
          </List>
        )
      ) : null}
    </Modal>
  );
}

/* ══════════ 右栏小节标题 ══════════ */
function Sec({ title, extra, children }: { title: string; extra?: React.ReactNode; children: React.ReactNode }) {
  const uiLocale = useUiLocale();

  return (
    <OGCard pad="sm">
      <Inline gap={2}>
        <Text slot="label" weight="bold">{title}</Text>
        <Spacer />
        {extra}
      </Inline>
      <Stack gap={1}>{children}</Stack>
    </OGCard>
  );
}

/* ══════════ 主页面：单屏两栏 ══════════ */
export function ZhjwxkCoursesPage() {
  const uiLocale = useUiLocale();

  const wb = useXkWorkbench();
  const [detailCode, setDetailCode] = useState<string | null>(null);
  const [detailTid, setDetailTid] = useState("");
  const [reviewCode, setReviewCode] = useState<{ code: string; seq: string; name: string; teacher: string } | null>(null);
  const [jump, setJump] = useState("");
  const [jumpSeq, setJumpSeq] = useState("");
  const [jumpRun, setJumpRun] = useState(0);
  const [comboPreview, setComboPreview] = useState<StageComboSolution | null>(null);
  const [tbRevision, setTbReady] = useState(0);
  const [rightTab, setRightTab] = useState<"preview" | "volunteers" | "stage" | "solver" | "drafts">("preview");
  // 竖屏双页签：课程查找 / 选课管理（移动端消费）
  const [mTab, setMTab] = useState<"find" | "manage">("find");
  useEffect(() => {
    void tbEnsureIndex().then(() => setTbReady((n) => n + 1)).catch(() => undefined);
    // 跳转统一走课程列表的查询流程，避免同时发两次课号请求。
    _jumpSetter = (code: string, seq?: string) => {
      setJump(code);
      setJumpSeq(String(seq || ""));
      setJumpRun(previous => previous + 1);
      setMTab("find");
    };
    _detailOpen = (code, tid) => { setDetailCode(code); setDetailTid(tid); };
    _reviewOpen = setReviewCode;
    return () => { _jumpSetter = null; _detailOpen = null; _reviewOpen = null; };
  }, []);

  useEffect(() => {
    setComboPreview(null);
  }, [wb.semester]);

  const selCredits = wb.selected.reduce((a, s) => a + (s.credits || 0), 0);

  // 横屏双栏分割条：默认左 42%（紧凑目录）｜ 右 58%（宽阔课表/排课台），可自由拖拽；拖过极值才折叠
  const [split, setSplit] = useState<{ pct: number; collapsed: "none" | "left" | "right" }>(() => {
    try {
      const v = JSON.parse(localStorage.getItem("onethu.xk.split.v2") ?? "null") as { pct?: number; collapsed?: string } | null;
      if (v && typeof v.pct === "number" && (v.collapsed === "none" || v.collapsed === "left" || v.collapsed === "right")) {
        return { pct: Math.min(72, Math.max(22, v.pct)), collapsed: v.collapsed };
      }
    } catch { /* ignore */ }
    return { pct: 42, collapsed: "none" };
  });
  const splitRef = useRef(split);
  splitRef.current = split;
  const colRef = useRef<HTMLDivElement | null>(null);
  const setSplitP = (v: { pct: number; collapsed: "none" | "left" | "right" }): void => {
    setSplit(v);
    try { localStorage.setItem("onethu.xk.split.v2", JSON.stringify(v)); } catch { /* ignore */ }
  };
  const onSepDown = (e: RPointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    e.currentTarget.dataset.dragging = "1";
    e.currentTarget.setPointerCapture(e.pointerId);
    setSplitP({ pct: splitRef.current.pct, collapsed: "none" });
  };
  const onSepMove = (e: RPointerEvent<HTMLDivElement>): void => {
    if (e.currentTarget.dataset.dragging !== "1") return;
    const rect = colRef.current?.getBoundingClientRect();
    if (!rect || rect.width < 200) return;
    const pct = Math.min(78, Math.max(18, ((e.clientX - rect.left) / rect.width) * 100));
    setSplitP({ pct, collapsed: "none" });
  };
  const onSepUp = (e: RPointerEvent<HTMLDivElement>): void => {
    if (e.currentTarget.dataset.dragging !== "1") return;
    e.currentTarget.dataset.dragging = "0";
    const { pct } = splitRef.current;
    if (pct < 20) setSplitP({ pct: 24, collapsed: "left" }); // 折叠左栏
    else if (pct > 76) setSplitP({ pct: 70, collapsed: "right" }); // 折叠右栏
  };

  const planSummary = useMemo(() => {
    const cov = checkPlanCoverage(
      wb.plan,
      wb.courses,
      wb.stageCart,
      wb.savedDrafts.map((d) => d.courses),
      (wb.semester ?? "").endsWith("2"),
    );
    const totalCr = cov.reduce((s, c) => s + c.credits, 0);
    const coveredCr = cov.filter((c) => c.covered).reduce((s, c) => s + c.credits, 0);
    const coveredN = cov.filter((c) => c.covered).length;
    return { total: cov.length, coveredN, totalCr, coveredCr };
  }, [uiLocale, wb.plan, wb.courses, wb.stageCart, wb.savedDrafts, wb.semester]);

  const askOhFromWorkbench = (opts?: {
    requiredCodes?: string[];
    constraints?: StageComboConstraints;
    topSolutions?: StageComboSolution[];
    userNote?: string;
  }): void => {
    const stageCandidates: PlanComboOffering[] = wb.stageCart.map((st) => {
      const row = wb.courses.find((r) => r.c.code === st.code && String(r.c.seq || "0") === String(st.seq || "0"));
      const vol = matchVolRow(wb.volMap, st.code, st.seq || "0") ?? row?.vol;
      const cap = vol?.capacity || row?.c.capacity || 0;
      const p = wb.phase ? { prob: -1 } : calcProb(cap, vol, st.flag, st.zy || 3);
      const tb = tbMatch(st.name, st.teacher || row?.teacher || "");
      return {
        code: st.code,
        seq: st.seq || "0",
        name: st.name,
        teacher: st.teacher || row?.teacher || "",
        time: st.time || row?.time || "",
        note: st.note || row?.c.note || "",
        credits: st.credits || row?.credits || 0,
        flag: st.flag,
        zy: st.zy || 3,
        remaining: row?.q?.qRemaining ?? row?.c.remaining ?? 0,
        capacity: row?.q?.qCapacity ?? row?.c.capacity ?? 0,
        prob: p.prob,
        available: row ? row.available : true,
        reviewAvg: tb && tb.count > 0 ? tb.avg : undefined,
      };
    });
    const prompt = buildOhCourseAdvicePrompt({
      semester: wb.semester ?? "",
      isQueuePhase: wb.phase,
      selected: wb.selected.map((s) => ({
        code: s.code,
        seq: s.seq || "0",
        name: s.name,
        teacher: s.teacher || "",
        time: s.time || "",
        credits: s.credits || 0,
      })),
      stageCandidates,
      requiredCodes: opts?.requiredCodes ?? [],
      constraints: opts?.constraints ?? { objective: "balanced" },
      topSolutions: opts?.topSolutions,
      userNote: opts?.userNote,
    });
    openOhPanel("oh");
    ohAsk(prompt);
  };

  return (
    <div className="xk-workbench">
      <PageHead
        title={i18n("pages.zhjwxk.courses.fd17d86dd268")}
        meta={[
          wb.semester ?? i18n("pages.zhjwxk.courses.c6b20f53de3e"),
          wb.phase ? i18n("pages.zhjwxk.courses.9a512330e94a") : i18n("pages.zhjwxk.courses.ba23721689b0"),
          i18n("pages.zhjwxk.courses.960b5a9f210e", { length: String(wb.selected.length), selCredits: String(selCredits) }),
          i18n("pages.zhjwxk.courses.cc4aef94b28b", { length: String(wb.searchRows.length) }),
        ].filter(Boolean).join(" · ")}
        actions={
          <>
            <PageAtomStar atomKey="zhjwxk" title={i18n("pages.zhjwxk.courses.fd17d86dd268")} />
            <Btn variant="tonal" size="sm" onClick={() => askOhFromWorkbench()}>{i18n("pages.zhjwxk.courses.ohAssistTopBtn")}</Btn>
            <Select size="sm" value={wb.semester ?? ""} onChange={(value) => void wb.setSemesterOverride(value)}>{(wb.semesterOptions ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>
            {wb.phase ? <Btn variant="outline" size="sm" onClick={() => void wb.refreshQueue()} disabled={wb.queueState === "loading"}>{i18n("pages.zhjwxk.courses.65fb020bd6ee")}</Btn> : null}
            <Btn variant="outline" size="sm" onClick={() => void wb.refresh()} disabled={wb.coreState === "loading"}><IconRefresh width={14} height={14} />{i18n("pages.zhjwxk.courses.0468ee76ee3d")}</Btn>
          </>
        }
      />
      {/* ── 精炼统计胶囊（直接保留双栏，无冗余视图切换）── */}
      <div className="xk-studio-bar">
        <div className="xk-stat-pills">
          <Chip size="sm" onClick={() => { setPresetGroupChip?.("selected"); setMTab("find"); }}>
            {i18n("pages.zhjwxk.courses.statSelectedChip", { credits: String(selCredits), count: String(wb.selected.length) })}
          </Chip>
          {planSummary.total > 0 ? (
            <Chip size="sm" onClick={() => { setPresetGroupChip?.("plan"); setMTab("find"); }}>
              {i18n("pages.zhjwxk.courses.statPlanChip", { covered: String(planSummary.coveredCr), total: String(planSummary.totalCr) })}
            </Chip>
          ) : null}
          <Chip size="sm" tone={wb.stageCart.length ? "brand" : "neutral"} onClick={() => { setRightTab("stage"); setMTab("manage"); }}>
            {i18n("pages.zhjwxk.courses.statStageChip", { stage: String(wb.stageCart.length), drafts: String(wb.savedDrafts.length) })}
          </Chip>
        </div>
      </div>
      {wb.coreState === "error" ? <ErrorNote text={wb.error ?? ""} onRetry={() => void wb.refresh()} /> : null}
      {wb.toast ? (
        <Banner tone="info" action={<Btn variant="outline" size="sm" onClick={() => wb.setToast(null)}>{i18n("pages.zhjwxk.courses.de32e20193ad")}</Btn>}>{wb.toast}</Banner>
      ) : null}
      {wb.progress ? <Banner tone="warning">{wb.progress}</Banner> : null}

      {/* ── 竖屏：双页签（课程查找 / 选课管理），跳转关系由 jump 联动 ── */}
      <div className="xk-mobile-tabs">
        <SegmentedOverflow ariaLabel={i18n("pages.zhjwxk.courses.7594fdb2ae0d")}>
          {([["find", i18n("pages.zhjwxk.courses.c518420d2110")], ["manage", i18n("pages.zhjwxk.courses.7e37a0b0d351")]] as const).map(([k, label]) => (
            <Btn key={k} size="sm" variant={mTab === k ? "tonal" : "ghost"} role="tab" aria-selected={mTab === k} onClick={() => setMTab(k)}>
              {label}
            </Btn>
          ))}
        </SegmentedOverflow>
      </div>

      {/* ── 桌面：纯粹可调双栏（左培养方案/课程 ｜ 右统一四页签：课表预览/暂存箱/约束组合/草稿）── */}
      <div className="xk-two-col" ref={colRef} data-mobile-panel={mTab} data-right-tab={rightTab}>
        {/* 藏身用 display:none（绝不卸载）：筛选/搜索/滚动状态全保留 */}
        <div
          className="xk-left"
          style={{
            display: split.collapsed === "left" ? "none" : undefined,
            flex: split.collapsed === "right" ? "1 1 0%" : "0 0 auto",
            width: split.collapsed === "right" ? "auto" : `calc(${split.pct}% - 3px)`,
            minWidth: 0,
          }}
        >
          <CourseListPanel
            tbRevision={tbRevision}
            wb={wb}
            jump={jump}
            jumpSeq={jumpSeq}
            jumpRun={jumpRun}
            onOpenManage={() => {
              setMTab("manage");
              setRightTab("stage");
            }}
          />
        </div>
        {split.collapsed === "none" ? (
          <div
            role="separator"
            aria-orientation="vertical"
            title={i18n("pages.zhjwxk.courses.9aa48e0ea5e2")}
            onPointerDown={onSepDown}
            onPointerMove={onSepMove}
            onPointerUp={onSepUp}
            onPointerCancel={onSepUp}
            style={{ flex: "0 0 6px", cursor: "col-resize", position: "relative", touchAction: "none", display: "flex", justifyContent: "center" }}
          >
            {/* 竖分隔线：OG Divider（--og-line-1介质），横排居中是纯几何 */}
            <Divider vertical />
          </div>
        ) : (
          <Btn variant="outline" titleAttr={i18n("pages.zhjwxk.courses.290d10efc55e")} onClick={() => setSplitP({ pct: 42, collapsed: "none" })}>‹›
          </Btn>
        )}
        <div
          className="xk-right"
          style={{
            display: split.collapsed === "right" ? "none" : "flex",
            flex: "1 1 0%",
            minWidth: 0,
            maxWidth: "none",
          }}
        >
          {/* 右栏唯一四页签切换：课表预览 ｜ 暂存箱 ｜ 约束组合 ｜ 草稿 */}
          <div className="xk-right-tabs" role="tablist">
            <Btn size="sm" variant={rightTab === "preview" ? "tonal" : "ghost"} role="tab" aria-selected={rightTab === "preview"} onClick={() => setRightTab("preview")}>
              {i18n("pages.zhjwxk.courses.splitRightPreview")}
            </Btn>
            <Btn size="sm" variant={rightTab === "volunteers" ? "tonal" : "ghost"} role="tab" aria-selected={rightTab === "volunteers"} onClick={() => setRightTab("volunteers")}>
              {i18n("pages.zhjwxk.courses.volunteerTab")}
            </Btn>
            <Btn size="sm" variant={rightTab === "stage" ? "tonal" : "ghost"} role="tab" aria-selected={rightTab === "stage"} onClick={() => setRightTab("stage")}>
              {i18n("pages.zhjwxk.courses.deckStage", { count: String(wb.stageCart.length) })}
            </Btn>
            <Btn size="sm" variant={rightTab === "solver" ? "tonal" : "ghost"} role="tab" aria-selected={rightTab === "solver"} onClick={() => setRightTab("solver")}>
              {i18n("pages.zhjwxk.courses.deckSolver")}
            </Btn>
            <Btn size="sm" variant={rightTab === "drafts" ? "tonal" : "ghost"} role="tab" aria-selected={rightTab === "drafts"} onClick={() => setRightTab("drafts")}>
              {i18n("pages.zhjwxk.courses.deckDrafts", { count: String(wb.savedDrafts.length) })}
            </Btn>
          </div>
          <div className="xk-right-preview">
            <PreviewSection wb={wb} comboPreview={comboPreview} onExitComboPreview={() => setComboPreview(null)} />
          </div>
          {rightTab === "volunteers" && <VolunteerOverview wb={wb} />}
          {rightTab !== "volunteers" && <div className="xk-right-stage">
            <StageSection
              wb={wb}
              activeTab={rightTab === "preview" ? "stage" : rightTab}
              onTabChange={(t) => setRightTab(t)}
              comboPreview={comboPreview}
              onPreviewCombo={(sol, openPreview) => {
                setComboPreview(sol);
                if (sol && openPreview) setRightTab("preview");
              }}
              onPreviewDraft={(idx) => {
                setComboPreview(null);
                wb.setPreview("draft", idx);
                setRightTab("preview");
              }}
              onAskOh={askOhFromWorkbench}
            />
            <QueueSection wb={wb} />
          </div>}
        </div>
      </div>

      <DetailModal wb={wb} code={detailCode} tid={detailTid} onClose={() => setDetailCode(null)} />
      <ReviewsModal code={reviewCode?.code ?? null} seq={reviewCode?.seq ?? ""} name={reviewCode?.name ?? ""} teacher={reviewCode?.teacher ?? ""} onClose={() => setReviewCode(null)} />
    </div>
  );
}

/* ══════════ 左栏：培养方案首屏 + 搜索 + 筛选 + 列表 ══════════ */
function CourseListPanel({ wb, jump, jumpSeq, jumpRun, tbRevision, onOpenManage }: { wb: ReturnType<typeof useXkWorkbench>; jump: string; jumpSeq: string; jumpRun: number; tbRevision: number; onOpenManage?: () => void }) {
  const uiLocale = useUiLocale();

  const [query, setQuery] = useState("");
  /* 首屏直接呈现培养方案课程（无培养方案时在核心就绪后自动平滑退回全部课程） */
  const [chip, setChip] = useState("plan");
  const userPickedChipRef = useRef(false);
  const pickChip = (next: string): void => {
    userPickedChipRef.current = true;
    setChip(next);
  };
  const [credits, setCredits] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [excludeDays, setExcludeDays] = useState(false);
  const weekday = !excludeDays && weekdays.length === 1 ? String(weekdays[0]) : "";
  const [period, setPeriod] = useState("");
  const [conflictF, setConflictF] = useState("");
  const [tongshi, setTongshi] = useState("");
  const [feature, setFeature] = useState("");
  const [grade, setGrade] = useState("");
  const [bksrem, setBksrem] = useState("");
  const [yjsrem, setYjsrem] = useState("");
  const [xknote, setXknote] = useState("");
  const [reviewsF, setReviewsF] = useState("");
  const [reviewMinimum, setReviewMinimum] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState<Record<string, Record<string, XkCourse>>>(() => {
    try { return JSON.parse(localStorage.getItem("onethu.xk.favorites") || "{}") || {}; }
    catch { return {}; }
  });
  useEffect(() => { localStorage.setItem("onethu.xk.favorites", JSON.stringify(favorites)); }, [favorites]);
  const favoriteKey = (course: Pick<XkCourse, "code" | "seq">) => `${course.code}/${normSeq(course.seq)}`;
  const isFavorite = (row: XkRow) => Boolean(favorites[wb.semester ?? ""]?.[favoriteKey(row.c)]);
  const toggleFavorite = (row: XkRow) => {
    if (!wb.semester) return;
    const term = wb.semester;
    const key = favoriteKey(row.c);
    setFavorites(previous => {
      const items = { ...previous[term] };
      if (items[key]) delete items[key];
      else items[key] = row.c;
      return { ...previous, [term]: items };
    });
  };
  const [sortBy, setSortBy] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [picks, setPicks] = useState<Record<string, { flag: XkFlag; zy: number }>>({});
  const [highlight, setHighlight] = useState("");
  const { navigate } = useApp();

  useEffect(() => {
    if (!userPickedChipRef.current && wb.coreState === "ready" && wb.plan.length === 0 && chip === "plan") {
      setChip("all");
    }
  }, [wb.coreState, wb.plan.length, chip]);

  /* 高级筛选条件变动时，若当前停留在培养方案页则自动切到全部搜索结果 */
  const hasServerFilter = Boolean(tongshi || feature || grade || weekdays.length || period || bksrem === "1" || yjsrem === "1");
  useEffect(() => {
    if (hasServerFilter && chip === "plan") {
      userPickedChipRef.current = true;
      setChip("all");
    }
  }, [hasServerFilter]);

  /* 服务端筛选映射：课程号(纯数字)/课程名→文本框，通识课组→p_rxklxm，课程特色→p_kctsm，
   * 年级→p_ssnj，星期→p_skxq，大节→p_skjc，本/研余量→p_bkskyl_ig/p_yjskyl_ig。
   * 其余（冲突/学分/评价/文字说明/chips）为本地叠加，作用于已取回的页。 */
  const serverKey = useMemo(() => JSON.stringify([
    query.trim(), tongshi, feature, grade, weekday, period, bksrem === "1", yjsrem === "1", wb.semester,
  ]), [uiLocale, query, tongshi, feature, grade, weekday, period, bksrem, yjsrem, wb.semester]);
  const firstSearchRef = useRef(false);
  const localChip = ["plan", "selected", "queue"].includes(chip);
  useEffect(() => {
    if (localChip) return;
    const kw = query.trim();
    // 课号识别：无中文 + 含数字 + 长度≥5 → 课号检索。覆盖本校 10421315（含 -0 序号后缀，
    // 截掉后缀发课号）、北大 PK00334770、北外 BW3w0007；中文课名/教师名不受影响。
    const codeLike = kw.length >= 5 && !/[\u4e00-\u9fff]/.test(kw) && /\d/.test(kw) && /^[A-Za-z0-9][-A-Za-z0-9]*$/.test(kw);
    const meta: XkSearchMeta = {
      kcm: codeLike ? "" : kw,
      teacher: "",
      department: "",
      weekday,
      section: period || "",
      grade,
      rxklxm: tongshi || "",
      kctsm: FEATURES.some(([label]) => label === feature) ? feature : "",
      onlyAvailable: bksrem === "1",
      gradAvail: yjsrem === "1",
      kch: codeLike ? kw.split(/[-–]/)[0]!.trim() : "",
    };
    const t = setTimeout(() => {
      firstSearchRef.current = true;
      void wb.newSearch(meta);
    }, firstSearchRef.current ? 500 : 0);
    return () => { clearTimeout(t); wb.cancelSearch(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey, localChip]);
  const [jumpTarget, setJumpTarget] = useState<{ code: string; seq: string; at: number } | null>(null);
  const jumpLocateRef = useRef(0);
  useEffect(() => {
    if (!jump) return;
    setQuery(jump);
    setWeekdays([]);
    setPeriod("");
    setCredits("");
    setConflictF("");
    setTongshi("");
    setFeature("");
    setGrade("");
    setBksrem("");
    setYjsrem("");
    setXknote("");
    setReviewsF("");
    setChip(_jumpChip as typeof chip);
    setHighlight(jump);
    setJumpTarget(jumpSeq ? { code: jump, seq: jumpSeq, at: Date.now() } : null);
    // 高亮瞬时清除；搜索词保留（2026-09-03 用户定稿：课号注入搜索栏并保持——
    // 旧的 1.8s setQuery("") 就是「过一会刷回第一页」的实锤根因。残留词用搜索框 × 清）
    const t = setTimeout(() => setHighlight(""), 1800);
    return () => clearTimeout(t);
  }, [jump, jumpSeq, jumpRun]);
  // 培养方案/暂存条目点击 → 按课号真实搜索（新搜索替换当前关键词，语义同手输）
  useEffect(() => {
    // 右栏「我的培养方案」卡片 / 顶部 KPI 卡 → 切 chip 并记住用户选择
    setPresetGroupChip = (v: string) => { pickChip(v); };
    return () => { setPresetGroupChip = null; };
  }, [wb]);

  const reviewMatches = (entry: TbEntry | null) => {
    if (reviewMinimum && (entry?.count ?? 0) < Number(reviewMinimum)) return false;
    if (reviewsF === "has") return Boolean(entry && entry.count > 0);
    if (reviewsF === "cnt5") return Boolean(entry && entry.count >= 5);
    if (reviewsF === "r45") return Boolean(entry && entry.avg >= 4.5);
    if (reviewsF === "r40") return Boolean(entry && entry.avg >= 4);
    if (reviewsF === "low") return Boolean(entry && entry.avg <= 3);
    return true;
  };
  const rows = useMemo<XkRow[]>(() => {
    // 我的队列/已选不依赖已加载的搜索页：改用工作台全量池（目录+已选/候补补行）
    // ——候选课不在已翻页里时这两个 chip 永远空（「我的队列被吃了十年」实证）
    const fullPool = chip === "queue" || chip === "selected";
    if (!fullPool && !favoritesOnly && (wb.searchState === "idle" || wb.searchState === "loading")) return [];
    const q = query.trim().toLowerCase();
    const termFavorites = Object.values(favorites[wb.semester ?? ""] ?? {});
    const live = new Map([...wb.courses, ...wb.searchRows].map(row => [favoriteKey(row.c), row.c]));
    const favoriteRows = favoritesOnly
      ? buildRows(termFavorites.map(course => live.get(favoriteKey(course)) ?? course), wb.volMap, wb.queueMap, wb.selected, wb.candidates, wb.levelTypes)
      : [];
    const base = (favoritesOnly ? favoriteRows : fullPool ? wb.courses : wb.searchRows)
      .filter((r) => {
        if (q && !(r.name.toLowerCase().includes(q) || r.c.code.toLowerCase().includes(q) || r.teacher.toLowerCase().includes(q))) return false;
        if (chip === "available" && !r.available) return false;
        if (chip === "selected" && !(r.selected || r.isCandidate)) return false;
        if (chip === "required" && zyTypeOf(r) !== "bx") return false;
        if (chip === "elective" && zyTypeOf(r) !== "xx") return false;
        if (chip === "sports" && zyTypeOf(r) !== "ty") return false;
        if (chip === "queue" && !r.isCandidate) return false;
        if (credits && (credits === "5+" ? !(r.credits >= 5) : r.credits !== parseInt(credits))) return false;
        if (weekdays.length || period) {
          const regular = parseTimeSlots(r.time);
          const slots: Array<{ day: number; slot?: number }> = regular.length ? regular : clockRangesOf(r.note, r.time);
          if (excludeDays && slots.some(slot => weekdays.includes(slot.day))) return false;
          if (!slots.some(slot => (!period || slot.slot === Number(period))
            && (excludeDays || !weekdays.length || weekdays.includes(slot.day)))) return false;
        }
        if (conflictF) {
          const n = findPreviewConflicts({ code: r.c.code, seq: r.c.seq, time: r.time, note: r.note, name: r.name }, wb.previewIndex).length;
          if (conflictF === "noconflict" && n > 0) return false;
          if (conflictF === "conflict" && n === 0) return false;
        }
        if (tongshi && !r.tongshiGroup.includes(TS_GROUPS.find(([k]) => k === tongshi)![1])) return false;
        if (feature && !r.feature.includes(feature)) return false;
        if (grade && !r.grade.includes(grade)) return false;
        if (bksrem && !((r.c.remaining ?? 0) > 0)) return false;
        if (yjsrem && !((r.c.gradRemaining ?? 0) > 0)) return false;
        if (xknote && !r.c.note.toLowerCase().includes(xknote.toLowerCase())) return false;
        if (favoritesOnly && !isFavorite(r)) return false;
        if ((reviewsF || reviewMinimum) && !reviewMatches(tbMatch(r.name, r.teacher))) return false;
        return true;
      });
    if (!sortBy) return base;
    const scored: Array<{ r: XkRow; e: TbEntry | null }> = base.map((r) => ({ r, e: tbMatch(r.name, r.teacher) }));
    if (sortBy === "cnt_desc") scored.sort((a, b) => (b.e?.count ?? -1) - (a.e?.count ?? -1));
    else if (sortBy === "rate_desc") scored.sort((a, b) => ((b.e?.avg ?? -1) - (a.e?.avg ?? -1)) || ((b.e?.count ?? 0) - (a.e?.count ?? 0)));
//     else if (sortBy === "xk_desc" || sortBy === "xk_asc") {
//       // 官方教评排序（#31）：教师匹配行均分；无教评的课沉底（高→低）/
//       // 浮顶无意义——低→高同样无教评沉底，避免误导「0 分」
//       const xv = (r: XkRow): number => {
//         const m = xkPick(wb.ratings[r.c.code], r.teacher);
//         return m && m.total > 0 ? m.average : -1;
//       };
//       scored.sort((a, b) => (sortBy === "xk_desc" ? xv(b.r) - xv(a.r) : xv(a.r) - xv(b.r)));
//     }
    else scored.sort((a, b) => ((a.e?.avg ?? 6) - (b.e?.avg ?? 6)) || ((b.e?.count ?? 0) - (a.e?.count ?? 0)));
    return scored.map((x) => x.r);
  }, [uiLocale, tbRevision, wb.searchRows, wb.searchState, wb.courses, wb.previewIndex, wb.volMap, wb.queueMap, wb.selected, wb.candidates, wb.levelTypes, query, chip, credits, weekdays, excludeDays, period, conflictF, tongshi, feature, grade, bksrem, yjsrem, xknote, reviewsF, reviewMinimum, favoritesOnly, favorites, wb.semester, sortBy]);

  // 志愿数据渲染行按需补拉（NextTHUxk 2.0 搜索行合并尾部同款触发点）：
  // 可见行到位/翻页/筛选 → 60ms 防抖 → 院系定向增量（只拉「正在看的行」
  // 涉及的院系，已拉 doneMap 去重；不触发则搜索回来的新行永远无数据——用户十一报）。
  // 已选/候补行恒在池：预览课块的概率不该依赖「恰好被搜过」（用户实录：
  // 点别的搜索后早就选好的课概率闪没）
  useEffect(() => {
    if (wb.phase) return;
    const seen = new Set<string>();
    const pool: Array<{ code: string; seq: string; department?: string }> = [];
    const push = (code: string, seq: string, department?: string): void => {
      const k = `${code}_${seq || "0"}`;
      if (!code || seen.has(k)) return;
      seen.add(k);
      pool.push({ code, seq: seq || "0", department });
    };
    for (const r of rows) push(r.c.code, r.c.seq || "0", r.c.department);
    for (const r of wb.courses) if (r.selected || r.isCandidate) push(r.c.code, r.c.seq || "0", r.c.department);
    if (!pool.length) return;
    const t = setTimeout(() => void wb.refreshVol(pool), 60);
    return () => clearTimeout(t);
  }, [rows, wb.courses, wb.phase]);

  /* ── 分页（教务同款）：
   *  · 浏览模式：curPage = 服务端页码，翻页 = wb.gotoPage(n)（点哪页爬哪页），总页数 = 服务端「共 N 页」；
   *  · 搜索模式：本地翻页（已加载池在手，翻页零请求）；总页数/总数用服务端真值；
   *    未加载的尾部页显示提示，点「加载全部」补齐。── */
  const searchMode = Boolean(favoritesOnly || query.trim() || tongshi || feature || grade || weekday || period || bksrem === "1" || yjsrem === "1");
  const [uiPage, setUiPage] = useState(1);
  const [goPage, setGoPage] = useState("");
  useEffect(() => { setUiPage(1); setGoPage(""); }, [wb.searchRunId, weekdays, excludeDays, favoritesOnly]); // 新搜索回第 1 页
  // 已选/候补兜底行只属于对应 chip 的列表——主列表（全部/可选/筛选）按纯搜索结果分页，
  // 否则 buildRows 追加的已选行会污染总数与页数（70≠60 的教训）
  const listRows = useMemo(() => {
    if (chip === "selected" || chip === "queue" || favoritesOnly) return rows;
    const pk = new Set(wb.searchRaw.map((c) => `${c.code}_${c.seq || "0"}`));
    return rows.filter((r) => pk.has(r.key));
  }, [uiLocale, rows, chip, wb.searchRaw, favoritesOnly]);
//   // 官方教评按需拉（#31）：当前页可见行课号 → 500ms 间隔顺序抓（data 层节流），
//   // 教评学期内不变 → localStorage 按学期缓存，越用越快
//   useEffect(() => {
//     if (!listRows.length) return;
//     const codes = [...new Set(listRows.map((r) => r.c.code))];
//     const t = setTimeout(() => wb.fetchRatings(codes), 600);
//     return () => clearTimeout(t);
//   }, [listRows, wb.fetchRatings]);

  const totalPages = (!favoritesOnly && wb.searchTotalPages) || Math.max(1, Math.ceil(listRows.length / 20));
  const curPage = searchMode ? Math.min(uiPage, totalPages) : wb.searchPage;
  const pagedRows = useMemo(
    () => (searchMode ? listRows.slice((curPage - 1) * 20, curPage * 20) : listRows),
    [uiLocale, listRows, searchMode, curPage],
  );
  // #23 收口：搜索落地后定位到具体课序行——翻到所在页 + 滚动到行；
  // 行不在已加载池且数据不完整 → 自动「加载全部」一轮（保险丝防循环），
  // 而不是停在课号结果顶端等用户自己翻（原 #23 全量三症状的根）。
  useEffect(() => {
    if (!jumpTarget || wb.searchState !== "ready") return;
    // #23 归一比对：课表块 seq（已选页 "1"）vs 搜索行 seq（"01"）两套前导零——
    // 裸 String 比对永远 miss，「加载全部」兜底也救不回（数据本来就全）
    const nseq = (s: string) => String(parseInt(s, 10) || 0);
    const idx = listRows.findIndex((r) => r.c.code === jumpTarget.code && nseq(r.c.seq || "0") === nseq(jumpTarget.seq || "0"));
    if (idx < 0) {
      if (wb.searchIncomplete && jumpLocateRef.current !== jumpTarget.at) {
        jumpLocateRef.current = jumpTarget.at;
        void wb.loadAllSearch();
      }
      return;
    }
    const page = Math.floor(idx / 20) + 1;
    if (searchMode && curPage !== page) setUiPage(page);
    requestAnimationFrame(() => {
      // 用命中行自己的 key 查 DOM（拿 jumpTarget.seq 拼键会因前导零对不上行键）
      const rowKey = listRows[idx]!.key;
      const el = document.querySelector(`[data-xk-row="${CSS.escape(rowKey)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, [jumpTarget, wb.searchState, listRows, wb.searchIncomplete, wb.loadAllSearch, searchMode, curPage]);

  const busy = wb.searchState === "loading" || wb.searchState === "loadingMore";
  const pageLoaded = !searchMode || !wb.searchIncomplete || curPage * 20 <= listRows.length;
  const extraFilters = [conflictF, credits, weekdays.length, period, reviewsF, sortBy, tongshi, feature, grade, bksrem, yjsrem, xknote].filter(Boolean).length;
  const goJump = () => {
    const n = parseInt(goPage, 10);
    if (!Number.isFinite(n) || n < 1) return;
    if (searchMode) setUiPage(Math.min(n, totalPages));
    else void wb.gotoPage(n);
    setGoPage("");
  };

  return (
    <div className="xk-course-list">
      <div className="xk-course-tools">
        <details className="xk-notice">
          <summary>{i18n("pages.zhjwxk.courses.noticeTitle")}</summary>
          <Banner tone="warning">{i18n("pages.zhjwxk.courses.930f9dfb61f1")}<b>{i18n("pages.zhjwxk.courses.02e289f65f4d")}</b>{i18n("pages.zhjwxk.courses.69a6f2c141f6")}<Inline gap={1} wrap>
            <Btn variant="outline" size="sm" onClick={() => navigate("info", { infoNewsQuery: "北京大学 北京外国语大学" })}>{i18n("pages.zhjwxk.courses.2702f7fc3c8a")}</Btn>
            <Btn variant="outline" size="sm" onClick={() => navigate("info", { infoNewsQuery: "北京大学 研究生" })}>{i18n("pages.zhjwxk.courses.a7d043c48d9b")}</Btn>
          </Inline></Banner>
        </details>
        <OGCard pad="sm">
          <Stack gap={2}>
            <Inline gap={2} className="xk-search-row">
              <Grow>{<Input size="sm" placeholder={i18n("pages.zhjwxk.courses.2da0f8388f67")} value={query} onChange={(value) => setQuery(value)} />}</Grow>
              {query ? <Btn variant="outline" size="sm" onClick={() => setQuery("")}>×</Btn> : null}
              <Btn variant={filtersOpen ? "tonal" : "outline"} size="sm" aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>{i18n("pages.zhjwxk.courses.moreFilters")}{extraFilters ? ` · ${extraFilters}` : ""}</Btn>
            </Inline>
            <Inline gap={2} className="xk-category-tabs">
              {([["plan", i18n("pages.zhjwxk.courses.59f317cfa0db")], ["all", i18n("pages.zhjwxk.courses.5c55a67935af")], ["available", i18n("pages.zhjwxk.courses.537352400c49")], ["selected", i18n("pages.zhjwxk.courses.7ecf1cde6486")], ["required", i18n("pages.zhjwxk.courses.5def9905e85f")], ["elective", i18n("pages.zhjwxk.courses.4aa68593661e")], ["sports", i18n("pages.zhjwxk.courses.ef7be5be3c13")], ["queue", i18n("pages.zhjwxk.courses.b584dd846f9a")]] as const).map(([k, label]) => (
                <Chip key={k} size="sm" selected={chip === k} onClick={() => pickChip(k)}>{label}</Chip>
              ))}
            </Inline>
            <div className="xk-filter-details" hidden={!filtersOpen}>
            <div className="xk-filter-grid">
              <Grow><Select size="sm" value={conflictF} onChange={setConflictF}><option value="">{i18n("pages.zhjwxk.courses.51da637dced9")}</option><option value="noconflict">{i18n("pages.zhjwxk.courses.5261eed6794b")}</option><option value="conflict">{i18n("pages.zhjwxk.courses.ea29940ac15a")}</option></Select></Grow>
              <Grow><Select size="sm" value={credits} onChange={setCredits}><option value="">{i18n("pages.zhjwxk.courses.14a8f4b49e16")}</option>{["1", "2", "3", "4", "5+"].map((v) => <option key={v} value={v}>{v === "5+" ? i18n("pages.zhjwxk.courses.44843497379a") : i18n("pages.zhjwxk.courses.4380e27691cb", { v: String(v) })}</option>)}</Select></Grow>

              <div className="xk-weekday-filter" role="group" aria-label={i18n("pages.zhjwxk.courses.weekdayFilter")}>
                <Select size="sm" aria-label={i18n("pages.zhjwxk.courses.weekdayFilter")} value={excludeDays ? "exclude" : "include"} onChange={(value) => setExcludeDays(value === "exclude")}>
                  <option value="include">{i18n("pages.zhjwxk.courses.weekdayInclude")}</option>
                  <option value="exclude">{i18n("pages.zhjwxk.courses.weekdayExclude")}</option>
                </Select>
                {[1, 2, 3, 4, 5, 6, 7].map(day => (
                  <Chip key={day} size="sm" selected={weekdays.includes(day)}
                    onClick={() => setWeekdays(previous => previous.includes(day) ? previous.filter(value => value !== day) : [...previous, day])}>{dayName(day)}</Chip>
                ))}
                <Btn size="sm" variant="ghost" disabled={!weekdays.length} onClick={() => setWeekdays([])}>{i18n("pages.zhjwxk.courses.weekdayClear")}</Btn>
              </div>
              <Grow><Select size="sm" value={period} onChange={setPeriod}><option value="">{i18n("pages.zhjwxk.courses.6d77fe629c45")}</option>{SLOT_NAMES.map((n, i) => <option key={i} value={i + 1}>{i18nRich("pages.zhjwxk.courses.873290bd40ad", { value: i + 1 })}</option>)}</Select></Grow>
              <Btn size="sm" variant={favoritesOnly ? "tonal" : "ghost"} aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)}>
                {i18n("pages.zhjwxk.courses.favoritesOnly")}
              </Btn>
              <Grow><Select size="sm" value={reviewMinimum} onChange={setReviewMinimum}>
                <option value="">{i18n("pages.zhjwxk.courses.anyReviewCount")}</option>
                {[1, 5, 10].map(value => <option key={value} value={String(value)}>{value}+</option>)}
              </Select></Grow>
              {!favoritesOnly && (reviewsF || reviewMinimum) && (wb.searchHasMore || wb.searchPage < wb.searchTotalPages) && <Btn size="sm" variant="ghost" disabled={busy}
                onClick={() => void wb.gotoPage(wb.searchPage + 1, { matches: c => reviewMatches(tbMatch(c.name, c.teacher)), append: searchMode })}>{i18n("pages.zhjwxk.courses.moreReviewPages")}</Btn>}
              <Grow><Select size="sm" value={reviewsF} onChange={setReviewsF}><option value="">{i18n("pages.zhjwxk.courses.3808d3b1f577")}</option><option value="has">{i18n("pages.zhjwxk.courses.9ab2a2d8455a")}</option><option value="cnt5">{i18n("pages.zhjwxk.courses.6adf7277bdd2")}</option><option value="r45">{i18n("pages.zhjwxk.courses.62fe195d6158")}</option><option value="r40">★≥4.0</option><option value="low">{i18n("pages.zhjwxk.courses.8a0c890e2957")}</option></Select></Grow>
              <Grow><Select size="sm" value={sortBy} onChange={setSortBy}><option value="">{i18n("pages.zhjwxk.courses.71b1a0997a52")}</option><option value="rate_desc">{i18n("pages.zhjwxk.courses.3cf587997516")}</option><option value="rate_asc">{i18n("pages.zhjwxk.courses.9eefcbca074f")}</option><option value="cnt_desc">{i18n("pages.zhjwxk.courses.ba401db1483e")}</option>{/* 【教评#31冻结】教评排序选项 <option value="xk_desc">官方教评 高→低</option><option value="xk_asc">官方教评 低→高</option> */}</Select></Grow>
              <Grow><Select size="sm" value={tongshi} onChange={setTongshi}><option value="">{i18n("pages.zhjwxk.courses.a0876e50b428")}</option>{TS_GROUPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Grow>
              <Grow><Select size="sm" value={feature} onChange={setFeature}><option value="">{i18n("pages.zhjwxk.courses.c799be2fc953")}</option>{FEATURES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Grow>
              <Grow><Select size="sm" value={grade} onChange={setGrade}><option value="">{i18n("pages.zhjwxk.courses.d826fde21582")}</option>{["2026", "2025", "2024", "2023", "2022", "2021", "2020", "2019"].map((g) => <option key={g} value={g}>{i18nRich("pages.zhjwxk.courses.cf2dd5254476", { g: g })}</option>)}</Select></Grow>
              <Grow><Select size="sm" value={bksrem} onChange={setBksrem}><option value="">{i18n("pages.zhjwxk.courses.ae4b6316156e")}</option><option value="1">{i18n("pages.zhjwxk.courses.07ee656ca409")}</option></Select></Grow>
              <Grow><Select size="sm" value={yjsrem} onChange={setYjsrem}><option value="">{i18n("pages.zhjwxk.courses.312e77e57076")}</option><option value="1">{i18n("pages.zhjwxk.courses.e66200d4cbbd")}</option></Select></Grow>
              </div>
              <Input size="sm" placeholder={i18n("pages.zhjwxk.courses.b17cb44f0c38")} value={xknote} onChange={(value) => setXknote(value)} />
            </div>
          </Stack>
        </OGCard>
      </div>
      <div className="xk-course-results">
      <Stack gap={2}>
        {chip === "plan" ? <PlanView wb={wb} query={query} onSearchCode={(code) => jumpTo(code, "all")} onSwitchAll={() => pickChip("all")} onOpenManage={onOpenManage} /> : !favoritesOnly && (wb.searchState === "idle" || wb.searchState === "loading") ? (
          <Card><SkeletonRows rows={6} /><Empty text={i18n("pages.zhjwxk.courses.ac86b7d1284b")} /></Card>
        ) : wb.searchState === "error" && rows.length === 0 ? (
          <ErrorNote text={wb.searchError ?? ""} onRetry={() => void wb.retrySearch()} />
        ) : rows.length === 0 ? (
          <Card><Empty text={wb.searchError || i18n("pages.zhjwxk.courses.df8ffc573e08")} /></Card>
        ) : (
          <>
            {/* SWR 语义：刷新失败但旧结果在——保留列表只挂黄条（红条只在无结果时露脸） */}
            {wb.searchError ? (
              <Banner tone="warning" action={<Btn variant="outline" size="sm" onClick={() => void wb.retrySearch()}>{i18n("pages.zhjwxk.courses.b8784c8dd563")}</Btn>}>{i18nRich("pages.zhjwxk.courses.878421afac2a", { searchError: wb.searchError })}</Banner>
            ) : null}
            {!favoritesOnly && wb.searchIncomplete ? (
              <Banner tone="warning" action={<Btn variant="outline" size="sm" disabled={busy} onClick={() => void wb.loadAllSearch()}>{busy ? i18n("pages.zhjwxk.courses.4927a53bcc88") : i18n("pages.zhjwxk.courses.d56768244576")}</Btn>}>{i18nRich("pages.zhjwxk.courses.4ae716384a8e", { length: listRows.length, value: wb.searchTotalPages > 0 ? i18n("pages.zhjwxk.courses.56a7b5abaea4", { searchTotalPages: String(wb.searchTotalPages), value: String(wb.searchTotalRows > 0 ? i18n("pages.zhjwxk.courses.f723ce33054e", { searchTotalRows: String(wb.searchTotalRows) }) : "") }) : i18n("pages.zhjwxk.courses.9896d1a50a30") })}</Banner>
            ) : null}
            <Card className="list">
              {pagedRows.map((r, i) => <PickCard favorite={isFavorite(r)} onFavorite={() => toggleFavorite(r)} key={r.key} wb={wb} r={r} i={i} picks={picks} setPicks={setPicks} highlight={r.c.code === highlight && (jumpSeq === "" || String(r.c.seq || "0") === String(jumpSeq || "0"))} />)}
              {pagedRows.length === 0 && (weekdays.length > 0 || !pageLoaded) ? (
                <Empty text={weekdays.length ? i18n("pages.zhjwxk.courses.weekdayEmpty") : i18n("pages.zhjwxk.courses.7bce208862bb")} />
              ) : null}
            </Card>
            <Inline gap={2} justify="center" wrap className="xk-pagination">
              <Btn variant="outline" size="sm" disabled={busy || (searchMode ? curPage <= 1 : wb.searchPage <= 1)} onClick={() => (searchMode ? setUiPage(curPage - 1) : void wb.gotoPage(wb.searchPage - 1))}>{i18n("pages.zhjwxk.courses.c9b9ae7a6144")}</Btn>
              <Text slot="label" tone="faint">{i18nRich("pages.zhjwxk.courses.096a7bc0a88d", { curPage: curPage, totalPages: totalPages, value: searchMode && !wb.searchIncomplete ? i18n("pages.zhjwxk.courses.1d58af91498f", { length: String(listRows.length) }) : "" })}</Text>
              <Btn variant="outline" size="sm" disabled={busy || (searchMode ? curPage >= totalPages : !wb.searchHasMore && !(wb.searchTotalPages > wb.searchPage))} onClick={() => {
                  if (searchMode) setUiPage(curPage + 1);
                  else void wb.gotoPage(wb.searchPage + 1);
                }}>{i18n("pages.zhjwxk.courses.8a8542f69648")}</Btn>
              <Inline gap={1} className="xk-page-jump-group">
                <Text slot="label" tone="faint" nowrap>{i18n("pages.zhjwxk.courses.83954f3e3c76")}</Text>
                <Input size="sm" className="xk-page-jump" inputMode="numeric" value={goPage} onChange={(value) => setGoPage(value.replace(/[^0-9]/g, ""))} onKeyDown={(e) => e.key === "Enter" && goJump()} />
                <Btn variant="outline" size="sm" disabled={busy || !goPage} onClick={goJump}>GO</Btn>
              </Inline>
            </Inline>
          </>
        )}
      </Stack>
      </div>
    </div>
  );
}

/* ══════════ 培养方案首屏视图：直接展开本学期可选班次 + 多选一键入暂存箱 ══════════ */
const COMBO_DAY_INDICES = [1, 2, 3, 4, 5, 6, 7] as const;

function rowToStageItem(r: XkRow, flag?: XkFlag, zy = 3): XkStageItem {
  const f = flag ?? allowedFlags(r.flag)[0] ?? r.flag;
  return {
    code: r.c.code,
    seq: r.c.seq || "0",
    name: r.name,
    teacher: r.teacher,
    time: r.time,
    note: r.c.note ?? "",
    credits: r.credits,
    flag: f,
    zy,
    baseFlag: r.flag,
  };
}

function PlanView({
  wb,
  query,
  onSearchCode,
  onSwitchAll,
  onOpenManage,
}: {
  wb: ReturnType<typeof useXkWorkbench>;
  query: string;
  onSearchCode: (code: string) => void;
  onSwitchAll: () => void;
  onOpenManage?: () => void;
}) {
  const uiLocale = useUiLocale();
  const [subFilter, setSubFilter] = useState<"all" | "uncovered" | "required" | "covered">("all");
  const [expandedCodes, setExpandedCodes] = useState<Record<string, boolean>>({});
  const [loadingCodes, setLoadingCodes] = useState<Record<string, boolean>>({});
  const [offeringsMap, setOfferingsMap] = useState<Record<string, XkRow[]>>({});
  const [checkedKeys, setCheckedKeys] = useState<Record<string, XkRow>>({});
  const [batchLoading, setBatchLoading] = useState(false);

  const coverage = useMemo(
    () => checkPlanCoverage(wb.plan, wb.courses, wb.stageCart, wb.savedDrafts.map((d) => d.courses), (wb.semester ?? "").endsWith("2")),
    [uiLocale, wb.plan, wb.courses, wb.stageCart, wb.savedDrafts, wb.semester],
  );

  useEffect(() => {
    setExpandedCodes({});
    setLoadingCodes({});
    setOfferingsMap({});
    setCheckedKeys({});
    setBatchLoading(false);
  }, [wb.semester]);

  // 展开的培养方案班次按需补拉实时志愿与人数数据（避免 refreshVol 并发排队时读到空 vol）
  useEffect(() => {
    if (wb.phase) return;
    const pool: Array<{ code: string; seq: string; department?: string }> = [];
    const seen = new Set<string>();
    for (const [code, open] of Object.entries(expandedCodes)) {
      if (!open) continue;
      for (const r of offeringsMap[code] ?? []) {
        const k = `${r.c.code}_${r.c.seq || "0"}`;
        if (seen.has(k)) continue;
        seen.add(k);
        pool.push({ code: r.c.code, seq: r.c.seq || "0", department: r.c.department });
      }
    }
    if (!pool.length) return;
    const t = setTimeout(() => void wb.refreshVol(pool), 60);
    return () => clearTimeout(t);
  }, [expandedCodes, offeringsMap, wb.phase, wb.refreshVol]);

  const uncovered = useMemo(() => coverage.filter((p) => !p.covered), [coverage]);

  const loadOfferingsForCodes = async (codes: string[]): Promise<void> => {
    const todo = [...new Set(codes.filter((c) => c && offeringsMap[c] === undefined))];
    if (!todo.length) return;
    setLoadingCodes((prev) => {
      const next = { ...prev };
      for (const c of todo) next[c] = true;
      return next;
    });
    try {
      const rows = await wb.fetchPlanOfferings(todo);
      const grouped: Record<string, XkRow[]> = {};
      for (const c of todo) grouped[c] = [];
      for (const r of rows) {
        const list = grouped[r.c.code] ?? [];
        if (!list.some((x) => (x.c.seq || "0") === (r.c.seq || "0"))) list.push(r);
        grouped[r.c.code] = list;
      }
      setOfferingsMap((prev) => ({ ...prev, ...grouped }));
    } finally {
      setLoadingCodes((prev) => {
        const next = { ...prev };
        for (const c of todo) delete next[c];
        return next;
      });
    }
  };

  const toggleCourseExpand = (code: string): void => {
    const willOpen = !expandedCodes[code];
    setExpandedCodes((prev) => ({ ...prev, [code]: willOpen }));
    if (willOpen && offeringsMap[code] === undefined && !loadingCodes[code]) {
      void loadOfferingsForCodes([code]);
    }
  };

  const expandAllRemaining = async (): Promise<void> => {
    const targetCodes = uncovered.map((p) => p.code).slice(0, 24);
    if (!targetCodes.length) return;
    setBatchLoading(true);
    setExpandedCodes((prev) => {
      const next = { ...prev };
      for (const c of targetCodes) next[c] = true;
      return next;
    });
    try {
      await loadOfferingsForCodes(targetCodes);
    } finally {
      setBatchLoading(false);
    }
  };

  const toggleCheckOffering = (r: XkRow): void => {
    const k = `${r.c.code}_${r.c.seq || "0"}`;
    setCheckedKeys((prev) => {
      if (prev[k]) {
        const next = { ...prev };
        delete next[k];
        return next;
      }
      return { ...prev, [k]: r };
    });
  };

  const toggleSelectAllForCourse = (rows: XkRow[]): void => {
    const allSelected = rows.length > 0 && rows.every((r) => Boolean(checkedKeys[`${r.c.code}_${r.c.seq || "0"}`]));
    setCheckedKeys((prev) => {
      const next = { ...prev };
      for (const r of rows) {
        const k = `${r.c.code}_${r.c.seq || "0"}`;
        if (allSelected) delete next[k];
        else next[k] = r;
      }
      return next;
    });
  };

  const checkedList = Object.values(checkedKeys);
  const checkedCourseCount = new Set(checkedList.map((r) => r.c.code)).size;

  const commitBatchStage = (): void => {
    if (!checkedList.length) return;
    const items = checkedList.map((r) => rowToStageItem(r));
    const added = wb.addManyToStage(items);
    setCheckedKeys({});
    wb.setPreview("stage");
    wb.setToast(i18n("pages.zhjwxk.courses.planBatchToast", { count: String(added || items.length) }));
    onOpenManage?.();
  };

  const stageAllForCourse = (rows: XkRow[]): void => {
    if (!rows.length) return;
    const items = rows.map((r) => rowToStageItem(r));
    const added = wb.addManyToStage(items);
    wb.setPreview("stage");
    wb.setToast(i18n("pages.zhjwxk.courses.planBatchToast", { count: String(added || items.length) }));
  };

  if (wb.plan.length === 0 && wb.coreState !== "ready") {
    return <Card><SkeletonRows rows={4} /><Empty text={i18n("pages.zhjwxk.courses.49e9e6d0c944")} /></Card>;
  }
  if (!coverage.length) {
    return (
      <Card>
        <Empty text={i18n("pages.zhjwxk.courses.8ade52e3ff55")} />
        <Inline justify="center" gap={2}>
          <Btn variant="outline" onClick={() => void wb.refresh()}>{i18n("pages.zhjwxk.courses.b8784c8dd563")}</Btn>
          <Btn variant="solid" onClick={onSwitchAll}>{i18n("pages.zhjwxk.courses.5c55a67935af")}</Btn>
        </Inline>
      </Card>
    );
  }

  const q = query.trim().toLowerCase();
  const filtered = coverage.filter((p) => {
    if (subFilter === "uncovered" && p.covered) return false;
    if (subFilter === "covered" && !p.covered) return false;
    if (subFilter === "required" && !(p.attr || "").includes("必修")) return false;
    if (q && !(p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q) || (p.attr || "").includes(q))) return false;
    return true;
  });

  const groups = new Map<string, PlanCoverageItem[]>();
  for (const p of filtered) {
    const g = p.group || p.attr || i18n("pages.zhjwxk.courses.d2909f1647e7");
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(p);
  }
  const totalCr = coverage.reduce((s, c) => s + c.credits, 0);
  const coveredCr = coverage.filter((c) => c.covered).reduce((s, c) => s + c.credits, 0);
  const coveredN = coverage.filter((c) => c.covered).length;
  const requiredCount = coverage.filter((c) => (c.attr || "").includes("必修")).length;

  return (
    <Stack gap={3}>
      <OGCard pad="sm">
        <div className="xk-plan-hero">
          <div className="xk-plan-hero-head">
            <Text slot="label" weight="bold">{i18nRich("pages.zhjwxk.courses.f391fe0280a5", { coveredN: coveredN, length: coverage.length, coveredCr: coveredCr, totalCr: totalCr })}</Text>
            <Btn
              variant="outline"
              size="sm"
              disabled={batchLoading || !uncovered.length}
              onClick={() => void expandAllRemaining()}
            >
              {batchLoading ? i18n("pages.zhjwxk.courses.planLoadingSections") : i18n("pages.zhjwxk.courses.planLoadAllSections")}
            </Btn>
          </div>
          <Progress value={totalCr ? coveredCr / totalCr : 0} size="sm" />
          <div className="xk-plan-filters">
            <Chip size="sm" selected={subFilter === "all"} onClick={() => setSubFilter("all")}>{i18n("pages.zhjwxk.courses.planFilterAll")} · {coverage.length}</Chip>
            <Chip size="sm" selected={subFilter === "uncovered"} onClick={() => setSubFilter("uncovered")}>{i18n("pages.zhjwxk.courses.planFilterUncovered")} · {uncovered.length}</Chip>
            <Chip size="sm" selected={subFilter === "required"} onClick={() => setSubFilter("required")}>{i18n("pages.zhjwxk.courses.planFilterRequired")} · {requiredCount}</Chip>
            <Chip size="sm" selected={subFilter === "covered"} onClick={() => setSubFilter("covered")}>{i18n("pages.zhjwxk.courses.planFilterCovered")} · {coveredN}</Chip>
          </div>
        </div>
      </OGCard>

      {checkedList.length > 0 ? (
        <div className="xk-plan-batch-bar">
          <Text slot="label" weight="semibold">
            {i18n("pages.zhjwxk.courses.planBatchSelected", { sections: String(checkedList.length), courses: String(checkedCourseCount) })}
          </Text>
          <Inline gap={2}>
            <Btn variant="ghost" size="sm" onClick={() => setCheckedKeys({})}>{i18n("pages.zhjwxk.courses.planBatchClear")}</Btn>
            <Btn variant="solid" size="sm" onClick={commitBatchStage}>
              {i18n("pages.zhjwxk.courses.planBatchStage", { count: String(checkedList.length) })}
            </Btn>
          </Inline>
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <OGCard pad="sm">
          <Inline gap={2} wrap>
            <Text slot="label" tone="faint">{i18n("pages.zhjwxk.courses.df8ffc573e08")}</Text>
            {q ? <Btn variant="outline" size="sm" onClick={onSwitchAll}>{i18n("pages.zhjwxk.courses.5c55a67935af")}</Btn> : null}
          </Inline>
        </OGCard>
      ) : (
        [...groups.entries()].map(([g, courses]) => {
          const gTotal = courses.reduce((s, c) => s + c.credits, 0);
          const gCovered = courses.filter((c) => c.covered).reduce((s, c) => s + c.credits, 0);
          return (
            <div key={g} className="xk-plan-group">
              <Surface sunken radius="sm">
                <Inline gap={2} pad={1}>
                  <Text slot="label" weight="bold">{g}</Text>
                  <Spacer />
                  <Text slot="label" tone={gCovered >= gTotal ? "success" : "faint"}>{i18nRich("pages.zhjwxk.courses.03132616defc", { gCovered: gCovered, gTotal: gTotal })}</Text>
                </Inline>
              </Surface>
              <div className="xk-plan-group-list">
                {courses.map((p) => {
                  const isOpen = Boolean(expandedCodes[p.code]);
                  const isLoading = Boolean(loadingCodes[p.code]);
                  const offerings = offeringsMap[p.code];
                  const stagedForCourse = wb.stageCart.filter((s) => s.code === p.code).length;
                  const courseReview = tbBadgeByName(p.name);
                  const knownRows = offerings ?? wb.courses.filter((r) => r.c.code === p.code && !r.c.partial);
                  const knownSummary = (() => {
                    if (!knownRows.length) return null;
                    let totalRem = 0;
                    let totalCap = 0;
                    let totalApplied = 0;
                    let bestProb: { label: string; prob: number } | null = null;
                    for (const r of knownRows) {
                      const secKey = `${r.c.code}_${r.c.seq || "0"}`;
                      const vol = matchVolRow(wb.volMap, r.c.code, r.c.seq || "0") ?? r.vol;
                      const liveQ = wb.queueMap[secKey] ?? r.q;
                      const cap = liveQ?.qCapacity ?? vol?.capacity ?? r.c.capacity ?? 0;
                      const rem = liveQ?.qRemaining ?? r.c.remaining ?? 0;
                      totalCap += cap;
                      totalRem += rem;
                      if (!wb.phase) {
                        const occ = occupancyOf({ capacity: r.c.capacity, remaining: r.c.remaining, vol }, false);
                        totalApplied += occ.applied;
                        const f = allowedFlags(r.flag)[0] ?? r.flag;
                        const pr = calcProb(cap, vol, f, 3);
                        if (pr.prob >= 0 && (!bestProb || pr.prob > bestProb.prob)) {
                          bestProb = { label: pr.percentLabel, prob: pr.prob };
                        }
                      }
                    }
                    return { totalRem, totalCap, totalApplied, bestProb };
                  })();
                  const allCourseChecked = Boolean(
                    offerings && offerings.length > 0 && offerings.every((r) => Boolean(checkedKeys[`${r.c.code}_${r.c.seq || "0"}`])),
                  );
                  return (
                    <div key={p.code} className="xk-plan-item">
                      <div className="xk-plan-item-head" onClick={() => toggleCourseExpand(p.code)}>
                        <div className="xk-plan-item-left">
                          <Text slot="label" tone={p.covered ? "success" : "error"}>{p.covered ? "✓" : "○"}</Text>
                          <div className="xk-plan-item-info">
                            <Text slot="label" weight="semibold" truncate>{p.name}</Text>
                            <div className="xk-plan-item-meta">
                              <Text slot="micro" mono tone="faint">{p.code}</Text>
                              {p.attr ? <Tag tone={(p.attr || "").includes("必修") ? "brand" : "neutral"}>{p.attr}</Tag> : null}
                              <Text slot="micro" tone="faint">{i18nRich("pages.zhjwxk.courses.93fbcc41041a", { credits: p.credits })}</Text>
                              {p.covered ? <Tag tone="success">{p.coveredBy || i18n("pages.zhjwxk.courses.a42029434c65")}</Tag> : null}
                              {stagedForCourse > 0 ? <Tag tone="info">{i18n("pages.zhjwxk.courses.planStagedSections", { count: String(stagedForCourse) })}</Tag> : null}
                              {knownSummary && knownSummary.totalCap > 0 ? (
                                <Tag tone={wb.phase ? (knownSummary.totalRem > 0 ? "success" : "error") : (heatTone(knownSummary.totalApplied, knownSummary.totalCap) ?? "neutral")}>
                                  {wb.phase
                                    ? `${i18n("pages.zhjwxk.courses.628a729f6d7c")} ${knownSummary.totalRem}/${knownSummary.totalCap}`
                                    : `${knownSummary.totalApplied}/${knownSummary.totalCap}`}
                                </Tag>
                              ) : null}
                              {knownSummary?.bestProb ? (
                                <Tag tone={probTone(knownSummary.bestProb.prob) === "faint" ? "neutral" : probTone(knownSummary.bestProb.prob) as "success" | "warning" | "error"}>
                                  {knownSummary.bestProb.label}
                                </Tag>
                              ) : null}
                            </div>
                          </div>
                        </div>
                        <div className="xk-plan-item-ops" onClick={(e) => e.stopPropagation()}>
                          {courseReview ? (
                            <Btn variant="ghost" size="sm" onClick={() => openReviews({ code: p.code, seq: "0", name: p.name, teacher: "" })}>
                              {courseReview}
                            </Btn>
                          ) : null}
                          <Btn
                            variant={isOpen ? "tonal" : "outline"}
                            size="sm"
                            onClick={() => toggleCourseExpand(p.code)}
                          >
                            {isLoading
                              ? i18n("pages.zhjwxk.courses.planLoadingSections")
                              : isOpen
                                ? `${i18n("pages.zhjwxk.courses.planSectionsCollapse")} ▴`
                                : `${offerings ? i18n("pages.zhjwxk.courses.planSectionsCount", { count: String(offerings.length) }) : i18n("pages.zhjwxk.courses.planSectionsToggle")} ▾`}
                          </Btn>
                          <Btn variant="ghost" size="sm" onClick={() => onSearchCode(p.code)}>
                            {i18n("pages.zhjwxk.courses.planJumpSearch")}
                          </Btn>
                        </div>
                      </div>

                      {isOpen ? (
                        <div className="xk-plan-offerings">
                          {isLoading ? (
                            <Text slot="label" tone="faint">{i18n("pages.zhjwxk.courses.planLoadingSections")}</Text>
                          ) : !offerings || offerings.length === 0 ? (
                            <Text slot="label" tone="faint">{i18n("pages.zhjwxk.courses.planNoOfferings")}</Text>
                          ) : (
                            <>
                              <div className="xk-plan-off-bar">
                                <Text slot="micro" tone="faint">
                                  {i18n("pages.zhjwxk.courses.planSectionsCount", { count: String(offerings.length) })}
                                </Text>
                                <Inline gap={1}>
                                  <Btn variant="ghost" size="sm" onClick={() => toggleSelectAllForCourse(offerings)}>
                                    {allCourseChecked ? i18n("pages.zhjwxk.courses.planUnselectAllSec") : i18n("pages.zhjwxk.courses.planSelectAllSec")}
                                  </Btn>
                                  <Btn variant="outline" size="sm" onClick={() => stageAllForCourse(offerings)}>
                                    {i18n("pages.zhjwxk.courses.planStageCourseAll")}
                                  </Btn>
                                </Inline>
                              </div>
                              <div className="xk-plan-sec-list">
                                {offerings.map((r) => {
                                  const secKey = `${r.c.code}_${r.c.seq || "0"}`;
                                  const checked = Boolean(checkedKeys[secKey]);
                                  const inStage = wb.stageCart.some((s) => s.code === r.c.code && String(s.seq || "0") === String(r.c.seq || "0"));
                                  const confs = findPreviewConflicts({ code: r.c.code, seq: r.c.seq, time: r.time, note: r.note, name: r.name }, wb.previewIndex);
                                  const liveVol = matchVolRow(wb.volMap, r.c.code, r.c.seq || "0") ?? r.vol;
                                  const liveQ = wb.queueMap[secKey] ?? r.q ?? (wb.phase ? { qRemaining: r.c.remaining, qCapacity: r.c.capacity, qQueue: 0 } : undefined);
                                  const secFlag = allowedFlags(r.flag)[0] ?? r.flag;
                                  const volCap = liveVol?.capacity || r.c.capacity || 0;
                                  const p3 = wb.phase ? null : calcProb(volCap, liveVol, secFlag, 3);
                                  const p1 = wb.phase ? null : calcProb(volCap, liveVol, secFlag, 1);
                                  const occ = occupancyOf({ capacity: r.c.capacity, remaining: r.c.remaining, vol: liveVol }, wb.phase);
                                  const vc = occ.cap ? volColor(occ.applied, occ.cap) : null;
                                  const vcLabel = vc?.level === "easy"
                                    ? i18n("pages.zhjwxk.courses.8490de9e4f0a")
                                    : vc?.level === "medium"
                                      ? i18n("pages.zhjwxk.courses.5ca6cb21cd29")
                                      : vc?.level === "hard"
                                        ? i18n("pages.zhjwxk.courses.135fef5e1db6")
                                        : "";
                                  const rem = liveQ?.qRemaining ?? r.c.remaining;
                                  const cap = liveQ?.qCapacity ?? (liveVol?.capacity || r.c.capacity);
                                  const secReview = tbBadge(r);
                                  const volBrief = (() => {
                                    if (wb.phase || !liveVol) return "";
                                    const parts: string[] = [];
                                    if (isSportsCourse(r) && liveVol.volSports && liveVol.volSports !== "0,0,0") {
                                      const v = fmtVol(liveVol.volSports);
                                      if (v) parts.push(i18n("pages.zhjwxk.courses.7325240aedc4", { v }));
                                    } else {
                                      if (liveVol.volRequired && liveVol.volRequired !== "0,0,0") { const v = fmtVol(liveVol.volRequired); if (v) parts.push(i18n("pages.zhjwxk.courses.c7acb7331269", { v })); }
                                      if (liveVol.volElective && liveVol.volElective !== "0,0,0") { const v = fmtVol(liveVol.volElective); if (v) parts.push(i18n("pages.zhjwxk.courses.cd80acb3d16b", { v })); }
                                      if (liveVol.volOptional && liveVol.volOptional !== "0,0,0") { const v = fmtVol(liveVol.volOptional); if (v) parts.push(i18n("pages.zhjwxk.courses.4b1d2df912f5", { v })); }
                                    }
                                    return parts.join(" · ");
                                  })();
                                  return (
                                    <div key={secKey} className={"xk-plan-sec-row" + (checked ? " is-checked" : "")}>
                                      <div className="xk-plan-sec-pick" onClick={() => toggleCheckOffering(r)}>
                                        <span onClick={(e) => e.stopPropagation()}>
                                          <Checkbox checked={checked} onChange={() => toggleCheckOffering(r)} />
                                        </span>
                                        <div className="xk-plan-sec-main">
                                          <div className="xk-plan-sec-line">
                                            <Tag>{r.c.seq || "0"}</Tag>
                                            <OfficialVolunteer wb={wb} row={r} />
                                            {r.teacher && !/^\d{1,3}$/.test(r.teacher) ? <Text slot="label" weight="semibold" nowrap>{r.teacher}</Text> : null}
                                            {r.time ? <Chip size="sm" tone="brand">{r.time}</Chip> : null}
                                            {confs.length > 0 ? <Tag tone="error">{i18n("pages.zhjwxk.courses.pvConflictCount", { count: String(confs.length) })}</Tag> : null}
                                          </div>
                                          <div className="xk-plan-sec-line">
                                            {wb.phase ? (
                                              cap > 0 ? (
                                                <Text slot="micro" tone={rem > 0 ? "success" : (liveQ?.qQueue ?? 0) > 0 ? "warning" : "error"} weight="semibold">
                                                  {i18nRich("pages.zhjwxk.courses.e371bb0c700d", {
                                                    qRemaining: rem,
                                                    qCapacity: cap,
                                                    value: (liveQ?.qQueue ?? 0) > 0 ? i18n("pages.zhjwxk.courses.a1065b209234", { qQueue: String(liveQ?.qQueue ?? 0) }) : "",
                                                  })}
                                                </Text>
                                              ) : null
                                            ) : (
                                              <>
                                                {occ.cap > 0 ? (
                                                  <Text slot="micro" tone={vc ? levelTone(vc.level) : "faint"} weight="semibold">
                                                    {occ.applied}/{occ.cap}{vcLabel ? ` · ${vcLabel}` : ""}
                                                  </Text>
                                                ) : cap > 0 ? (
                                                  <Text slot="micro" tone={rem > 0 ? "success" : "error"}>
                                                    {i18n("pages.zhjwxk.courses.e5e83906ac41", { remaining: `${rem}/${cap}` })}
                                                  </Text>
                                                ) : null}
                                                {p3 && p3.prob >= 0 ? (
                                                  <Tag tone={probTone(p3.prob) === "faint" ? "neutral" : probTone(p3.prob) as "success" | "warning" | "error"}>
                                                    {i18n("pages.zhjwxk.courses.probMatrixColZ3")} {p3.percentLabel} ({p3.ratioLabel})
                                                  </Tag>
                                                ) : null}
                                                {p1 && p1.prob >= 0 && p3 && p3.prob < 0.99 && p1.prob > p3.prob ? (
                                                  <Tag tone={probTone(p1.prob) === "faint" ? "neutral" : probTone(p1.prob) as "success" | "warning" | "error"}>
                                                    {i18n("pages.zhjwxk.courses.probMatrixColZ1")} {p1.percentLabel}
                                                  </Tag>
                                                ) : null}
                                                {volBrief ? <Text slot="micro" tone="faint">{volBrief}</Text> : null}
                                              </>
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                      <div className="xk-plan-sec-right">
                                        {secReview ? (
                                          <Btn variant="ghost" size="sm" onClick={() => openReviews({ code: r.c.code, seq: r.c.seq, name: r.name, teacher: r.teacher })}>
                                            {secReview}
                                          </Btn>
                                        ) : null}
                                        {r.teacherId ? (
                                          <Btn variant="ghost" size="sm" onClick={() => openDetail(r.c.code, r.teacherId)}>
                                            {i18n("pages.zhjwxk.courses.8131eafd0239")}
                                          </Btn>
                                        ) : null}
                                        <Btn
                                          variant={inStage ? "tonal" : "outline"}
                                          size="sm"
                                          onClick={() => {
                                            if (inStage) wb.removeFromStage(r.c.code, r.c.seq);
                                            else wb.addToStage(r, secFlag, 3);
                                          }}
                                        >
                                          {inStage ? i18n("pages.zhjwxk.courses.847d376afd41") : i18n("pages.zhjwxk.courses.e57b6dbedea3")}
                                        </Btn>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })
      )}
    </Stack>
  );
}
let setPresetGroupChip: ((v: string) => void) | null = null;

/* ══════════ 课程卡：四段秩序化排版 ══════════ */
function PickCard({ wb, r, i, picks, setPicks, highlight, favorite, onFavorite }: {
  favorite?: boolean; onFavorite?: () => void;
  wb: ReturnType<typeof useXkWorkbench>; r: XkRow; i: number;
  picks: Record<string, { flag: XkFlag; zy: number }>;
  setPicks: (f: (m: Record<string, { flag: XkFlag; zy: number }>) => Record<string, { flag: XkFlag; zy: number }>) => void;
  highlight: boolean;
}) {
  const uiLocale = useUiLocale();

  const { navigate } = useApp();
  const key = r.key;
  const inStage = wb.stageCart.some((s) => s.code === r.c.code && String(s.seq || "0") === String(r.c.seq || "0"));
  const pick = picks[key] ?? { flag: allowedFlags(r.flag)[0]!, zy: 3 };
  const cap = r.vol?.capacity || r.c.capacity || 0;
  const applied = r.vol?.applied ?? 0;
  const priorityProb = !wb.phase && !isSportsCourse(r) ? calcProb(cap, r.vol, "rx", 0) : null;
  const prob = r.selected
    ? itemProb(wb, r.c.code, r.c.seq, r.sel?.priorityVolunteer ? "rx" : r.flag, r.sel?.priorityVolunteer ? 0 : r.zy || 3)
    : itemProb(wb, r.c.code, r.c.seq, pick.flag, pick.zy);
  const confs = findPreviewConflicts({ code: r.c.code, seq: r.c.seq, time: r.time, note: r.note, name: r.name }, wb.previewIndex);
  const q = r.q ?? (wb.phase ? { qRemaining: r.c.remaining, qCapacity: r.c.capacity, qQueue: 0 } : undefined);
  const state = r.selected ? "selected" : r.isCandidate ? "candidate" : wb.phase && q && q.qRemaining === 0 && q.qQueue === 0 ? "full" : "available";
  const remainingShown = wb.phase ? (q?.qRemaining ?? r.c.remaining) : r.c.remaining;
  const capacityShown = wb.phase ? (q?.qCapacity ?? r.c.capacity) : cap;
  const reviewLabel = tbBadge(r);

  const featureTags = useMemo(() => {
    const canon = (seg: string): string => {
      if (seg.length < 3) return seg;
      const hit = FEATURES.map(([v]) => v).filter((v) => v.startsWith(seg) && v !== seg).sort((a, b) => a.length - b.length)[0];
      return hit ?? seg;
    };
    return (r.c.feature || "")
      .split(/[;；,，]/)
      .map((t) => t.replace(/[\s.。…·—-]/g, "").trim())
      .filter(Boolean)
      .map(canon);
  }, [r.c.feature]);

  const volSummary = useMemo(() => {
    if (wb.phase || !r.vol) return "";
    const parts: string[] = [];
    if (isSportsCourse(r) && r.vol.volSports && r.vol.volSports !== "0,0,0") {
      const v = fmtVol(r.vol.volSports);
      if (v) parts.push(i18n("pages.zhjwxk.courses.7325240aedc4", { v: String(v) }));
    } else {
      if (r.vol.volRequired && r.vol.volRequired !== "0,0,0") { const v = fmtVol(r.vol.volRequired); if (v) parts.push(i18n("pages.zhjwxk.courses.c7acb7331269", { v: String(v) })); }
      if (r.vol.volElective && r.vol.volElective !== "0,0,0") { const v = fmtVol(r.vol.volElective); if (v) parts.push(i18n("pages.zhjwxk.courses.cd80acb3d16b", { v: String(v) })); }
      if (r.vol.volOptional && r.vol.volOptional !== "0,0,0") { const v = fmtVol(r.vol.volOptional); if (v) parts.push(i18n("pages.zhjwxk.courses.4b1d2df912f5", { v: String(v) })); }
    }
    return parts.join(" · ");
  }, [uiLocale, wb.phase, r]);

  return (
    <div
      className="row xk-course-row"
      data-xk-row={r.key}
      style={{ animationDelay: `${Math.min(i, 20) * 20}ms`, ...(highlight ? { outline: "2px solid var(--accent)" } : {}) }}
    >
      <div className="row-main xk-card-shell">
        {/* ① 顶栏：课名 + 学分 + 课号课序 ｜ 右侧状态与余量胶囊 */}
        <div className="xk-card-top">
          <div className="xk-card-title-group">
            {onFavorite && <Btn size="sm" variant="ghost" aria-pressed={favorite}
              aria-label={i18n("pages.zhjwxk.courses.favoriteSection")} onClick={onFavorite}>{favorite ? "★" : "☆"}</Btn>}

            {(() => {
              const o = originOf(r.c.code);
              return o ? <Tag tone={ORIGIN_TONE[o]}>{labelForId(o)}</Tag> : null;
            })()}
            <span className="xk-course-name">{r.name}</span>
            {r.credits ? <Tag>{i18nRich("pages.zhjwxk.courses.2cb6ebd1ab1f", { credits: r.credits })}</Tag> : null}
            <Text mono slot="micro" tone="faint">
              {r.c.code}{r.c.seq && r.c.seq !== "0" ? `-${r.c.seq}` : ""}
            </Text>
            {r.tongshiGroup && <Tag tone="info">{r.tongshiGroup}</Tag>}
          </div>
          <div className="xk-card-status">
            {capacityShown > 0 ? (
              <Tag tone={wb.phase && q ? (q.qRemaining > 0 ? "success" : q.qQueue > 0 ? "warning" : "error") : (heatTone(applied, cap) ?? "neutral")}>
                {i18n("pages.zhjwxk.courses.628a729f6d7c")} {remainingShown}/{capacityShown}
              </Tag>
            ) : null}
            <Chip size="sm" tone={r.selected ? "success" : r.isCandidate ? "warning" : state === "full" ? "error" : "neutral"}>
              {r.selected
                ? i18n("pages.zhjwxk.courses.aa21e6887117", { value: String(r.zy ? i18n("pages.zhjwxk.courses.2ea763bbee3e", { zy: String(r.zy) }) : "") })
                : r.isCandidate
                  ? (r.cand?.myPos ? i18n("pages.zhjwxk.courses.4d4f91afcd66", { myPos: String(r.cand.myPos) }) : i18n("pages.zhjwxk.courses.64af28c77281"))
                  : state === "full"
                    ? i18n("pages.zhjwxk.courses.0ba6b11d9de0")
                    : r.available
                      ? i18n("pages.zhjwxk.courses.537352400c49")
                      : i18n("pages.zhjwxk.courses.0ba6b11d9de0")}
            </Chip>
          </div>
        </div>

        {/* ② 核心事实行（固定顺序：教师 → 时间 → 院系 → 课程特色） */}
        <div className="xk-card-facts xk-course-meta">
          {r.teacher && !/^\d{1,3}$/.test(r.teacher) ? <Text as="b" slot="label" weight="semibold" nowrap>{r.teacher}</Text> : null}
          {r.time ? <Chip size="sm" tone="brand">{r.time}</Chip> : null}
          {r.c.department ? <Text slot="micro" tone="faint">{r.c.department}</Text> : null}
          {featureTags.map((t) => <Tag key={t}>{t}</Tag>)}
        </div>

        {confs.length ? (
          <div className="xk-conflict-strip">
            <Text slot="micro" tone="error">
              {i18nRich("pages.zhjwxk.courses.06f610639057", { value: confs.slice(0, 3).map((c) => `${dayName(c.day)} ${SLOT_NAMES[c.slot - 1] ?? ""} ${c.b}`).join(" · ") })}
            </Text>
          </div>
        ) : null}

        {(() => {
          const o = originOf(r.c.code);
          if (!o || clockRangesOf(r.c.note, r.time).length > 0) return null;
          return (
            <Inline gap={2} vAlign="center" wrap>
              <Text slot="micro" tone="warning">{i18nRich("pages.zhjwxk.courses.4583bde5e031", { o: labelForId(o) })}</Text>
              <Btn variant="outline" size="sm" onClick={() => navigate("info", { infoNewsQuery: o === "北大研" ? "北京大学 研究生" : "北京大学 北京外国语大学" })}>
                {i18nRich("pages.zhjwxk.courses.3cd7d874f722", { value: o === "北大研" ? i18n("pages.zhjwxk.courses.44a94cb2b71a") : i18n("pages.zhjwxk.courses.06ac33331166") })}
              </Btn>
            </Inline>
          );
        })()}

        {/* ③ 结构化双栏：左侧简介/评价/说明 ｜ 右侧容量条与对齐概率矩阵 */}
        <div className="xk-course-content">
          <Stack gap={2} className="xk-course-description">
            {(r.teacherId || reviewLabel) ? (
              <Inline gap={1} wrap>
                {r.teacherId ? <Btn variant="outline" size="sm" onClick={() => openDetail(r.c.code, r.teacherId)}>{i18n("pages.zhjwxk.courses.8131eafd0239")}</Btn> : null}
                {reviewLabel ? (
                  <Btn variant="outline" size="sm" onClick={() => openReviews({ code: r.c.code, seq: r.c.seq, name: r.name, teacher: r.teacher })}>{reviewLabel}</Btn>
                ) : null}
              </Inline>
            ) : null}
            {r.c.note ? (
              <div className="xk-course-note">
                <Text slot="micro">
                  <Text as="b" slot="micro" tone="brand" weight="semibold">{i18n("pages.zhjwxk.courses.6ad41e5d286b")}</Text>
                  {" "}
                  {r.c.note}
                </Text>
              </div>
            ) : null}
          </Stack>

          <Stack gap={1} className="xk-course-statistics">
            {(() => {
              if (wb.phase) {
                if (!q || !q.qCapacity) return null;
                const used = Math.max(0, q.qCapacity - q.qRemaining);
                const pct = Math.min(100, Math.round((used / q.qCapacity) * 100));
                const tone = q.qRemaining > 0 ? "success" : q.qQueue > 0 ? "warning" : "error";
                return (
                  <Inline gap={2}>
                    <Grow><Progress value={pct / 100} tone={tone} size="sm" /></Grow>
                    <Text slot="micro" tone={tone} weight="semibold" nowrap>
                      {i18nRich("pages.zhjwxk.courses.e371bb0c700d", { qRemaining: q.qRemaining, qCapacity: q.qCapacity, value: q.qQueue > 0 ? i18n("pages.zhjwxk.courses.a1065b209234", { qQueue: String(q.qQueue) }) : "" })}
                    </Text>
                  </Inline>
                );
              }
              const occ = occupancyOf({ capacity: r.c.capacity, remaining: r.c.remaining, vol: r.vol }, wb.phase);
              if (!occ.cap) return null;
              const vc = volColor(occ.applied, occ.cap);
              const tone = levelTone(vc.level);
              const barTone = vc.level === "unknown" ? "accent" as const : (tone === "faint" ? "accent" : tone) as "accent" | "success" | "warning" | "error";
              const label = vc.level === "easy" ? i18n("pages.zhjwxk.courses.8490de9e4f0a") : vc.level === "medium" ? i18n("pages.zhjwxk.courses.5ca6cb21cd29") : vc.level === "hard" ? i18n("pages.zhjwxk.courses.135fef5e1db6") : "";
              return (
                <Inline gap={2}>
                  <Grow><Progress value={vc.pct / 100} tone={barTone} size="sm" /></Grow>
                  <Text slot="micro" tone={tone} nowrap>{occ.applied}/{occ.cap}{label ? ` · ${label}` : ""}</Text>
                </Inline>
              );
            })()}
            {volSummary ? <Text slot="micro" tone="faint">{volSummary}</Text> : null}
            {priorityProb && priorityProb.prob >= 0 ? <Text slot="micro" tone={probTone(priorityProb.prob)}>
              {i18n("pages.zhjwxk.courses.priorityVolunteer")} · {priorityProb.percentLabel} ({priorityProb.ratioLabel})
            </Text> : null}
            {!wb.phase ? (
              <div className="xk-prob-matrix">
                <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.probMatrixColAttr")}</Text>
                <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.probMatrixColZ1")}</Text>
                <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.probMatrixColZ2")}</Text>
                <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.probMatrixColZ3")}</Text>
                {fullProbGrid(cap, r.vol, isSportsCourse(r)).map((row) => (
                  <div key={row.flag} style={{ display: "contents" }}>
                    <Text slot="micro" tone="faint">{FLAG_LABELS[row.flag]}</Text>
                    {row.cells.map((p, zi) => (
                      <span key={zi} className="xk-prob-cell" data-current={r.selected && row.flag === r.flag && r.zy === zi + 1} title={p.prob >= 0 && p.ratioLabel ? `${p.label} · ${p.ratioLabel}` : p.label}>
                        <Text slot="micro" tone={probTone(p.prob)} weight={p.prob >= 0 ? "semibold" : "regular"}>
                          {p.label}
                        </Text>
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
          </Stack>
        </div>

        {/* ④ 底部专用操作栏：左志愿配置 ｜ 右暂存与选退操作 */}
        <div className="xk-course-controls">
          {state === "selected" ? (
            <>
              <div className="xk-controls-left">
                <OfficialVolunteer wb={wb} row={r} />
                {!wb.phase && prob.probNum >= 0 ? <Text slot="micro" tone={probTone(prob.probNum)}>{prob.prob}</Text> : null}
              </div>
              <div className="xk-controls-right">
                <Btn
                  variant={inStage ? "tonal" : "outline"}
                  size="sm"
                  onClick={() => (inStage ? wb.removeFromStage(r.c.code, r.c.seq) : wb.addToStage(r, r.flag, r.zy || 3))}
                >
                  {inStage ? i18n("pages.zhjwxk.courses.847d376afd41") : i18n("pages.zhjwxk.courses.e57b6dbedea3")}
                </Btn>
                <Btn
                  variant="outline"
                  size="sm"
                  disabled={wb.busy !== null || r.sel?.withdrawLocked}
                  onClick={() => void (async () => { if (!r.sel?.withdrawLocked && await confirmDanger(i18nMsg("pages.zhjwxk.courses.5b1ff08354a0", { name: String(r.name), code: String(r.c.code), value: String(r.c.seq || "0") }), DROP_CONFIRM)) await wb.drop(r.c.code, r.c.seq, false); })()}
                >
                  {r.sel?.withdrawLocked ? i18n("pages.zhjwxk.courses.withdrawLocked") : i18n("pages.zhjwxk.courses.639c677f0c52")}
                </Btn>
              </div>
            </>
          ) : state === "candidate" ? (
            <>
              <div className="xk-controls-left">
                <Text slot="label" tone="warning">
                  {r.cand ? (r.cand.myPos ? i18n("pages.zhjwxk.courses.519d719dc036", { myPos: String(r.cand.myPos), queueTotal: String(r.cand.queueTotal) }) : i18n("pages.zhjwxk.courses.def2a886248f")) : i18n("pages.zhjwxk.courses.def2a886248f")}
                </Text>
              </div>
              <div className="xk-controls-right">
                <Btn variant="outline" size="sm" disabled={wb.busy !== null} onClick={() => void wb.drop(r.c.code, r.c.seq, true)}>
                  {i18n("pages.zhjwxk.courses.2f9daa828907")}
                </Btn>
              </div>
            </>
          ) : (
            <>
              <div className="xk-controls-left">
                <Select size="sm" value={pick.flag} disabled={wb.busy !== null} onChange={(value) => setPicks((m) => ({ ...m, [key]: { ...pick, flag: value as XkFlag } }))}>
                  {allowedFlags(pick.flag).map((f) => <option key={f} value={f}>{FLAG_LABELS[f]}</option>)}
                </Select>
                {!wb.phase ? (
                  <Select size="sm" value={String(pick.zy)} disabled={wb.busy !== null} onChange={(value) => setPicks((m) => ({ ...m, [key]: { ...pick, zy: Number(value) } }))}>
                    {[3, 2, 1].map((z) => <option key={z} value={z}>{i18nRich("pages.zhjwxk.courses.b2af275db60a", { z: z })}</option>)}
                  </Select>
                ) : null}
                {!wb.phase ? <Text slot="micro" tone={probTone(prob.probNum)} weight="semibold">{prob.prob}</Text> : null}
              </div>
              <div className="xk-controls-right">
                <Btn
                  variant={inStage ? "tonal" : "outline"}
                  size="sm"
                  onClick={() => (inStage ? wb.removeFromStage(r.c.code, r.c.seq) : wb.addToStage(r, pick.flag, pick.zy))}
                >
                  {inStage ? i18n("pages.zhjwxk.courses.847d376afd41") : i18n("pages.zhjwxk.courses.e57b6dbedea3")}
                </Btn>
                <Btn variant="solid" size="sm" disabled={wb.busy !== null} onClick={() => void wb.submit(r.c.code, r.c.seq, pick.zy, pick.flag)}>
                  {wb.busy === `submit-${r.c.code}-${r.c.seq}` ? i18n("pages.zhjwxk.courses.18931020ad52") : state === "full" ? i18n("pages.zhjwxk.courses.2e486022e4f8") : i18n("pages.zhjwxk.courses.fd17d86dd268")}
                </Btn>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ══════════ 右栏 ①：清爽课表预览（支持已选 / 暂存箱 / 草稿 / 算法方案叠加预览）══════════ */
function PreviewSection({
  wb,
  comboPreview,
  onExitComboPreview,
}: {
  wb: ReturnType<typeof useXkWorkbench>;
  comboPreview: StageComboSolution | null;
  onExitComboPreview: () => void;
}) {
  const uiLocale = useUiLocale();

  const [mOpen, setMOpen] = useState(false);
  const [mName, setMName] = useState("");
  const [mDay, setMDay] = useState("1");
  // 默认值必须是真实选项值（19:20/20:55 非半小时刻度曾致 select 视觉回落 08:00/08:30 而 state 不变——实测事故）
  const [mBegin, setMBegin] = useState("08:00");
  const [mEnd, setMEnd] = useState("08:30");
  const mode = wb.previewMode;
  const selectedSections = new Map(wb.courses.filter(row => row.selected)
    .map(row => [row.c.code + "_" + normSeq(row.c.seq), row]));

  const courses = useMemo<Array<{ name: string; teacher?: string; code: string; seq: string; time: string; note: string; credits: number; zy: number; manual?: boolean; id?: string; flag?: XkFlag; typeCode?: string; isCandidate?: boolean; cand?: boolean; fromCombo?: boolean }>>(() => {
    if (comboPreview) {
      const sel = wb.courses.filter((r) => r.selected).map((r) => ({
        name: r.name, teacher: r.teacher, code: r.c.code, seq: r.c.seq || "0", time: r.time, note: r.c.note ?? "",
        credits: r.credits, zy: r.zy, typeCode: r.sel?.typeCode, isCandidate: false,
      }));
      const selCodes = new Set(sel.map((s) => s.code));
      const added = comboPreview.courses
        .filter((c) => !selCodes.has(c.code))
        .map((c) => ({
          name: c.name, teacher: c.teacher, code: c.code, seq: c.seq || "0", time: c.time, note: c.note ?? "",
          credits: c.credits, zy: c.zy ?? 3, flag: c.flag, fromCombo: true,
        }));
      return [...sel, ...added];
    }
    if (mode === "selected") {
      return [
        ...wb.courses.filter((r) => r.selected).map((r) => ({
          name: r.name, teacher: r.teacher, code: r.c.code, seq: r.c.seq || "0", time: r.time, note: r.c.note ?? "",
          credits: r.credits, zy: r.zy, typeCode: r.sel?.typeCode, isCandidate: false,
        })),
        ...wb.candidates.map((x) => {
          const cat = wb.courses.find((r) => r.c.code === x.code);
          const time = parseTimeSlots(x.time).length ? x.time : cat?.time && parseTimeSlots(cat.time).length ? cat.time : x.time;
          return { name: x.name, teacher: x.teacher || cat?.teacher || undefined, code: x.code, seq: x.seq || "0", time, note: "", credits: 0, zy: 0, isCandidate: true, cand: true };
        }),
      ];
    }
    const noteOf = (x: { code: string; seq: string; note?: string }): string =>
      x.note ?? wb.courses.find((y) => y.c.code === x.code && String(y.c.seq || "0") === String(x.seq || "0"))?.c.note ?? "";
    const timeOf = (x: { code: string; seq: string; time?: string }): string =>
      x.time && parseTimeSlots(x.time).length ? x.time : wb.courses.find((y) => y.c.code === x.code && String(y.c.seq || "0") === String(x.seq || "0"))?.time || x.time || "";
    if (mode === "stage") return wb.stageCart.map((x) => ({ name: x.name, teacher: x.teacher, code: x.code, seq: x.seq || "0", time: timeOf(x), note: noteOf(x), credits: x.credits, zy: x.zy, flag: x.flag }));
    return (wb.savedDrafts[wb.previewDraftIdx]?.courses ?? []).map((x) => ({ name: x.name, teacher: x.teacher, code: x.code, seq: x.seq || "0", time: timeOf(x), note: noteOf(x), credits: x.credits, zy: x.zy, flag: x.flag }));
  }, [uiLocale, mode, wb, comboPreview]);

  const { placed, undet, conflictCount } = useMemo(() => {
    type PreviewTone = "success" | "warning" | "error";
    type PvBlock = {
      key: string;
      day: number;
      begin: number;
      end: number;
      courseName: string;
      teacher: string;
      label: string;
      cand: boolean;
      manual: boolean;
      fromCombo: boolean;
      isClock: boolean;
      statusLabel?: string;
      tone?: PreviewTone;
      id?: string;
      code?: string;
      seq?: string;
      tag?: string;
    };
    const blocks = new Map<string, PvBlock>();
    const undet: Array<{ lbl: string; code: string; seq: string; credits: number; statusLabel?: string }> = [];
    type PvCourse = { name: string; teacher?: string; code: string; seq: string; time: string; note: string; credits: number; zy: number; manual?: boolean; id?: string; flag?: XkFlag; typeCode?: string; begin?: string; end?: string; day?: number; cand?: boolean; fromCombo?: boolean };
    const all: PvCourse[] = [
      ...courses,
      ...wb.manualEvents.map((e): PvCourse => ({ name: e.name, teacher: undefined, code: e.code, seq: e.seq, time: e.time, note: "", credits: e.credits, zy: 0, manual: true, id: e.id, begin: e.begin, end: e.end, day: e.day })),
    ];
    const sectionKey = (code: string, seq: string) => code + "_" + normSeq(seq);
    const rows = new Map(wb.courses.map((r) => [sectionKey(r.c.code, r.c.seq), r]));
    const candidates = new Map(wb.candidates.map((c) => [sectionKey(c.code, c.seq), c]));
    const statusOf = (c: PvCourse): { tone?: PreviewTone; label?: string } => {
      if (c.manual) return { label: i18n("pages.zhjwxk.courses.c0aa76aebce6") };
      const key = sectionKey(c.code, c.seq);
      const row = rows.get(key);
      const noData = { tone: "warning", label: i18n("pages.zhjwxk.courses.ab9ba6d10394") } as const;
      const cand = candidates.get(key);
      if (c.cand || (cand && !row?.selected)) {
        return {
          tone: "warning",
          label: cand?.myPos
            ? i18n("pages.zhjwxk.courses.1a01e52411e2", { myPos: String(cand.myPos), queueTotal: String(cand.queueTotal) })
            : i18n("pages.zhjwxk.courses.64af28c77281"),
        };
      }
      if (wb.phase) {
        if (row?.selected || (mode === "selected" && !c.fromCombo)) {
          return { tone: "success", label: i18n("pages.zhjwxk.courses.7ecf1cde6486") };
        }
        const qd = wb.queueMap[c.code + "_" + (c.seq || "0")] ?? wb.queueMap[key] ?? row?.q;
        const catalog = row?.c;
        const remaining = qd?.qRemaining ?? (catalog && !catalog.partial && catalog.capacity > 0 ? catalog.remaining : undefined);
        if (remaining !== undefined && Number.isFinite(remaining) && remaining > 0) {
          return { tone: "success", label: i18n("pages.zhjwxk.courses.fab993c6ff6f", { qRemaining: String(remaining) }) };
        }
        if (qd && qd.qQueue > 0) {
          return { tone: "warning", label: i18n("pages.zhjwxk.courses.57273d4232a7", { qQueue: String(qd.qQueue) }) };
        }
        if (remaining === 0) {
          return { tone: "error", label: i18n("pages.zhjwxk.courses.0ba6b11d9de0") };
        }
        return noData;
      }
      const actual = mode === "selected" && !c.fromCombo ? row?.sel : undefined;
      const flag = actual?.priorityVolunteer ? "rx" : c.flag ?? (c.typeCode ? typeCodeToFlag(c.typeCode) : row?.flag);
      if (!flag) return noData;
      const vol = matchVolRow(wb.volMap, c.code, c.seq) ?? row?.vol;
      const p = calcProb(vol?.capacity || 0, vol, flag, actual?.priorityVolunteer ? 0 : c.zy || 3);
      const tone = probTone(p.prob);
      return tone === "faint" ? noData : { tone, label: p.percentLabel || p.label };
    };
    const addBlock = (block: PvBlock) => {
      const existing = blocks.get(block.key);
      if (existing?.tag && block.tag) {
        existing.tag = [...new Set([...existing.tag.split(" / "), block.tag])].join(" / ");
        return;
      }
      blocks.set(block.key, block);
    };
    for (const c of all) {
      const lbl = (c.cand ? i18n("pages.zhjwxk.courses.fa33afcd5d0c") : "") + (c.teacher ? `${c.name}(${c.teacher})` : c.name);
      const { tone, label: statusLabel } = statusOf(c);
      const mk = (day: number, begin: number, end: number, isClock = false): PvBlock => ({
        key: `${sectionKey(c.code, c.seq)}_${day}_${begin}_${end}`,
        day,
        begin,
        end,
        courseName: c.name,
        teacher: c.teacher || "",
        label: lbl,
        cand: Boolean(c.cand),
        manual: Boolean(c.manual),
        fromCombo: Boolean(c.fromCombo),
        isClock,
        statusLabel,
        tone,
        id: c.id,
        code: c.code,
        seq: c.seq,
      });
      let n = 0;
      for (const { day, slot } of parseTimeSlots(c.time)) {
        const range = XK_SLOT_RANGE[slot - 1];
        if (!range) continue;
        addBlock(mk(day, range[0], range[1]));
        n += 1;
      }
      if (n === 0 && c.manual && c.begin && c.end && c.day && pvToMin(c.begin) < pvToMin(c.end)) {
        addBlock(mk(c.day, pvToMin(c.begin), pvToMin(c.end), true));
        n += 1;
      }
      if (n === 0) {
        for (const cr of clockRangesOf(c.note, c.time)) {
          addBlock({ ...mk(cr.day, cr.begin, cr.end, true), tag: cr.tag });
          n += 1;
        }
      }
      if (n === 0 && !c.manual) undet.push({ lbl, code: c.code, seq: c.seq || "0", credits: c.credits || 0, statusLabel });
    }
    const raw = [...blocks.values()];
    const lanesOf = new Map<string, { lane: number; lanes: number }>();
    let overlaps = 0;
    for (let day = 1; day <= 7; day++) {
      const list = raw.filter((b) => b.day === day).sort((a, b) => a.begin - b.begin || a.end - b.end);
      let cluster: typeof list = [];
      let clusterEnd = -1;
      const flush = (): void => {
        const ends: number[] = [];
        for (const b of cluster) {
          let lane = ends.findIndex((le) => le <= b.begin);
          if (lane === -1) { lane = ends.length; ends.push(b.end); }
          else ends[lane] = b.end;
          lanesOf.set(b.key, { lane, lanes: ends.length });
        }
        if (ends.length > 1) overlaps += ends.length - 1;
        for (const b of cluster) {
          const e = lanesOf.get(b.key);
          if (e) lanesOf.set(b.key, { lane: e.lane, lanes: ends.length });
        }
        cluster = [];
        clusterEnd = -1;
      };
      for (const b of list) {
        if (cluster.length && b.begin >= clusterEnd) flush();
        cluster.push(b);
        clusterEnd = Math.max(clusterEnd, b.end);
      }
      flush();
    }
    const placed = raw.map((b) => ({ ...b, ...(lanesOf.get(b.key) ?? { lane: 0, lanes: 1 }) }));
    return { placed, undet, conflictCount: overlaps };
  }, [uiLocale, courses, mode, wb.phase, wb.queueMap, wb.candidates, wb.manualEvents, wb.courses, wb.volMap]);

  const removeItem = async (code: string, seq: string): Promise<void> => {
    if (comboPreview) return;
    if (mode === "selected") {
      const c = wb.courses.find(x => x.c.code === code && normSeq(x.c.seq) === normSeq(seq));
      if (c?.sel?.withdrawLocked) return;
      const name = c?.name || code;
      if (!(await confirmDanger(i18nMsg("pages.zhjwxk.courses.5b1ff08354a0", { name: String(name), code: String(code), value: String(seq || "0") }), DROP_CONFIRM))) return;
      await wb.drop(code, seq, false);
    } else if (mode === "stage") {
      const x = wb.stageCart.find((y) => y.code === code && String(y.seq || "0") === String(seq || "0"));
      if (!(await confirmOk(i18nMsg("pages.zhjwxk.courses.989a65fefd6f", { value: String(x?.name || code) })))) return;
      wb.removeFromStage(code, seq);
    } else {
      const d = wb.savedDrafts[wb.previewDraftIdx];
      if (!d) return;
      const x = d.courses.find((y) => y.code === code && String(y.seq || "0") === String(seq || "0"));
      if (!(await confirmOk(i18nMsg("pages.zhjwxk.courses.ed67b28e1e78", { value: String(x?.name || code) })))) return;
      wb.removeFromDraft(wb.previewDraftIdx, code, seq);
    }
  };

  const cr = courses.reduce((a, c) => a + (c.credits || 0), 0);
  const axisStart = Math.min(PV_AXIS_BEGIN, ...placed.map(block => Math.floor(block.begin / 60) * 60));
  const axisEnd = Math.max(PV_AXIS_END, ...placed.map(block => Math.ceil(block.end / 60) * 60));
  const pvY = (minute: number) => (minute - axisStart) * PV_PX_PER_MIN;
  const canvasH = pvY(axisEnd) + 8;
  const hours = Array.from({ length: (axisEnd - axisStart) / 60 + 1 }, (_, index) => axisStart + index * 60);
  const todayIdx = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(
    new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "Asia/Shanghai" }).format(new Date()),
  );
  const dayHeaders = [
    i18n("pages.zhjwxk.courses.c430f4c12eaa"),
    i18n("pages.zhjwxk.courses.d1378a68e620"),
    i18n("pages.zhjwxk.courses.2961168962be"),
    i18n("pages.zhjwxk.courses.e9d3b01a5a00"),
    i18n("pages.zhjwxk.courses.572388f3b096"),
    i18n("pages.zhjwxk.courses.f9aa11dbb15c"),
    i18n("pages.zhjwxk.courses.ee239f394329"),
  ];
  const [hideWeekends, setHideWeekends] = useState(() => localStorage.getItem("onethu.xk.hideWeekends") === "1");
  const dayCols = hideWeekends ? 5 : 7;
  const visibleDays = dayHeaders.slice(0, dayCols);

  const switchMode = (next: "selected" | "stage" | "draft", idx = 0): void => {
    onExitComboPreview();
    wb.setPreview(next, idx);
  };

  return (
    <OGCard pad="sm">
      {/* 顶行：标题 + 门数/学分 ｜ 右侧 3 态切换 */}
      <div className="xk-pv-head">
        <div className="xk-pv-title-group">
          <Text slot="label" weight="bold">{i18n("pages.zhjwxk.courses.1bf3158a977b")}</Text>
          <Text slot="micro" tone="faint">
            {i18n("pages.zhjwxk.courses.pvSummaryShort", { count: String(courses.length), credits: String(cr) })}
          </Text>
        </div>
        <div className="xk-pv-seg">
          <Btn size="sm" variant="ghost" aria-pressed={hideWeekends} onClick={() => {
            localStorage.setItem("onethu.xk.hideWeekends", hideWeekends ? "0" : "1");
            setHideWeekends(!hideWeekends);
          }}>{hideWeekends ? i18n("pages.zhjwxk.courses.showWeekends") : i18n("pages.zhjwxk.courses.hideWeekends")}</Btn>
          <Btn size="sm" variant={!comboPreview && mode === "selected" ? "tonal" : "ghost"} onClick={() => switchMode("selected")}>
            {i18n("pages.zhjwxk.courses.6266b6f08df5")}
          </Btn>
          <Btn size="sm" variant={!comboPreview && mode === "stage" ? "tonal" : "ghost"} onClick={() => switchMode("stage")}>
            {i18n("pages.zhjwxk.courses.24f0b1d35bb6")}
          </Btn>
          {wb.savedDrafts.length > 0 ? (
            <Btn size="sm" variant={!comboPreview && mode === "draft" ? "tonal" : "ghost"} onClick={() => switchMode("draft", Math.min(wb.previewDraftIdx, wb.savedDrafts.length - 1))}>
              {i18n("pages.zhjwxk.courses.deckDrafts", { count: String(wb.savedDrafts.length) })}
            </Btn>
          ) : null}
        </div>
      </div>

      {/* 算法方案叠加预览横幅 */}
      {comboPreview ? (
        <div className="xk-pv-combo-banner">
          <Text slot="label" weight="semibold">
            {i18n("pages.zhjwxk.courses.pvComboBanner", { rank: String(comboPreview.rank), credits: String(comboPreview.addedCredits) })}
          </Text>
          <Btn variant="outline" size="sm" onClick={onExitComboPreview}>
            {i18n("pages.zhjwxk.courses.pvComboExit")}
          </Btn>
        </div>
      ) : null}

      {/* 次级控制行：草稿下拉 / 冲突状态 / 添加占用 */}
      <div className="xk-pv-bar">
        <div className="xk-pv-bar-left">
          {!comboPreview && mode === "draft" && wb.savedDrafts.length > 0 ? (
            <Select
              size="sm"
              value={String(wb.previewDraftIdx)}
              onChange={(v) => switchMode("draft", Number(v))}
            >
              {wb.savedDrafts.map((d, i) => (
                <option key={i} value={String(i)}>{d.name}</option>
              ))}
            </Select>
          ) : null}
          {courses.length > 0 ? (
            <Tag tone={conflictCount > 0 ? "error" : "success"}>
              {conflictCount > 0
                ? i18n("pages.zhjwxk.courses.pvConflictCount", { count: String(conflictCount) })
                : i18n("pages.zhjwxk.courses.pvNoConflict")}
            </Tag>
          ) : null}
        </div>
        <div className="xk-pv-bar-right">
          <Btn variant={mOpen ? "tonal" : "outline"} size="sm" onClick={() => setMOpen((v) => !v)}>
            {i18n("pages.zhjwxk.courses.c4c21f2c783f")}
          </Btn>
        </div>
      </div>

      {!courses.length && !wb.manualEvents.length ? (
        <Text slot="label" tone="faint">{i18n("pages.zhjwxk.courses.1f5350ec49f1")}</Text>
      ) : (
        <div className="xk-pv-board" tabIndex={0} role="region" aria-label={i18n("pages.zhjwxk.courses.weekTimelineLabel")}>
          <div className="xk-pv-sheet">
            <div className="xk-pv-weekdays">
              <div className="xk-pv-head-gutter" />
              <div className="xk-pv-day-strip" style={{ gridTemplateColumns: `repeat(${dayCols}, minmax(0, 1fr))` }}>
                {visibleDays.map((name, i) => (
                  <div key={name} className={"xk-pv-day-cell" + (i === todayIdx ? " is-today" : "")}>{name}</div>
                ))}
              </div>
            </div>
            <div className="xk-pv-body">
              <div className="xk-pv-gutter" style={{ height: canvasH }}>
                {hours.map((m) => (
                  <span key={m} className="xk-pv-gutter-label" style={{ top: Math.max(2, pvY(m) - 6) }}>
                    {pvHm(m)}
                  </span>
                ))}
              </div>
              <div className="xk-pv-canvas" style={{ height: canvasH }}>
                {Array.from({ length: dayCols }, (_, day) => (
                  <div
                    key={`col-${day}`}
                    className={"xk-pv-col" + (day === todayIdx ? " is-today" : "")}
                    style={{ left: `${(day * 100) / dayCols}%`, width: `${100 / dayCols}%` }}
                  />
                ))}
                {hours.map((m) => (
                  <div key={`gl-${m}`} className="xk-pv-hline" style={{ top: pvY(m) }} />
                ))}
                {placed.filter(b => b.day <= dayCols).map((b) => {
                  const laneW = 100 / b.lanes;
                  const leftPct = (((b.day - 1) * 100) + b.lane * laneW) / dayCols;
                  const widthPct = laneW / dayCols;
                  const top = pvY(b.begin) + 1;
                  const height = Math.max((b.end - b.begin) * PV_PX_PER_MIN - 3, 24);
                  const compact = height < 43;
                  const timeOrTeacher = b.isClock || b.manual ? `${pvHm(b.begin)}–${pvHm(b.end)}` : b.teacher;
                  const subText = [timeOrTeacher, b.tag].filter(Boolean).join(" · ");
                  const blockTitle = b.cand
                    ? `${i18n("pages.zhjwxk.courses.fa33afcd5d0c")}${b.courseName}`
                    : b.fromCombo
                      ? `✦ ${b.courseName}`
                      : b.courseName;
                  const official = b.code ? selectedSections.get(b.code + "_" + normSeq(b.seq || "")) : undefined;
                  const locked = mode === "selected" && official?.sel?.withdrawLocked;
                  const lockLabel = locked ? i18n("pages.zhjwxk.courses.withdrawLocked") : "";
                  const status = [b.statusLabel, lockLabel].filter(Boolean).join(" · ");
                  const label = `${b.label}（${pvHm(b.begin)}–${pvHm(b.end)}）${status ? " · " + status : ""}`;
                  const lesson = <>
                    <span className="xk-pv-block-title">{blockTitle}</span>
                    {!b.manual && status ? <span className="xk-pv-block-status">{status}</span> : null}
                    {height >= 59 && subText ? <span className="xk-pv-block-sub">{subText}</span> : null}
                  </>;
                  const blockStyle: CSSProperties = {
                    left: `calc(${leftPct}% + 2px)`,
                    width: `calc(${widthPct}% - 4px)`,
                    top,
                    height,
                  };
                  return (
                    <div
                      key={b.key}
                      data-tx="keep"
                      data-tone={b.tone}
                      className={
                        "xk-pv-block"
                        + (compact ? " is-compact" : "")
                        + (b.cand ? " is-cand" : "")
                        + (b.manual ? " is-manual" : "")
                        + (b.lanes > 1 ? " is-conflict" : "")
                        + (b.fromCombo ? " is-combo-new" : "")
                      }
                      title={label}
                      style={blockStyle}
                    >
                      {b.manual || !b.code ? lesson : (
                        <button type="button" className="xk-pv-lesson" aria-label={label} onClick={() => jumpTo(b.code!, "all", b.seq || "")}>
                          {lesson}
                        </button>
                      )}
                      {!comboPreview && !compact && official && <OfficialVolunteer wb={wb} row={official} compact />}
                      {!comboPreview && !locked ? (
                        <span className="xk-pv-rm-wrap">
                          <button
                            className="xk-pv-rm"
                            type="button"
                            aria-label={b.cand ? i18n("pages.zhjwxk.courses.9ea04b6a9425") : i18n("pages.zhjwxk.courses.6135d4159e89")}
                            title={b.cand ? i18n("pages.zhjwxk.courses.9ea04b6a9425") : i18n("pages.zhjwxk.courses.6135d4159e89")}
                            onClick={() => {
                              if (b.manual && b.id) wb.removeManualEvent(b.id);
                              else if (b.cand && b.code && b.seq) void wb.drop(b.code, b.seq, true);
                              else if (b.code && b.seq) void removeItem(b.code, b.seq);
                            }}
                          ><IconX size="sm" /></button>
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 底部清爽信息带：时间未定 & 自定义占用 */}
      {undet.length ? (
        <div className="xk-pv-strip">
          <Text slot="micro" tone="faint">{i18nRich("pages.zhjwxk.courses.f3477d357ef2", { length: undet.length })}</Text>
          {undet.map(u => {
            const key = u.code + "_" + normSeq(u.seq);
            const official = selectedSections.get(key);
            const locked = mode === "selected" && official?.sel?.withdrawLocked;
            const status = [u.statusLabel, locked ? i18n("pages.zhjwxk.courses.withdrawLocked") : ""].filter(Boolean).join(" · ");
            return <span className="xk-official-volunteers" key={key}>
              <Chip size="sm" onClick={locked ? () => jumpTo(u.code, "all", u.seq) : () => void removeItem(u.code, u.seq)}>
                {i18nRich("pages.zhjwxk.courses.f7486a1ba60e", { lbl: u.lbl, credits: u.credits, value: status ? " · " + status : "" })}
              </Chip>
              {official ? <OfficialVolunteer wb={wb} row={official} /> : null}
            </span>;
          })}
        </div>
      ) : null}

      {wb.manualEvents.length ? (
        <div className="xk-pv-strip">
          <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.2ef9b1789eaf")}</Text>
          {wb.manualEvents.map((e) => {
            const slots = parseTimeSlots(e.time || "");
            const when = e.begin && e.end
              ? `${dayHeaders[(e.day ?? 1) - 1]} ${e.begin}–${e.end}`
              : slots.map((x) => i18n("pages.zhjwxk.courses.dc9b0041ffc7", { day: String(x.day), slot: String(x.slot) })).join("、");
            return (
              <span key={e.id} title={i18n("pages.zhjwxk.courses.49b95727fe16")}>
                <Chip size="sm" tone="brand" onRemove={() => wb.removeManualEvent(e.id)}>
                  {e.name}{when ? ` · ${when}` : ""}
                </Chip>
              </span>
            );
          })}
        </div>
      ) : null}

      {/* 添加自定义占用抽屉 */}
      {mOpen ? (
        <div className="xk-manual-drawer">
          <Field label={i18n("pages.zhjwxk.courses.30db88b23b2e")}>
            <Input size="sm" placeholder={i18n("pages.zhjwxk.courses.33fabd4ae4d8")} value={mName} onChange={(value) => setMName(value)} />
          </Field>
          <Inline gap={2}>
            <Grow>
              <Field label={i18n("pages.zhjwxk.courses.c398134d7d1f")}>
                <Select size="sm" value={mDay} onChange={setMDay}>
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{dayHeaders[d - 1]}</option>)}
                </Select>
              </Field>
            </Grow>
            <Grow>
              <Field label={i18n("pages.zhjwxk.courses.d2bb025a2e51")}>
                <Select size="sm" value={mBegin} onChange={setMBegin}>
                  {PV_HALF_HOURS.slice(0, -1).map((m) => <option key={m} value={pvHm(m)}>{pvHm(m)}</option>)}
                </Select>
              </Field>
            </Grow>
            <Grow>
              <Field label={i18n("pages.zhjwxk.courses.c7b24e7997e9")}>
                <Select size="sm" value={mEnd} onChange={setMEnd}>
                  {PV_HALF_HOURS.slice(1).map((m) => <option key={m} value={pvHm(m)}>{pvHm(m)}</option>)}
                </Select>
              </Field>
            </Grow>
          </Inline>
          <Inline gap={2} spread>
            <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.aba7797394c4")}</Text>
            <Btn variant="solid" size="sm" disabled={!(mBegin < mEnd)} onClick={() => { wb.addManualEventRange(mName, Number(mDay), mBegin, mEnd); setMName(""); setMOpen(false); }}>
              {i18n("pages.zhjwxk.courses.54b72e846d49")}
            </Btn>
          </Inline>
        </div>
      ) : null}
    </OGCard>
  );
}

/* ══════════ 右栏 ②：暂存箱 · 机械约束组合 · 草稿（受右栏唯一页签控制）══════════ */
function StageSection({
  wb,
  activeTab,
  onTabChange,
  comboPreview,
  onPreviewCombo,
  onPreviewDraft,
  onAskOh,
}: {
  wb: ReturnType<typeof useXkWorkbench>;
  activeTab: "stage" | "solver" | "drafts";
  onTabChange: (t: "stage" | "solver" | "drafts") => void;
  comboPreview: StageComboSolution | null;
  onPreviewCombo: (sol: StageComboSolution | null, openPreview?: boolean) => void;
  onPreviewDraft: (idx: number) => void;
  onAskOh: (opts?: {
    requiredCodes?: string[];
    constraints?: StageComboConstraints;
    topSolutions?: StageComboSolution[];
    userNote?: string;
  }) => void;
}) {
  const uiLocale = useUiLocale();

  const previewDraftCourses = wb.previewMode === "draft" ? wb.savedDrafts[wb.previewDraftIdx]?.courses : undefined;
  useEffect(() => {
    if (wb.phase) return;
    const pool = [...wb.stageCart, ...(previewDraftCourses ?? [])].map(({ code, seq }) => ({ code, seq: normSeq(seq) }));
    if (!pool.length) return;
    const t = setTimeout(() => void wb.refreshVol(pool), 60);
    return () => clearTimeout(t);
  }, [wb.stageCart, previewDraftCourses, wb.phase, wb.refreshVol]);

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [draftName, setDraftName] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [confirmIdx, setConfirmIdx] = useState(-1);

  /* ── 暂存箱必选锁定 & 机械约束组合状态 ── */
  const [pinnedCodes, setPinnedCodes] = useState<string[]>([]);
  const [minCredits, setMinCredits] = useState("0");
  const [maxCredits, setMaxCredits] = useState("24");
  const [objective, setObjective] = useState<StageComboObjective>("balanced");
  const [respectLocked, setRespectLocked] = useState(true);
  const [avoidEarly, setAvoidEarly] = useState(false);
  const [avoidEvening, setAvoidEvening] = useState(false);
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [freeDays, setFreeDays] = useState<number[]>([]);
  const [ohNote, setOhNote] = useState("");
  const [solverResult, setSolverResult] = useState<StageComboResult | null>(null);

  // 按课号分组暂存箱（同课多班次归为一组，彻底清晰）
  const stageGroups = useMemo(() => {
    const map = new Map<string, { code: string; name: string; credits: number; items: XkStageItem[] }>();
    for (const s of wb.stageCart) {
      const g = map.get(s.code) ?? { code: s.code, name: s.name, credits: s.credits, items: [] };
      g.items.push(s);
      if (!g.credits && s.credits) g.credits = s.credits;
      map.set(s.code, g);
    }
    return [...map.values()];
  }, [wb.stageCart]);

  // 自动清理已移出暂存箱的必选课号
  useEffect(() => {
    const present = new Set(wb.stageCart.map((s) => s.code));
    setPinnedCodes((prev) => {
      const next = prev.filter((c) => present.has(c));
      return next.length === prev.length ? prev : next;
    });
  }, [wb.stageCart]);

  const togglePin = (code: string): void => {
    setPinnedCodes((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  };

  const toggleFreeDay = (d: number): void => {
    setFreeDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b)));
  };

  const buildConstraints = (): StageComboConstraints => ({
    requiredCodes: pinnedCodes,
    minAddCredits: Number(minCredits) || 0,
    maxAddCredits: Number(maxCredits) || 0,
    avoidEarly,
    avoidEvening,
    onlyAvailable,
    freeWeekdays: freeDays,
    objective,
    topK: 5,
  });

  const buildStageOfferings = (): PlanComboOffering[] =>
    wb.stageCart.map((st) => {
      const row = wb.courses.find((r) => r.c.code === st.code && String(r.c.seq || "0") === String(st.seq || "0"));
      const vol = matchVolRow(wb.volMap, st.code, st.seq || "0") ?? row?.vol;
      const cap = vol?.capacity || row?.c.capacity || 0;
      const p = wb.phase ? { prob: -1 } : calcProb(cap, vol, st.flag, st.zy || 3);
      const tb = tbMatch(st.name, st.teacher || row?.teacher || "");
      return {
        code: st.code,
        seq: st.seq || "0",
        name: st.name,
        teacher: st.teacher || row?.teacher || "",
        time: st.time || row?.time || "",
        note: st.note || row?.c.note || "",
        credits: st.credits || row?.credits || 0,
        flag: st.flag,
        zy: st.zy || 3,
        remaining: row?.q?.qRemaining ?? row?.c.remaining ?? 0,
        capacity: row?.q?.qCapacity ?? row?.c.capacity ?? 0,
        prob: p.prob,
        available: row ? row.available : true,
        reviewAvg: tb && tb.count > 0 ? tb.avg : undefined,
      };
    });

  const runStageSolver = (): void => {
    const offerings = buildStageOfferings();
    const lockedSlots = respectLocked
      ? [
          ...wb.selected.flatMap((s) => parseTimeSlots(s.time || "")),
          ...wb.manualEvents.flatMap((e) => parseTimeSlots(e.time || "")),
        ]
      : [];
    const res = solveStageCombinations(offerings, lockedSlots, buildConstraints());
    setSolverResult(res);
    if (res.solutions.length > 0) {
      onPreviewCombo(res.solutions[0]!, false);
    } else {
      onPreviewCombo(null, false);
    }
  };

  const toStageItemsFromSol = (sol: StageComboSolution): XkStageItem[] =>
    sol.courses.map((c) => {
      const orig = wb.stageCart.find((s) => s.code === c.code && String(s.seq || "0") === String(c.seq || "0"));
      return orig ?? {
        code: c.code,
        seq: c.seq || "0",
        name: c.name,
        teacher: c.teacher,
        time: c.time,
        note: c.note,
        credits: c.credits,
        flag: c.flag,
        zy: c.zy ?? 3,
        baseFlag: c.flag,
      };
    });

  const conflicts = detectConflictsOf(wb.stageCart);
  const hasMultiSections = stageGroups.some((g) => g.items.length > 1);
  const putImport = (): void => {
    try {
      const obj = JSON.parse(importText) as { name?: string; courses?: XkStageItem[] };
      const incoming = obj.courses;
      if (!Array.isArray(incoming)) throw new Error(i18n("pages.zhjwxk.courses.1ad3aeaef070"));
      for (const c of incoming) wb.importStageItem(c);
      setImportText("");
      setImportOpen(false);
    } catch (e) {
      wb.setToast(i18n("pages.zhjwxk.courses.579d5468a97a", { value: String(e instanceof Error ? e.message : String(e)) }));
    }
  };

  const triggerOh = (): void => {
    onAskOh({
      requiredCodes: pinnedCodes,
      constraints: buildConstraints(),
      topSolutions: solverResult?.solutions,
      userNote: ohNote,
    });
  };

  return (
    <OGCard pad="sm">
      {/* ── Tab 1：暂存箱（按课程分组 + 必选锁定 + 去组合 / 问 OH）── */}
      {activeTab === "stage" ? (
        <div className="xk-deck-body">
          <div className="xk-stage-summary-bar">
            <Text slot="micro" tone="faint">
              {i18n("pages.zhjwxk.courses.stagePoolSummary", {
                courses: String(stageGroups.length),
                sections: String(wb.stageCart.length),
                pinned: String(pinnedCodes.length),
              })}
            </Text>
            <Inline gap={1} wrap>
              <Btn variant="solid" size="sm" disabled={!wb.stageCart.length} onClick={() => { onTabChange("solver"); runStageSolver(); }}>
                {i18n("pages.zhjwxk.courses.stageGoSolver")}
              </Btn>
              <Btn variant="tonal" size="sm" onClick={triggerOh}>
                {i18n("pages.zhjwxk.courses.stageAskOh")}
              </Btn>
            </Inline>
          </div>

          {wb.volState === "loading" ? (
            <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.25de4f1abc92")}</Text>
          ) : wb.volState === "error" ? (
            <Inline gap={2}>
              <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.912ee0b6d057")}</Text>
              <Btn variant="outline" size="sm" onClick={() => void wb.refreshVol(wb.stageCart.map((st) => ({ code: st.code, seq: st.seq || "0", department: "" })), true)}>
                {i18n("pages.zhjwxk.courses.b8784c8dd563")}
              </Btn>
            </Inline>
          ) : wb.volLastSync ? (
            <Text slot="micro" tone="faint">
              {i18nRich("pages.zhjwxk.courses.6a79b6b079b0", {
                value: new Date(wb.volLastSync).toLocaleTimeString(getUiLocale(), { hour: "2-digit", minute: "2-digit" }),
                value2: nextVolCheckpoint().toLocaleTimeString(getUiLocale(), { hour: "2-digit", minute: "2-digit" }),
              })}
            </Text>
          ) : null}

          {wb.stageCart.length === 0 ? (
            <Text slot="label" tone="faint">{i18n("pages.zhjwxk.courses.7bdbe718ba55")}</Text>
          ) : (
            <div className="xk-stage-groups">
              {stageGroups.map((g) => {
                const pinned = pinnedCodes.includes(g.code);
                const multi = g.items.length > 1;
                const autoCollapse = multi && wb.stageCart.length > 10;
                const groupOpen = expandedGroups[g.code] ?? !autoCollapse;
                return (
                  <div key={g.code} className="xk-stage-group">
                    <div
                      className={"xk-stage-group-head" + (groupOpen ? " is-open" : "")}
                      onClick={() => {
                        if (multi) setExpandedGroups((prev) => ({ ...prev, [g.code]: !groupOpen }));
                      }}
                    >
                      <div className="xk-stage-group-title">
                        {multi ? <Text slot="micro" tone="faint">{groupOpen ? "▾" : "▸"}</Text> : null}
                        <Text slot="label" weight="semibold" truncate>{g.name}</Text>
                        <Text slot="micro" mono tone="faint">{g.code}</Text>
                        {g.credits ? <Text slot="micro" tone="faint">{i18nRich("pages.zhjwxk.courses.93fbcc41041a", { credits: g.credits })}</Text> : null}
                        {multi ? <Tag>{i18n("pages.zhjwxk.courses.stageGroupSections", { count: String(g.items.length) })}</Tag> : null}
                      </div>
                      <span onClick={(e) => e.stopPropagation()}>
                        <Inline gap={1}>
                          <Chip size="sm" selected={pinned} tone={pinned ? "brand" : "neutral"} onClick={() => togglePin(g.code)}>
                            {pinned ? i18n("pages.zhjwxk.courses.stagePinRequired") : i18n("pages.zhjwxk.courses.stagePinOptional")}
                          </Chip>
                          {multi ? (
                            <IconBtn
                              label={i18n("pages.zhjwxk.courses.d0b3c2123cf2")}
                              size="sm"
                              icon={<IconX size="sm" />}
                              titleAttr={i18n("pages.zhjwxk.courses.d0b3c2123cf2")}
                              onClick={() => { for (const item of g.items) wb.removeFromStage(item.code, item.seq); }}
                            />
                          ) : null}
                        </Inline>
                      </span>
                    </div>
                    {groupOpen ? g.items.map((s, i) => {
                      const p = itemProb(wb, s.code, s.seq, s.flag, s.zy);
                      const vol = wb.courses.find((r) => r.c.code === s.code && String(r.c.seq || "0") === String(s.seq || "0"))?.q?.qRemaining;
                      return (
                        <div key={`${s.code}_${s.seq || "0"}_${i}`} className="xk-stage-sec">
                          <div className="xk-stage-sec-top">
                            <div
                              className="xk-stage-sec-info"
                              title={i18n("pages.zhjwxk.courses.83820da93bbb", { name: String(s.name), code: String(s.code) })}
                              onClick={() => jumpTo(s.code, "all", s.seq)}
                            >
                              <Tag>{s.seq || "0"}</Tag>
                              {s.teacher ? <Text slot="label" weight="medium" nowrap>{s.teacher}</Text> : null}
                              {s.time ? <Text slot="micro" tone="brand" nowrap>{s.time}</Text> : null}
                              <Text slot="micro" tone={wb.phase ? "faint" : probTone(p.probNum)} nowrap>
                                {wb.phase ? (vol ?? "—") : p.prob}
                              </Text>
                            </div>
                            <IconBtn
                              label={i18n("pages.zhjwxk.courses.d0b3c2123cf2")}
                              size="sm"
                              icon={<IconX size="sm" />}
                              titleAttr={i18n("pages.zhjwxk.courses.d0b3c2123cf2")}
                              onClick={() => wb.removeFromStage(s.code, s.seq)}
                            />
                          </div>
                          <div className="xk-stage-sec-controls">
                            <Select size="sm" value={s.flag} onChange={(value) => wb.updateStageItem(s.code, s.seq, { flag: value as XkFlag })}>
                              {allowedFlags(s.flag).map((f) => <option key={f} value={f}>{FLAG_LABELS[f]}</option>)}
                            </Select>
                            <Select size="sm" value={String(s.zy)} onChange={(value) => wb.updateStageItem(s.code, s.seq, { zy: Number(value) })}>
                              {[3, 2, 1].map((z) => <option key={z} value={z}>{i18nRich("pages.zhjwxk.courses.b2af275db60a", { z: z })}</option>)}
                            </Select>
                          </div>
                        </div>
                      );
                    }) : null}
                  </div>
                );
              })}
            </div>
          )}

          {(conflicts.length > 0 || hasMultiSections) ? (
            <Banner tone="info">{i18n("pages.zhjwxk.courses.stageMultiHint")}</Banner>
          ) : null}

          <details className="xk-stage-actions">
            <summary>{i18n("pages.zhjwxk.courses.draftActions")}</summary>
            <Stack gap={2}>
              <Inline gap={1}>
                <Grow><Input size="sm" placeholder={i18n("pages.zhjwxk.courses.f31a1706ec82")} value={draftName} onChange={(value) => setDraftName(value)} /></Grow>
                <Btn variant="outline" size="sm" onClick={() => { if (draftName.trim()) { wb.saveDraft(draftName.trim()); setDraftName(""); } }}>
                  {i18n("pages.zhjwxk.courses.5329e3f0ee46")}
                </Btn>
              </Inline>
              <Inline gap={1} wrap>
                <Btn variant="outline" size="sm" onClick={() => { const n = globalThis.prompt?.(i18n("pages.zhjwxk.courses.a2658663724d"), i18n("pages.zhjwxk.courses.bbb5405f0e01")); if (n) wb.saveCurrentAsDraft(n); }}>
                  {i18n("pages.zhjwxk.courses.9fd1ea01249e")}
                </Btn>
                <Btn variant="outline" size="sm" onClick={() => setImportOpen((v) => !v)}>
                  {i18n("pages.zhjwxk.courses.576d81bb0631")}
                </Btn>
                <Btn
                  variant="outline"
                  size="sm"
                  disabled={!wb.stageCart.length && !wb.manualEvents.length}
                  onClick={() => {
                    void (async () => {
                      if (await confirmOk(i18nMsg("pages.zhjwxk.courses.c853fddad79f", { length: String(wb.stageCart.length), length2: String(wb.manualEvents.length) }))) {
                        for (const s of [...wb.stageCart]) wb.removeFromStage(s.code, s.seq);
                        wb.clearManualEvents();
                        setSolverResult(null);
                        onPreviewCombo(null);
                      }
                    })();
                  }}
                >
                  {i18n("pages.zhjwxk.courses.1ef3de06b32e")}
                </Btn>
              </Inline>
              {importOpen ? (
                <Stack gap={1}>
                  <TextArea placeholder={i18n("pages.zhjwxk.courses.a8c7d1760ed1")} value={importText} onChange={(value) => setImportText(value)} />
                  <Inline gap={1}>
                    <Btn variant="solid" size="sm" onClick={putImport}>{i18n("pages.zhjwxk.courses.20b4ffc097d3")}</Btn>
                    <Btn variant="outline" size="sm" onClick={() => setImportOpen(false)}>{i18n("pages.zhjwxk.courses.2cd0f3be8738")}</Btn>
                  </Inline>
                </Stack>
              ) : null}
            </Stack>
          </details>
        </div>
      ) : null}

      {/* ── Tab 2：多种约束条件的机械组合求解器 + OH 帮选 ── */}
      {activeTab === "solver" ? (
        <div className="xk-deck-body">
          {wb.stageCart.length === 0 ? (
            <Stack gap={2}>
              <Text slot="label" tone="faint">{i18n("pages.zhjwxk.courses.solverEmptyHint")}</Text>
              <Inline gap={2}>
                <Btn variant="tonal" size="sm" onClick={triggerOh}>{i18n("pages.zhjwxk.courses.stageAskOh")}</Btn>
              </Inline>
            </Stack>
          ) : (
            <>
              <div className="xk-solver-box">
                <div className="xk-solver-selects">
                  <div className="xk-solver-field">
                    <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.solverMinCredits")}</Text>
                    <Select size="sm" value={minCredits} onChange={setMinCredits}>
                      <option value="0">{i18n("pages.zhjwxk.courses.solverUnlimited")}</option>
                      {["8", "12", "15", "18", "20"].map((n) => (
                        <option key={n} value={n}>{i18n("pages.zhjwxk.courses.solverCreditsOption", { n })}</option>
                      ))}
                    </Select>
                  </div>
                  <div className="xk-solver-field">
                    <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.solverMaxCredits")}</Text>
                    <Select size="sm" value={maxCredits} onChange={setMaxCredits}>
                      {["16", "20", "24", "28", "32"].map((n) => (
                        <option key={n} value={n}>{i18n("pages.zhjwxk.courses.solverCreditsOption", { n })}</option>
                      ))}
                      <option value="0">{i18n("pages.zhjwxk.courses.solverUnlimited")}</option>
                    </Select>
                  </div>
                  <div className="xk-solver-field">
                    <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.solverObjective")}</Text>
                    <Select size="sm" value={objective} onChange={(v) => setObjective(v as StageComboObjective)}>
                      <option value="balanced">{i18n("pages.zhjwxk.courses.solverObjBalanced")}</option>
                      <option value="safe">{i18n("pages.zhjwxk.courses.solverObjSafe")}</option>
                      <option value="no_early">{i18n("pages.zhjwxk.courses.solverObjNoEarly")}</option>
                      <option value="compact">{i18n("pages.zhjwxk.courses.solverObjCompact")}</option>
                      <option value="max_credits">{i18n("pages.zhjwxk.courses.solverObjMaxCredits")}</option>
                    </Select>
                  </div>
                </div>

                <div className="xk-solver-chips">
                  <Chip size="sm" selected={respectLocked} onClick={() => setRespectLocked((v) => !v)}>
                    {i18n("pages.zhjwxk.courses.solverRespectLocked")}
                  </Chip>
                  <Chip size="sm" selected={avoidEarly} onClick={() => setAvoidEarly((v) => !v)}>
                    {i18n("pages.zhjwxk.courses.solverAvoidEarly")}
                  </Chip>
                  <Chip size="sm" selected={avoidEvening} onClick={() => setAvoidEvening((v) => !v)}>
                    {i18n("pages.zhjwxk.courses.solverAvoidEvening")}
                  </Chip>
                  <Chip size="sm" selected={onlyAvailable} onClick={() => setOnlyAvailable((v) => !v)}>
                    {i18n("pages.zhjwxk.courses.solverOnlyAvail")}
                  </Chip>
                </div>

                <div className="xk-solver-chips">
                  <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.solverFreeDaysLabel")}</Text>
                  {COMBO_DAY_INDICES.map((d) => (
                    <Chip key={d} size="sm" selected={freeDays.includes(d)} onClick={() => toggleFreeDay(d)}>
                      {dayName(d)}
                    </Chip>
                  ))}
                </div>

                <Stack gap={1}>
                  <Inline gap={2} spread>
                    <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.solverPinnedLabel")}</Text>
                    <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.solverPinnedHint")}</Text>
                  </Inline>
                  <div className="xk-solver-chips">
                    {stageGroups.map((g) => {
                      const pinned = pinnedCodes.includes(g.code);
                      return (
                        <Chip key={g.code} size="sm" selected={pinned} tone={pinned ? "brand" : "neutral"} onClick={() => togglePin(g.code)}>
                          {pinned ? "★ " : ""}{g.name}
                        </Chip>
                      );
                    })}
                  </div>
                </Stack>

                <Input
                  size="sm"
                  placeholder={i18n("pages.zhjwxk.courses.solverOhNotePlaceholder")}
                  value={ohNote}
                  onChange={setOhNote}
                />

                <div className="xk-solver-actions">
                  <Btn variant="solid" size="sm" onClick={runStageSolver}>
                    {i18n("pages.zhjwxk.courses.solverRunBtn")}
                  </Btn>
                  <Btn variant="tonal" size="sm" onClick={triggerOh}>
                    {i18n("pages.zhjwxk.courses.solverAskOhBtn")}
                  </Btn>
                </div>
              </div>

              {solverResult ? (
                solverResult.diagnostics.length > 0 ? (
                  <Banner tone="warning">
                    {solverResult.diagnostics[0]!.reason === "pinned_filtered"
                      ? i18n("pages.zhjwxk.courses.solverDiagPinnedFiltered", { names: solverResult.diagnostics[0]!.names.join("、") })
                      : solverResult.diagnostics[0]!.reason === "pinned_conflict"
                        ? i18n("pages.zhjwxk.courses.solverDiagPinnedConflict", { names: solverResult.diagnostics[0]!.names.join("、") })
                        : i18n("pages.zhjwxk.courses.solverDiagNoFeasible")}
                  </Banner>
                ) : (
                  <Stack gap={2}>
                    <Text slot="micro" tone="faint">
                      {i18n("pages.zhjwxk.courses.solverResultSummary", {
                        total: String(solverResult.totalCourses),
                        count: String(solverResult.solutions.length),
                      })}
                    </Text>
                    <div className="xk-combo-grid">
                      {solverResult.solutions.map((sol) => {
                        const isPreviewing = comboPreview?.id === sol.id;
                        const freeNames = sol.freeWeekdays.map((d) => dayName(d)).join("、");
                        return (
                          <div key={sol.id} className={"xk-combo-card" + (isPreviewing ? " is-previewing" : "")}>
                            <div className="xk-combo-card-head">
                              <Text slot="label" weight="bold">
                                {i18n("pages.zhjwxk.courses.solverCardTitle", { rank: String(sol.rank) })}
                              </Text>
                              <Inline gap={1}>
                                <Tag tone="brand">{i18n("pages.zhjwxk.courses.comboMetaCredits", { credits: String(sol.addedCredits) })}</Tag>
                                <Tag tone="success">{i18n("pages.zhjwxk.courses.comboMetaConflictFree")}</Tag>
                              </Inline>
                            </div>

                            <div className="xk-combo-metrics">
                              <Tag>{i18n("pages.zhjwxk.courses.comboMetaCourses", { count: String(sol.courses.length) })}</Tag>
                              {sol.avgProb !== null ? (
                                <Tag tone={probTone(sol.avgProb) === "faint" ? "neutral" : probTone(sol.avgProb) as "success" | "warning" | "error"}>
                                  {i18n("pages.zhjwxk.courses.comboMetaProb", { prob: String(Math.round(sol.avgProb * 100)) })}
                                </Tag>
                              ) : null}
                              <Tag tone={sol.earlySessions === 0 ? "success" : "neutral"}>
                                {sol.earlySessions === 0
                                  ? i18n("pages.zhjwxk.courses.comboMetaNoEarly")
                                  : i18n("pages.zhjwxk.courses.comboMetaEarly", { count: String(sol.earlySessions) })}
                              </Tag>
                              {freeNames ? (
                                <Tag tone="info">{i18n("pages.zhjwxk.courses.comboMetaFreeDays", { days: freeNames })}</Tag>
                              ) : null}
                            </div>

                            <div className="xk-mini-week" aria-hidden="true">
                              {COMBO_DAY_INDICES.map((dayNum, di) => (
                                <div key={dayNum} className="xk-mini-day">
                                  <span className="xk-mini-day-lbl">{dayName(dayNum)}</span>
                                  {(sol.slotGrid[di] ?? []).map((cell, si) => (
                                    <span
                                      key={si}
                                      className={"xk-mini-cell" + (cell === 2 ? " is-added" : cell === 1 ? " is-locked" : "")}
                                    />
                                  ))}
                                </div>
                              ))}
                            </div>

                            <div className="xk-combo-list">
                              {sol.courses.map((c) => (
                                <div
                                  key={`${c.code}_${c.seq}`}
                                  className="xk-combo-course"
                                  onClick={() => jumpTo(c.code, "all", c.seq)}
                                >
                                  <div className="xk-combo-course-main">
                                    <Text slot="label" weight="medium" truncate>{c.name}</Text>
                                    <Text slot="micro" tone="faint" nowrap>{c.seq || "0"}{c.teacher ? ` · ${c.teacher}` : ""}</Text>
                                  </div>
                                  <div className="xk-combo-course-meta">
                                    {c.time ? <Text slot="micro" tone="brand" nowrap>{c.time}</Text> : null}
                                    <Text slot="micro" tone="faint" nowrap>{i18nRich("pages.zhjwxk.courses.2cb6ebd1ab1f", { credits: c.credits })}</Text>
                                  </div>
                                </div>
                              ))}
                            </div>

                            <div className="xk-combo-actions">
                              <Btn
                                variant={isPreviewing ? "tonal" : "outline"}
                                size="sm"
                                onClick={() => onPreviewCombo(isPreviewing ? null : sol, !isPreviewing)}
                              >
                                {isPreviewing ? i18n("pages.zhjwxk.courses.solverPreviewActive") : i18n("pages.zhjwxk.courses.solverPreviewBtn")}
                              </Btn>
                              <Btn
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  const label = i18n("pages.zhjwxk.courses.solverDraftName", { rank: String(sol.rank) });
                                  onPreviewCombo(null, false);
                                  wb.saveItemsAsDraft(label, toStageItemsFromSol(sol));
                                  onTabChange("drafts");
                                }}
                              >
                                {i18n("pages.zhjwxk.courses.solverSaveDraftBtn")}
                              </Btn>
                              <Btn
                                variant="solid"
                                size="sm"
                                onClick={() => {
                                  const items = toStageItemsFromSol(sol);
                                  wb.replaceStageCart(items);
                                  onPreviewCombo(null, false);
                                  wb.setPreview("stage");
                                  wb.setToast(i18n("pages.zhjwxk.courses.solverAppliedToast", { rank: String(sol.rank), count: String(items.length) }));
                                  onTabChange("stage");
                                }}
                              >
                                {i18n("pages.zhjwxk.courses.solverApplyStageBtn")}
                              </Btn>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Stack>
                )
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* ── Tab 3：草稿方案（清爽双行卡）── */}
      {activeTab === "drafts" ? (
        <div className="xk-deck-body">
          {wb.savedDrafts.length === 0 ? (
            <Text slot="label" tone="faint">{i18n("pages.zhjwxk.courses.draftEmptyHint")}</Text>
          ) : (
            <Stack gap={2}>
              {wb.savedDrafts.map((d, idx) => (
                <div key={idx} className="xk-draft-item">
                  <div className="xk-draft-item-head">
                    <Text slot="label" weight="bold" truncate>{d.name}</Text>
                    <Text slot="micro" tone="faint" nowrap>
                      {i18nRich("pages.zhjwxk.courses.78a83dfa97af", { length: d.courses.length, value: d.courses.reduce((a, c) => a + (c.credits || 0), 0) })}
                    </Text>
                  </div>
                  <details>
                    <summary>{i18n("pages.zhjwxk.courses.draftPreferences")}</summary>
                    <Stack gap={1}>
                      {d.courses.map(course => {
                        const official = wb.courses.find(row => row.selected && row.c.code === course.code && normSeq(row.c.seq) === normSeq(course.seq));
                        return <Inline key={course.code + "_" + course.seq} gap={2} wrap>
                          <Grow><Text slot="micro">{course.name} · {course.seq}</Text></Grow>
                          {official?.sel?.priorityVolunteer ? <OfficialVolunteer wb={wb} row={official} /> :
                            <Select size="sm" aria-label={i18n("pages.zhjwxk.courses.draftPreferences")} value={String(course.zy || 3)} disabled={wb.busy !== null}
                              onChange={value => wb.updateDraftPreference(idx, course.code, course.seq, Number(value))}>
                              {[1, 2, 3].map(rank => <option key={rank} value={rank}>{i18n("pages.zhjwxk.courses.volunteerDestination", { rank })}</option>)}
                            </Select>}
                        </Inline>;
                      })}
                    </Stack>
                  </details>
                  <div className="xk-draft-item-ops">
                    <Btn variant="tonal" size="sm" onClick={() => onPreviewDraft(idx)}>
                      {i18n("pages.zhjwxk.courses.13d61fea9f17")}
                    </Btn>
                    {confirmIdx === idx ? (
                      <>
                        <Btn variant="solid" size="sm" onClick={() => { setConfirmIdx(-1); void wb.submitDraft(idx); }}>
                          {i18n("pages.zhjwxk.courses.9ebe36f8cf23")}
                        </Btn>
                        <Btn variant="outline" size="sm" onClick={() => setConfirmIdx(-1)}>
                          {i18n("pages.zhjwxk.courses.2cd0f3be8738")}
                        </Btn>
                      </>
                    ) : (
                      <Btn variant="outline" size="sm" onClick={() => setConfirmIdx(idx)}>
                        {i18n("pages.zhjwxk.courses.08a85f4ab4ba")}
                      </Btn>
                    )}
                    <Btn variant="outline" size="sm" onClick={() => void wb.exportDraft(idx)}>
                      {i18n("pages.zhjwxk.courses.76420433f22d")}
                    </Btn>
                    <Btn variant="ghost" size="sm" onClick={() => wb.deleteDraft(idx)}>
                      {i18n("pages.zhjwxk.courses.2f9daa828907")}
                    </Btn>
                  </div>
                </div>
              ))}
              <Text slot="micro" tone="faint">{i18n("pages.zhjwxk.courses.2f53e8b4a58a")}</Text>
            </Stack>
          )}
        </div>
      ) : null}
    </OGCard>
  );
}

/* ══════════ 右栏④：我的候补 ══════════ */
function QueueSection({ wb }: { wb: ReturnType<typeof useXkWorkbench> }) {
  const uiLocale = useUiLocale();

  if (!wb.candidates.length) return null;
  return (
    <Sec title={i18n("pages.zhjwxk.courses.530701767bec", { length: String(wb.candidates.length) })}>
      <List divided>
        {wb.candidates.map((c, i) => (
          <Row key={`${c.code}-${i}`} size="sm"
            leading={<Chip size="sm" tone="warning">{c.myPos ? i18n("pages.zhjwxk.courses.c0587f566be1", { myPos: String(c.myPos), queueTotal: String(c.queueTotal) }) : i18n("pages.zhjwxk.courses.64af28c77281")}</Chip>}
            title={c.name}
            titleAttr={`${c.name}（${c.code}${c.seq && c.seq !== "0" ? `·${c.seq}` : ""}）`}
            meta={<Text slot="label" tone="faint">{c.code}{c.seq && c.seq !== "0" ? `·${c.seq}` : ""}</Text>}
            trailing={<Btn variant="outline" size="sm" disabled={wb.busy !== null} onClick={() => void wb.drop(c.code, c.seq, true)}>{i18n("pages.zhjwxk.courses.2f9daa828907")}</Btn>}
            onClick={() => jumpTo(c.code, "all", c.seq)}
          />
        ))}
      </List>
    </Sec>
  );
}

function detectConflictsOf(items: XkStageItem[]): Array<{ day: number; slot: number; a: string; b: string }> {
  const slotMap = new Map<string, string[]>();
  const out: Array<{ day: number; slot: number; a: string; b: string }> = [];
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

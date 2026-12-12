import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * 动效工具（local/anim-delight）：把"什么时候该动、什么时候不该动"的判断收在一处。
 * 三条规则：系统要求减弱动态 → 一律不动；手机上不开重效果；动画只做一次不循环。
 */

/** 系统级「减弱动态效果」（iOS/安卓/Windows 都有这个开关，必须尊重） */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 页面转场**不用** View Transitions API。
 *
 * 实测（霖 2026-09-22）：整页 tab 切换走快照交叉淡入时，旧页快照会在新页**下层**
 * 以半透明残留（两张整页截图叠加），观感是"旧页面在下面闪一下"——每次切换都闪。
 * 快照转场适合"列表卡 → 详情页"这类有共享元素的场景，不适合整页替换。
 * 因此转场统一走 .page-anim 的 CSS 进场（新页淡入上浮，旧页直接卸载，无叠加）。
 */

/**
 * 导航方向（CSS 转场用）：进二级页=前进，从二级页回顶层=后退。
 * 只在渲染期比较"上一页 vs 当前页"，比较是幂等的（StrictMode 双渲染下结果一致）。
 */
export function useNavDirection(page: string, isSubPage: (p: string) => boolean): "forward" | "back" {
  const prevRef = useRef(page);
  const dirRef = useRef<"forward" | "back">("forward");
  if (prevRef.current !== page) {
    dirRef.current = !isSubPage(page) && isSubPage(prevRef.current) ? "back" : "forward";
    prevRef.current = page;
  }
  return dirRef.current;
}

/**
 * 页签切换方向：按页签在顺序表中的位置比较"上一项 vs 当前项"，决定内容从哪一侧滑入。
 * 只在渲染期比较，幂等（StrictMode 双渲染下结果一致）。
 */
export function useTabDirection(activeId: string | null, order: readonly string[]): "next" | "prev" {
  const prevRef = useRef<string | null>(activeId);
  const dirRef = useRef<"next" | "prev">("next");
  if (prevRef.current !== activeId) {
    const from = prevRef.current === null ? -1 : order.indexOf(prevRef.current);
    const to = activeId === null ? -1 : order.indexOf(activeId);
    dirRef.current = from >= 0 && to >= 0 && to < from ? "prev" : "next";
    prevRef.current = activeId;
  }
  return dirRef.current;
}

/**
 * 退场相位：active 变 false 后仍保持挂载 ms 毫秒，并返回 closing=true。
 * 纯 CSS 做不到"先播完退场再卸载"，弹层/遮罩/抽屉的关闭都需要这一层状态机。
 */
export function useExitPhase(active: boolean, ms = 200): { mounted: boolean; closing: boolean } {
  const [state, setState] = useState<"in" | "out" | "gone">(active ? "in" : "gone");
  const wasActive = useRef(active);
  useEffect(() => {
    if (active) {
      wasActive.current = true;
      setState("in");
      return;
    }
    if (!wasActive.current) return;
    wasActive.current = false;
    setState("out");
    const t = window.setTimeout(() => setState("gone"), ms);
    return () => window.clearTimeout(t);
  }, [active, ms]);
  return { mounted: state !== "gone", closing: state === "out" };
}

/**
 * 滚动揭示：列表项进入视口时侧向滑入（长列表滚动时"新出现的项"不再突变）。
 *
 * 与挂载逐项进场的关系：命中本选择器的元素在 CSS 里被置为 animation: none + opacity: 0，
 * 改由观察器在进入视口时打 data-reveal-in 标记播 m-reveal-in（同批按 30ms 递延）。两者不能同时作用于
 * 同一元素——挂载动画结束回落到基态 opacity: 0 会让元素消失。关闭 JS / 减弱动态时不加
 * has-reveal，元素保持可见。
 *
 * 可重播：离开视口就撤掉标记（回到藏身态）且不注销观察，所以每次进入视野都会播一次，
 * 往上滚回去与往下滚新出现的行为一致。
 */
/** 只揭示不带材质的行/列表：玻璃卡片的容器不能有 opacity 动画（会丢背景模糊）。 */
export const REVEAL_SELECTOR =
  ":is(.list, .setting-group) > *, .row-click, .mail-row, .news-row, .setting-row, .cloud-row, .learn-course-card";

const LONG_LIST_THRESHOLD = 40;

/** 父容器直接子元素超过阈值 = 长列表：不做逐项滚动揭示。
 *  课程文件可达数百行，逐项动画没有阅读收益，却会在快速滚动时排队上百个动画、
 *  反复重建合成层（用户实拍滚动卡顿/黑块）。长列表直接标记 instant 常显；
 *  短列表仍保留首屏铺开感。 */
function isLongListMember(el: HTMLElement): boolean {
  const parent = el.parentElement;
  return !!parent && parent.children.length > LONG_LIST_THRESHOLD;
}

export function installScrollReveal(): void {
  if (typeof document === "undefined" || typeof IntersectionObserver === "undefined" || typeof MutationObserver === "undefined") return;
  if (prefersReducedMotion()) return;
  document.documentElement.classList.add("has-reveal");

  const io = new IntersectionObserver(
    (entries) => {
      // 先收进这一批「进入视口」的元素，按视觉位置排序，再分组递延。
      const batch: HTMLElement[] = [];
      for (const e of entries) {
        const el = e.target as HTMLElement;
        if (!e.isIntersecting) {
          // 离开视口就回到藏身态、且不注销观察：之后不管从哪个方向再进视野都会重播
          // （2026-09-23 霖需求：不是只有往下滚新出现的才有，往上滚回去的也要有）
          delete el.dataset.revealIn;
          continue;
        }
        if (isLongListMember(el)) {
          el.dataset.revealIn = "instant";
          continue;
        }
        batch.push(el);
      }
      batch.sort((a, b) => a.offsetTop - b.offsetTop || a.offsetLeft - b.offsetLeft);
      // 方阵网格按「行」递延：同一行的卡片同时出现，行与行自上而下依次展开——读作"铺开"
      // 的流程感，而不是从左上往右下斜扫（霖反馈）。列表项各占一行，等价于逐项递延。
      // ⚠️ 长列表必须封顶：一次 IO 回调可能带进几十/上百行（快速滚动、滚动条跳转、
      // 课程文件大列表），不封顶时第 100 行延迟 3s、第 1000 行 30s，且 `backwards` 让
      // 这些行在延迟期间保持 opacity:0 → 用户看到「文字消失」；同时排队上百个动画，
      // 滚动时合成层反复重绘 → 全局卡顿/闪白。前 12 项做依次展开，其余行立即显示
      // （不再排队动画），既保留首屏铺开感，也不让长列表把主线程拖死。
      const rows = new Map<Element, Map<number, number>>();
      const STAGGER_MAX = 12;
      let li = 0;
      for (const el of batch) {
        const grid = el.closest(".app-grid, .thos-grid");
        let slot: number;
        if (grid) {
          const parent = el.parentElement as Element;
          let seen = rows.get(parent);
          if (!seen) {
            seen = new Map();
            rows.set(parent, seen);
          }
          const top = Math.round(el.offsetTop);
          if (!seen.has(top)) seen.set(top, seen.size);
          slot = seen.get(top) as number;
        } else {
          slot = li++;
        }
        if (slot >= STAGGER_MAX) {
          el.style.animationDelay = "";
          el.dataset.revealIn = "instant";
          continue;
        }
        el.style.animationDelay = `${slot * (grid ? 9 : 30)}ms`;
        // ⚠️ 用 data 属性、不用 class：React 重渲染会整体重写 className（行选中高亮等），
        // classList 手加的类会被抹掉，元素当场回到藏身态隐身（霖实测：点中的邮件行直接消失）
        el.dataset.revealIn = "1";
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0 },
  );

  /** 首屏已经在视口内的项必须在第一帧之前拿到 data-reveal-in：
   *  MutationObserver 在 paint 前跑，若等 100ms 防抖再标记，用户会先看到静止列表，
   *  随后整列突然跳到 -14px 再滑回来（霖 2026-11-01 现场「抽搐一下」）。 */
  const markVisibleNow = (el: HTMLElement): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (rect.bottom <= 0 || rect.top >= window.innerHeight * 0.92) return false;
    const grid = el.closest(".app-grid, .thos-grid, .learn-course-list");
    // 延迟按「同一父级里的第几个」算，而不是全局计数器：否则先扫描到别的列表后，
    // 后挂载的列表所有项都拿到 12×30=360ms，看起来是整列同时平移。网格按行分组。
    let slot = 0;
    const parent = el.parentElement;
    if (grid) {
      const top = Math.round(el.offsetTop);
      const seen = new Set<number>();
      for (const child of parent?.children ?? []) {
        const childTop = Math.round((child as HTMLElement).offsetTop);
        if (childTop < top) seen.add(childTop);
      }
      slot = seen.size;
    } else if (parent) {
      slot = Math.max(0, [...parent.children].indexOf(el));
    }
    el.style.animationDelay = `${Math.min(slot, 12) * (grid ? 9 : 30)}ms`;
    el.dataset.revealIn = "1";
    return true;
  };

  const scan = () => {
    document.querySelectorAll<HTMLElement>(REVEAL_SELECTOR).forEach((el) => {
      if (el.dataset.reveal === "1") return;
      el.dataset.reveal = "1";
      // 长列表不挂逐项观察：行挂载即常显，避免数百个 opacity 动画和滚动时文字消失。
      if (isLongListMember(el)) {
        el.dataset.revealIn = "instant";
        return;
      }
      // 首屏可见项同步标记（paint 前），IO 只负责后续滚动进入视口的项。
      if (markVisibleNow(el)) return;
      io.observe(el);
    });
  };
  scan();

  // 动态内容（翻页 / 筛选 / 新数据）也要纳入；MutationObserver 回调本身就在 paint 前，
  // 直接 scan 才能让新行从第一帧就处于入场首帧，不再「先静止出现再跳回左侧」。
  let scanning = false;
  const scheduleScan = (): void => {
    if (scanning) return;
    scanning = true;
    queueMicrotask(() => {
      scanning = false;
      scan();
    });
  };
  new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
}

/**
 * 数字滚动：值变化时从旧值平滑滚到新值（统计卡用）。
 * 减弱动态时直接返回目标值——不做"为了而动的"动画。
 */
export function useCountUp(value: number, dur = 680): number {
  const [shown, setShown] = useState(value);
  const fromRef = useRef(value);
  const rafRef = useRef<number | null>(null);
  useEffect(() => {
    if (!Number.isFinite(value)) return;
    if (prefersReducedMotion() || value === fromRef.current) {
      fromRef.current = value;
      setShown(value);
      return;
    }
    const from = fromRef.current;
    const delta = value - from;
    const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur);
      // easeOutCubic：起步快、收尾稳，比线性"贵"
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(from + delta * eased);
      if (p < 1) rafRef.current = requestAnimationFrame(step);
      else fromRef.current = value;
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      fromRef.current = value;
    };
  }, [value, dur]);
  return shown;
}

/**
 * 分段条滑动块（.seg-pill）：把"当前项"从按钮自带底色换成会滑动的块，
 * 切换页签时块从旧位置滑到新位置（`--dur-3` + `--ease-ios`）。
 *
 * 用法：`const [rowRef, pillRef] = useSegPill();`，rowRef 挂到 .segmented 容器，
 * pillRef 挂到容器内第一个 `<span className="seg-pill" />`。
 *
 * 两条纪律：
 *  - 测量放在 layout 相位（首帧 paint 之前就位），不会出现"从 0 位置滑进来"；
 *  - `.is-ready` 只在量到有效宽度后才加——测量失败时按钮保留自带底色，
 *    不会退化成"没有块也没有底色"。CSS 侧用 `:has(.seg-pill.is-ready)` 对齐这条。
 */
export function useSegPill() {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);

  const place = useCallback(() => {
    const el = rowRef.current;
    const pill = pillRef.current;
    if (!el || !pill) return;
    const active = el.querySelector<HTMLElement>("button.is-active");
    const box = active?.getBoundingClientRect();
    if (!active || !box || box.width <= 0) {
      if (pill.classList.contains("is-ready")) pill.classList.remove("is-ready");
      return;
    }
    // 块是容器的绝对定位子元素：坐标落在 padding 边，显式写入 x/y/w/h，
    // 防止窄屏或折行分段条里 top/bottom 把色块纵向拉跨两行。
    const base = el.getBoundingClientRect();
    const x = box.left - base.left - el.clientLeft + el.scrollLeft;
    const y = box.top - base.top - el.clientTop + el.scrollTop;
    pill.style.top = "0px";
    pill.style.bottom = "auto";
    pill.style.width = `${box.width}px`;
    pill.style.height = `${box.height}px`;
    pill.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (!pill.classList.contains("is-ready")) pill.classList.add("is-ready");
  }, []);

  // 每次渲染后重测：active 切换、页签文案变化都会改变块的位置与宽度
  useLayoutEffect(() => {
    place();
  });

  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(el);
    for (const child of el.children) {
      if (child !== pillRef.current) ro.observe(child);
    }
    const raf = requestAnimationFrame(() => place());
    // 字体后加载会改变按钮宽度（容器尺寸不变），补测一次
    void document.fonts?.ready.then(() => place()).catch(() => {});
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [place]);

  return [rowRef, pillRef] as const;
}

/**
 * 退场相位 + 内容保持：给「父组件条件渲染」的弹层 / Sheet 用（插件设置、写信…）。
 * active 变 false 后组件多挂 ms 毫秒播完退场；held 是最后一次非空值，退场期间照常渲染，
 * 否则会闪成空壳。CSS 侧配合 .is-closing 规则。
 */
export function useExitHold<T>(value: T | null, ms = 220): { mounted: boolean; closing: boolean; held: T | null } {
  const { mounted, closing } = useExitPhase(value !== null, ms);
  const heldRef = useRef<T | null>(null);
  useEffect(() => {
    if (value !== null) heldRef.current = value;
  }, [value]);
  return { mounted, closing, held: value ?? heldRef.current };
}

/**
 * 侧栏 / 抽屉当前项指示条（.nav-indicator）：一条会"拉伸平移"的强调条。
 *
 * 切换时先把条撑到覆盖旧→新两项，再收拢到新项——Office 功能区切换那种手感，
 * 但幅度刻意收着：条本身始终 3px 宽、2px 圆角，长度在 2px–3 个行高之间。
 * 只动 translateY（位置）与 height（长度），**不做任何缩放**——缩放会让合成层的
 * 光栅化比例随拉伸倍数变化，同一根条在静息/运动态的渲染宽度可能差出 1 个物理像素
 * （用户反馈"运动时稍微粗一点点"，低分辨率设备更明显）。
 * 位置与长度拆成两条同步 WAAPI 动画：transform 走合成器线程（位置永远平滑），
 * height 在主线程只改这根绝对定位元素自身。用 WAAPI 而不是两段 transition：
 * 两段拼接各自从 0 起速，接缝处会「突然减慢/突然加快」（霖实测）。
 *
 * 测量与 useSegPill 同款：绝对定位子元素挂在滚动容器（.nav）里、算内容坐标，
 * 容器滚动时条随内容走。嵌套的 .nav-folders-scroll 也要监听 scroll——激活的收藏夹
 * 落在里面时，内层滚动会改变它的视口位置。
 */
/* 导航指示器的运动数值：蓝条（竖直）与底栏胶囊（水平）**共用同一套**。
   这些数字是逐个打磨出来的（霖反馈多轮：缓入缓出要看得出来、回弹要够但不抖、
   位置与长度必须同一条动画），改任何一个都会同时改两处表现，别单独改一边。 */
const NAV_DUR_MIN = 140;      // 最短时长 ms（相邻项）
const NAV_DUR_MAX = 220;      // 最长时长 ms
const NAV_DUR_SLOPE = 1.2;    // 时长随位移增长的系数
const NAV_MIN_ROW = 2;        // 行尺寸兜底 px
const NAV_STRETCH_ROWS = 3;   // 拉伸上限 = 3 个行尺寸
const NAV_FRAMES = 24;        // 关键帧数（配 linear 采样）
const NAV_ROWS_KNEE = 1.15;   // 回弹起点：1.15 行以内完全不弹
const NAV_ROWS_FULL = 5;      // 满额回弹的行数
const NAV_APEX = 0.2;         // 惯性顶点 = 落点外 0.2 个行尺寸
const NAV_BOUNCE_MS = 200;    // 刹车回弹窗 ms
const NAV_TRAIL_DELAY = 0.3;  // 尾端点延迟（占比）
/* 胶囊形变（用户要求：横向变长的同时竖向略收窄，增强运动感）。
   蓝条是 3px 细线，靠 scaleY 拉伸就能表达运动；胶囊是 64×32 的面，改成
   横向拉伸（scaleX 上限 1.4×）+ 竖向按比例略收窄（体积感）。 */
const NAV_PILL_STRETCH_MAX = 1.4;
const NAV_PILL_SQUASH = 0.45;
const NAV_SOFT = "cubic-bezier(0.45, 0, 0.55, 1)";
/** 四次缓入缓出：两端速度 0、中段峰值约 4× 平均速度 */
const NAV_EASE = (u: number): number => (u < 0.5 ? 8 * u * u * u * u : 1 - 8 * Math.pow(1 - u, 4));

export function useNavIndicator() {
  const rowRef = useRef<HTMLElement | null>(null);
  const barRef = useRef<HTMLSpanElement | null>(null);
  const prevRef = useRef<{ a: number; b: number } | null>(null); // 上一项的 [top, bottom]，内容坐标 px

  const place = useCallback(() => {
    const el = rowRef.current;
    const bar = barRef.current;
    if (!el || !bar) return;
    const active = el.querySelector<HTMLElement>(".nav-item.is-active");
    if (!active || active.offsetHeight <= 0) {
      bar.classList.remove("is-ready");
      prevRef.current = null;
      return;
    }
    const base = el.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    /* 抽屉里的导航项有逐项入场动画（`.drawer .nav-item` → `m-rise`：translate3d 从下方升起，
       `backwards` 填充），动画期间 rect 里带着这段位移——抽屉一开就量，条会按「项还在下面」
       的位置落位（霖实测 2026-09-24：条偏在项中间偏下，滑一下侧栏才回正）。条要的是**稳定后**
       的位置，所以把元素自身的动画位移扣掉（getComputedStyle 反映动画当前值）。 */
    const tf = getComputedStyle(active).transform;
    const riseY = !tf || tf === "none" ? 0 : new DOMMatrixReadOnly(tf).m42;
    const top = box.top - riseY - base.top - el.clientTop + el.scrollTop;
    const bottom = top + box.height;
    const prev = prevRef.current;
    prevRef.current = { a: top, b: bottom };
    if (!bar.classList.contains("is-ready")) bar.classList.add("is-ready");

    // 条最终高度固定 16px、在行内垂直居中（与旧版 ::before 一致；抽屉 40px 行也居中，
    // 不随行高撑满——撑满会显得整根条往下坠）
    const BAR = 16;
    const setFinal = (): void => {
      bar.style.transform = `translateY(${(top + bottom) / 2 - BAR / 2}px) scaleY(1)`;
    };
    // 首次（或减弱动态）：直接到位，不玩拉伸
    if (!prev || prefersReducedMotion()) {
      setFinal();
      return;
    }
    // 位置没变（普通重渲染 / 容器宽度变化）：不重播动画
    if (Math.abs(prev.a - top) < 0.5 && Math.abs(prev.b - bottom) < 0.5) return;

    /* 端点速度连续（霖反馈：人眼追的是运动方向那个端点，不是条的中心）。
       ⚠️ 起止姿态都是「静息条」：16px、在行内居中——不是整行框。此前用整行框当
       起点，每次切换条都先突变成一行长再动、到地方再突变缩回（霖实测）。
       前端点（下移=下端，上移=上端）全程走一条 smoothstep 曲线连续起停，
       尾端点延迟 30% 再同样跟上：条自然先拉长再收回，没有拼接突变。
       拉伸上限 3 个行高；时长按移动距离算（140–220ms），近处快、远处稳。 */
    const c0 = (prev.a + prev.b) / 2;
    const c1 = (top + bottom) / 2;
    const down = c1 >= c0;
    const dur = Math.min(NAV_DUR_MAX, Math.max(NAV_DUR_MIN, Math.round(Math.abs(c1 - c0) * NAV_DUR_SLOPE)));
    const MAX = Math.max(bottom - top, NAV_MIN_ROW) * NAV_STRETCH_ROWS;
    // 四次缓入缓出：两端速度 0、中段峰值约 4×平均速度。此前 smoothstep 峰值只有 1.5×，
    // 加上首尾端点曲线错峰取平均，观感接近匀速（霖反馈：看不出缓入缓出）。
    const ease = NAV_EASE;
    const N = NAV_FRAMES;
    const e0t = c0 - BAR / 2, e0b = c0 + BAR / 2; // 起点：旧静息条的两端
    /* 回弹强度按路程递增（霖需求 2026-09-24）：相邻项不弹、隔两项很轻微、5 项以上满额。
       路程折算成「行数」= 位移 / 行高（行高含 gap 时相邻≈1.03、隔两项≈3.1、5 项≈5.2，
       抽屉 40px 行同理）。1.15 行以内系数 0——连滑行量都不留，到位即停；之后二次曲线
       渐入、5 行满额：近处几乎看不见，只有长距离才给足那一下惯性。 */
    const rows = Math.abs(c1 - c0) / Math.max(bottom - top, 1);
    const ramp = Math.min(1, Math.max(0, (rows - NAV_ROWS_KNEE) / (NAV_ROWS_FULL - NAV_ROWS_KNEE)));
    const bounce = ramp * ramp;
    /* 行程终点不是目标位，而是顺运动方向多滑出去的一点（**惯性顶点**）：条带着末端速度
       **穿过**目标位、减速停在顶点，再平滑收回精确位置。此前是「终点=目标位，另补一段从
       目标位滑到顶点」，末端速度先归零、再重新起步，观感是"到了-停住-弹簧"（霖反馈：
       衔接不流畅，中间多了一段不合理的停顿）。 */
    const over = bounce > 0 ? Math.max(bottom - top, NAV_MIN_ROW) * NAV_APEX * bounce * (down ? 1 : -1) : 0;
    const apex = c1 + over;
    const e1t = apex - BAR / 2, e1b = apex + BAR / 2; // 终点：惯性顶点的两端
    /* 行程 + 刹车回弹共用一条时间轴；回弹窗 200ms（2026-09-24 由 90ms 拉长——霖反馈
       回弹太短太硬、看着像卡住）。
       ⚠️ 位置与长度必须落在**同一条动画**里（2026-09-24 事故）：曾把「位置」放 transform
       （合成器线程）、「长度」放 height（主线程），两条动画各自计时——主线程被页面渲染
       占住时位置继续走、长度卡在拉伸态，而条是从顶端往下长的，于是按自身长度往目标外
       多探出去一大截，主线程缓过来再瞬间收回（霖反馈：长程回弹时小概率"弹出去很长一截，
       大部分是条自己的长度"）。现在两者都在 transform（translateY + scaleY）里，合成器
       一条曲线算完，不可能再各走各的。
       > 已知取舍：scaleY 是非等比缩放，2px 圆角会被纵向拉成椭圆；理论上合成层的光栅化
       > 比例也会随拉伸倍数变化（用户曾反馈"运动时稍微粗一点点"）。Chromium 实测（1x/2x
       > 逐帧量测）宽度恒为 3.00px、未复现该差异；若真机复现，应改用 clip-path 开窗
       > （不缩放、仍是单一属性驱动），而不是再把几何拆到两条线程上。 */
    const BOUNCE = bounce > 0 ? NAV_BOUNCE_MS : 0;
    const total = dur + BOUNCE;
    const share = dur / total;
    // 回弹两侧统一 ease-in-out：峰值与落点速度都归零，速度连续 → 不顿不弹
    const SOFT = NAV_SOFT;
    const frames: Keyframe[] = [];
    for (let k = 0; k <= N; k++) {
      const u = k / N; // 行程进度
      const lead = ease(u); // 前端点：全程一条曲线
      const trail = u <= NAV_TRAIL_DELAY ? 0 : ease((u - NAV_TRAIL_DELAY) / (1 - NAV_TRAIL_DELAY)); // 尾端点：延迟 30% 再跟上
      let ta = down ? e0t + (e1t - e0t) * trail : e0t + (e1t - e0t) * lead;
      let tb = down ? e0b + (e1b - e0b) * lead : e0b + (e1b - e0b) * trail;
      if (tb - ta > MAX) {
        const c = (ta + tb) / 2;
        ta = c - MAX / 2;
        tb = c + MAX / 2;
      }
      frames.push({
        transform: `translateY(${(ta + tb) / 2 - BAR / 2}px) scaleY(${Math.max(tb - ta, 2) / BAR})`,
        offset: u * share,
        easing: k === N ? SOFT : "linear",
      });
    }
    /* 收尾（2026-09-24 二改，霖需求）：从惯性顶点平滑收回精确位置。顶点两侧速度都是 0
       （行程末段 quartic 缓出把速度降到 0，回程 ease-in-out 从 0 起步），接缝连续、无停顿。
       只收一次、不来回震荡（霖反馈：来回弹看起来像在抖）；峰值两侧都用 ease-in-out
       （此前回程用 easeOutQuint，起步极快，峰值处速度从 0 突跳成峰值，看着像"顿一下"）。 */
    if (BOUNCE > 0) {
      frames.push({
        transform: `translateY(${c1 - BAR / 2}px) scaleY(1)`,
        offset: 1,
        easing: SOFT,
      });
    }
    setFinal(); // 终态先落定（动画结束后即停在这里），动画期间由关键帧接管
    bar.animate(frames, { duration: total });
  }, []);

  useLayoutEffect(() => {
    place();
  });

  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(el);
    const onScroll = () => place();
    el.addEventListener("scroll", onScroll, { passive: true });
    // 内层限高滚动段（收藏夹）：激活项在里面时它自己的滚动也要重新对位
    const inners = el.querySelectorAll<HTMLElement>(".nav-folders-scroll");
    inners.forEach((n) => n.addEventListener("scroll", onScroll, { passive: true }));
    void document.fonts?.ready.then(() => place()).catch(() => {});
    // 兜底：任何入场/退场动画或过渡结束（抽屉逐项 m-rise、当前项 m-spring-in 等）都重新对位
    const onSettle = () => place();
    el.addEventListener("animationend", onSettle);
    el.addEventListener("transitionend", onSettle);
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("animationend", onSettle);
      el.removeEventListener("transitionend", onSettle);
      inners.forEach((n) => n.removeEventListener("scroll", onScroll));
    };
  }, [place]);

  return [rowRef, barRef] as const;
}

/**
 * 移动端底栏「蓝色胶囊」指示器：把蓝条那套已打磨好的运动搬过来——平滑切换 + 惯性回弹，
 * 只做两处几何适配：竖直位移换成水平位移、去掉沿运动轴的长度拉伸（蓝条拉伸是为了让 3px
 * 细线在长程移动中看得见，64px 胶囊再放大就不是同一件事了）。曲线、时长、惯性顶点取值
 * 全部来自上面那组共享常量，没有另立一套。
 */
export function useBottomNavPill() {
  const rowRef = useRef<HTMLElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const prevRef = useRef<number | null>(null); // 上一项中心（内容坐标 px）

  const place = useCallback(() => {
    const el = rowRef.current;
    const pill = pillRef.current;
    if (!el || !pill) return;
    const active = el.querySelector<HTMLElement>(".bottom-nav-item.is-active");
    if (!active || active.offsetWidth <= 0) {
      pill.classList.remove("is-ready");
      prevRef.current = null;
      return;
    }
    const base = el.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    const left = box.left - base.left - el.clientLeft + el.scrollLeft;
    const c1 = left + box.width / 2;
    const rowSize = Math.max(box.width, NAV_MIN_ROW);
    const pillW = pill.offsetWidth || 64;
    const prev = prevRef.current;
    prevRef.current = c1;
    if (!pill.classList.contains("is-ready")) pill.classList.add("is-ready");

    const setFinal = (): void => {
      pill.style.transform = "translateX(" + (c1 - pillW / 2) + "px)";
    };
    if (prev === null || prefersReducedMotion()) {
      setFinal();
      return;
    }
    if (Math.abs(prev - c1) < 0.5) return;

    const right = c1 >= prev;
    const dur = Math.min(NAV_DUR_MAX, Math.max(NAV_DUR_MIN, Math.round(Math.abs(c1 - prev) * NAV_DUR_SLOPE)));
    const rows = Math.abs(c1 - prev) / rowSize;
    const ramp = Math.min(1, Math.max(0, (rows - NAV_ROWS_KNEE) / (NAV_ROWS_FULL - NAV_ROWS_KNEE)));
    const bounce = ramp * ramp;
    const over = bounce > 0 ? rowSize * NAV_APEX * bounce * (right ? 1 : -1) : 0;
    const apex = c1 + over;
    const BOUNCE = bounce > 0 ? NAV_BOUNCE_MS : 0;
    const total = dur + BOUNCE;
    const share = dur / total;
    /* 与蓝条同构的两端点模型（左端=尾端点、右端=前端点，方向对调），只是把
       「长度」从竖直的 3px 细线换成胶囊的横向宽度，长度上限按胶囊量级收到 1.4×。 */
    const MAX = pillW * NAV_PILL_STRETCH_MAX;
    const e0l = prev - pillW / 2;
    const e0r = prev + pillW / 2;
    const e1l = apex - pillW / 2;
    const e1r = apex + pillW / 2;
    const frames: Keyframe[] = [];
    for (let k = 0; k <= NAV_FRAMES; k++) {
      const u = k / NAV_FRAMES;
      const lead = NAV_EASE(u);
      const trail = u <= NAV_TRAIL_DELAY ? 0 : NAV_EASE((u - NAV_TRAIL_DELAY) / (1 - NAV_TRAIL_DELAY));
      let la = right ? e0l + (e1l - e0l) * trail : e0l + (e1l - e0l) * lead;
      let ra = right ? e0r + (e1r - e0r) * lead : e0r + (e1r - e0r) * trail;
      if (ra - la > MAX) {
        const c = (la + ra) / 2;
        la = c - MAX / 2;
        ra = c + MAX / 2;
      }
      const sx = Math.max(ra - la, pillW * 0.8) / pillW;
      const sy = 1 - (sx - 1) * NAV_PILL_SQUASH; // 横向拉长 → 竖向略收窄
      frames.push({
        transform:
          "translateX(" + ((la + ra) / 2 - pillW / 2) + "px) scaleX(" + sx + ") scaleY(" + sy + ")",
        offset: u * share,
        easing: k === NAV_FRAMES ? NAV_SOFT : "linear",
      });
    }
    /* 收尾：从惯性顶点平滑收回精确位置，同时形变复位（scaleX/scaleY 回 1） */
    frames.push({
      transform: "translateX(" + (c1 - pillW / 2) + "px) scaleX(1) scaleY(1)",
      offset: 1,
      easing: NAV_SOFT,
    });
    setFinal();
    pill.animate(frames, { duration: total });
  }, []);

  useLayoutEffect(() => {
    place();
  });

  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => place());
    ro.observe(el);
    void document.fonts?.ready.then(() => place()).catch(() => {});
    const onSettle = () => place();
    el.addEventListener("animationend", onSettle);
    el.addEventListener("transitionend", onSettle);
    return () => {
      ro.disconnect();
      el.removeEventListener("animationend", onSettle);
      el.removeEventListener("transitionend", onSettle);
    };
  }, [place]);

  return [rowRef, pillRef] as const;
}

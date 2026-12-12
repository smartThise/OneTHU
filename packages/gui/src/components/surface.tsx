/* OneGUI · 面与卡：唯一的"块"入口（面阶/浮起/圆角/内边距全是枚举） */
import type { ReactNode } from "react";
import { baseDomProps, cx, one, type OneBase } from "./kit.js";

export type SurfacePad = "none" | "sm" | "md" | "lg" | "xl";
export type SurfaceRadius = "none" | "sm" | "md" | "lg" | "xl" | "2xl";
export type SurfaceTag = "div" | "section" | "article" | "aside" | "li" | "nav" | "header" | "footer" | "main";

export interface SurfaceProps extends OneBase {
  /** 面阶：0 = 画布上的正面；1/2 = 卡内嵌套；3 = 更深 */
  level?: 0 | 1 | 2 | 3;
  /** 浮起高度：0–3（0 = 不写，走皮肤默认） */
  elevation?: 0 | 1 | 2 | 3;
  /** 向下凹的块（代码块/输入区底座） */
  sunken?: boolean;
  /** 浮层面（菜单/弹窗） */
  overlay?: boolean;
  /** 无底无框（只借圆角与裁剪） */
  plain?: boolean;
  pad?: SurfacePad;
  radius?: SurfaceRadius;
  /** 吸顶（页面工具条、筛选条）—— 层高走 --og-z-sticky */
  sticky?: boolean;
  /** 浮层定位（只有浮层用；坐标是几何不是外观，固定位置一律走这里，不许页面自己写 style） */
  pos?: { top: number; left: number } | null;
  interactive?: boolean;
  selected?: boolean;
  disabled?: boolean;
  as?: SurfaceTag;
  role?: string;
  tabIndex?: number;
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  onMouseDown?: (e: React.MouseEvent<HTMLElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLElement>) => void;
  children?: ReactNode;
}

/** 构建 .og-surface 的类名（Card 与其它派生面共用这一处） */
export function surfaceClass(p: SurfaceProps): string {
  const shape = p.plain ? "plain" : p.overlay ? "overlay" : p.sunken ? "sunken" : p.level && p.level > 0 ? `l${p.level}` : undefined;
  return one("surface")
    .variant(shape)
    .variant(p.elevation ? `e${p.elevation}` : undefined)
    .variant(p.radius ? `r-${p.radius}` : undefined)
    .variant(p.pad && p.pad !== "none" ? `p-${p.pad}` : undefined)
    .state("selected", p.selected)
    .state("disabled", p.disabled)
    .state("interactive", p.interactive)
    .state("sticky", p.sticky)
    .toString();
}

/** 统一提取 Surface/Card 安全的 DOM 事件与公共属性 */
function pickSurfaceDom(p: SurfaceProps) {
  const out: Record<string, unknown> = { ...baseDomProps(p as unknown as Record<string, unknown>) };
  if (p.role) out.role = p.role;
  if (p.tabIndex !== undefined) out.tabIndex = p.tabIndex;
  if (p.onClick && !p.disabled) out.onClick = p.onClick;
  if (p.onMouseDown && !p.disabled) out.onMouseDown = p.onMouseDown;
  if (p.onKeyDown && !p.disabled) out.onKeyDown = p.onKeyDown;
  if (p.disabled) out["aria-disabled"] = true;
  return out;
}

export function Surface({ as: Tag = "div", className, pos, children, ...rest }: SurfaceProps): ReactNode {
  const cls = surfaceClass({ ...rest, className });
  return (
    <Tag
      {...pickSurfaceDom(rest)}
      className={cx(cls, className)}
      style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : undefined}
      data-og-dynamic={pos ? "overlay" : undefined}
    >
      {children}
    </Tag>
  );
}

export interface CardProps extends Omit<SurfaceProps, "as" | "pad" | "level" | "plain" | "sunken"> {
  /** 卡面头部：标题 + 右侧动作 */
  title?: ReactNode;
  headAside?: ReactNode;
  /** 卡底操作条 */
  foot?: ReactNode;
  /** 卡内边距档（默认 md = --og-card-pad） */
  pad?: SurfacePad;
  /** 卡内嵌套层级（默认 0） */
  level?: 0 | 1 | 2 | 3;
  /** 贴边（列表卡：内容自己贴到卡边，靠 List 行内边距） */
  flush?: boolean;
  children?: ReactNode;
}

/** 卡片：全站所有"一块内容"的容器。云盘格子、作业卡、设置分组都从这里派生 */
export function Card({ title, headAside, foot, flush, children, className, pad = "md", level = 0, ...rest }: CardProps): ReactNode {
  const cls = cx(
    surfaceClass({ ...rest, level, pad: flush ? "none" : pad }),
    "og-card",
    flush ? "og-card--flush" : "",
    className,
  );
  const hasHead = Boolean(title || headAside);
  return (
    <div {...pickSurfaceDom(rest)} className={cls}>
      {hasHead ? (
        <div className="og-card-head">
          {typeof title === "string" ? <div className="og-card-title">{title}</div> : title}
          {headAside ? <div className="og-section-aside">{headAside}</div> : null}
        </div>
      ) : null}
      {flush ? children : <div className="og-card-body">{children}</div>}
      {foot ? <div className="og-card-foot">{foot}</div> : null}
    </div>
  );
}

export type GridMin = "sm" | "md" | "lg";

export interface GridProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  /** 最小列宽档（受控枚举，不写死像素；自适应列数） */
  min?: GridMin;
  children?: ReactNode;
}

/** 卡片栅格：文件浏览器、插件市场、服务目录、白板入口共用同一套列宽 */
export function Grid({ min = "md", className, children, ...base }: GridProps): ReactNode {
  return (
    <div {...baseDomProps(base)} className={cx(one("grid").variant(min).toString(), className)}>
      {children}
    </div>
  );
}

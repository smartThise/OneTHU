/* OneGUI · 页面脚手架与工具条（Page / PageHead / Toolbar） */
import type { ReactNode } from "react";
import { useOneGUILocale } from "../../locale.js";
import { IconBtn } from "../button.js";
import { IconChevronLeft } from "../icons.js";
import { baseDomProps, cx, type OneBase } from "../kit.js";
import { Surface } from "../surface.js";
import { Text } from "../text.js";

export type PageWidth = "narrow" | "default" | "wide" | "full";

export interface PageProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  title?: ReactNode;
  sub?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** 页头下方的标签条（Tabs/Segment） */
  tabs?: ReactNode;
  maxWidth?: PageWidth;
  flush?: boolean;
  children?: ReactNode;
}

export function Page({ title, sub, meta, actions, tabs, maxWidth = "default", flush, className, children, ...base }: PageProps): ReactNode {
  const cls = cx(
    "og-page",
    maxWidth !== "default" ? `og-page--${maxWidth}` : "",
    flush ? "og-page--flush" : "",
    className,
  );
  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cls}>
      <div className="og-page-inner">
        {title !== undefined || actions ? <PageHead title={title} sub={sub} meta={meta} actions={actions} /> : null}
        {tabs}
        <div className="og-page-body">{children}</div>
      </div>
    </div>
  );
}

export interface PageHeadProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  title?: ReactNode;
  sub?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** 返回按钮（详情页） */
  onBack?: () => void;
}

export function PageHead({ title, sub, meta, actions, onBack, className, ...base }: PageHeadProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <div {...baseDomProps(base as Record<string, unknown>)} className={cx("og-pagehead", className)}>
      {onBack ? (
        <IconBtn label={guiText("gui.action.back")} variant="ghost" onClick={onBack} icon={<IconChevronLeft />} />
      ) : null}
      <div className="og-pagehead-main">
        <div className="og-pagehead-topic">
          {typeof title === "string" ? <Text slot="title" as="h1">{title}</Text> : title}
        </div>
        {sub || meta ? (
          <div className="og-pagehead-sub">
            {typeof sub === "string" ? <span>{sub}</span> : sub}
            {meta}
          </div>
        ) : null}
      </div>
      {actions ? <div className="og-pagehead-actions">{actions}</div> : null}
    </div>
  );
}

export interface ToolbarProps extends Pick<OneBase, "id" | "scope" | "className" | "aria-label" | "data-testid"> {
  children: ReactNode;
  align?: "start" | "end" | "between";
  sticky?: boolean;
  divided?: boolean;
}

export function Toolbar({ children, align = "start", sticky, divided, scope, className, ...base }: ToolbarProps): ReactNode {
  const inner = (
    <div
      {...(sticky ? {} : baseDomProps({ ...base, scope } as Record<string, unknown>))}
      className={cx("og-toolbar", align !== "start" ? `og-toolbar--${align}` : "", divided ? "og-toolbar--divided" : "", className)}
    >
      {children}
    </div>
  );
  if (!sticky) return inner;
  return (
    <Surface {...base} scope={scope} level={0} pad="sm" radius="lg" sticky>
      {inner}
    </Surface>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 模态族（ModalShell / Modal / Sheet / Drawer）
 *
 * 遮罩 .og-scrim + 面板 .og-panel，共用一份 Portal、退场相位、浮层栈、焦点陷阱与滚动锁。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useOneGUILocale } from "../../locale.js";
import { useAxes } from "../../pipeline/react.js";
import { IconBtn } from "../button.js";
import { useExitPhase } from "../exit.js";
import { IconX } from "../icons.js";
import { baseDomProps, cx, one, scopeProps, type OGSize, type OneBase } from "../kit.js";
import { useEscape, useLayer, useLayerFocus, useScrollLock } from "./layer.js";

/** 模态族（Modal / Sheet / Drawer / ActionSheet）退场：与 --og-dur-3（300ms）同源 */
export const EXIT_MODAL_MS = 300;

function panelClass(p: { name: string; variant?: string; size?: string; closing: boolean; className?: string }): string {
  return cx(
    "og-panel",
    one(p.name).variant(p.variant).size(p.size).state("closing", p.closing).toString(),
    p.className,
  );
}

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  /** 家族类：modal / sheet / drawer */
  name: string;
  variant?: string;
  size?: string;
  scrimVariant?: string;
  title?: ReactNode;
  foot?: ReactNode;
  closeButton?: boolean;
  maskClose?: boolean;
  /** 无标题时给面板的无障碍名 */
  label: string;
  scope?: string;
  className?: string;
  bodyClassName?: string;
  /** 面板内第一件东西（Sheet 的抓手） */
  leading?: ReactNode;
  /** 可由复合组件（如 ActionSheet）显式共享同一层 id，保证栈顶判定一致 */
  layerId?: string;
  base?: Record<string, unknown>;
  children?: ReactNode;
}

export function ModalShell(p: ModalShellProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const { mounted, closing } = useExitPhase(p.open, EXIT_MODAL_MS);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const autoLayerId = useId();
  const layerId = p.layerId ?? autoLayerId;
  const titleId = useId();
  /** 遮罩上按下的那一下必须也在遮罩上抬起才关（面板里拖选到外面不该关闭） */
  const maskDown = useRef(false);

  useLayer(layerId, p.open);
  useEscape(p.open, layerId, p.onClose);
  useLayerFocus(p.open && mounted, panelRef, true, layerId);
  useScrollLock(p.open);

  if (!mounted || typeof document === "undefined") return null;

  const domAttrs = p.base ? baseDomProps(p.base, { omitScope: true, omitAriaLabel: true }) : {};

  return createPortal(
    <div
      {...scopeProps(p.scope)}
      className={one("scrim").variant(p.scrimVariant).state("closing", closing).toString()}
      onPointerDown={(e) => {
        maskDown.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (!p.maskClose || e.target !== e.currentTarget || !maskDown.current) return;
        p.onClose();
      }}
    >
      <div
        ref={panelRef}
        {...domAttrs}
        className={panelClass({ name: p.name, variant: p.variant, size: p.size, closing, className: p.className })}
        role="dialog"
        aria-modal="true"
        aria-labelledby={p.title ? titleId : undefined}
        aria-label={p.title ? undefined : p.label}
        tabIndex={-1}
      >
        {p.leading}
        {p.title || p.closeButton !== false ? (
          <div className="og-panel-head">
            {p.title ? (
              <div className="og-panel-title" id={titleId}>
                {p.title}
              </div>
            ) : null}
            {p.closeButton !== false ? (
              <IconBtn
                className="og-panel-close"
                label={guiText("gui.action.close")}
                size="sm"
                icon={<IconX size="sm" />}
                onClick={p.onClose}
              />
            ) : null}
          </div>
        ) : null}
        <div className={cx("og-panel-body", p.bodyClassName)}>{p.children}</div>
        {p.foot ? <div className="og-panel-foot">{p.foot}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/* ── Modal ──────────────────────────────────────────────────────────────── */

export interface ModalProps extends OneBase {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  foot?: ReactNode;
  size?: OGSize;
  /** 点遮罩关闭（默认 true） */
  maskClose?: boolean;
  /** 右上角关闭按钮（默认 true） */
  closeButton?: boolean;
  children?: ReactNode;
}

/** 对话框：全站的唯一模态。portal 到 body，遮罩 + 面板，Esc / 遮罩 / 按钮三个出口都走退场相位 */
export function Modal({
  open, onClose, title, foot, size = "md", maskClose = true, closeButton = true, scope, className, children, ...rest
}: ModalProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <ModalShell
      open={open}
      onClose={onClose}
      name="modal"
      size={size}
      title={title}
      foot={foot}
      closeButton={closeButton}
      maskClose={maskClose}
      label={rest["aria-label"] ?? guiText("gui.overlay.dialog")}
      scope={scope}
      className={className}
      base={rest as Record<string, unknown>}
    >
      {children}
    </ModalShell>
  );
}

/* ── Sheet ──────────────────────────────────────────────────────────────── */

export interface SheetProps extends OneBase {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  foot?: ReactNode;
  size?: OGSize;
  maskClose?: boolean;
  closeButton?: boolean;
  children?: ReactNode;
}

/** 底部表：手机上是贴底通栏 + 抓手 + 安全区，桌面上退化成居中面板（同一个 API） */
export function Sheet({
  open, onClose, title, foot, size = "md", maskClose = true, closeButton = true, scope, className, children, ...rest
}: SheetProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const mobile = useAxes().platform === "mobile";
  return (
    <ModalShell
      open={open}
      onClose={onClose}
      name="sheet"
      variant={mobile ? "bottom" : "center"}
      size={mobile ? undefined : size}
      scrimVariant={mobile ? "sheet" : undefined}
      leading={mobile ? <span className="og-sheet-grip" aria-hidden="true" /> : null}
      title={title}
      foot={foot}
      closeButton={closeButton}
      maskClose={maskClose}
      label={rest["aria-label"] ?? guiText("gui.overlay.panel")}
      scope={scope}
      className={className}
      base={rest as Record<string, unknown>}
    >
      {children}
    </ModalShell>
  );
}

/* ── Drawer ─────────────────────────────────────────────────────────────── */

export interface DrawerProps extends Omit<OneBase, "size"> {
  open: boolean;
  onClose: () => void;
  side?: "left" | "right";
  title?: ReactNode;
  foot?: ReactNode;
  maskClose?: boolean;
  closeButton?: boolean;
  children?: ReactNode;
}

/** 侧栏抽屉：只动 transform 滑入滑出，左右只差位移方向（同一份 CSS） */
export function Drawer({
  open, onClose, side = "right", title, foot, maskClose = true, closeButton = true, scope, className, children, ...rest
}: DrawerProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <ModalShell
      open={open}
      onClose={onClose}
      name="drawer"
      variant={side}
      scrimVariant="drawer"
      title={title}
      foot={foot}
      closeButton={closeButton}
      maskClose={maskClose}
      label={rest["aria-label"] ?? guiText("gui.overlay.drawer")}
      scope={scope}
      className={className}
      base={rest as Record<string, unknown>}
    >
      {children}
    </ModalShell>
  );
}

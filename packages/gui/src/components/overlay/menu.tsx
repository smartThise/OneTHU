/* ════════════════════════════════════════════════════════════════════════════
 * OneGUI · 菜单族（Menu / ContextMenu / ActionSheet）
 *
 * 三者共用同一份菜单项模型与键盘逻辑；ActionSheet 与 ModalShell 共享同一 layerId，
 * 嵌套打开上层浮层时下层动作表不再截获键盘事件。
 * ══════════════════════════════════════════════════════════════════════════ */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useOneGUILocale } from "../../locale.js";
import { useAxes } from "../../pipeline/react.js";
import { useExitPhase } from "../exit.js";
import { baseDomProps, cx, one, scopeProps, type OneBase } from "../kit.js";
import {
  EXIT_FLOAT_MS, dynamicStyle, floatingClass, useFloating,
  type OverlayAnchor, type RectLike,
} from "./floating.js";
import { layerTop, useDismiss, useEscape, useLayer, useLayerFocus } from "./layer.js";
import { ModalShell } from "./modal.js";

/** 菜单项：一个动作，或一条分隔线（Menu / ContextMenu / ActionSheet 共用同一份模型） */
export interface MenuAction {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  /** 危险动作（删除 / 忽略）：走语义红 */
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
}

export type MenuItem = MenuAction | "separator";

function MenuItemList(p: {
  items: readonly MenuItem[];
  listId: string;
  active: number | null;
  onHover: (i: number) => void;
  onPick: (i: number, item: MenuAction) => void;
  role?: string;
  label?: string;
}): ReactNode {
  return (
    <div
      className="og-menu-list"
      role={p.role ?? "presentation"}
      aria-label={p.label}
      onPointerLeave={() => p.onHover(-1)}
    >
      {p.items.map((item, i) =>
        item === "separator" ? (
          <div key={`sep-${i}`} className="og-menu-sep" role="separator" />
        ) : (
          <button
            key={item.id}
            id={`${p.listId}-${i}`}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={cx(
              "og-menu-item",
              item.danger ? "is-danger" : "",
              item.disabled ? "is-disabled" : "",
              p.active === i ? "is-active" : "",
            )}
            aria-disabled={item.disabled || undefined}
            onPointerEnter={() => {
              if (!item.disabled) p.onHover(i);
            }}
            onClick={() => {
              if (!item.disabled) p.onPick(i, item);
            }}
          >
            {item.icon ? (
              <span className="og-menu-icon" aria-hidden="true">
                {item.icon}
              </span>
            ) : null}
            <span className="og-menu-label">{item.label}</span>
          </button>
        ),
      )}
    </div>
  );
}

/** 上下移动一格：跳过分隔线与禁用项，到头绕回 */
function step(items: readonly MenuItem[], from: number, dir: 1 | -1): number | null {
  const n = items.length;
  if (n === 0) return null;
  let i = from;
  for (let k = 0; k < n; k += 1) {
    i = (i + dir + n) % n;
    const it = items[i];
    if (it !== undefined && it !== "separator" && !it.disabled) return i;
  }
  return null;
}

interface MenuKeysOptions {
  open: boolean;
  items: readonly MenuItem[];
  active: number | null;
  setActive: (i: number) => void;
  onPick: (i: number, item: MenuAction) => void;
  listId: string;
  closeOnTab: boolean;
  onClose: () => void;
  layerId: string;
}

/** 菜单键盘：↑↓ 移动（跳过分隔与禁用）、Home/End 到两端、Enter/Space 选中；Esc 由 useEscape 负责 */
function useMenuKeys(p: MenuKeysOptions): void {
  const { open, items, active, setActive, onPick, listId, closeOnTab, onClose, layerId } = p;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (!layerTop(layerId)) return;
      if (closeOnTab && e.key === "Tab") {
        onClose();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
        const dir: 1 | -1 = e.key === "ArrowUp" ? -1 : 1;
        const from = active === null || active < 0 ? (dir === 1 ? -1 : 0) : active;
        const next = e.key === "Home" ? step(items, -1, 1) : e.key === "End" ? step(items, 0, -1) : step(items, from, dir);
        if (next === null) return;
        e.preventDefault();
        setActive(next);
        const el = document.getElementById(`${listId}-${next}`);
        if (el) {
          el.focus({ preventScroll: true });
          el.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        const idx = active === null || active < 0 ? step(items, -1, 1) : active;
        const it = idx === null ? undefined : items[idx];
        if (idx === null || it === undefined || it === "separator" || it.disabled) return;
        e.preventDefault();
        onPick(idx, it);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, items, active, setActive, onPick, listId, closeOnTab, onClose, layerId]);
}

interface AnchoredMenuProps {
  open: boolean;
  onClose: () => void;
  anchor: OverlayAnchor;
  items: readonly MenuItem[];
  title?: ReactNode;
  label: string;
  scope?: string;
  className?: string;
  base?: Record<string, unknown>;
}

/** 锚定菜单本体：Menu 给元素锚点，ContextMenu 给坐标合成的矩形 —— 落位与键盘只有这一份 */
function AnchoredMenu(p: AnchoredMenuProps): ReactNode {
  const { mounted, closing } = useExitPhase(p.open, EXIT_FLOAT_MS);
  const layerId = useId();
  const listId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [fallback, setFallback] = useState<RectLike | null>(null);
  const { ref, placement } = useFloating({
    open: p.open,
    mounted,
    anchor: p.anchor ?? fallback,
    side: "bottom",
    align: "start",
    dep: p.items.length,
  });
  const pick = useCallback(
    (_i: number, item: MenuAction): void => {
      item.onSelect?.();
      p.onClose();
    },
    [p.onClose],
  );

  useLayoutEffect(() => {
    if (!p.open || p.anchor) {
      setFallback(null);
      return;
    }
    const activeEl = document.activeElement;
    setFallback(
      activeEl instanceof Element && activeEl !== document.body && activeEl !== document.documentElement
        ? activeEl.getBoundingClientRect()
        : null,
    );
  }, [p.open, p.anchor]);

  useLayer(layerId, p.open);
  useEscape(p.open, layerId, p.onClose);
  useDismiss(p.open, layerId, ref, p.onClose);
  useLayerFocus(p.open && mounted, ref);
  useMenuKeys({ open: p.open, items: p.items, active, setActive, onPick: pick, listId, closeOnTab: true, onClose: p.onClose, layerId });
  useEffect(() => {
    if (p.open) setActive(null);
  }, [p.open, p.items]);

  if (!mounted || typeof document === "undefined") return null;
  const domAttrs = p.base ? baseDomProps(p.base, { omitScope: true, omitAriaLabel: true }) : {};
  return createPortal(
    <div
      ref={ref}
      {...domAttrs}
      {...scopeProps(p.scope)}
      className={cx(
        floatingClass({ skin: "float", side: placement?.side, placed: Boolean(placement), closing }),
        one("menu").toString(),
        p.className,
      )}
      role="menu"
      aria-label={p.label}
      tabIndex={-1}
      data-og-dynamic="overlay"
      style={dynamicStyle(placement)}
    >
      {p.title !== undefined && p.title !== null ? <div className="og-menu-title">{p.title}</div> : null}
      <MenuItemList items={p.items} listId={listId} active={active} onHover={setActive} onPick={pick} />
    </div>,
    document.body,
  );
}

/* ── Menu ───────────────────────────────────────────────────────────────── */

export interface MenuProps extends Omit<OneBase, "size"> {
  open: boolean;
  onClose: () => void;
  /** 锚点：触发元素或它的实测矩形 */
  anchor?: OverlayAnchor;
  items: MenuItem[];
  /** 顶部标题行（长按菜单的"文件名"） */
  title?: ReactNode;
  /** 无障碍名；不给就用 title，再不给是"操作菜单" */
  label?: string;
}

/** 锚定菜单：贴着触发元素开，放不下自己翻转并夹进视口，点外面 / Esc / Tab 关闭 */
export function Menu({ open, onClose, anchor, items, title, label, scope, className, ...rest }: MenuProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <AnchoredMenu
      open={open}
      onClose={onClose}
      anchor={anchor}
      items={items}
      title={title}
      label={label ?? (typeof title === "string" ? title : guiText("gui.overlay.actionMenu"))}
      scope={scope}
      className={className}
      base={rest as Record<string, unknown>}
    />
  );
}

/* ── ContextMenu ────────────────────────────────────────────────────────── */

export interface ContextMenuProps extends Omit<OneBase, "size"> {
  open: boolean;
  onClose: () => void;
  /** 视口坐标（右键 / 长按的落点） */
  x: number;
  y: number;
  items: MenuItem[];
  title?: ReactNode;
  label?: string;
}

/** 右键 / 长按菜单：与 Menu 同一个本体，只是锚点是一对坐标（零尺寸矩形） */
export function ContextMenu({ open, onClose, x, y, items, title, label, scope, className, ...rest }: ContextMenuProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const anchor = useMemo<RectLike>(() => ({ top: y, left: x, right: x, bottom: y, width: 0, height: 0 }), [x, y]);
  return (
    <AnchoredMenu
      open={open}
      onClose={onClose}
      anchor={anchor}
      items={items}
      title={title}
      label={label ?? guiText("gui.overlay.actionMenu")}
      scope={scope}
      className={className}
      base={rest as Record<string, unknown>}
    />
  );
}

/* ── ActionSheet ────────────────────────────────────────────────────────── */

export interface ActionSheetProps extends Omit<OneBase, "size"> {
  open: boolean;
  onClose: () => void;
  items: MenuItem[];
  title?: ReactNode;
  /** 底部"取消"行（手机上的动作表惯例；不给就不渲染） */
  cancelLabel?: string;
  maskClose?: boolean;
}

/** 动作表：手机上贴底动作列表，桌面上居中面板；与 ModalShell 共享 layerId 避免键位串层 */
export function ActionSheet({
  open, onClose, items, title, cancelLabel, maskClose = true, scope, className, ...rest
}: ActionSheetProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const mobile = useAxes().platform === "mobile";
  const layerId = useId();
  const listId = useId();
  const [active, setActive] = useState<number | null>(null);
  const pick = useCallback(
    (_i: number, item: MenuAction): void => {
      item.onSelect?.();
      onClose();
    },
    [onClose],
  );

  useMenuKeys({ open, items, active, setActive, onPick: pick, listId, closeOnTab: false, onClose, layerId });
  useEffect(() => {
    if (open) setActive(null);
  }, [open, items]);

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      layerId={layerId}
      name="sheet"
      variant={mobile ? "bottom" : "center"}
      size={mobile ? undefined : "md"}
      scrimVariant={mobile ? "sheet" : undefined}
      leading={mobile ? <span className="og-sheet-grip" aria-hidden="true" /> : null}
      title={title}
      closeButton={!mobile}
      maskClose={maskClose}
      label={rest["aria-label"] ?? guiText("gui.overlay.actions")}
      scope={scope}
      className={className}
      bodyClassName="og-action-body"
      base={rest as Record<string, unknown>}
    >
      <MenuItemList
        items={items}
        listId={listId}
        active={active}
        onHover={setActive}
        onPick={pick}
        role="menu"
        label={typeof title === "string" ? undefined : guiText("gui.overlay.actions")}
      />
      {cancelLabel ? (
        <>
          <div className="og-menu-sep" role="separator" />
          <button type="button" className="og-menu-item og-action-cancel" onClick={onClose}>
            <span className="og-menu-label">{cancelLabel}</span>
          </button>
        </>
      ) : null}
    </ModalShell>
  );
}

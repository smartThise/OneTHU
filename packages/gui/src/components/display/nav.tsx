/* OneGUI · 导航小件与代码块（Breadcrumb / Pagination / CodeBlock） */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useOneGUILocale } from "../../locale.js";
import { baseDomProps, cx, type OGSize, type OneBase } from "../kit.js";

/* ── Breadcrumb ─────────────────────────────────────────────────────── */

export interface BreadcrumbProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  items: Array<{ label: ReactNode; onClick?: () => void }>;
  separator?: ReactNode;
}

export function Breadcrumb({ items, separator = "/", className, ...base }: BreadcrumbProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  return (
    <nav {...baseDomProps(base as Record<string, unknown>)} className={cx("og-crumbs", className)} aria-label={guiText("gui.breadcrumb.label")}>
      {items.map((item, i) => {
        const last = i === items.length - 1;
        return (
          <span key={i} className="og-crumb-wrap">
            {i > 0 ? <span className="og-crumb-sep" aria-hidden="true">{separator}</span> : null}
            <button
              type="button"
              className={cx("og-crumb", last ? "is-current" : "")}
              onClick={last ? undefined : item.onClick}
              disabled={last}
              aria-current={last ? "page" : undefined}
            >
              {item.label}
            </button>
          </span>
        );
      })}
    </nav>
  );
}

/* ── Pagination ─────────────────────────────────────────────────────── */

export interface PaginationProps extends Pick<OneBase, "id" | "scope" | "className" | "data-testid"> {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  size?: OGSize;
}

export function Pagination({ page, pageCount, onChange, size = "md", className, ...base }: PaginationProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  if (pageCount <= 1) return null;
  const pages: Array<number | "…"> = [];
  for (let p = 1; p <= pageCount; p += 1) {
    if (p === 1 || p === pageCount || Math.abs(p - page) <= 1) pages.push(p);
    else if (pages[pages.length - 1] !== "…") pages.push("…");
  }
  return (
    <nav
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx("og-pagination", size !== "md" ? `og-pagination--${size}` : "", className)}
    >
      <button
        type="button"
        className="og-page-btn"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
        aria-label={guiText("gui.pagination.previous")}
      >
        ‹
      </button>
      {pages.map((p, i) => (p === "…"
        ? <span key={`e${i}`} className="og-page-ellipsis">…</span>
        : (
          <button
            key={p}
            type="button"
            className={cx("og-page-btn", p === page ? "is-current" : "")}
            onClick={() => onChange(p)}
            aria-current={p === page ? "page" : undefined}
          >
            {p}
          </button>
        )))}
      <button
        type="button"
        className="og-page-btn"
        disabled={page >= pageCount}
        onClick={() => onChange(page + 1)}
        aria-label={guiText("gui.pagination.next")}
      >
        ›
      </button>
    </nav>
  );
}

/* ── CodeBlock ──────────────────────────────────────────────────────── */

export interface CodeBlockProps extends OneBase {
  code: string;
  lang?: string;
  onCopy?: () => void;
}

export function CodeBlock({ code, lang, onCopy, className, ...base }: CodeBlockProps): ReactNode {
  const { t: guiText } = useOneGUILocale();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  return (
    <pre {...baseDomProps(base as Record<string, unknown>)} className={cx("og-code", className)} data-lang={lang}>
      <code>{code}</code>
      <button
        type="button"
        className="og-code-copy"
        onClick={() => {
          void navigator.clipboard?.writeText(code);
          setCopied(true);
          if (timer.current !== null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => {
            timer.current = null;
            setCopied(false);
          }, 1200);
          onCopy?.();
        }}
      >
        {copied ? guiText("gui.code.copied") : guiText("gui.code.copy")}
      </button>
    </pre>
  );
}

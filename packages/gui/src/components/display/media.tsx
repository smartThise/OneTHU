/* OneGUI · 媒体展示（Avatar / FocalImage） */
import type { CSSProperties, ReactNode } from "react";
import { baseDomProps, cx, normalizeTone, one, type OneBase } from "../kit.js";

/* ── Avatar ─────────────────────────────────────────────────────────── */

export type AvatarTone = "neutral" | "accent" | "brand" | "info" | "success" | "warning" | "error";

export interface AvatarProps extends Omit<OneBase, "size"> {
  name?: string;
  src?: string;
  size?: "sm" | "md" | "lg" | "xl";
  tone?: AvatarTone;
}

const HASH_TONES: AvatarTone[] = ["accent", "info", "success", "warning", "error"];

function toneOf(seed: string): AvatarTone {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) % 997;
  return HASH_TONES[h % HASH_TONES.length] ?? "accent";
}

export function Avatar({ name, src, size = "md", tone, className, ...base }: AvatarProps): ReactNode {
  const seed = name ?? "";
  const rawTone = tone ?? (seed ? toneOf(seed) : "neutral");
  const cssTone = rawTone === "brand" ? "accent" : normalizeTone(rawTone);
  return (
    <span
      {...baseDomProps(base as Record<string, unknown>, { omitAriaLabel: true })}
      className={cx(one("avatar").size(size).tone(cssTone).toString(), className)}
      aria-label={base["aria-label"] ?? name}
      role="img"
    >
      {src ? <img src={src} alt={name ?? ""} /> : (seed ? [...seed][0] : null)}
    </span>
  );
}

/* ── FocalImage ─────────────────────────────────────────────────────── */

/** A cropped media image. Only focal point and zoom are dynamic geometry;
 * colors and layout remain owned by OneGUI. */
export interface FocalImageProps extends Omit<OneBase, "size"> {
  src: string;
  alt?: string;
  focusX?: number;
  focusY?: number;
  zoom?: number;
}

export function FocalImage({ src, alt = "", focusX = 0.5, focusY = 0.5, zoom = 1, className, ...base }: FocalImageProps): ReactNode {
  const bounded = (v: number, fallback: number, min: number, max: number): number =>
    Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  return (
    <img
      {...baseDomProps(base as Record<string, unknown>)}
      className={cx(one("focal-image").toString(), className)}
      src={src}
      alt={alt}
      draggable={false}
      data-og-dynamic="focal-image"
      style={{
        "--og-c-image-x": `${bounded(focusX, 0.5, 0, 1) * 100}%`,
        "--og-c-image-y": `${bounded(focusY, 0.5, 0, 1) * 100}%`,
        "--og-c-image-zoom": bounded(zoom, 1, 1, 5),
      } as CSSProperties}
    />
  );
}

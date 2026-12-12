import { useLocale as useUiLocale } from "../../i18n/index.js";
/**
 * 壁纸渲染件（2026-10-13 二期）：
 * - WallpaperVideoBox：动态壁纸 <video> 层（自动播放 / 循环 / 静音起播；inactive 面板暂停省电）。
 *   浏览器自动播放策略要求先静音起播——声音开关（设置→外观，默认关）在用户手势的渲染里
 *   才放开 muted，放开动作天然在手势上下文内。画面上固定叠 20% 暗纱保证内容可读。
 * - ShellWallpaperLayer：壳层「全屏档」壁纸——挂在 .explorer-shell 首位，fixed 铺满、
 *   z-index 在栏体之下/内容之下（栏体玻璃透出它）；同时给 shell 挂 has-shell-wallpaper
 *   与 data-wallpaper-lum="dark|light"，栏体玻璃与文字色据此分支（见 explorer.css）。
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  displayRef,
  ensureWallpaperLum,
  shellWallpaperSnapshot,
  subscribeWallpaper,
  videoSoundSnapshot,
  wallpaperImageCss,
} from "../../state/wallpaper.js";
import {
  isEmbeddedPreviewFrame,
  isTauriDesktopRuntime,
  pushNativeWallpaper,
  pushWebGLWallpaperMeta,
  useLiquidShellMode,
  useMacNativeGlass,
  useShouldUseWebGLGlass,
} from "../../state/macShell.js";
import { WindowsGlassCanvas } from "../windows/WindowsGlassCanvas.js";

/** Tauri 本地磁盘壁纸 → dataURL 缓存（供 WebGL2 与 Cmd+Shift+P 取景框 iframe 零跨域读取） */
const localWallpaperDataCache = new Map<string, string>();
function guessImageMime(path: string): string {
  const low = path.toLowerCase();
  if (low.endsWith(".png")) return "image/png";
  if (low.endsWith(".webp")) return "image/webp";
  if (low.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

/** 将内置线性渐变（aurora / dusk / matcha / ink）光栅化为 512×512 PNG dataURL，供原生 Layer 0 承载 */
const builtinDataUrlCache = new Map<string, string>();
function rasterizeBuiltinGradient(ref: string, css: string | null): string | null {
  if (!css || typeof document === "undefined") return null;
  const hit = builtinDataUrlCache.get(ref);
  if (hit) return hit;
  try {
    const m = /linear-gradient\(\s*([\d.]+)deg\s*,\s*(.+)\)/i.exec(css);
    if (!m) return null;
    const deg = Number(m[1] ?? 135);
    const stops = (m[2] ?? "").split(",").map((part) => {
      const p = part.trim().split(/\s+/);
      const color = p[0] ?? "";
      const pct = p[1]?.endsWith("%") ? parseFloat(p[1]) / 100 : null;
      return { color, pct };
    }).filter((s) => s.color !== "");
    if (stops.length < 2) return null;
    const S = 512;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const rad = ((deg - 90) * Math.PI) / 180;
    const dx = Math.cos(rad) * S * 0.5;
    const dy = Math.sin(rad) * S * 0.5;
    const grad = ctx.createLinearGradient(S * 0.5 - dx, S * 0.5 - dy, S * 0.5 + dx, S * 0.5 + dy);
    stops.forEach((s, idx) => {
      const offset = s.pct !== null && Number.isFinite(s.pct) ? Math.max(0, Math.min(1, s.pct)) : idx / (stops.length - 1);
      grad.addColorStop(offset, s.color);
    });
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, S, S);
    const url = canvas.toDataURL("image/png");
    builtinDataUrlCache.set(ref, url);
    return url;
  } catch {
    return null;
  }
}

export function WallpaperVideoBox({
  src,
  sound,
  active,
}: {
  src: string;
  sound: boolean;
  active: boolean;
}): ReactNode {
  const uiLocale = useUiLocale();

  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (active) void v.play().catch(() => undefined);
    else v.pause();
  }, [active, src]);
  return (
    <div className="wall-video-layer" aria-hidden="true">
      <video ref={ref} src={displayRef(src)} autoPlay muted={!sound} loop playsInline />
      <div className="wall-video-veil" />
    </div>
  );
}

export function ShellWallpaperLayer(): ReactNode {
  const uiLocale = useUiLocale();

  const wp = useSyncExternalStore(subscribeWallpaper, shellWallpaperSnapshot, shellWallpaperSnapshot);
  const sound = useSyncExternalStore(subscribeWallpaper, videoSoundSnapshot, videoSoundSnapshot);
  const liquidMode = useLiquidShellMode();
  const liquidActive = liquidMode !== "off";
  const useWebGL = useShouldUseWebGLGlass();
  const nativeGlass = useMacNativeGlass();
  const anchor = useRef<HTMLDivElement | null>(null);
  const [localDataUrl, setLocalDataUrl] = useState<string | null>(() => {
    if (wp?.kind === "image" && wp.ref.startsWith("local:")) {
      return localWallpaperDataCache.get(wp.ref.slice("local:".length)) ?? null;
    }
    return null;
  });

  /* 本地落盘壁纸（local:）在 WebGL2（Windows WebView2 / Cmd+Shift+P 取景框 iframe）中
     通过既有 Rust wallpaper_read 读为零跨域 dataURL，杜绝 WKWebView asset:// CORS 污染纹理导致壁纸消失。 */
  useEffect(() => {
    if (!wp || wp.kind !== "image" || !wp.ref.startsWith("local:")) {
      setLocalDataUrl(null);
      return;
    }
    if ((!useWebGL && !isEmbeddedPreviewFrame()) || !isTauriDesktopRuntime()) {
      setLocalDataUrl(null);
      return;
    }
    const path = wp.ref.slice("local:".length);
    const cached = localWallpaperDataCache.get(path);
    if (cached) {
      setLocalDataUrl(cached);
      return;
    }
    let cancelled = false;
    void invoke<string>("wallpaper_read", { path })
      .then((b64) => {
        if (cancelled || !b64) return;
        const url = `data:${guessImageMime(path)};base64,${b64}`;
        localWallpaperDataCache.set(path, url);
        setLocalDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setLocalDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [wp, useWebGL]);

  useEffect(() => {
    const shell = anchor.current?.parentElement;
    if (!shell) return;
    if (!wp) {
      shell.removeAttribute("data-wallpaper-lum");
      shell.classList.remove("has-shell-wallpaper");
      return;
    }
    shell.classList.add("has-shell-wallpaper");
    shell.setAttribute("data-wallpaper-lum", wp.lum);
    /* 图片壁纸：确保亮度已采样（算完发变更，纱与文字分支自动收敛） */
    if (wp.kind === "image") ensureWallpaperLum(wp.ref);
  }, [wp]);

  /* 同步壁纸到 Windows WebGL2 GPU 计算层（支持静态图 / 本地落盘图 / 内置渐变 / 动态视频） */
  useEffect(() => {
    if (!liquidActive || !useWebGL) {
      pushWebGLWallpaperMeta("none", "", "", "none");
      return;
    }
    if (!wp) {
      pushWebGLWallpaperMeta("none", "", "", "none");
      return;
    }
    if (wp.kind === "video") {
      pushWebGLWallpaperMeta("video", displayRef(wp.ref), "", wp.lum);
      return;
    }
    if (wp.kind === "builtin") {
      pushWebGLWallpaperMeta("builtin", "", wp.backgroundImage ?? "", wp.lum);
      return;
    }
    if (wp.ref.startsWith("local:") && isTauriDesktopRuntime()) {
      if (localDataUrl) {
        pushWebGLWallpaperMeta("image", localDataUrl, "", wp.lum);
      }
      return;
    }
    pushWebGLWallpaperMeta("image", displayRef(wp.ref), "", wp.lum);
  }, [wp, liquidActive, useWebGL, localDataUrl]);

  /* 跨平台原生液态玻璃（macOS AppKit / Android AGSL / Windows WebGL2）：
     将静态/内置渐变壁纸同步到原生 Layer 0，使底层液态玻璃真实折射用户壁纸。 */
  useEffect(() => {
    if (!liquidActive || !nativeGlass) {
      void pushNativeWallpaper("none");
      return;
    }
    if (!wp) {
      void pushNativeWallpaper("none");
      return;
    }
    if (wp.kind === "video") {
      void pushNativeWallpaper("video");
      return;
    }
    if (wp.ref.startsWith("local:")) {
      void pushNativeWallpaper("file", wp.ref.slice("local:".length), wp.lum);
      return;
    }
    if (wp.ref.startsWith("data:image/")) {
      void pushNativeWallpaper("data", wp.ref, wp.lum);
      return;
    }
    if (wp.ref.startsWith("builtin:")) {
      const png = rasterizeBuiltinGradient(wp.ref, wp.backgroundImage);
      if (png) void pushNativeWallpaper("data", png, wp.lum);
      else void pushNativeWallpaper("none");
      return;
    }
    void pushNativeWallpaper("none");
  }, [wp, liquidActive, nativeGlass]);

  const fallbackBgImage = (() => {
    if (!wp || wp.kind === "video") return undefined;
    if (localDataUrl && wp.kind === "image" && wp.ref.startsWith("local:")) {
      return wallpaperImageCss(localDataUrl, wp.ref);
    }
    return wp.backgroundImage ?? undefined;
  })();

  return (
    <div ref={anchor} className="shell-wallpaper" aria-hidden="true">
      <WindowsGlassCanvas />
      {wp && wp.kind === "video" ? <WallpaperVideoBox src={wp.ref} sound={sound} active /> : null}
      {wp && wp.kind !== "video" ? (
        <div className="shell-wallpaper-img" style={{ backgroundImage: fallbackBgImage }} />
      ) : null}
    </div>
  );
}

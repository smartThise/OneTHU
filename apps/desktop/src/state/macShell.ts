/**
 * 跨平台新一代液态玻璃壳统一状态与原生/计算引擎桥接：
 *   - macOS 横屏（≥600px）：AppKit NSGlassEffectView 桌面悬浮侧栏 + 顶栏三胶囊（data-mac-shell="tahoe"）；
 *   - macOS 竖屏/窄窗（<600px，含 ?ios=1）：iOS 26 原生 AppKit Liquid Glass 浮动顶栏 + 底部三胶囊液态坞（data-mac-shell="ios-compact"）；
 *   - Android 原生（含 ?android=1）：Kotlin Android 13+ AGSL RuntimeShader 真液态玻璃 + WebView 零延迟滚动补偿（data-android-shell="liquid"）；
 *   - Windows 桌面/窄窗（含 ?windows=1）：DWM 沉浸标题栏/圆角 + 全屏 GPU WebGL2 实时计算模拟 Apple Liquid Glass（data-win-shell="liquid"）。
 *
 * 所有宿主共用同一套 data-glass-native="1" 与语义令牌协议，确保四端完成度与观感严格一致。
 */
import { useSyncExternalStore } from "react";
import { isAndroidNavigator, isWindowsNavigator } from "../lib/androidHost.js";
import { isPhoneViewport } from "./platform.js";

export type MacShellStyle = "tahoe" | "classic";
export type LiquidShellMode = "desktop" | "compact" | "off";
export type GlassEngineKind = "macos-native" | "android-agsl" | "windows-webgl" | "none";

const STYLE_KEY = "onethu.macos.shell.v1";
const COLLAPSE_KEY = "onethu.macos.sidebar.collapsed.v1";

interface LiquidHostWindow extends Window {
  __ONETHU_HOST_OS__?: string;
  __ONETHU_MACOS_GLASS__?: boolean;
  __ONETHU_MACOS_LIQUID__?: boolean;
  __ONETHU_ANDROID_GLASS__?: boolean;
  __ONETHU_COMPUTE_GLASS__?: boolean;
  __TAURI_INTERNALS__?: {
    invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
}

function getQueryParam(key: string): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get(key);
}

function queryOverride(): MacShellStyle | null {
  const q = getQueryParam("macos");
  if (q === "1" || q === "tahoe" || q === "true") return "tahoe";
  if (q === "0" || q === "classic" || q === "false") return "classic";
  const w = getQueryParam("windows");
  if (w === "1" || w === "liquid" || w === "true") return "tahoe";
  if (w === "0" || w === "classic" || w === "false") return "classic";
  const a = getQueryParam("android");
  if (a === "1" || a === "liquid" || a === "true") return "tahoe";
  if (a === "0" || a === "classic" || a === "false") return "classic";
  const ios = getQueryParam("ios");
  if (ios === "1" || ios === "true") return "tahoe";
  return null;
}

export function isIosPreviewOverride(): boolean {
  const q = getQueryParam("ios");
  return q === "1" || q === "true";
}

export function isWindowsPreviewOverride(): boolean {
  const q = getQueryParam("windows");
  return q === "1" || q === "liquid" || q === "true";
}

export function isAndroidPreviewOverride(): boolean {
  const q = getQueryParam("android");
  return q === "1" || q === "liquid" || q === "true";
}

/** 当前运行宿主是否为 macOS 桌面（含 ?macos=1 / ?ios=1 调试覆盖） */
export function isMacDesktopHost(): boolean {
  if (typeof window === "undefined") return false;
  if (isWindowsPreviewOverride() || isAndroidPreviewOverride()) return false;
  if (isIosPreviewOverride()) return true;
  const q = getQueryParam("macos");
  if (q === "1" || q === "tahoe" || q === "true") return true;
  if (q === "0" || q === "classic" || q === "false") return false;
  const w = window as LiquidHostWindow;
  if (w.__ONETHU_HOST_OS__ === "macos") return true;
  if (w.__ONETHU_HOST_OS__ && w.__ONETHU_HOST_OS__ !== "macos") return false;
  const plat = typeof navigator !== "undefined" ? navigator.platform ?? "" : "";
  const touch = typeof navigator !== "undefined" ? navigator.maxTouchPoints ?? 0 : 0;
  return /Mac/i.test(plat) && touch <= 1;
}

/** 当前运行宿主是否为 Android（绕开伪装 Windows UA，支持 ?android=1 调试覆盖） */
export function isAndroidHost(): boolean {
  if (typeof window === "undefined") return false;
  if (isAndroidPreviewOverride()) return true;
  if (isWindowsPreviewOverride() || isIosPreviewOverride()) return false;
  const w = window as LiquidHostWindow;
  if (w.__ONETHU_HOST_OS__ === "android") return true;
  if (w.__ONETHU_HOST_OS__ && w.__ONETHU_HOST_OS__ !== "android") return false;
  return typeof navigator !== "undefined" && isAndroidNavigator(navigator);
}

/** 当前运行宿主是否为 Windows 桌面（绕开伪装 Windows UA，支持 ?windows=1 调试覆盖） */
export function isWindowsDesktopHost(): boolean {
  if (typeof window === "undefined") return false;
  if (isWindowsPreviewOverride()) return true;
  if (isAndroidPreviewOverride() || isIosPreviewOverride()) return false;
  const qm = getQueryParam("macos");
  if (qm === "1" || qm === "tahoe" || qm === "true") return false;
  const w = window as LiquidHostWindow;
  if (w.__ONETHU_HOST_OS__ === "windows") return true;
  if (w.__ONETHU_HOST_OS__ && w.__ONETHU_HOST_OS__ !== "windows") return false;
  if (isAndroidHost() || isMacDesktopHost()) return false;
  return typeof navigator !== "undefined" && isWindowsNavigator(navigator);
}

/** 当前宿主是否支持新一代液态玻璃壳（macOS / Android / Windows） */
export function isLiquidShellHost(): boolean {
  return isMacDesktopHost() || isAndroidHost() || isWindowsDesktopHost();
}

/** 是否运行在 Tauri 原生桌面/移动壳内 */
export function isTauriDesktopRuntime(): boolean {
  if (typeof window === "undefined") return false;
  return "__TAURI_INTERNALS__" in window;
}

/** 是否为 dev 竖屏取景框宿主页（?phone-frame=1 外壳，不应挂主窗口液态玻璃） */
export function isPhoneFrameHost(): boolean {
  return getQueryParam("phone-frame") !== null;
}

/** 是否为嵌入在取景框 iframe 内的预览文档（绝不反向操纵父窗口原生 NSWindow 壁纸/玻璃） */
export function isEmbeddedPreviewFrame(): boolean {
  if (typeof window === "undefined") return false;
  if (getQueryParam("__phone_frame") !== null) return true;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/** 是否允许向宿主原生窗口（AppKit NSWindow / Android Activity / Win32 DWM）发送窗口级命令 */
function isNativeWindowBridgeAllowed(): boolean {
  return isTauriDesktopRuntime() && !isEmbeddedPreviewFrame() && !isPhoneFrameHost();
}

function readExplicitPref(): MacShellStyle | null {
  try {
    const raw = localStorage.getItem(STYLE_KEY);
    if (raw === "classic" || raw === "tahoe") return raw;
    return null;
  } catch {
    return null;
  }
}

function defaultStyleForHost(): MacShellStyle {
  // macOS 桌面（含竖屏窄窗）与原生 Tauri Android/Windows 默认开启新一代液态玻璃壳；
  // 普通 Win32/Android 网页浏览器默认保持伙伴既有 OneGUI 经典壳 + Chromium 光学折射管线（用户可在设置里一键开启，且 ?windows=1/?android=1 预览直开）。
  if (isMacDesktopHost()) return "tahoe";
  if (isTauriDesktopRuntime() && (isAndroidHost() || isWindowsDesktopHost())) return "tahoe";
  return "classic";
}

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

let explicitPref: MacShellStyle | null = readExplicitPref();
let sidebarCollapsed: boolean = readCollapsed();
let nativeGlass = false;
let liquidGlassApi = false;
let computeGlassSupported = false;
let webglGlassReady = false;
let webglWallpaperLoaded = false;
let glassApiVersion = 0;
let hasShellWallpaper = false;
let nativeWallpaper = false;
let videoWallpaper = false;
let windowActive = true;
let installed = false;

const listeners = new Set<() => void>();
function emit(): void {
  for (const fn of listeners) fn();
}

export function subscribeMacShell(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getMacShellPref(): MacShellStyle {
  return explicitPref ?? defaultStyleForHost();
}

function effectiveStyle(): MacShellStyle {
  const q = queryOverride();
  if (q) return q;
  return getMacShellPref();
}

/** 当前壳体形态：desktop（宽屏悬浮侧栏+顶栏三胶囊）| compact（竖屏/手机 iOS 26 浮动顶栏+底栏三胶囊）| off（经典） */
export function getLiquidShellMode(): LiquidShellMode {
  if (isPhoneFrameHost()) return "off";
  if (!isLiquidShellHost()) return "off";
  if (effectiveStyle() !== "tahoe") return "off";
  if (isIosPreviewOverride()) return "compact";
  if (isPhoneViewport()) return "compact";
  return "desktop";
}

/** 是否启用宽屏桌面悬浮侧栏壳（macOS Tahoe / Windows Liquid / Android 宽屏） */
export function isMacShellActive(): boolean {
  return getLiquidShellMode() === "desktop";
}

/** 是否启用紧凑/竖屏液态玻璃壳（macOS 拖窄成 iOS 感 / Android 竖屏 / Windows 窄窗） */
export function isLiquidCompactActive(): boolean {
  return getLiquidShellMode() === "compact";
}

/** 当前是否任意形态处于液态玻璃壳 */
export function isLiquidAnyActive(): boolean {
  return getLiquidShellMode() !== "off";
}

/** 是否应挂载 GPU WebGL2 计算模拟画布（Windows 宿主、Cmd+Shift+P 取景框 iframe，或浏览器调试预览） */
export function shouldUseWebGLGlass(): boolean {
  if (!isLiquidAnyActive()) return false;
  // 取景框 iframe 内部无法使用父窗口的原生 AppKit 玻璃层：始终就地启用 GPU WebGL2 计算模拟渲染壁纸+真折射
  if (isEmbeddedPreviewFrame()) return true;
  if (isMacDesktopHost() && nativeGlass && liquidGlassApi && glassApiVersion >= 2) return false;
  // Android Tauri 真机走 Chromium WebView 同帧 GPU 合成（遵循 dev3 玻璃经验，零跨进程偏移与 WebGL 双重开销）
  if (isAndroidHost() && isTauriDesktopRuntime()) return false;
  if (isAndroidHost() && nativeGlass && glassApiVersion >= 2) return false;
  if (isWindowsDesktopHost()) return true;
  // 非 Tauri 浏览器下 ?windows=1 / ?android=1 / ?ios=1 调试预览同样启用 WebGL2 计算模拟以便真实检视
  if (!isTauriDesktopRuntime() && (isWindowsPreviewOverride() || isAndroidPreviewOverride() || isIosPreviewOverride())) {
    return true;
  }
  return computeGlassSupported && !nativeGlass;
}

export function getGlassEngineKind(): GlassEngineKind {
  if (!isLiquidAnyActive()) return "none";
  if (!isEmbeddedPreviewFrame() && isMacDesktopHost() && nativeGlass && liquidGlassApi && glassApiVersion >= 2 && !videoWallpaper && (!hasShellWallpaper || nativeWallpaper)) {
    return "macos-native";
  }
  if (shouldUseWebGLGlass() && webglGlassReady) {
    return "windows-webgl";
  }
  return "none";
}

export function isMacSidebarCollapsed(): boolean {
  return sidebarCollapsed;
}

export function isMacNativeGlass(): boolean {
  return (!isEmbeddedPreviewFrame() && nativeGlass) || (shouldUseWebGLGlass() && webglGlassReady);
}

/** 是否已具备完整的底层真液态玻璃（macOS AppKit / Android AGSL / Windows WebGL2 任一就位） */
export function isMacNativePills(): boolean {
  return getGlassEngineKind() !== "none";
}

export function setWebGLGlassReady(ready: boolean): void {
  if (webglGlassReady === ready) return;
  webglGlassReady = ready;
  if (!ready) webglWallpaperLoaded = false;
  syncMacShellDom();
  emit();
}

export function setWebGLWallpaperLoaded(loaded: boolean): void {
  if (webglWallpaperLoaded === loaded) return;
  webglWallpaperLoaded = loaded;
  syncMacShellDom();
  emit();
}

export function syncMacShellDom(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const mode = getLiquidShellMode();
  const active = mode !== "off";
  const engine = getGlassEngineKind();
  const glassNative = engine !== "none";
  const macHost = isMacDesktopHost();
  const androidHost = isAndroidHost();
  const winHost = isWindowsDesktopHost();

  if (active) {
    // 桌面宽屏（macOS / Windows / Android 横屏）复用同一套侧栏/顶栏骨架，平台专属细节用 data-win-shell / data-android-shell 细化
    if (macHost) {
      root.dataset.macShell = mode === "compact" ? "ios-compact" : "tahoe";
      delete root.dataset.winShell;
      delete root.dataset.androidShell;
    } else if (androidHost) {
      root.dataset.androidShell = "liquid";
      if (mode === "desktop") root.dataset.macShell = "tahoe";
      else delete root.dataset.macShell;
      delete root.dataset.winShell;
    } else if (winHost) {
      root.dataset.winShell = "liquid";
      if (mode === "desktop") root.dataset.macShell = "tahoe";
      else delete root.dataset.macShell;
      delete root.dataset.androidShell;
    }

    root.dataset.liquidShell = mode;
    root.dataset.liquidCompact = mode === "compact" ? "1" : "0";
    root.dataset.glassEngine = engine;
    root.dataset.glassNative = glassNative ? "1" : "0";
    root.dataset.macSidebar = sidebarCollapsed ? "collapsed" : "open";
    root.dataset.macNativeGlass = ((!isEmbeddedPreviewFrame() && nativeGlass) || webglGlassReady) ? "1" : "0";
    root.dataset.macNativePills = glassNative ? "1" : "0";
    root.dataset.macNativeWallpaper =
      glassNative && (engine === "windows-webgl" ? webglWallpaperLoaded : nativeWallpaper) ? "1" : "0";
    root.dataset.macVideoWallpaper = videoWallpaper ? "1" : "0";
  } else {
    delete root.dataset.macShell;
    delete root.dataset.winShell;
    delete root.dataset.androidShell;
    delete root.dataset.liquidShell;
    delete root.dataset.liquidCompact;
    delete root.dataset.glassEngine;
    delete root.dataset.glassNative;
    delete root.dataset.macSidebar;
    delete root.dataset.macNativeGlass;
    delete root.dataset.macNativePills;
    delete root.dataset.macNativeWallpaper;
    delete root.dataset.macVideoWallpaper;
  }
  root.classList.toggle("is-window-inactive", active && !windowActive);
}

export function setMacShellPref(next: MacShellStyle): void {
  if (getMacShellPref() === next && explicitPref === next) return;
  explicitPref = next;
  try {
    localStorage.setItem(STYLE_KEY, next);
  } catch {
    /* 会话内生效 */
  }
  syncMacShellDom();
  void syncNativeChromeEnabled(isLiquidAnyActive());
  emit();
}

export function setMacSidebarCollapsed(next: boolean): void {
  if (sidebarCollapsed === next) return;
  sidebarCollapsed = next;
  try {
    localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
  } catch {
    /* 会话内生效 */
  }
  syncMacShellDom();
  emit();
}

export function toggleMacSidebar(): void {
  setMacSidebarCollapsed(!sidebarCollapsed);
}

/** 调用 Tauri 侧原生液态玻璃桥（macOS AppKit / Android AGSL / Windows DWM） */
async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T | null> {
  if (typeof window === "undefined") return null;
  const inv = (window as LiquidHostWindow).__TAURI_INTERNALS__?.invoke;
  if (typeof inv !== "function") return null;
  try {
    return (await inv(cmd, args)) as T;
  } catch {
    return null;
  }
}

export async function syncNativeChromeEnabled(enabled: boolean): Promise<void> {
  if (!isNativeWindowBridgeAllowed()) return;
  const res = await invokeTauri<{ nativeGlass?: boolean }>("macos_set_chrome_mode", { enabled });
  if (res && typeof res.nativeGlass === "boolean" && res.nativeGlass !== nativeGlass) {
    nativeGlass = res.nativeGlass;
    syncMacShellDom();
    emit();
  }
}

export interface SidebarGlassRect {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  visible: boolean;
}

export interface NativeGlassRect extends SidebarGlassRect {
  id: string;
  layer?: "chrome" | "card";
}

/* ── WebGL2 计算引擎实时同步总线（Windows GPU 模拟零延迟直连） ── */
export interface WebGLGlassBusState {
  rects: NativeGlassRect[];
  wallpaperKind: "none" | "video" | "image" | "builtin";
  wallpaperSrc: string;
  wallpaperCss: string;
  wallpaperLum: "dark" | "light" | "none";
  glassLevel: "balanced" | "clear" | "rich" | "deep";
  dark: boolean;
}

let webglState: WebGLGlassBusState = {
  rects: [],
  wallpaperKind: "none",
  wallpaperSrc: "",
  wallpaperCss: "",
  wallpaperLum: "none",
  glassLevel: "balanced",
  dark: false,
};
const webglListeners = new Set<() => void>();
function emitWebgl(): void {
  for (const fn of webglListeners) fn();
}

export function subscribeWebGLGlass(fn: () => void): () => void {
  webglListeners.add(fn);
  return () => {
    webglListeners.delete(fn);
  };
}

export function getWebGLGlassState(): WebGLGlassBusState {
  return webglState;
}

export function pushWebGLWallpaperMeta(
  wallpaperKind: "none" | "video" | "image" | "builtin",
  wallpaperSrc: string,
  wallpaperCss: string,
  wallpaperLum: "dark" | "light" | "none",
): void {
  if (
    webglState.wallpaperKind === wallpaperKind &&
    webglState.wallpaperSrc === wallpaperSrc &&
    webglState.wallpaperCss === wallpaperCss &&
    webglState.wallpaperLum === wallpaperLum
  ) {
    return;
  }
  webglState = { ...webglState, wallpaperKind, wallpaperSrc, wallpaperCss, wallpaperLum };
  emitWebgl();
}

let lastSentDark: boolean | null = null;
let lastSentLevel: string | null = null;

/** 读取当前 OneGUI 玻璃档位（balanced / clear / rich / deep） */
function currentGlassLevel(): "balanced" | "clear" | "rich" | "deep" {
  if (typeof document === "undefined") return "balanced";
  const root = document.documentElement;
  if (root.dataset.ogSkin !== "glass") return "balanced";
  const lvl = root.dataset.ogSkinLevel || root.dataset.glass || "rich";
  return lvl === "clear" || lvl === "rich" || lvl === "deep" ? lvl : "rich";
}

function currentDarkScheme(): boolean {
  if (typeof document === "undefined") return false;
  return (
    document.documentElement.dataset.ogScheme === "dark" ||
    document.documentElement.dataset.scheme === "dark"
  );
}

/** 同步昼/夜主题到原生窗口（macOS NSWindow / Android SystemBars+AGSL / Windows DWM+WebGL2） */
export function syncNativeAppearance(force = false): void {
  if (typeof document === "undefined") return;
  const dark = currentDarkScheme();
  if (webglState.dark !== dark) {
    webglState = { ...webglState, dark };
    emitWebgl();
  }
  if (!isNativeWindowBridgeAllowed()) return;
  if (!force && lastSentDark === dark) return;
  lastSentDark = dark;
  void invokeTauri("macos_set_appearance", { dark });
}

/** 同步玻璃程度（实心/玻璃/雾面/磨砂）到原生/计算渲染层 */
export function syncNativeGlassStyle(force = false): void {
  if (typeof document === "undefined") return;
  const level = currentGlassLevel();
  if (webglState.glassLevel !== level) {
    webglState = { ...webglState, glassLevel: level };
    emitWebgl();
  }
  if (!isNativeWindowBridgeAllowed()) return;
  if (!force && lastSentLevel === level) return;
  lastSentLevel = level;
  void invokeTauri("macos_set_glass_style", { level });
}

/** 批量同步全部液态玻璃岛（Layer 1B 胶囊 + Layer 1A 卡片）给 macOS / Android / Windows WebGL2 */
export function pushNativeGlassRects(rects: NativeGlassRect[]): void {
  if (shouldUseWebGLGlass()) {
    webglState = { ...webglState, rects };
    emitWebgl();
  }
  if (!nativeGlass || !isNativeWindowBridgeAllowed()) return;
  void invokeTauri("macos_set_glass_rects", { rects });
}

/** 兼容旧单矩形接口 */
export function pushNativeSidebarRect(rect: SidebarGlassRect): void {
  pushNativeGlassRects([{ id: "sidebar", ...rect }]);
}

let wpSeq = 0;
let lastWp: { kind: "none" | "video" | "file" | "data"; value: string; lum: string } | null = null;

/** 同步壁纸与亮度档到原生 Layer 0（macOS CALayer / Android AGSL BitmapShader / Windows WebGL2 Texture） */
export async function pushNativeWallpaper(
  kind: "none" | "video" | "file" | "data",
  value = "",
  lum: "dark" | "light" | "none" = "none",
): Promise<boolean> {
  lastWp = { kind, value, lum };
  hasShellWallpaper = kind !== "none";
  videoWallpaper = kind === "video";

  if (shouldUseWebGLGlass()) {
    // WebGL2 模式由引擎在纹理实际上传成功后通过 setWebGLWallpaperLoaded(true) 切走 DOM 底图，
    // 绝不提前隐藏 .shell-wallpaper-img，彻底根除壁纸加载失败/跨域时变白屏的问题。
    if (kind === "none") webglWallpaperLoaded = false;
    syncMacShellDom();
    emit();
    return webglWallpaperLoaded;
  }

  if (!nativeGlass || glassApiVersion < 2 || !isNativeWindowBridgeAllowed() || !isLiquidAnyActive()) {
    nativeWallpaper = false;
    syncMacShellDom();
    return false;
  }
  const seq = ++wpSeq;
  const ok = await invokeTauri<boolean>("macos_set_wallpaper", { kind, value, lum });
  if (seq !== wpSeq) return false;
  nativeWallpaper = ok === true;
  syncMacShellDom();
  emit();
  return nativeWallpaper;
}

/** 应用启动挂载一次（main.tsx 调用） */
export function initMacShell(): void {
  if (typeof window === "undefined") return;
  if (isPhoneFrameHost()) {
    // ?phone-frame=1 取景框宿主窗口自身不启用桌面液态玻璃，并清理上一次会话留下的原生玻璃/壁纸视图
    syncMacShellDom();
    if (isTauriDesktopRuntime()) {
      void invokeTauri("macos_set_chrome_mode", { enabled: false });
      void invokeTauri("macos_set_glass_rects", { rects: [] });
      void invokeTauri("macos_set_wallpaper", { kind: "none", value: "", lum: "none" });
    }
    return;
  }
  const w = window as LiquidHostWindow;
  const embedded = isEmbeddedPreviewFrame();
  nativeGlass = !embedded && (w.__ONETHU_MACOS_GLASS__ === true || w.__ONETHU_ANDROID_GLASS__ === true);
  computeGlassSupported = embedded || w.__ONETHU_COMPUTE_GLASS__ === true;
  windowActive = typeof document !== "undefined" ? document.hasFocus() : true;
  syncMacShellDom();
  syncNativeAppearance(true);
  syncNativeGlassStyle(true);
  if (installed) return;
  installed = true;

  let prevMode = getLiquidShellMode();
  const onResize = (): void => {
    const nextMode = getLiquidShellMode();
    syncMacShellDom();
    if (nextMode !== prevMode) {
      prevMode = nextMode;
      void syncNativeChromeEnabled(nextMode !== "off");
      if (nextMode !== "off" && lastWp) {
        void pushNativeWallpaper(lastWp.kind, lastWp.value, lastWp.lum as "dark" | "light" | "none");
      }
    }
    emit();
  };
  const onFocus = (): void => {
    windowActive = true;
    syncMacShellDom();
  };
  const onBlur = (): void => {
    windowActive = false;
    syncMacShellDom();
  };
  window.addEventListener("resize", onResize);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);

  const attrObserver = new MutationObserver(() => {
    syncNativeAppearance();
    syncNativeGlassStyle();
  });
  attrObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-og-scheme", "data-scheme", "data-og-skin", "data-og-skin-level", "data-glass"],
  });

  if (isNativeWindowBridgeAllowed()) {
    void invokeTauri<{
      hostOs?: string;
      nativeGlass?: boolean;
      liquidGlassApi?: boolean;
      computeGlass?: boolean;
      glassApiVersion?: number;
    }>("macos_chrome_info").then((info) => {
      if (!info) return;
      if (info.hostOs) w.__ONETHU_HOST_OS__ = info.hostOs;
      nativeGlass = info.nativeGlass === true;
      liquidGlassApi = info.liquidGlassApi === true;
      computeGlassSupported = info.computeGlass === true;
      glassApiVersion = typeof info.glassApiVersion === "number" ? info.glassApiVersion : 0;
      syncMacShellDom();
      void syncNativeChromeEnabled(isLiquidAnyActive());
      syncNativeAppearance(true);
      syncNativeGlassStyle(true);
      if (lastWp) void pushNativeWallpaper(lastWp.kind, lastWp.value, lastWp.lum as "dark" | "light" | "none");
      emit();
    });
  }
}

export function useMacShellActive(): boolean {
  return useSyncExternalStore(subscribeMacShell, isMacShellActive, isMacShellActive);
}

export function useLiquidShellMode(): LiquidShellMode {
  return useSyncExternalStore(subscribeMacShell, getLiquidShellMode, getLiquidShellMode);
}

export function useLiquidCompactActive(): boolean {
  return useSyncExternalStore(subscribeMacShell, isLiquidCompactActive, isLiquidCompactActive);
}

export function useShouldUseWebGLGlass(): boolean {
  return useSyncExternalStore(subscribeMacShell, shouldUseWebGLGlass, shouldUseWebGLGlass);
}

export function useMacShellPref(): MacShellStyle {
  return useSyncExternalStore(subscribeMacShell, getMacShellPref, getMacShellPref);
}

export function useMacSidebarCollapsed(): boolean {
  return useSyncExternalStore(subscribeMacShell, isMacSidebarCollapsed, isMacSidebarCollapsed);
}

export function useMacNativeGlass(): boolean {
  return useSyncExternalStore(subscribeMacShell, isMacNativeGlass, isMacNativeGlass);
}

export function useMacNativePills(): boolean {
  return useSyncExternalStore(subscribeMacShell, isMacNativePills, isMacNativePills);
}

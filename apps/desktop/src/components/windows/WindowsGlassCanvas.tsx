/**
 * Windows GPU WebGL2 液态玻璃画布宿主。
 * 挂在 .shell-wallpaper 内（z-index: 0），实时接收统一总线传来的壁纸、玻璃档位、昼夜主题与
 * Layer 1A/1B 矩形快照，调用 WebGLGlassEngine 在 GPU 上完成物理折射与多胶囊液态融汇模拟。
 */
import { useEffect, useRef, type ReactNode } from "react";
import { WebGLGlassEngine } from "../../lib/webglGlassEngine.js";
import {
  getWebGLGlassState,
  setWebGLGlassReady,
  setWebGLWallpaperLoaded,
  subscribeWebGLGlass,
  useShouldUseWebGLGlass,
} from "../../state/macShell.js";

export function WindowsGlassCanvas(): ReactNode {
  const enabled = useShouldUseWebGLGlass();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) {
      setWebGLGlassReady(false);
      setWebGLWallpaperLoaded(false);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new WebGLGlassEngine(canvas, (loaded) => setWebGLWallpaperLoaded(loaded));
    const ok = engine.init();
    if (!ok) {
      setWebGLGlassReady(false);
      setWebGLWallpaperLoaded(false);
      return;
    }
    setWebGLGlassReady(true);

    const pushState = (): void => {
      const s = getWebGLGlassState();
      engine.update({
        level: s.glassLevel,
        dark: s.dark,
        wallpaperKind: s.wallpaperKind,
        wallpaperSrc: s.wallpaperSrc,
        wallpaperCss: s.wallpaperCss,
        wallpaperLum: s.wallpaperLum,
        rects: s.rects,
      });
    };
    pushState();

    const unsub = subscribeWebGLGlass(pushState);
    const onResize = (): void => engine.render();
    const onLost = (e: Event): void => {
      e.preventDefault();
      setWebGLGlassReady(false);
      setWebGLWallpaperLoaded(false);
    };
    const onRestored = (): void => {
      if (engine.init()) {
        setWebGLGlassReady(true);
        pushState();
      }
    };

    window.addEventListener("resize", onResize);
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);

    return () => {
      unsub();
      window.removeEventListener("resize", onResize);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      engine.dispose();
      setWebGLGlassReady(false);
      setWebGLWallpaperLoaded(false);
    };
  }, [enabled]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} className="liquid-webgl-canvas" aria-hidden="true" />;
}

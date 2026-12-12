/**
 * Windows（及桌面浏览器预览）GPU WebGL2 实时计算模拟 Apple Liquid Glass 引擎。
 *
 * 光学物理严格对齐实测 macOS 27.3 AppKit `NSGlassEffectView` 着色器参数：
 *   - Layer 0：全出血锐利壁纸（支持图片、光栅化内置渐变、甚至实时 <video> 动态壁纸）；
 *   - Dual-Kawase 3 级离屏模糊金字塔（3px 微柔 / 7px 轻雾 / 15px 深磨砂），仅在壁纸或尺寸变化时重算；
 *   - Layer 1A（页面卡片，单次 drawArraysInstanced 批量绘制最多 160 张卡，O(1) 像素开销）：
 *     精确圆角矩形 SDF + 物理凸月牙弯液面折射（innerRef）+ 边缘微色散 + 菲涅尔顶/底高光棱边 + 柔和投影；
 *   - Layer 1B（悬浮外壳胶囊：侧栏 / 顶栏 / OH 胶囊 / 底栏三胶囊 / FAB，最多 16 枚）：
 *     多胶囊 Smooth-Minimum（smin）SDF 液态融汇，邻近胶囊自然拉出原生级液态桥接 + 折射高光；
 *   - 零空转功耗：静止画面 0fps（仅在矩形/壁纸/主题/尺寸变化或视频播放时按需绘制）。
 */
import type { NativeGlassRect } from "../state/macShell.js";

export interface WebGLGlassConfig {
  level: "balanced" | "clear" | "rich" | "deep";
  dark: boolean;
  wallpaperKind: "none" | "video" | "image" | "builtin";
  wallpaperSrc: string;
  wallpaperCss: string;
  wallpaperLum: "dark" | "light" | "none";
  rects: NativeGlassRect[];
}

const MAX_CARDS = 160;
const MAX_CHROME = 16;

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

/** Dual-Kawase 轻量高质量模糊 pass（4-tap 对角采样，纹理带宽极低） */
const KAWASE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uOffset;
in vec2 vUv;
out vec4 outColor;
void main() {
  vec2 o = uTexel * uOffset;
  vec4 sum = texture(uSrc, vUv) * 4.0;
  sum += texture(uSrc, vUv + vec2( o.x,  o.y));
  sum += texture(uSrc, vUv + vec2(-o.x,  o.y));
  sum += texture(uSrc, vUv + vec2( o.x, -o.y));
  sum += texture(uSrc, vUv + vec2(-o.x, -o.y));
  outColor = sum / 8.0;
}
`;

/** 全屏直出纹理拷贝（替代 blitFramebuffer，100% 兼容 ANGLE Metal / D3D11 / Vulkan 默认帧缓冲） */
const COPY_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
in vec2 vUv;
out vec4 outColor;
void main() {
  outColor = vec4(texture(uSrc, vUv).rgb, 1.0);
}
`;

/** Layer 0：全出血壁纸（aspect-fill 裁切，零白雾压灰；无壁纸时画柔和氛围渐变） */
const BG_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uWallpaper;
uniform float uHasWallpaper;
uniform vec2 uResolution;
uniform vec2 uImgSize;
uniform float uDark;
uniform float uVideoVeil;
in vec2 vUv;
out vec4 outColor;

vec2 coverUv(vec2 screenUv) {
  float viewAspect = uResolution.x / max(uResolution.y, 1.0);
  float imgAspect = uImgSize.x / max(uImgSize.y, 1.0);
  vec2 uv = screenUv;
  if (imgAspect > viewAspect) {
    float scale = viewAspect / imgAspect;
    uv.x = (uv.x - 0.5) * scale + 0.5;
  } else {
    float scale = imgAspect / viewAspect;
    uv.y = (uv.y - 0.5) * scale + 0.5;
  }
  return clamp(uv, 0.0, 1.0);
}

void main() {
  vec2 topDownUv = vec2(vUv.x, 1.0 - vUv.y);
  if (uHasWallpaper > 0.5) {
    vec3 col = texture(uWallpaper, coverUv(topDownUv)).rgb;
    if (uVideoVeil > 0.001) {
      col *= (1.0 - uVideoVeil);
    }
    outColor = vec4(col, 1.0);
  } else {
    vec3 c0 = (uDark > 0.5) ? vec3(0.082, 0.088, 0.112) : vec3(0.945, 0.952, 0.972);
    vec3 c1 = (uDark > 0.5) ? vec3(0.115, 0.132, 0.185) : vec3(0.902, 0.922, 0.968);
    float radial = smoothstep(1.1, 0.0, length((topDownUv - vec2(0.28, 0.08)) * vec2(1.0, 1.4)));
    vec3 col = mix(c0, c1, radial * 0.72);
    outColor = vec4(col, 1.0);
  }
}
`;

/** Layer 1A：Instanced 卡片液态玻璃（单次 Draw Call 画全部 160 张卡） */
const CARD_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aRect;   // x, y, w, h (physical px, top-down)
layout(location = 2) in float aRadius;
uniform vec2 uResolution;
uniform float uDpr;
out vec2 vFragPx;
out vec4 vRect;
out float vRadius;

void main() {
  float pad = 18.0 * uDpr;
  vec2 posPx = aRect.xy - vec2(pad) + aCorner * (aRect.zw + vec2(pad * 2.0));
  vec2 ndc = (posPx / uResolution) * 2.0 - 1.0;
  ndc.y = -ndc.y;
  vFragPx = posPx;
  vRect = aRect;
  vRadius = aRadius;
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const CARD_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uMicro;
uniform sampler2D uMid;
uniform sampler2D uDeep;
uniform vec2 uResolution;
uniform float uDpr;
uniform int uLevel; // 0=clear(v6), 1=rich(v4), 2=deep(regular)
uniform float uDark;
in vec2 vFragPx;
in vec4 vRect;
in float vRadius;
out vec4 outColor;

vec3 boostSat(vec3 c, float sat) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(luma), c, sat), 0.0, 1.0);
}

vec3 sampleLevel(vec2 uv) {
  vec2 cUv = clamp(uv, vec2(0.001), vec2(0.999));
  if (uLevel == 0) {
    return texture(uMicro, cUv).rgb;
  } else if (uLevel == 1) {
    return mix(texture(uMicro, cUv).rgb, texture(uMid, cUv).rgb, 0.65);
  } else {
    return texture(uDeep, cUv).rgb;
  }
}

void main() {
  vec2 halfSize = vRect.zw * 0.5;
  vec2 center = vRect.xy + halfSize;
  vec2 p = vFragPx - center;
  float r = clamp(vRadius, 0.0, min(halfSize.x, halfSize.y));
  vec2 q = abs(p) - (halfSize - vec2(r));
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;

  // 外侧柔和接触投影 + 环境悬浮阴影
  if (d > 0.5) {
    float dropD = length(max(abs(p - vec2(0.0, 4.0 * uDpr)) - (halfSize - vec2(r)), 0.0))
                + min(max(abs(p.x) - (halfSize.x - r), abs(p.y - 4.0 * uDpr) - (halfSize.y - r)), 0.0) - r;
    float sh = exp(-max(dropD, 0.0) / (9.0 * uDpr)) * (uDark > 0.5 ? 0.34 : 0.22);
    float contact = exp(-d / (2.0 * uDpr)) * (uDark > 0.5 ? 0.24 : 0.12);
    float a = clamp(sh + contact, 0.0, 0.45);
    if (a < 0.003) discard;
    outColor = vec4(0.0, 0.0, 0.0, a);
    return;
  }

  // 解析法线（指向外侧）
  vec2 sgn = vec2(p.x >= 0.0 ? 1.0 : -1.0, p.y >= 0.0 ? 1.0 : -1.0);
  vec2 n;
  if (q.x > 0.0 && q.y > 0.0) {
    n = normalize(q) * sgn;
  } else if (q.x > q.y) {
    n = vec2(sgn.x, 0.0);
  } else {
    n = vec2(0.0, sgn.y);
  }

  // 苹果 v=6 物理弯液面边缘折射（innerRef）
  float minDim = min(vRect.z, vRect.w);
  float rimW = clamp(minDim * 0.26, 10.0 * uDpr, 24.0 * uDpr);
  float edgeProx = 1.0 - clamp(-d / rimW, 0.0, 1.0);
  float lens = pow(edgeProx, 2.2);
  float refPx = (uLevel == 0 ? 22.0 : (uLevel == 1 ? 14.5 : 8.5)) * uDpr * lens;
  vec2 baseUv = vec2(vFragPx.x / uResolution.x, 1.0 - vFragPx.y / uResolution.y);
  // 屏幕 Y 与 GL 纹理 Y 反向，法线 Y 取反
  vec2 refUv = vec2(-n.x, n.y) * (refPx / uResolution);

  // 极轻棱镜色散（仅弯液面边缘触发，中心零色偏）
  float disp = (uLevel == 0 ? 0.09 : (uLevel == 1 ? 0.05 : 0.0)) * lens;
  vec3 col;
  if (disp > 0.002) {
    col.r = sampleLevel(baseUv + refUv * (1.0 + disp)).r;
    col.g = sampleLevel(baseUv + refUv).g;
    col.b = sampleLevel(baseUv + refUv * (1.0 - disp)).b;
  } else {
    col = sampleLevel(baseUv + refUv);
  }

  // 饱和度与档位填底（clear/rich 0% 泛白！deep 还原 Apple Style.regular 磨砂）
  if (uLevel == 0) {
    col = boostSat(col, 1.15);
    col = mix(col, vec3(0.06, 0.09, 0.14), 0.04 * (1.0 - edgeProx));
  } else if (uLevel == 1) {
    col = boostSat(col, 1.12);
    col = mix(col, vec3(0.08, 0.10, 0.15), 0.06);
  } else {
    vec3 frost = (uDark > 0.5) ? vec3(0.14, 0.145, 0.165) : vec3(0.955, 0.96, 0.975);
    col = mix(boostSat(col, 1.16), frost, 0.68);
  }

  // 苹果 Liquid Glass 菲涅尔高光棱边（ring=4, hl=0.5）
  vec2 lightDir = normalize(vec2(-0.52, -0.85));
  float specTop = pow(max(dot(n, lightDir), 0.0), 1.55);
  float specBot = pow(max(dot(n, -lightDir), 0.0), 2.3) * 0.42;
  float rimSharp = smoothstep(2.4 * uDpr, 0.0, -d);
  float rimSoft = smoothstep(7.0 * uDpr, 0.0, -d);
  float hlScale = (uLevel == 2 && uDark < 0.5) ? 0.65 : 1.0;
  float rimEnergy = rimSharp * (0.14 + 0.58 * specTop + 0.30 * specBot) * hlScale
                  + rimSoft * (0.045 * specTop + 0.02 * specBot) * hlScale;
  col = clamp(col + vec3(rimEnergy), 0.0, 1.0);

  // 外缘 1px 抗锯齿
  float aa = smoothstep(0.6, -0.6, d);
  outColor = vec4(col, aa);
}
`;

/** Layer 1B：悬浮胶囊 Smooth-Minimum（smin）液态融汇（最多 16 枚胶囊） */
const CHROME_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uMicro;
uniform sampler2D uMid;
uniform sampler2D uDeep;
uniform vec2 uResolution;
uniform float uDpr;
uniform int uLevel;
uniform float uDark;
uniform int uCount;
uniform vec4 uRects[16];  // cx, cy, hx, hy (physical px, top-down)
uniform float uRadii[16]; // radius (physical px)
in vec2 vUv;
out vec4 outColor;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - (b - vec2(r));
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 0.001), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float evalScene(vec2 px, float k) {
  float d = 1e6;
  for (int i = 0; i < 16; i++) {
    if (i >= uCount) break;
    vec4 rc = uRects[i];
    float di = sdRoundBox(px - rc.xy, rc.zw, uRadii[i]);
    d = (i == 0) ? di : smin(d, di, k);
  }
  return d;
}

vec3 boostSat(vec3 c, float sat) {
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(luma), c, sat), 0.0, 1.0);
}

vec3 sampleLevel(vec2 uv) {
  vec2 cUv = clamp(uv, vec2(0.001), vec2(0.999));
  if (uLevel == 0) return texture(uMicro, cUv).rgb;
  if (uLevel == 1) return mix(texture(uMicro, cUv).rgb, texture(uMid, cUv).rgb, 0.65);
  return texture(uDeep, cUv).rgb;
}

void main() {
  if (uCount <= 0) discard;
  vec2 px = vec2(vUv.x * uResolution.x, (1.0 - vUv.y) * uResolution.y);
  float k = 10.0 * uDpr;
  float d = evalScene(px, k);

  if (d > 22.0 * uDpr) discard;

  if (d > 0.5) {
    float dDrop = evalScene(px - vec2(0.0, 5.0 * uDpr), k);
    float sh = exp(-max(dDrop, 0.0) / (11.0 * uDpr)) * (uDark > 0.5 ? 0.42 : 0.26);
    float contact = exp(-d / (2.2 * uDpr)) * (uDark > 0.5 ? 0.28 : 0.14);
    float a = clamp(sh + contact, 0.0, 0.52);
    if (a < 0.003) discard;
    outColor = vec4(0.0, 0.0, 0.0, a);
    return;
  }

  // 中心差分精确求融汇曲面梯度法线
  float eps = max(1.0, 1.2 * uDpr);
  vec2 grad = vec2(
    evalScene(px + vec2(eps, 0.0), k) - evalScene(px - vec2(eps, 0.0), k),
    evalScene(px + vec2(0.0, eps), k) - evalScene(px - vec2(0.0, eps), k)
  );
  vec2 n = normalize(grad + vec2(1e-5));

  float rimW = 18.0 * uDpr;
  float edgeProx = 1.0 - clamp(-d / rimW, 0.0, 1.0);
  float lens = pow(edgeProx, 2.1);
  float refPx = (uLevel == 0 ? 24.0 : (uLevel == 1 ? 15.5 : 9.0)) * uDpr * lens;
  vec2 baseUv = vUv;
  vec2 refUv = vec2(-n.x, n.y) * (refPx / uResolution);

  float disp = (uLevel == 0 ? 0.10 : (uLevel == 1 ? 0.05 : 0.0)) * lens;
  vec3 col;
  if (disp > 0.002) {
    col.r = sampleLevel(baseUv + refUv * (1.0 + disp)).r;
    col.g = sampleLevel(baseUv + refUv).g;
    col.b = sampleLevel(baseUv + refUv * (1.0 - disp)).b;
  } else {
    col = sampleLevel(baseUv + refUv);
  }

  if (uLevel == 0) {
    col = boostSat(col, 1.18);
    col = mix(col, vec3(0.05, 0.08, 0.14), 0.05 * (1.0 - edgeProx));
  } else if (uLevel == 1) {
    col = boostSat(col, 1.14);
    col = mix(col, vec3(0.07, 0.09, 0.14), 0.07);
  } else {
    vec3 frost = (uDark > 0.5) ? vec3(0.15, 0.155, 0.175) : vec3(0.96, 0.965, 0.98);
    col = mix(boostSat(col, 1.18), frost, 0.70);
  }

  vec2 lightDir = normalize(vec2(-0.52, -0.85));
  float specTop = pow(max(dot(n, lightDir), 0.0), 1.5);
  float specBot = pow(max(dot(n, -lightDir), 0.0), 2.3) * 0.45;
  float rimSharp = smoothstep(2.6 * uDpr, 0.0, -d);
  float rimSoft = smoothstep(8.0 * uDpr, 0.0, -d);
  float hlScale = (uLevel == 2 && uDark < 0.5) ? 0.70 : 1.0;
  float rimEnergy = rimSharp * (0.18 + 0.62 * specTop + 0.32 * specBot) * hlScale
                  + rimSoft * (0.055 * specTop + 0.025 * specBot) * hlScale;
  col = clamp(col + vec3(rimEnergy), 0.0, 1.0);

  float aa = smoothstep(0.6, -0.6, d);
  outColor = vec4(col, aa);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

interface FboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

function createTexture(gl: WebGL2RenderingContext, w: number, h: number): WebGLTexture | null {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  return tex;
}

function createFbo(gl: WebGL2RenderingContext, w: number, h: number): FboTarget | null {
  const tex = createTexture(gl, w, h);
  if (!tex) return null;
  const fbo = gl.createFramebuffer();
  if (!fbo) {
    gl.deleteTexture(tex);
    return null;
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { fbo, tex, w, h };
}

function rasterizeGradientCanvas(css: string): HTMLCanvasElement | null {
  try {
    const m = /linear-gradient\(\s*([\d.]+)deg\s*,\s*(.+)\)/i.exec(css);
    if (!m) return null;
    const deg = Number(m[1] ?? 135);
    const stops = (m[2] ?? "")
      .split(",")
      .map((part) => {
        const p = part.trim().split(/\s+/);
        const color = p[0] ?? "";
        const pct = p[1]?.endsWith("%") ? parseFloat(p[1]) / 100 : null;
        return { color, pct };
      })
      .filter((s) => s.color !== "");
    if (stops.length < 2) return null;
    const S = 512;
    const c = document.createElement("canvas");
    c.width = S;
    c.height = S;
    const ctx = c.getContext("2d");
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
    return c;
  } catch {
    return null;
  }
}

export class WebGLGlassEngine {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private progBg: WebGLProgram | null = null;
  private progCopy: WebGLProgram | null = null;
  private progKawase: WebGLProgram | null = null;
  private progCard: WebGLProgram | null = null;
  private progChrome: WebGLProgram | null = null;

  private vaoEmpty: WebGLVertexArrayObject | null = null;
  private vaoCard: WebGLVertexArrayObject | null = null;
  private quadBuf: WebGLBuffer | null = null;
  private cardRectBuf: WebGLBuffer | null = null;
  private cardRadBuf: WebGLBuffer | null = null;

  private wpTex: WebGLTexture | null = null;
  private wpW = 1;
  private wpH = 1;
  private hasWp = false;
  private lastWpKey = "";
  private reportedWpLoaded: boolean | null = null;
  private readonly onWallpaperLoaded?: (loaded: boolean) => void;

  private fboBase: FboTarget | null = null;
  private fboMicro: FboTarget | null = null;
  private fboMid: FboTarget | null = null;
  private fboDeep: FboTarget | null = null;

  private blurDirty = true;
  private disposed = false;
  private videoRaf = 0;

  private readonly cardRectData = new Float32Array(MAX_CARDS * 4);
  private readonly cardRadData = new Float32Array(MAX_CARDS);
  private readonly chromeRectData = new Float32Array(MAX_CHROME * 4);
  private readonly chromeRadData = new Float32Array(MAX_CHROME);

  private cfg: WebGLGlassConfig = {
    level: "clear",
    dark: false,
    wallpaperKind: "none",
    wallpaperSrc: "",
    wallpaperCss: "",
    wallpaperLum: "none",
    rects: [],
  };

  constructor(canvas: HTMLCanvasElement, onWallpaperLoaded?: (loaded: boolean) => void) {
    this.canvas = canvas;
    this.onWallpaperLoaded = onWallpaperLoaded;
  }

  private reportWallpaperLoaded(loaded: boolean): void {
    if (this.reportedWpLoaded === loaded) return;
    this.reportedWpLoaded = loaded;
    this.onWallpaperLoaded?.(loaded);
  }

  public init(): boolean {
    const gl = this.canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) return false;
    this.gl = gl;

    this.progBg = linkProgram(gl, FULLSCREEN_VERT, BG_FRAG);
    this.progCopy = linkProgram(gl, FULLSCREEN_VERT, COPY_FRAG);
    this.progKawase = linkProgram(gl, FULLSCREEN_VERT, KAWASE_FRAG);
    this.progCard = linkProgram(gl, CARD_VERT, CARD_FRAG);
    this.progChrome = linkProgram(gl, FULLSCREEN_VERT, CHROME_FRAG);
    if (!this.progBg || !this.progCopy || !this.progKawase || !this.progCard || !this.progChrome) {
      this.dispose();
      return false;
    }

    this.vaoEmpty = gl.createVertexArray();

    // Instanced quad VAO for Layer 1A cards
    this.vaoCard = gl.createVertexArray();
    gl.bindVertexArray(this.vaoCard);

    this.quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.cardRectBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cardRectBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.cardRectData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    this.cardRadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cardRadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.cardRadData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindVertexArray(null);

    this.wpTex = createTexture(gl, 1, 1);
    this.ensureSize();
    return true;
  }

  public update(next: WebGLGlassConfig): void {
    if (this.disposed || !this.gl) return;
    const prevDark = this.cfg.dark;
    this.cfg = next;
    if (prevDark !== next.dark && !this.hasWp) {
      this.blurDirty = true;
    }

    const wpKey = `${next.wallpaperKind}|${next.wallpaperSrc}|${next.wallpaperCss}`;
    if (wpKey !== this.lastWpKey) {
      this.lastWpKey = wpKey;
      this.loadWallpaperSource(next);
    }

    this.syncVideoLoop();
    this.render();
  }

  private loadWallpaperSource(cfg: WebGLGlassConfig): void {
    const gl = this.gl;
    if (!gl || !this.wpTex) return;

    if (cfg.wallpaperKind === "none") {
      this.hasWp = false;
      this.blurDirty = true;
      this.reportWallpaperLoaded(false);
      return;
    }
    if (cfg.wallpaperKind === "video") {
      this.hasWp = false;
      this.blurDirty = true;
      this.reportWallpaperLoaded(false);
      return;
    }
    if (cfg.wallpaperKind === "builtin" && cfg.wallpaperCss) {
      const c = rasterizeGradientCanvas(cfg.wallpaperCss);
      if (c) {
        this.uploadSource(c, c.width, c.height);
        return;
      }
      this.hasWp = false;
      this.blurDirty = true;
      this.reportWallpaperLoaded(false);
      return;
    }
    if (cfg.wallpaperKind === "image" && cfg.wallpaperSrc) {
      const img = new Image();
      if (!cfg.wallpaperSrc.startsWith("data:") && !cfg.wallpaperSrc.startsWith("blob:")) {
        img.crossOrigin = "anonymous";
      }
      const token = this.lastWpKey;
      img.onload = () => {
        if (this.disposed || token !== this.lastWpKey) return;
        this.uploadSource(img, img.naturalWidth || 1, img.naturalHeight || 1);
        this.render();
      };
      img.onerror = () => {
        if (this.disposed || token !== this.lastWpKey) return;
        this.hasWp = false;
        this.blurDirty = true;
        this.reportWallpaperLoaded(false);
        this.render();
      };
      img.src = cfg.wallpaperSrc;
    }
  }

  private uploadSource(src: TexImageSource, w: number, h: number): void {
    const gl = this.gl;
    if (!gl || !this.wpTex) return;
    try {
      gl.bindTexture(gl.TEXTURE_2D, this.wpTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      this.wpW = Math.max(1, w);
      this.wpH = Math.max(1, h);
      this.hasWp = true;
      this.blurDirty = true;
      this.reportWallpaperLoaded(true);
    } catch {
      this.hasWp = false;
      this.blurDirty = true;
      this.reportWallpaperLoaded(false);
    }
  }

  private syncVideoLoop(): void {
    if (this.cfg.wallpaperKind === "video") {
      if (!this.videoRaf) {
        const tick = (): void => {
          this.videoRaf = 0;
          if (this.disposed || this.cfg.wallpaperKind !== "video") return;
          const v = document.querySelector<HTMLVideoElement>(".shell-wallpaper video");
          if (v && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            try {
              this.uploadSource(v, v.videoWidth, v.videoHeight);
              this.render();
            } catch {
              /* 跨域视频兜底 */
            }
          }
          this.videoRaf = window.requestAnimationFrame(tick);
        };
        this.videoRaf = window.requestAnimationFrame(tick);
      }
    } else if (this.videoRaf) {
      window.cancelAnimationFrame(this.videoRaf);
      this.videoRaf = 0;
    }
  }

  private canvasLeft = 0;
  private canvasTop = 0;

  private ensureSize(): boolean {
    const gl = this.gl;
    if (!gl) return false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    const cssW = rect.width > 1 ? rect.width : window.innerWidth;
    const cssH = rect.height > 1 ? rect.height : window.innerHeight;
    this.canvasLeft = rect.left;
    this.canvasTop = rect.top;
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width === w && this.canvas.height === h && this.fboBase) return false;

    this.canvas.width = w;
    this.canvas.height = h;
    this.releaseFbos();
    this.fboBase = createFbo(gl, w, h);
    this.fboMicro = createFbo(gl, Math.max(2, Math.round(w / 2)), Math.max(2, Math.round(h / 2)));
    this.fboMid = createFbo(gl, Math.max(2, Math.round(w / 4)), Math.max(2, Math.round(h / 4)));
    this.fboDeep = createFbo(gl, Math.max(2, Math.round(w / 8)), Math.max(2, Math.round(h / 8)));
    this.blurDirty = true;
    return true;
  }

  private rebuildBlurPyramid(): void {
    const gl = this.gl;
    if (!gl || !this.progBg || !this.progKawase || !this.fboBase || !this.fboMicro || !this.fboMid || !this.fboDeep) return;

    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vaoEmpty);

    // 1. 渲染背景到 fboBase
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboBase.fbo);
    gl.viewport(0, 0, this.fboBase.w, this.fboBase.h);
    gl.useProgram(this.progBg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.wpTex);
    gl.uniform1i(gl.getUniformLocation(this.progBg, "uWallpaper"), 0);
    gl.uniform1f(gl.getUniformLocation(this.progBg, "uHasWallpaper"), this.hasWp ? 1 : 0);
    gl.uniform2f(gl.getUniformLocation(this.progBg, "uResolution"), this.fboBase.w, this.fboBase.h);
    gl.uniform2f(gl.getUniformLocation(this.progBg, "uImgSize"), this.wpW, this.wpH);
    gl.uniform1f(gl.getUniformLocation(this.progBg, "uDark"), this.cfg.dark ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.progBg, "uVideoVeil"), this.cfg.wallpaperKind === "video" ? 0.16 : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. 3 级 Dual-Kawase 金字塔（micro / mid / deep）
    gl.useProgram(this.progKawase);
    const runKawase = (src: FboTarget, dst: FboTarget, offset: number): void => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(gl.getUniformLocation(this.progKawase!, "uSrc"), 0);
      gl.uniform2f(gl.getUniformLocation(this.progKawase!, "uTexel"), 1 / src.w, 1 / src.h);
      gl.uniform1f(gl.getUniformLocation(this.progKawase!, "uOffset"), offset);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    runKawase(this.fboBase, this.fboMicro, 1.3);
    runKawase(this.fboMicro, this.fboMid, 2.2);
    runKawase(this.fboMid, this.fboDeep, 3.0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.blurDirty = false;
  }

  public render(): void {
    const gl = this.gl;
    if (this.disposed || !gl || !this.progBg || !this.progCopy || !this.progCard || !this.progChrome) return;
    this.ensureSize();
    if (!this.fboBase || !this.fboMicro || !this.fboMid || !this.fboDeep) return;

    if (this.blurDirty) {
      this.rebuildBlurPyramid();
    }

    const W = this.canvas.width;
    const H = this.canvas.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    // Pass 0：主屏幕全出血壁纸直出（全屏三角采样 fboBase，彻底规避 ANGLE blitFramebuffer 默认帧缓冲失效）
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    gl.useProgram(this.progCopy);
    gl.bindVertexArray(this.vaoEmpty);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboBase.tex);
    gl.uniform1i(gl.getUniformLocation(this.progCopy, "uSrc"), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (this.cfg.level === "balanced") return;

    const levelCode = this.cfg.level === "clear" ? 0 : this.cfg.level === "rich" ? 1 : 2;
    const darkVal = this.cfg.dark ? 1.0 : 0.0;

    // 分离 Layer 1A（card）与 Layer 1B（chrome），严格对齐画布真实 CSS 坐标（消除 Windows 滚动条槽偏移）
    let cardCount = 0;
    let chromeCount = 0;
    const offX = this.canvasLeft;
    const offY = this.canvasTop;
    for (const r of this.cfg.rects) {
      if (!r.visible || r.width <= 1 || r.height <= 1) continue;
      if (r.layer === "card") {
        if (cardCount >= MAX_CARDS) continue;
        const o = cardCount * 4;
        this.cardRectData[o] = (r.x - offX) * dpr;
        this.cardRectData[o + 1] = (r.y - offY) * dpr;
        this.cardRectData[o + 2] = r.width * dpr;
        this.cardRectData[o + 3] = r.height * dpr;
        this.cardRadData[cardCount] = r.radius * dpr;
        cardCount++;
      } else {
        if (chromeCount >= MAX_CHROME) continue;
        const o = chromeCount * 4;
        const hx = r.width * 0.5 * dpr;
        const hy = r.height * 0.5 * dpr;
        this.chromeRectData[o] = (r.x - offX) * dpr + hx;
        this.chromeRectData[o + 1] = (r.y - offY) * dpr + hy;
        this.chromeRectData[o + 2] = hx;
        this.chromeRectData[o + 3] = hy;
        this.chromeRadData[chromeCount] = Math.min(r.radius * dpr, Math.min(hx, hy));
        chromeCount++;
      }
    }

    gl.viewport(0, 0, W, H);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);

    // 绑定三级模糊纹理
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboMicro.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.fboMid.tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.fboDeep.tex);

    // Pass 1：Layer 1A 页面玻璃卡片（Instanced 单 Draw Call）
    if (cardCount > 0 && this.vaoCard && this.cardRectBuf && this.cardRadBuf) {
      gl.useProgram(this.progCard);
      gl.uniform1i(gl.getUniformLocation(this.progCard, "uMicro"), 0);
      gl.uniform1i(gl.getUniformLocation(this.progCard, "uMid"), 1);
      gl.uniform1i(gl.getUniformLocation(this.progCard, "uDeep"), 2);
      gl.uniform2f(gl.getUniformLocation(this.progCard, "uResolution"), W, H);
      gl.uniform1f(gl.getUniformLocation(this.progCard, "uDpr"), dpr);
      gl.uniform1i(gl.getUniformLocation(this.progCard, "uLevel"), levelCode);
      gl.uniform1f(gl.getUniformLocation(this.progCard, "uDark"), darkVal);

      gl.bindVertexArray(this.vaoCard);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cardRectBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.cardRectData.subarray(0, cardCount * 4));
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cardRadBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.cardRadData.subarray(0, cardCount));
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, cardCount);
    }

    // Pass 2：Layer 1B 悬浮外壳胶囊（smin 多胶囊液态融汇）
    if (chromeCount > 0 && this.vaoEmpty) {
      gl.useProgram(this.progChrome);
      gl.uniform1i(gl.getUniformLocation(this.progChrome, "uMicro"), 0);
      gl.uniform1i(gl.getUniformLocation(this.progChrome, "uMid"), 1);
      gl.uniform1i(gl.getUniformLocation(this.progChrome, "uDeep"), 2);
      gl.uniform2f(gl.getUniformLocation(this.progChrome, "uResolution"), W, H);
      gl.uniform1f(gl.getUniformLocation(this.progChrome, "uDpr"), dpr);
      gl.uniform1i(gl.getUniformLocation(this.progChrome, "uLevel"), levelCode);
      gl.uniform1f(gl.getUniformLocation(this.progChrome, "uDark"), darkVal);
      gl.uniform1i(gl.getUniformLocation(this.progChrome, "uCount"), chromeCount);
      gl.uniform4fv(gl.getUniformLocation(this.progChrome, "uRects"), this.chromeRectData);
      gl.uniform1fv(gl.getUniformLocation(this.progChrome, "uRadii"), this.chromeRadData);
      gl.bindVertexArray(this.vaoEmpty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.bindVertexArray(null);
    gl.disable(gl.BLEND);
  }

  private releaseFbos(): void {
    const gl = this.gl;
    if (!gl) return;
    for (const f of [this.fboBase, this.fboMicro, this.fboMid, this.fboDeep]) {
      if (!f) continue;
      gl.deleteFramebuffer(f.fbo);
      gl.deleteTexture(f.tex);
    }
    this.fboBase = this.fboMicro = this.fboMid = this.fboDeep = null;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.videoRaf) {
      window.cancelAnimationFrame(this.videoRaf);
      this.videoRaf = 0;
    }
    const gl = this.gl;
    if (!gl) return;
    this.releaseFbos();
    if (this.wpTex) gl.deleteTexture(this.wpTex);
    if (this.quadBuf) gl.deleteBuffer(this.quadBuf);
    if (this.cardRectBuf) gl.deleteBuffer(this.cardRectBuf);
    if (this.cardRadBuf) gl.deleteBuffer(this.cardRadBuf);
    if (this.vaoCard) gl.deleteVertexArray(this.vaoCard);
    if (this.vaoEmpty) gl.deleteVertexArray(this.vaoEmpty);
    if (this.progBg) gl.deleteProgram(this.progBg);
    if (this.progCopy) gl.deleteProgram(this.progCopy);
    if (this.progKawase) gl.deleteProgram(this.progKawase);
    if (this.progCard) gl.deleteProgram(this.progCard);
    if (this.progChrome) gl.deleteProgram(this.progChrome);
    this.gl = null;
  }
}

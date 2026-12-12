// OneTHU Android 原生液态玻璃引擎（Android 13+ AGSL RuntimeShader + API 24–32 Canvas 优雅降级）
//
// 分层架构与 macOS AppKit / Windows WebGL2 严格同构：
//   Layer 0  — 壁纸原生底槽（aspect-fill 锐利原图 + 1/4 轻雾 + 1/8 磨砂多级 mipmap）；
//   Layer 1A — 页面玻璃卡（最多 120 张，每卡单次 drawRoundRect 驱动 AGSL 透镜折射 + 色散 + Fresnel 高光棱边）；
//   Layer 1B — 顶部/底部悬浮胶囊（最多 12 枚，AGSL Smooth-Minimum smin 液态融合 + 接触软影）；
//   Layer 2  — 透明 Android WebView（setBackgroundColor(TRANSPARENT)），浮在最上层承载锐利文字与交互；
//   同步机制  — ViewTreeObserver.OnScrollChangedListener 零延迟补偿原生 WebView.scrollY 差值，120Hz 惯性滚动零滞后。

package app.onethu.mobile

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.os.Build
import android.util.Base64
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.webkit.WebView
import androidx.annotation.RequiresApi
import androidx.core.graphics.ColorUtils
import androidx.core.view.WindowCompat
import org.json.JSONArray
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

data class AndroidGlassRect(
    val id: String,
    val x: Float,
    val y: Float,
    val width: Float,
    val height: Float,
    val radius: Float,
    val visible: Boolean,
    val isCard: Boolean,
)

private const val TAG = "OneTHU-AGSL"
private const val MAX_CHROME_PILLS = 12
private const val MAX_CARD_RECTS = 120

/** Android 13+ (API 33+) AGSL RuntimeShader 源码：Layer 1A 单卡液态玻璃（弯月面折射 + 微色散 + Fresnel 高光） */
private const val CARD_AGSL_SRC = """
uniform shader uSharp;
uniform shader uMist;
uniform shader uFrosted;
uniform float2 uResolution;
uniform float4 uRect;
uniform float uRadius;
uniform float uLevel;
uniform float uDark;
uniform float uScale;

float sdRoundBox(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + float2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, float2(0.0))) - r;
}

float2 boxNormal(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + float2(r);
  float2 s = float2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
  if (q.x > 0.0 && q.y > 0.0) {
    return s * normalize(q);
  }
  if (q.x > q.y) return float2(s.x, 0.0);
  return float2(0.0, s.y);
}

float3 sampleGlass(float2 pos, float blurAmt) {
  float2 p = clamp(pos, float2(1.0), uResolution - float2(1.0));
  if (blurAmt < 0.5) {
    float3 sharp = float3(uSharp.eval(p).rgb);
    float3 mist = float3(uMist.eval(p).rgb);
    return mix(sharp, mist, blurAmt * 2.0);
  }
  float3 mist = float3(uMist.eval(p).rgb);
  float3 frost = float3(uFrosted.eval(p).rgb);
  return mix(mist, frost, (blurAmt - 0.5) * 2.0);
}

half4 main(float2 fragCoord) {
  float2 halfSize = uRect.zw * 0.5;
  float2 center = uRect.xy + halfSize;
  float r = min(uRadius, min(halfSize.x, halfSize.y));
  float2 lp = fragCoord - center;
  float d = sdRoundBox(lp, halfSize, r);
  float aa = max(1.0, 0.85 * uScale);
  float mask = 1.0 - smoothstep(-aa, aa, d);
  if (mask <= 0.002) return half4(0.0);

  float inside = max(0.0, -d);
  float minDim = min(uRect.z, uRect.w);
  float band = clamp(minDim * 0.16, 10.0 * uScale, 28.0 * uScale);
  float rim = clamp(1.0 - inside / band, 0.0, 1.0);
  float meniscus = rim * rim;

  float2 n = boxNormal(lp, halfSize, r);
  float refractStr = uLevel < 0.5 ? (15.5 * uScale) : (uLevel < 1.5 ? (11.0 * uScale) : (6.0 * uScale));
  float dispStr = uLevel < 0.5 ? (1.45 * uScale) : (uLevel < 1.5 ? (0.95 * uScale) : (0.4 * uScale));
  float blurAmt = uLevel < 0.5 ? 0.22 : (uLevel < 1.5 ? 0.56 : 0.94);

  float2 basePos = fragCoord - n * (meniscus * refractStr);
  float3 col;
  if (dispStr > 0.45 * uScale && rim > 0.08) {
    float2 disp = n * (meniscus * dispStr);
    col = float3(
      sampleGlass(basePos + disp, blurAmt).r,
      sampleGlass(basePos, blurAmt).g,
      sampleGlass(basePos - disp, blurAmt).b
    );
  } else {
    col = sampleGlass(basePos, blurAmt);
  }

  // 光学通透微调：clear/rich 0% 泛白，deep 对齐苹果 Style.regular 经典柔雾磨砂
  float luma = dot(col, float3(0.2126, 0.7152, 0.0722));
  col = mix(float3(luma), col, uLevel < 0.5 ? 1.18 : (uLevel < 1.5 ? 1.12 : 1.06));
  if (uLevel > 1.5) {
    float3 frostTint = uDark > 0.5 ? float3(0.11, 0.12, 0.14) : float3(0.96, 0.97, 0.99);
    col = mix(col, frostTint, uDark > 0.5 ? 0.52 : 0.62);
  } else if (uLevel > 0.5) {
    float3 mistTint = uDark > 0.5 ? float3(0.06, 0.08, 0.12) : float3(0.98, 0.99, 1.0);
    col = mix(col, mistTint, uDark > 0.5 ? 0.10 : 0.06);
  }

  // 对角镜面 Fresnel 高光棱边（145° 左上主光 + 右下柔反光）
  float edgeStroke = exp(-inside / max(1.0, 1.55 * uScale));
  float softGlow = exp(-inside / max(1.0, 7.0 * uScale));
  float2 lightDir = normalize(float2(-0.58, -0.81));
  float dirLight = clamp(dot(n, lightDir), 0.0, 1.0);
  float bounceLight = clamp(dot(n, -lightDir), 0.0, 1.0);

  float rimPower = uLevel < 0.5 ? 0.62 : (uLevel < 1.5 ? 0.48 : 0.36);
  float3 specColor = float3(1.0);
  col += specColor * (edgeStroke * (0.18 + 0.58 * dirLight + 0.16 * bounceLight) * rimPower);
  col += specColor * (softGlow * (0.04 + 0.14 * dirLight) * rimPower);

  // 顶部极轻透镜漫反射 + 底部内敛暗边
  float topFrac = clamp((fragCoord.y - uRect.y) / max(1.0, uRect.w), 0.0, 1.0);
  col += float3(1.0) * (pow(1.0 - topFrac, 4.0) * (uLevel < 0.5 ? 0.055 : 0.035));
  col = clamp(col, float3(0.0), float3(1.0));
  return half4(half3(col * mask), half(mask));
}
"""

/** Android 13+ (API 33+) AGSL RuntimeShader 源码：Layer 1B 多胶囊 Smooth-Minimum (smin) 液态融合 */
private const val CHROME_AGSL_SRC = """
uniform shader uSharp;
uniform shader uMist;
uniform shader uFrosted;
uniform float2 uResolution;
uniform float uLevel;
uniform float uDark;
uniform float uScale;
uniform float uSmoothK;
uniform int uCount;
uniform float4 uRects[12];
uniform float uRadii[12];

float sdRoundBox(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + float2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, float2(0.0))) - r;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(0.001, k), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float mapChrome(float2 p) {
  float d = 1e6;
  for (int i = 0; i < 12; i++) {
    if (i >= uCount) break;
    float4 rc = uRects[i];
    float2 hs = rc.zw * 0.5;
    float2 c = rc.xy + hs;
    float r = min(uRadii[i], min(hs.x, hs.y));
    float di = sdRoundBox(p - c, hs, r);
    d = (i == 0) ? di : smin(d, di, uSmoothK);
  }
  return d;
}

float3 sampleGlass(float2 pos, float blurAmt) {
  float2 p = clamp(pos, float2(1.0), uResolution - float2(1.0));
  if (blurAmt < 0.5) {
    float3 sharp = float3(uSharp.eval(p).rgb);
    float3 mist = float3(uMist.eval(p).rgb);
    return mix(sharp, mist, blurAmt * 2.0);
  }
  float3 mist = float3(uMist.eval(p).rgb);
  float3 frost = float3(uFrosted.eval(p).rgb);
  return mix(mist, frost, (blurAmt - 0.5) * 2.0);
}

half4 main(float2 fragCoord) {
  float d = mapChrome(fragCoord);
  float shadowSpan = 14.0 * uScale;
  if (d > shadowSpan) return half4(0.0);

  // 胶囊外圈柔和接触影
  if (d > 0.0) {
    float sh = exp(-d / (4.5 * uScale)) * (uDark > 0.5 ? 0.34 : 0.16);
    return half4(0.0, 0.0, 0.0, half(sh));
  }

  float aa = max(1.0, 0.85 * uScale);
  float mask = 1.0 - smoothstep(-aa, aa, d);
  float eps = max(1.0, 1.2 * uScale);
  float gx = mapChrome(fragCoord + float2(eps, 0.0)) - mapChrome(fragCoord - float2(eps, 0.0));
  float gy = mapChrome(fragCoord + float2(0.0, eps)) - mapChrome(fragCoord - float2(0.0, eps));
  float2 g = float2(gx, gy);
  float gl = length(g);
  float2 n = gl > 0.0001 ? (g / gl) : float2(0.0, -1.0);

  float inside = max(0.0, -d);
  float band = 18.0 * uScale;
  float rim = clamp(1.0 - inside / band, 0.0, 1.0);
  float meniscus = rim * rim;

  float refractStr = uLevel < 0.5 ? (17.0 * uScale) : (uLevel < 1.5 ? (12.0 * uScale) : (6.5 * uScale));
  float dispStr = uLevel < 0.5 ? (1.6 * uScale) : (uLevel < 1.5 ? (1.0 * uScale) : (0.4 * uScale));
  float blurAmt = uLevel < 0.5 ? 0.18 : (uLevel < 1.5 ? 0.52 : 0.92);

  float2 basePos = fragCoord - n * (meniscus * refractStr);
  float3 col;
  if (dispStr > 0.45 * uScale && rim > 0.06) {
    float2 disp = n * (meniscus * dispStr);
    col = float3(
      sampleGlass(basePos + disp, blurAmt).r,
      sampleGlass(basePos, blurAmt).g,
      sampleGlass(basePos - disp, blurAmt).b
    );
  } else {
    col = sampleGlass(basePos, blurAmt);
  }

  float luma = dot(col, float3(0.2126, 0.7152, 0.0722));
  col = mix(float3(luma), col, uLevel < 0.5 ? 1.22 : (uLevel < 1.5 ? 1.15 : 1.08));
  if (uLevel > 1.5) {
    float3 frostTint = uDark > 0.5 ? float3(0.11, 0.12, 0.14) : float3(0.96, 0.97, 0.99);
    col = mix(col, frostTint, uDark > 0.5 ? 0.50 : 0.60);
  } else if (uLevel > 0.5) {
    float3 mistTint = uDark > 0.5 ? float3(0.06, 0.08, 0.12) : float3(0.98, 0.99, 1.0);
    col = mix(col, mistTint, uDark > 0.5 ? 0.09 : 0.05);
  }

  float edgeStroke = exp(-inside / max(1.0, 1.5 * uScale));
  float softGlow = exp(-inside / max(1.0, 6.5 * uScale));
  float2 lightDir = normalize(float2(-0.56, -0.83));
  float dirLight = clamp(dot(n, lightDir), 0.0, 1.0);
  float bounceLight = clamp(dot(n, -lightDir), 0.0, 1.0);
  float rimPower = uLevel < 0.5 ? 0.70 : (uLevel < 1.5 ? 0.54 : 0.40);
  col += float3(1.0) * (edgeStroke * (0.20 + 0.62 * dirLight + 0.18 * bounceLight) * rimPower);
  col += float3(1.0) * (softGlow * (0.05 + 0.16 * dirLight) * rimPower);
  col = clamp(col, float3(0.0), float3(1.0));
  return half4(half3(col * mask), half(mask));
}
"""

/** 隔离 API 33+ RuntimeShader，保证低版本 Android ART 类校验零崩溃 */
@RequiresApi(Build.VERSION_CODES.TIRAMISU)
private class AgslGlassShaders {
    val cardShader: RuntimeShader? = try {
        RuntimeShader(CARD_AGSL_SRC)
    } catch (t: Throwable) {
        Log.w(TAG, "card AGSL compile failed: ${t.message}")
        null
    }
    val chromeShader: RuntimeShader? = try {
        RuntimeShader(CHROME_AGSL_SRC)
    } catch (t: Throwable) {
        Log.w(TAG, "chrome AGSL compile failed: ${t.message}")
        null
    }

    val isReady: Boolean
        get() = cardShader != null && chromeShader != null

    fun bindBackdrop(sharp: Shader, mist: Shader, frosted: Shader) {
        cardShader?.let {
            it.setInputShader("uSharp", sharp)
            it.setInputShader("uMist", mist)
            it.setInputShader("uFrosted", frosted)
        }
        chromeShader?.let {
            it.setInputShader("uSharp", sharp)
            it.setInputShader("uMist", mist)
            it.setInputShader("uFrosted", frosted)
        }
    }
}

private class AndroidLiquidGlassView(context: Context) : View(context) {
    private val density: Float = resources.displayMetrics.density
    private val agsl: AgslGlassShaders? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                AgslGlassShaders().takeIf { it.isReady }
            } catch (_: Throwable) {
                null
            }
        } else {
            null
        }

    val hasAgsl: Boolean
        get() = agsl != null

    private var chromeEnabled: Boolean = true
    private var glassLevel: String = "balanced"
    private var isDark: Boolean = false
    private var hasWallpaper: Boolean = false
    private var isVideoWallpaper: Boolean = false

    private var wpSharp: Bitmap? = null
    private var wpMist: Bitmap? = null
    private var wpFrosted: Bitmap? = null
    private var ambientBmp: Bitmap? = null
    private var ambientDark: Boolean? = null

    private var sharpShader: BitmapShader? = null
    private var mistShader: BitmapShader? = null
    private var frostedShader: BitmapShader? = null
    private var shaderBoundW: Int = 0
    private var shaderBoundH: Int = 0

    private var cardRects: List<AndroidGlassRect> = emptyList()
    private var chromeRects: List<AndroidGlassRect> = emptyList()
    private var scrollDeltaY: Float = 0f

    private val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val chromePaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val fallbackFillPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val fallbackRimPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = max(1f, density)
    }
    private val tmpRect = RectF()
    private val tmpPath = Path()
    private val tmpMatrix = Matrix()
    private val chromeRectBuf = FloatArray(MAX_CHROME_PILLS * 4)
    private val chromeRadiiBuf = FloatArray(MAX_CHROME_PILLS)

    init {
        isClickable = false
        isFocusable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        setWillNotDraw(false)
    }

    fun isGlassActive(): Boolean =
        chromeEnabled && !isVideoWallpaper && glassLevel != "balanced"

    fun isWallpaperActive(): Boolean = hasWallpaper && !isVideoWallpaper

    fun setChromeEnabled(enabled: Boolean) {
        if (chromeEnabled == enabled) return
        chromeEnabled = enabled
        invalidate()
    }

    fun setGlassLevel(level: String) {
        if (glassLevel == level) return
        glassLevel = level
        invalidate()
    }

    fun setDark(dark: Boolean) {
        if (isDark == dark) return
        isDark = dark
        if (!hasWallpaper) {
            rebuildAmbientBackdrop()
        }
        invalidate()
    }

    fun setScrollDeltaY(deltaPx: Float) {
        if (scrollDeltaY == deltaPx) return
        scrollDeltaY = deltaPx
        if (isGlassActive() && cardRects.isNotEmpty()) {
            invalidate()
        }
    }

    fun setRects(cards: List<AndroidGlassRect>, chromes: List<AndroidGlassRect>) {
        cardRects = cards
        chromeRects = chromes
        scrollDeltaY = 0f
        invalidate()
    }

    fun setWallpaperBitmaps(sharp: Bitmap?, mist: Bitmap?, frosted: Bitmap?, isVideo: Boolean) {
        val oldSharp = wpSharp
        val oldMist = wpMist
        val oldFrosted = wpFrosted
        wpSharp = sharp
        wpMist = mist
        wpFrosted = frosted
        hasWallpaper = sharp != null && mist != null && frosted != null
        isVideoWallpaper = isVideo
        sharpShader = null
        mistShader = null
        frostedShader = null
        shaderBoundW = 0
        shaderBoundH = 0
        if (!hasWallpaper) {
            rebuildAmbientBackdrop()
        }
        invalidate()
        if (oldSharp != null && oldSharp !== sharp && !oldSharp.isRecycled) oldSharp.recycle()
        if (oldMist != null && oldMist !== mist && !oldMist.isRecycled) oldMist.recycle()
        if (oldFrosted != null && oldFrosted !== frosted && !oldFrosted.isRecycled) oldFrosted.recycle()
    }

    private fun rebuildAmbientBackdrop() {
        if (ambientBmp != null && ambientDark == isDark) return
        val old = ambientBmp
        val bmp = Bitmap.createBitmap(128, 256, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        val colors = if (isDark) {
            intArrayOf(
                Color.rgb(20, 24, 38),
                Color.rgb(16, 19, 28),
                Color.rgb(13, 15, 21),
            )
        } else {
            intArrayOf(
                Color.rgb(236, 240, 248),
                Color.rgb(244, 246, 250),
                Color.rgb(232, 236, 244),
            )
        }
        p.shader = LinearGradient(0f, 0f, 128f, 256f, colors, floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP)
        c.drawRect(0f, 0f, 128f, 256f, p)
        ambientBmp = bmp
        ambientDark = isDark
        sharpShader = null
        mistShader = null
        frostedShader = null
        shaderBoundW = 0
        shaderBoundH = 0
        if (old != null && !old.isRecycled) old.recycle()
    }

    private fun ensureShaders(vw: Int, vh: Int): Boolean {
        if (vw <= 0 || vh <= 0) return false
        if (!hasWallpaper && ambientBmp == null) {
            rebuildAmbientBackdrop()
        }
        val sBmp = wpSharp ?: ambientBmp ?: return false
        val mBmp = wpMist ?: ambientBmp ?: return false
        val fBmp = wpFrosted ?: ambientBmp ?: return false
        if (sBmp.isRecycled || mBmp.isRecycled || fBmp.isRecycled) return false

        if (sharpShader == null || shaderBoundW != vw || shaderBoundH != vh) {
            sharpShader = makeCoverShader(sBmp, vw.toFloat(), vh.toFloat())
            mistShader = makeCoverShader(mBmp, vw.toFloat(), vh.toFloat())
            frostedShader = makeCoverShader(fBmp, vw.toFloat(), vh.toFloat())
            shaderBoundW = vw
            shaderBoundH = vh
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                agsl?.bindBackdrop(sharpShader!!, mistShader!!, frostedShader!!)
            }
        }
        return true
    }

    private fun makeCoverShader(bmp: Bitmap, vw: Float, vh: Float): BitmapShader {
        val shader = BitmapShader(bmp, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP)
        val bw = bmp.width.toFloat().coerceAtLeast(1f)
        val bh = bmp.height.toFloat().coerceAtLeast(1f)
        val scale = max(vw / bw, vh / bh)
        val dx = (vw - bw * scale) * 0.5f
        val dy = (vh - bh * scale) * 0.5f
        tmpMatrix.reset()
        tmpMatrix.setScale(scale, scale)
        tmpMatrix.postTranslate(dx, dy)
        shader.setLocalMatrix(tmpMatrix)
        return shader
    }

    override fun onDraw(canvas: Canvas) {
        val vw = width
        val vh = height
        if (vw <= 0 || vh <= 0) return
        if (!chromeEnabled && !hasWallpaper) return
        if (isVideoWallpaper) return

        val ready = ensureShaders(vw, vh)
        if (!ready) return

        // Layer 0: 原生全出血壁纸（玻璃或实心有壁纸时呈现）
        if (hasWallpaper) {
            bgPaint.shader = sharpShader
            canvas.drawRect(0f, 0f, vw.toFloat(), vh.toFloat(), bgPaint)
        } else if (isGlassActive()) {
            bgPaint.shader = sharpShader
            canvas.drawRect(0f, 0f, vw.toFloat(), vh.toFloat(), bgPaint)
        }

        if (!isGlassActive()) return

        val levelVal = when (glassLevel) {
            "clear" -> 0f
            "rich" -> 1f
            else -> 2f
        }

        // Layer 1A: 卡片液态玻璃（零延迟滚轴补偿）
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && agsl?.cardShader != null) {
            drawCardsAgsl(canvas, vw.toFloat(), vh.toFloat(), levelVal)
        } else {
            drawRectsFallback(canvas, cardRects, scrollDeltaY, levelVal)
        }

        // Layer 1B: 悬浮外壳与三胶囊液态融合（smin 桥接）
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && agsl?.chromeShader != null) {
            drawChromeAgsl(canvas, vw.toFloat(), vh.toFloat(), levelVal)
        } else {
            drawRectsFallback(canvas, chromeRects, 0f, levelVal)
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun drawCardsAgsl(canvas: Canvas, vw: Float, vh: Float, levelVal: Float) {
        val shader = agsl?.cardShader ?: return
        shader.setFloatUniform("uResolution", vw, vh)
        shader.setFloatUniform("uLevel", levelVal)
        shader.setFloatUniform("uDark", if (isDark) 1f else 0f)
        shader.setFloatUniform("uScale", density)
        cardPaint.shader = shader

        for (r in cardRects) {
            if (!r.visible) continue
            val x = r.x * density
            val y = r.y * density + scrollDeltaY
            val w = r.width * density
            val h = r.height * density
            if (w <= 2f || h <= 2f) continue
            if (y + h < -32f || y > vh + 32f) continue
            val rad = min(r.radius * density, min(w, h) * 0.5f)
            shader.setFloatUniform("uRect", x, y, w, h)
            shader.setFloatUniform("uRadius", rad)
            // 重新绑定以迫使 HWUI Paint 刷新原生 SkShader 实例，防止循环内所有卡片复用同一份 uRect
            cardPaint.shader = null
            cardPaint.shader = shader
            tmpRect.set(x, y, x + w, y + h)
            canvas.drawRoundRect(tmpRect, rad, rad, cardPaint)
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private fun drawChromeAgsl(canvas: Canvas, vw: Float, vh: Float, levelVal: Float) {
        val shader = agsl?.chromeShader ?: return
        val visible = chromeRects.filter { it.visible && it.width > 1f && it.height > 1f }.take(MAX_CHROME_PILLS)
        if (visible.isEmpty()) return

        var minX = vw
        var minY = vh
        var maxX = 0f
        var maxY = 0f
        for (i in visible.indices) {
            val r = visible[i]
            val x = r.x * density
            val y = r.y * density
            val w = r.width * density
            val h = r.height * density
            val rad = min(r.radius * density, min(w, h) * 0.5f)
            chromeRectBuf[i * 4] = x
            chromeRectBuf[i * 4 + 1] = y
            chromeRectBuf[i * 4 + 2] = w
            chromeRectBuf[i * 4 + 3] = h
            chromeRadiiBuf[i] = rad
            minX = min(minX, x)
            minY = min(minY, y)
            maxX = max(maxX, x + w)
            maxY = max(maxY, y + h)
        }
        for (i in visible.size until MAX_CHROME_PILLS) {
            chromeRectBuf[i * 4] = -10000f
            chromeRectBuf[i * 4 + 1] = -10000f
            chromeRectBuf[i * 4 + 2] = 0f
            chromeRectBuf[i * 4 + 3] = 0f
            chromeRadiiBuf[i] = 0f
        }

        val pad = 18f * density
        shader.setFloatUniform("uResolution", vw, vh)
        shader.setFloatUniform("uLevel", levelVal)
        shader.setFloatUniform("uDark", if (isDark) 1f else 0f)
        shader.setFloatUniform("uScale", density)
        shader.setFloatUniform("uSmoothK", 10f * density)
        shader.setIntUniform("uCount", visible.size)
        shader.setFloatUniform("uRects", chromeRectBuf)
        shader.setFloatUniform("uRadii", chromeRadiiBuf)
        chromePaint.shader = shader

        // 分顶/底紧致裁剪绘制，节省 GPU 填充率（全屏有大量中间留白时不白跑 12 胶囊 SDF）
        val splitY = vh * 0.5f
        var topHas = false
        var tMinX = vw
        var tMinY = vh
        var tMaxX = 0f
        var tMaxY = 0f
        var botHas = false
        var bMinX = vw
        var bMinY = vh
        var bMaxX = 0f
        var bMaxY = 0f
        var spansBoth = false

        for (i in visible.indices) {
            val x = chromeRectBuf[i * 4]
            val y = chromeRectBuf[i * 4 + 1]
            val w = chromeRectBuf[i * 4 + 2]
            val h = chromeRectBuf[i * 4 + 3]
            if (y < splitY && y + h > splitY) {
                spansBoth = true
                break
            }
            if (y + h <= splitY) {
                topHas = true
                tMinX = min(tMinX, x)
                tMinY = min(tMinY, y)
                tMaxX = max(tMaxX, x + w)
                tMaxY = max(tMaxY, y + h)
            } else {
                botHas = true
                bMinX = min(bMinX, x)
                bMinY = min(bMinY, y)
                bMaxX = max(bMaxX, x + w)
                bMaxY = max(bMaxY, y + h)
            }
        }

        if (spansBoth) {
            canvas.drawRect(
                max(0f, minX - pad),
                max(0f, minY - pad),
                min(vw, maxX + pad),
                min(vh, maxY + pad),
                chromePaint,
            )
        } else {
            if (topHas) {
                canvas.drawRect(
                    max(0f, tMinX - pad),
                    max(0f, tMinY - pad),
                    min(vw, tMaxX + pad),
                    min(vh, tMaxY + pad),
                    chromePaint,
                )
            }
            if (botHas) {
                canvas.drawRect(
                    max(0f, bMinX - pad),
                    max(0f, bMinY - pad),
                    min(vw, bMaxX + pad),
                    min(vh, bMaxY + pad),
                    chromePaint,
                )
            }
        }
    }

    /** API 24–32 硬件 Canvas 优雅降级：预模糊壁纸裁剪 + 光学通透微 tint + 镜面高光棱边 */
    private fun drawRectsFallback(
        canvas: Canvas,
        rects: List<AndroidGlassRect>,
        dy: Float,
        levelVal: Float,
    ) {
        val blurShader = if (levelVal > 1.5f) frostedShader else mistShader
        val tintColor = when {
            levelVal > 1.5f -> if (isDark) Color.argb(138, 22, 25, 32) else Color.argb(158, 248, 250, 254)
            levelVal > 0.5f -> if (isDark) Color.argb(46, 20, 24, 34) else Color.argb(38, 255, 255, 255)
            else -> if (isDark) Color.argb(24, 16, 20, 30) else Color.argb(22, 255, 255, 255)
        }
        val rimColor = if (isDark) Color.argb(96, 255, 255, 255) else Color.argb(132, 255, 255, 255)
        cardPaint.shader = blurShader
        fallbackFillPaint.color = tintColor
        fallbackRimPaint.color = rimColor

        for (r in rects) {
            if (!r.visible) continue
            val x = r.x * density
            val y = r.y * density + dy
            val w = r.width * density
            val h = r.height * density
            if (w <= 2f || h <= 2f) continue
            val rad = min(r.radius * density, min(w, h) * 0.5f)
            tmpRect.set(x, y, x + w, y + h)
            tmpPath.reset()
            tmpPath.addRoundRect(tmpRect, rad, rad, Path.Direction.CW)
            canvas.save()
            canvas.clipPath(tmpPath)
            if (blurShader != null) {
                canvas.drawRect(tmpRect, cardPaint)
            }
            canvas.drawRect(tmpRect, fallbackFillPaint)
            canvas.restore()
            canvas.drawRoundRect(tmpRect, rad, rad, fallbackRimPaint)
        }
    }
}

/**
 * Android 原生液态玻璃主控制器：负责在 Activity 视图树中挂载 AndroidLiquidGlassView，
 * 管理 WebView 透明切换、后台壁纸解码与多级模糊、零延迟滚动跟踪及系统栏图标反差同步。
 */
class AndroidLiquidGlassController(private val activity: Activity) {
    private val decodeExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "onethu-agsl-wp").apply { isDaemon = true }
    }
    private val wpSeq = AtomicInteger(0)

    private var glassView: AndroidLiquidGlassView? = null
    private var attachedWebView: WebView? = null
    private var scrollListener: ViewTreeObserver.OnScrollChangedListener? = null
    private var scrollYAtSync: Int = 0

    @Volatile
    private var chromeEnabled: Boolean = true
    @Volatile
    private var glassLevel: String = "balanced"
    @Volatile
    private var isDark: Boolean = false
    // These colors are committed on the UI thread with the views that use them.
    private var dominantEdgeColor: Int? = null
    private var themeBarColor: Int? = null

    fun hasAgsl(): Boolean = glassView?.hasAgsl ?: (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)

    private fun findWebView(root: View?): WebView? {
        if (root == null) return null
        if (root is WebView) return root
        if (root is ViewGroup) {
            for (i in 0 until root.childCount) {
                val hit = findWebView(root.getChildAt(i))
                if (hit != null) return hit
            }
        }
        return null
    }

    private fun ensureAttachedOnUi(): AndroidLiquidGlassView? {
        if (glassView != null && glassView?.parent != null) {
            return glassView
        }
        val content = activity.findViewById<ViewGroup>(android.R.id.content) ?: return null
        val webView = findWebView(content) ?: return null
        val parent = webView.parent as? ViewGroup ?: return null

        val view = glassView ?: AndroidLiquidGlassView(activity).also {
            it.setChromeEnabled(chromeEnabled)
            it.setGlassLevel(glassLevel)
            it.setDark(isDark)
            glassView = it
        }
        if (view.parent == null) {
            val idx = parent.indexOfChild(webView).coerceAtLeast(0)
            parent.addView(
                view,
                idx,
                ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
        }

        if (attachedWebView !== webView) {
            scrollListener?.let { old ->
                try {
                    attachedWebView?.viewTreeObserver?.removeOnScrollChangedListener(old)
                } catch (_: Throwable) {
                }
            }
            attachedWebView = webView
            val listener = ViewTreeObserver.OnScrollChangedListener {
                val dy = (scrollYAtSync - webView.scrollY).toFloat()
                glassView?.setScrollDeltaY(dy)
            }
            scrollListener = listener
            webView.viewTreeObserver.addOnScrollChangedListener(listener)
        }
        syncWebViewTransparencyOnUi()
        return view
    }

    private fun syncWebViewTransparencyOnUi() {
        val wv = attachedWebView ?: return
        val gv = glassView ?: return
        val transparent = gv.isGlassActive() || gv.isWallpaperActive()
        if (transparent) {
            wv.setBackgroundColor(Color.TRANSPARENT)
            gv.visibility = View.VISIBLE
        } else {
            gv.visibility = View.GONE
        }
        syncSystemBarsOnUi()
    }

    fun setBarThemeOnUi(dark: Boolean, color: String?) {
        val fallback = defaultBarColor(dark)
        val parsed = color?.let { runCatching { Color.parseColor(it) }.getOrNull() }
        themeBarColor = if (parsed == null) fallback else ColorUtils.compositeColors(parsed, fallback)
        syncSystemBarsOnUi()
    }

    private fun defaultBarColor(dark: Boolean): Int = if (dark) Color.rgb(14, 17, 23) else Color.WHITE

    private fun syncSystemBarsOnUi() {
        val window = activity.window ?: return
        val edge = dominantEdgeColor.takeIf { glassView?.visibility == View.VISIBLE }
        val background = edge ?: themeBarColor ?: defaultBarColor(isDark)
        val content = activity.findViewById<View>(android.R.id.content)
        if ((content?.background as? ColorDrawable)?.color != background) {
            content?.setBackgroundColor(background)
        }
        val darkIcons = ColorUtils.calculateContrast(Color.BLACK, background) >= ColorUtils.calculateContrast(Color.WHITE, background)
        try {
            val ctrl = WindowCompat.getInsetsController(window, window.decorView)
            ctrl.isAppearanceLightStatusBars = darkIcons
            ctrl.isAppearanceLightNavigationBars = darkIcons
        } catch (_: Throwable) {
        }
    }

    fun getInfo(onDone: (agsl: Boolean, attached: Boolean) -> Unit) {
        activity.runOnUiThread {
            val v = ensureAttachedOnUi()
            onDone(v?.hasAgsl ?: (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU), v != null)
        }
    }

    fun setChromeMode(enabled: Boolean) {
        chromeEnabled = enabled
        activity.runOnUiThread {
            ensureAttachedOnUi()?.setChromeEnabled(enabled)
            syncWebViewTransparencyOnUi()
        }
    }

    fun setAppearance(dark: Boolean) {
        isDark = dark
        activity.runOnUiThread {
            ensureAttachedOnUi()?.setDark(dark)
            syncSystemBarsOnUi()
        }
    }

    fun setGlassStyle(level: String) {
        glassLevel = level
        activity.runOnUiThread {
            ensureAttachedOnUi()?.setGlassLevel(level)
            syncWebViewTransparencyOnUi()
        }
    }

    fun setGlassRects(rectsJson: String) {
        val cards = ArrayList<AndroidGlassRect>(32)
        val chromes = ArrayList<AndroidGlassRect>(12)
        try {
            val arr = JSONArray(rectsJson)
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val rect = AndroidGlassRect(
                    id = o.optString("id", ""),
                    x = o.optDouble("x", 0.0).toFloat(),
                    y = o.optDouble("y", 0.0).toFloat(),
                    width = o.optDouble("width", 0.0).toFloat(),
                    height = o.optDouble("height", 0.0).toFloat(),
                    radius = o.optDouble("radius", 16.0).toFloat(),
                    visible = o.optBoolean("visible", true),
                    isCard = o.optString("layer", "chrome") == "card",
                )
                if (rect.isCard) {
                    if (cards.size < MAX_CARD_RECTS) cards.add(rect)
                } else {
                    if (chromes.size < MAX_CHROME_PILLS) chromes.add(rect)
                }
            }
        } catch (e: Throwable) {
            Log.w(TAG, "parse glass rects failed: ${e.message}")
            return
        }

        activity.runOnUiThread {
            val v = ensureAttachedOnUi() ?: return@runOnUiThread
            scrollYAtSync = attachedWebView?.scrollY ?: 0
            v.setRects(cards, chromes)
        }
    }

    fun setWallpaper(kind: String, value: String, onDone: (Boolean) -> Unit) {
        val seq = wpSeq.incrementAndGet()
        if (kind == "none" || kind == "video") {
            val isVideo = kind == "video"
            activity.runOnUiThread {
                if (seq != wpSeq.get()) {
                    onDone(false)
                    return@runOnUiThread
                }
                ensureAttachedOnUi()?.setWallpaperBitmaps(null, null, null, isVideo)
                dominantEdgeColor = null
                syncWebViewTransparencyOnUi()
                onDone(false)
            }
            return
        }

        decodeExecutor.execute {
            val decoded = try {
                decodeWallpaperBitmap(kind, value)
            } catch (t: Throwable) {
                Log.w(TAG, "decode wallpaper failed: ${t.message}")
                null
            }
            if (seq != wpSeq.get()) {
                decoded?.recycle()
                activity.runOnUiThread { onDone(false) }
                return@execute
            }
            if (decoded == null) {
                activity.runOnUiThread {
                    if (seq != wpSeq.get()) {
                        onDone(false)
                        return@runOnUiThread
                    }
                    ensureAttachedOnUi()?.setWallpaperBitmaps(null, null, null, false)
                    dominantEdgeColor = null
                    syncWebViewTransparencyOnUi()
                    onDone(false)
                }
                return@execute
            }

            val mist = makeBlurredCopy(decoded, 4, 6)
            val frosted = makeBlurredCopy(decoded, 8, 12)
            val edgeColor = sampleDominantEdgeColor(decoded)

            activity.runOnUiThread {
                if (seq != wpSeq.get()) {
                    decoded.recycle()
                    mist.recycle()
                    frosted.recycle()
                    onDone(false)
                    return@runOnUiThread
                }
                val v = ensureAttachedOnUi()
                if (v != null) {
                    v.setWallpaperBitmaps(decoded, mist, frosted, false)
                    dominantEdgeColor = edgeColor
                    syncWebViewTransparencyOnUi()
                    onDone(true)
                } else {
                    decoded.recycle()
                    mist.recycle()
                    frosted.recycle()
                    onDone(false)
                }
            }
        }
    }

    private fun decodeWallpaperBitmap(kind: String, value: String): Bitmap? {
        val bytes: ByteArray = when (kind) {
            "file" -> {
                val f = File(value)
                if (!f.exists() || !f.isFile) return null
                f.readBytes()
            }
            "data" -> {
                val idx = value.indexOf("base64,")
                val b64 = if (idx >= 0) value.substring(idx + 7) else value
                Base64.decode(b64.trim(), Base64.DEFAULT)
            }
            else -> return null
        }
        if (bytes.isEmpty()) return null

        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        val maxEdge = 1600
        var sample = 1
        while ((bounds.outWidth / sample) > maxEdge || (bounds.outHeight / sample) > maxEdge) {
            sample *= 2
        }
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return if (raw.config == Bitmap.Config.ARGB_8888) {
            raw
        } else {
            val copy = raw.copy(Bitmap.Config.ARGB_8888, false)
            raw.recycle()
            copy
        }
    }

    private fun sampleDominantEdgeColor(bmp: Bitmap): Int {
        val w = bmp.width
        val h = bmp.height
        if (w <= 0 || h <= 0) return Color.BLACK
        var rSum = 0L
        var gSum = 0L
        var bSum = 0L
        var n = 0L
        val step = max(1, w / 24)
        for (x in 0 until w step step) {
            val cTop = bmp.getPixel(x, 0)
            val cBot = bmp.getPixel(x, h - 1)
            rSum += Color.red(cTop) + Color.red(cBot)
            gSum += Color.green(cTop) + Color.green(cBot)
            bSum += Color.blue(cTop) + Color.blue(cBot)
            n += 2
        }
        if (n == 0L) return Color.BLACK
        return Color.rgb((rSum / n).toInt(), (gSum / n).toInt(), (bSum / n).toInt())
    }

    /** 高速可分离滑窗箱式模糊（2 趟近似高斯）：全 API 24–36 原生可用，零 RenderScript 弃用警告 */
    private fun makeBlurredCopy(src: Bitmap, divisor: Int, radius: Int): Bitmap {
        val tw = max(32, (src.width / divisor).coerceAtLeast(32))
        val th = max(32, (src.height / divisor).coerceAtLeast(32))
        val scaled = Bitmap.createScaledBitmap(src, tw, th, true)
        val mutable = if (scaled.isMutable && scaled.config == Bitmap.Config.ARGB_8888) {
            scaled
        } else {
            val m = scaled.copy(Bitmap.Config.ARGB_8888, true)
            if (scaled !== src) scaled.recycle()
            m
        }
        val pixels = IntArray(tw * th)
        mutable.getPixels(pixels, 0, tw, 0, 0, tw, th)
        val temp = IntArray(tw * th)
        val r = radius.coerceIn(2, 20)
        repeat(2) {
            boxBlurHorizontal(pixels, temp, tw, th, r)
            boxBlurVertical(temp, pixels, tw, th, r)
        }
        mutable.setPixels(pixels, 0, tw, 0, 0, tw, th)
        return mutable
    }

    private fun boxBlurHorizontal(src: IntArray, dst: IntArray, w: Int, h: Int, radius: Int) {
        val window = radius * 2 + 1
        for (y in 0 until h) {
            val row = y * w
            var rSum = 0
            var gSum = 0
            var bSum = 0
            for (k in -radius..radius) {
                val c = src[row + k.coerceIn(0, w - 1)]
                rSum += (c ushr 16) and 0xFF
                gSum += (c ushr 8) and 0xFF
                bSum += c and 0xFF
            }
            for (x in 0 until w) {
                dst[row + x] = (0xFF shl 24) or
                    ((rSum / window) shl 16) or
                    ((gSum / window) shl 8) or
                    (bSum / window)
                val outC = src[row + (x - radius).coerceIn(0, w - 1)]
                val inC = src[row + (x + radius + 1).coerceIn(0, w - 1)]
                rSum += ((inC ushr 16) and 0xFF) - ((outC ushr 16) and 0xFF)
                gSum += ((inC ushr 8) and 0xFF) - ((outC ushr 8) and 0xFF)
                bSum += (inC and 0xFF) - (outC and 0xFF)
            }
        }
    }

    private fun boxBlurVertical(src: IntArray, dst: IntArray, w: Int, h: Int, radius: Int) {
        val window = radius * 2 + 1
        for (x in 0 until w) {
            var rSum = 0
            var gSum = 0
            var bSum = 0
            for (k in -radius..radius) {
                val c = src[k.coerceIn(0, h - 1) * w + x]
                rSum += (c ushr 16) and 0xFF
                gSum += (c ushr 8) and 0xFF
                bSum += c and 0xFF
            }
            for (y in 0 until h) {
                dst[y * w + x] = (0xFF shl 24) or
                    ((rSum / window) shl 16) or
                    ((gSum / window) shl 8) or
                    (bSum / window)
                val outC = src[(y - radius).coerceIn(0, h - 1) * w + x]
                val inC = src[(y + radius + 1).coerceIn(0, h - 1) * w + x]
                rSum += ((inC ushr 16) and 0xFF) - ((outC ushr 16) and 0xFF)
                gSum += ((inC ushr 8) and 0xFF) - ((outC ushr 8) and 0xFF)
                bSum += (inC and 0xFF) - (outC and 0xFF)
            }
        }
    }
}

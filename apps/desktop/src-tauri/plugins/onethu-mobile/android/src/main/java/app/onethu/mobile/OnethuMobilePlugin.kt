// OneTHU Android 系统桥（Android）
//
// - saveDownload：应用沙盒文件 → 系统「下载」。API 29+ 走 MediaStore
//   （无需任何运行时权限，自建条目）；API < 29 回退公共 Downloads 直写。
// - openIntent：intent:// 深链 → Intent.parseUri 解析（含 browser_fallback_url
//   兜底参数）。地图导航用：装了高德/腾讯/百度直跳 App，未装则落网页版。
// - openWebModal：全屏 Dialog WebView 以桌面模式打开任意 http(s) 页面
//   （R20-A 外部作业详情链接救急，只读浏览、无 Cookie 回读，与登录通道互不影响）。
//
// 线程：文件转存在后台 Thread 做 IO，resolve/reject 一律 runOnUiThread
// 回主线程（WebView 通道非线程安全）。

package app.onethu.mobile

import android.Manifest
import android.app.Activity
import android.appwidget.AppWidgetManager
import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.ComponentName
import android.content.Intent
import android.provider.Settings
import android.provider.DocumentsContract
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.nfc.tech.Ndef
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.Tag
import java.nio.charset.StandardCharsets
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.os.Environment
import android.provider.MediaStore
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebSettings
import android.webkit.WebViewClient
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLConnection
import java.util.Locale

@InvokeArg
class SaveDownloadArgs {
    var path: String = ""
    var name: String = ""
}

/** 保存图片到相册：字节已由 Rust 落到应用缓存，这里只认路径与元信息 */
@InvokeArg
class SaveImageArgs {
    var path: String = ""
    var name: String = ""
    var mime: String = ""
}

@InvokeArg
class OpenIntentArgs {
    var url: String = ""
}

/** 待安装的更新包路径（Rust 侧已校验绝对路径，这里再校验存在与后缀） */
@InvokeArg
class InstallApkArgs {
    var path: String = ""
}

@InvokeArg
class SetBarThemeArgs {
    var dark: Boolean = false
    /** 主题背景色（--bg，#rrggbb）；空/解析失败只跳过涂色，图标明暗照常 */
    var color: String? = null
}

@InvokeArg
class ReadCookiesArgs {
    var url: String = ""
}

@InvokeArg
class SeedCookiesArgs {
    /** 目标 origin（如 https://webvpn.tsinghua.edu.cn/） */
    var url: String = ""
    /** "k=v; k2=v2" 原文（仅在内存传递，绝不落盘/打印内容） */
    var cookie: String = ""
}

/** 云盘访问口令读取窗（openCloudTokenWebview）：共享登录态的全屏 WebView。
 *  种子来自 Rust 统一 native jar（经 CookieManager 写入）；token 只经
 *  document.title 回传（WebChromeClient 接住），不设 JavascriptInterface。 */
@InvokeArg
class CloudTokenWebviewArgs {
    var epoch: Long = 0
    var url: String = ""
    /** 页面脚本（与桌面同一份，只读取已有口令；绝不点「生成/重置」） */
    var script: String = ""
    /** `[{"url":…,"cookies":["name=value; Domain=…; Path=/; Secure"]}]`（仅内存传递，绝不打印） */
    var cookieSeedsJson: String = "[]"
}

@InvokeArg
class OpenWebModalArgs {
    var url: String = ""
    /** R20-C1：可选的会话 Cookie 原文（`name=value; …`）。仅用于官方作答页注入，
     *  绝不打印 / 落盘；空串 = 不注入（R20-A 只读浏览行为不变）。 */
    var cookie: String = ""
    /** 应用当前是否深色主题（2026-09-20）：true 时对 WebView 开启「算法暗化」——
     *  官方页（THUBook / 在线服务）自带黑字在深色主题下会看不见（用户实录）。 */
    var dark: Boolean = false
    /** Cookie 归属域（如 https://webvpn.tsinghua.edu.cn/）。空 = 用 url 的 origin。
     *  2026-09-20：此前硬编码成 pro.yuketang.cn，非雨课堂的官方页（在线服务/THOS）种不进去。 */
    var cookieUrl: String = ""
    /** 可选的「登录态注入脚本」（体育系统官方预约页用）：官方 SPA 开机读
     *  localStorage["token"]，故须在页面脚本之前写入。仅内存传递，绝不打印/落盘。 */
    var injectJs: String = ""
}

/** 小组件快照（JSON 字符串，结构见 OnethuWidget.kt 顶部注释）：
 *  `{ "instances": { "<appWidgetId>": {…} }, "slots": { "1": {…} } }` */
@InvokeArg
class WidgetPushArgs {
    var snapshot: String = ""
}

/** 待排程的通知条目数组（JSON 字符串，结构见 OnethuNotify.kt 顶部注释） */
@InvokeArg
class NotifyScheduleArgs {
    var items: String = ""
}

/** 要打开哪个系统设置页：channels（渠道，可带 channel）/ exact-alarm / app */
@InvokeArg
class NotifyOpenSettingsArgs {
    var what: String = "channels"
    var channel: String = ""
}

/** 是否要发起授权请求（缺省 false：只查状态） */
@InvokeArg
class NotifyPermissionArgs {
    var request: Boolean = false
}

/** 要撤销的通知 id 数组（JSON 字符串） */
@InvokeArg
class NotifyCancelArgs {
    var ids: String = ""
}

/** 立即投递的通知（事件驱动，如校园卡余额预警）：id 稳定，重发即覆盖同一条 */
@InvokeArg
class NotifyPostArgs {
    var id: String = ""
    var title: String = ""
    var body: String = ""
    /** 渠道：course / ddl / briefing / balance */
    var channel: String = ""
    /** 点击落点（`page` 或 `page?k=v`，见 state/widgetTarget.ts） */
    var target: String = ""
}

/** 要从通知栏撤回的已展示通知 id 数组（JSON 字符串） */
@InvokeArg
class NotifyDismissArgs {
    var ids: String = ""
}

/**
 * 深色主题下把官方页「正文黑字」涂白（2026-09-20）。
 *
 * 为什么不用 WebView 自带的算法暗化：`WebSettings.setForceDark` 在 targetSdk ≥ 33 时
 * **被系统忽略**（本应用 targetSdk 36），而替代 API（WebSettingsCompat
 * .setAlgorithmicDarkeningAllowed）需要 androidx.webkit —— 插件模块没有该依赖。
 * 直接改 CSSOM 则不受页面 CSP 的 style-src 限制（<style> 注入会被拦），
 * 且每次 onPageFinished 重跑，站内翻页也不会失效。
 */
/**
 * 体育系统官方预约页的登录态注入骨架（2026-09-20，与 Rust `venue_seed_js` 同语义）：
 * 官方 SPA 开机读 localStorage["token"]/["headers"]，故在 onPageStarted 与
 * onPageFinished 各注入一次，并在首次加载完成后重载一次——保证第二遍启动时
 * localStorage 里已经有票（首次注入若晚于 SPA 启动，页面会先弹登录）。
 * 脚本由 Rust 侧拼好（JWT 在 invoke 参数里传入），此处只做执行，不落任何日志。
 */
private fun runInjectJs(web: WebView, js: String) {
    if (js.isBlank()) return
    try {
        web.evaluateJavascript(js, null)
    } catch (_: Throwable) {
        /* 注入失败不致命：页面会自行要求登录 */
    }
}

private const val DARK_INJECT_JS = """
(function(){
  if (window.__othDark) { window.__othPaint && window.__othPaint(); return; }
  window.__othDark = 1;
  var INK = '#E9E9E9', LINK = '#7AA2F7', PALE = 0.55;
  function lum(c){
    var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || '');
    if (!m) return null;
    return (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) / 255;
  }
  function paint(){
    var de = document.documentElement, b = document.body;
    de.style.setProperty('background-color', '#111315', 'important');
    if (b) b.style.setProperty('background-color', '#111315', 'important');
    var els = (b || de).querySelectorAll('*');
    for (var i = 0; i < els.length; i++){
      var el = els[i], t = el.tagName;
      if (t === 'IMG' || t === 'VIDEO' || t === 'CANVAS' || t === 'IFRAME' || t === 'SVG' || t === 'PATH') continue;
      try {
        var cs = getComputedStyle(el);
        var l = lum(cs.color);
        if (l !== null && l < PALE) el.style.setProperty('color', (t === 'A' ? LINK : INK), 'important');
        var bg = lum(cs.backgroundColor);
        if (bg !== null && bg > PALE) el.style.setProperty('background-color', 'transparent', 'important');
      } catch (e) {}
    }
  }
  window.__othPaint = paint;
  paint();
  document.addEventListener('DOMContentLoaded', paint);
  setTimeout(paint, 600); setTimeout(paint, 2000); setTimeout(paint, 5000);
  try {
    var t = null;
    new MutationObserver(function(){ if (t) return; t = setTimeout(function(){ t = null; paint(); }, 300); })
      .observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}
})()
"""

@TauriPlugin(
    permissions = [
        // R18c：API 33+ 展示前台服务常驻通知需运行时权限（清单在插件库 Manifest 声明）
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
        // 保存图片到相册：API 29+ 走 MediaStore 自建条目，不需要任何权限；
        // API 24–28 写公共 Pictures 才需要它（清单里标了 maxSdkVersion=28）
        Permission(strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE], alias = "legacy-storage"),
    ],
)
class OnethuMobilePlugin(private val activity: Activity) : Plugin(activity) {

    /** Android 原生 AGSL 液态玻璃控制器（视图按需挂载） */
    private val liquidGlass: AndroidLiquidGlassController by lazy {
        AndroidLiquidGlassController(activity)
    }

    /** 查询 Android 液态玻璃引擎能力并确保底层 View 已挂载 */
    @Command
    fun glassInfo(invoke: Invoke) {
        liquidGlass.getInfo { agsl, attached ->
            invoke.resolve(
                JSObject()
                    .put("hostOs", "android")
                    .put("nativeGlass", attached)
                    .put("liquidGlassApi", agsl)
                    .put("glassApiVersion", 3)
                    .put("sdkInt", Build.VERSION.SDK_INT),
            )
        }
    }

    @Command
    fun glassSetMode(invoke: Invoke) {
        val args = invoke.parseArgs(GlassModeArgs::class.java)
        liquidGlass.setChromeMode(args.enabled)
        invoke.resolve(
            JSObject()
                .put("hostOs", "android")
                .put("nativeGlass", true)
                .put("liquidGlassApi", liquidGlass.hasAgsl())
                .put("glassApiVersion", 3),
        )
    }

    @Command
    fun glassSetAppearance(invoke: Invoke) {
        val args = invoke.parseArgs(GlassAppearanceArgs::class.java)
        liquidGlass.setAppearance(args.dark)
        invoke.resolve(JSObject().put("ok", true))
    }

    @Command
    fun glassSetStyle(invoke: Invoke) {
        val args = invoke.parseArgs(GlassStyleArgs::class.java)
        liquidGlass.setGlassStyle(args.level)
        invoke.resolve(JSObject().put("ok", true))
    }

    @Command
    fun glassSetRects(invoke: Invoke) {
        val args = invoke.parseArgs(GlassRectsArgs::class.java)
        liquidGlass.setGlassRects(args.rectsJson)
        invoke.resolve(JSObject().put("ok", true))
    }

    @Command
    fun glassSetWallpaper(invoke: Invoke) {
        val args = invoke.parseArgs(GlassWallpaperArgs::class.java)
        liquidGlass.setWallpaper(args.kind, args.value) { ok ->
            invoke.resolve(JSObject().put("ok", ok))
        }
    }

    /** Display name only. No Bluetooth permission, serial number or Android ID. */
    @Command
    fun deviceDisplayName(invoke: Invoke) {
        val configured = try {
            Settings.Global.getString(activity.contentResolver, "device_name")?.trim().orEmpty()
        } catch (_: Exception) { "" }
        val name = configured.ifBlank { Build.MODEL?.trim().orEmpty() }.ifBlank { "Android" }
        invoke.resolve(JSObject().put("name", name))
    }

    /** 沙盒文件 → 系统「下载」；回传 { name }（转存成功后的显示名） */
    @Command
    fun saveDownload(invoke: Invoke) {
        val args = invoke.parseArgs(SaveDownloadArgs::class.java)
        Thread {
            try {
                val src = File(args.path)
                if (!src.exists()) {
                    activity.runOnUiThread { invoke.reject("源文件不存在：${args.path}") }
                    return@Thread
                }
                val name = args.name.ifBlank { src.name }
                val mime = try {
                    URLConnection.guessContentTypeFromName(name) ?: "application/octet-stream"
                } catch (_: Exception) {
                    "application/octet-stream"
                }
                // 用户选过自定义文件夹（SAF 目录树）就写进去；没选才落系统「下载」
                val tree = DownloadPrefs.treeUri(activity)
                if (tree != null) {
                    val uri = DownloadPrefs.createDocument(activity, tree, mime, name)
                    if (uri != null) {
                        activity.contentResolver.openOutputStream(uri)?.use { o -> src.inputStream().use { it.copyTo(o) } }
                            ?: throw IllegalStateException("打开输出流失败")
                        val ret = JSObject()
                        ret.put("name", name)
                        ret.put("dir", DownloadPrefs.label(activity))
                        activity.runOnUiThread { invoke.resolve(ret) }
                        return@Thread
                    }
                    // 目录树失效（用户删了文件夹/撤销授权）：清掉配置，回落系统下载
                    DownloadPrefs.clear(activity)
                }
                if (Build.VERSION.SDK_INT >= 29) {
                    val resolver = activity.contentResolver
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                        put(MediaStore.MediaColumns.MIME_TYPE, mime)
                        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                        put(MediaStore.MediaColumns.IS_PENDING, 1)
                    }
                    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    if (uri == null) {
                        activity.runOnUiThread { invoke.reject("MediaStore 建条目失败") }
                        return@Thread
                    }
                    val out = try {
                        resolver.openOutputStream(uri)
                    } catch (e: Exception) {
                        activity.runOnUiThread { invoke.reject("打开输出流失败：${e.message}") }
                        return@Thread
                    }
                    if (out == null) {
                        activity.runOnUiThread { invoke.reject("打开输出流失败") }
                        return@Thread
                    }
                    out.use { o -> src.inputStream().use { it.copyTo(o) } }
                    val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                    resolver.update(uri, done, null, null)
                } else {
                    // 旧机型：公共 Downloads 直写（自己的文件名，通常可行）
                    val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                    dir.mkdirs()
                    src.copyTo(File(dir, name), overwrite = true)
                }
                val ret = JSObject()
                ret.put("name", name)
                ret.put("dir", "系统下载")
                activity.runOnUiThread { invoke.resolve(ret) }
            } catch (e: Exception) {
                val msg = e.message ?: "转存失败"
                activity.runOnUiThread { invoke.reject(msg) }
            }
        }.start()
    }

    /* ── 保存图片到相册 ──
     * 与 saveDownload 的分工：那条去「下载」（MediaStore.Downloads / 用户选的 SAF 目录），
     * 这条去「相册」（MediaStore.Images + Pictures/OneTHU）。两者不能互相顶替——相册应用
     * 只索引 Images 集合，落在 Downloads 里的图片不会出现在相册里，用户也就找不到它。
     *
     * 权限：API 29+ 插入本人创建的媒体条目不需要任何权限（分区存储），这也是主力路径；
     * API 24–28 写公共 Pictures 需要 WRITE_EXTERNAL_STORAGE，缺权限时按插件既有姿势
     * （notifications 同款）先请求再写，被拒就明确报错，不静默失败。 */

    /** 权限回调时要用的参数（@PermissionCallback 只回传 Invoke，取不回原始实参） */
    private var pendingSaveImageArgs: SaveImageArgs? = null

    private fun hasImageStoragePermission(): Boolean =
        Build.VERSION.SDK_INT >= 29 ||
            ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
            PackageManager.PERMISSION_GRANTED

    /** 应用缓存里的图片 → 系统相册；回传 { name, dir } */
    @Command
    fun saveImage(invoke: Invoke) {
        val args = invoke.parseArgs(SaveImageArgs::class.java)
        if (!hasImageStoragePermission()) {
            pendingSaveImageArgs = args
            requestPermissionForAliases(arrayOf("legacy-storage"), invoke, "imageStoragePermissionCallback")
            return
        }
        doSaveImage(invoke, args)
    }

    @PermissionCallback
    fun imageStoragePermissionCallback(invoke: Invoke) {
        val args = pendingSaveImageArgs
        pendingSaveImageArgs = null
        if (args == null || !hasImageStoragePermission()) {
            invoke.reject("未授予存储权限，无法保存到相册")
            return
        }
        doSaveImage(invoke, args)
    }

    private fun doSaveImage(invoke: Invoke, args: SaveImageArgs) {
        Thread {
            try {
                val src = File(args.path)
                if (!src.exists()) {
                    activity.runOnUiThread { invoke.reject("源文件不存在：${args.path}") }
                    return@Thread
                }
                val name = args.name.ifBlank { src.name }
                val mime = args.mime.ifBlank {
                    try {
                        URLConnection.guessContentTypeFromName(name)
                    } catch (_: Exception) {
                        null
                    } ?: "image/*"
                }
                if (Build.VERSION.SDK_INT >= 29) {
                    val resolver = activity.contentResolver
                    val values = ContentValues().apply {
                        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                        put(MediaStore.MediaColumns.MIME_TYPE, mime)
                        // 独立子目录：用户在图库/文件管理器里一眼能认出是应用存的图
                        put(
                            MediaStore.MediaColumns.RELATIVE_PATH,
                            Environment.DIRECTORY_PICTURES + "/OneTHU",
                        )
                        // 写一半的条目不许被相册扫到，写完再撤 pending
                        put(MediaStore.MediaColumns.IS_PENDING, 1)
                    }
                    val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("相册建条目失败")
                    try {
                        val out = resolver.openOutputStream(uri)
                            ?: throw IllegalStateException("打开输出流失败")
                        out.use { o -> src.inputStream().use { it.copyTo(o) } }
                    } catch (e: Exception) {
                        // 半截条目留在相册里就是一张坏图：失败即删（best effort），再抛原错
                        try {
                            resolver.delete(uri, null, null)
                        } catch (_: Exception) {
                            /* 删不掉也不掩盖原始错误 */
                        }
                        throw e
                    }
                    val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                    resolver.update(uri, done, null, null)
                } else {
                    // 旧机型（API 24–28）：公共 Pictures 直写 + 通知媒体库扫描
                    val dir = File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                        "OneTHU",
                    )
                    if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("无法创建相册目录")
                    val out = File(dir, name)
                    src.copyTo(out, overwrite = true)
                    MediaScannerConnection.scanFile(activity, arrayOf(out.absolutePath), arrayOf(mime), null)
                }
                val ret = JSObject()
                ret.put("name", name)
                ret.put("dir", "相册/OneTHU")
                activity.runOnUiThread { invoke.resolve(ret) }
            } catch (e: Exception) {
                val msg = e.message ?: "保存到相册失败"
                activity.runOnUiThread { invoke.reject(msg) }
            }
        }.start()
    }

    /* ── 下载位置（Android 走 SAF：目录树授权一次，之后一直写那里）── */

    /** 当前下载位置：{ path 显示名, isDefault }；path 是给用户看的（SAF 给不出真实路径） */
    @Command
    fun downloadDirGet(invoke: Invoke) {
        try {
            val ret = JSObject()
            ret.put("path", DownloadPrefs.label(activity))
            ret.put("isDefault", DownloadPrefs.treeUri(activity) == null)
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "读取下载位置失败")
        }
    }

    /** 调起系统文件夹选择器（ACTION_OPEN_DOCUMENT_TREE），授权持久化到重启之后 */
    @Command
    fun downloadDirPick(invoke: Invoke) {
        try {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
                )
            }
            // Tauri v2 的插件 API：结果经 @ActivityCallback 回传（没有 onActivityResult 钩子）
            startActivityForResult(invoke, intent, "onPickDownloadDir")
        } catch (e: Exception) {
            invoke.reject(e.message ?: "无法调起文件夹选择器")
        }
    }

    @ActivityCallback
    private fun onPickDownloadDir(invoke: Invoke?, result: ActivityResult) {
        if (invoke == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            // 用户取消：不改配置，原样回当前值
            val now = JSObject()
            now.put("path", DownloadPrefs.label(activity))
            now.put("isDefault", DownloadPrefs.treeUri(activity) == null)
            invoke.resolve(now)
            return
        }
        try {
            activity.contentResolver.takePersistableUriPermission(
                uri,
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        } catch (_: SecurityException) {
            // 少数 ROM 不给持久授权：本次仍可用；重启后失效会被 createDocument 兜底清掉
        }
        DownloadPrefs.setTree(activity, uri.toString())
        val ret = JSObject()
        ret.put("path", DownloadPrefs.label(activity))
        ret.put("isDefault", false)
        invoke.resolve(ret)
    }

    @Command
    fun downloadDirReset(invoke: Invoke) {
        try {
            DownloadPrefs.clear(activity)
            val ret = JSObject()
            ret.put("path", DownloadPrefs.label(activity))
            ret.put("isDefault", true)
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "重置下载位置失败")
        }
    }

    /**
     * 另存为：调起系统「保存到…」（ACTION_CREATE_DOCUMENT），用户当场挑位置与文件名。
     * 先由 Rust 把文件落到应用缓存，这里只负责把字节写进用户选定的文档 URI。
     */
    @Command
    fun saveAsDocument(invoke: Invoke) {
        val args = invoke.parseArgs(SaveDownloadArgs::class.java)
        val src = File(args.path)
        if (!src.exists()) {
            invoke.reject("源文件不存在：${args.path}")
            return
        }
        try {
            val name = args.name.ifBlank { src.name }
            val mime = try {
                URLConnection.guessContentTypeFromName(name) ?: "application/octet-stream"
            } catch (_: Exception) {
                "application/octet-stream"
            }
            pendingSaveAsPath = args.path
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = mime
                putExtra(Intent.EXTRA_TITLE, name)
            }
            startActivityForResult(invoke, intent, "onSaveAsDocument")
        } catch (e: Exception) {
            invoke.reject(e.message ?: "无法调起保存对话框")
        }
    }

    @ActivityCallback
    private fun onSaveAsDocument(invoke: Invoke?, result: ActivityResult) {
        if (invoke == null) return
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            invoke.resolve(JSObject().put("cancelled", true))
            return
        }
        val source = pendingSaveAsPath
        pendingSaveAsPath = null
        if (source == null) {
            invoke.reject("源文件已丢失，请重新下载")
            return
        }
        Thread {
            try {
                File(source).inputStream().use { input ->
                    val out = activity.contentResolver.openOutputStream(uri)
                        ?: throw IllegalStateException("打开输出流失败")
                    out.use { o -> input.copyTo(o) }
                }
                invoke.resolve(JSObject().put("name", DownloadPrefs.displayName(activity, uri)))
            } catch (e: Exception) {
                activity.runOnUiThread { invoke.reject(e.message ?: "写入失败") }
            }
        }.start()
    }

    /** 另存为流程中待写入的源文件（回调时用） */
    private var pendingSaveAsPath: String? = null

    /** intent:// 深链打开（地图导航跳 App）；未装目标 App 时落 browser_fallback_url */
    @Command
    fun openIntent(invoke: Invoke) {
        val args = invoke.parseArgs(OpenIntentArgs::class.java)
        try {
            val intent = Intent.parseUri(args.url, Intent.URI_INTENT_SCHEME)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                activity.startActivity(intent)
            } catch (_: ActivityNotFoundException) {
                // 未装目标 App：intent:// 里带的 browser_fallback_url 兜底（网页版）
                val fb = intent.getStringExtra("browser_fallback_url")
                if (fb != null) {
                    activity.startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse(fb)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    )
                } else {
                    invoke.reject("未安装目标应用")
                    return
                }
            }
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "无法解析 intent 链接")
        }
    }

    /* ── R18 24.2 / R18b 25.3：雨课堂「官方网页登录」应用内 WebView 通道 ──
     * Tauri 的 webview cookies_for_url 在 Android 恒返回空，故用系统
     * android.webkit.CookieManager 读取；WebView 以**全屏 Dialog** 呈现
     * （移动端无多窗口），底部固定按钮触发「读取会话 / 关闭」。
     *
     * R18b 25.3.1：原先 AlertDialog.setView(web) 会塌成一条缝——AlertDialog
     * 的内容区自管高度，预先设 layoutParams 无效。改为 Dialog + Window
     * MATCH_PARENT，WebView 以 weight=1 显式铺满，底部按钮条常显可见。 */

    /** 读取 pro.yuketang.cn 的 Cookie 原文（含 HttpOnly）；未登录时为空串。 */
    private fun readYktCookieHeader(): String {
        val cm = CookieManager.getInstance()
        cm.flush()
        return cm.getCookie("https://pro.yuketang.cn/") ?: ""
    }

    /** 打开应用内全屏 WebView（pro.yuketang.cn/web），用户在其中完成扫码或短信登录。
     *  回传 { cookie }：点「我已登录，读取会话」为 Cookie 原文，直接关闭则为 ""。 */
    @Command
    fun openYktWebLogin(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)

                val web = WebView(activity)
                // 第三方 Cookie 对官方登录页的跳转链是必需的
                cm.setAcceptThirdPartyCookies(web, true)
                web.settings.javaScriptEnabled = true
                web.settings.domStorageEnabled = true
                // R18b 25.3.1：官方网页版未做移动适配，靠视口缩放让桌面版页面可用
                web.settings.useWideViewPort = true
                web.settings.loadWithOverviewMode = true
                web.settings.setSupportZoom(true)
                web.settings.builtInZoomControls = true
                web.settings.displayZoomControls = false
                web.webViewClient = WebViewClient()

                // 竖向布局：WebView weight=1 铺满剩余空间，底部按钮条固定常显
                val chromeBg = Color.WHITE
                val root = LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    setBackgroundColor(chromeBg)
                }
                root.addView(
                    web,
                    LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f),
                )
                val bottom = LinearLayout(activity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER
                    setPadding(24, 16, 24, 16)
                    setBackgroundColor(Color.WHITE)
                }
                val readBtn = Button(activity).apply {
                    text = "我已登录，读取会话"
                    setTextColor(Color.WHITE)
                    setBackgroundColor(Color.parseColor("#1A6FD4"))
                }
                val closeBtn = Button(activity).apply {
                    text = "关闭"
                    setTextColor(Color.parseColor("#1F2329"))
                    setBackgroundColor(Color.parseColor("#E5E5E5"))
                }
                val readLp = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                readLp.marginEnd = 16
                bottom.addView(readBtn, readLp)
                bottom.addView(
                    closeBtn,
                    LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
                )
                root.addView(
                    bottom,
                    LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ),
                )

                // 全屏 Dialog（部分 ROM 上仍显式设 MATCH_PARENT 兜底）
                val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
                dialog.setContentView(root)

                var settled = false
                var readCookie: String? = null
                readBtn.setOnClickListener {
                    // 先读再关：dismiss 会触发 onDismissListener 并 destroy WebView
                    readCookie = readYktCookieHeader()
                    dialog.dismiss()
                }
                closeBtn.setOnClickListener { dialog.dismiss() }
                dialog.setOnDismissListener {
                    // 关闭时才 destroy()；结果只回传一次（按钮 / 返回键 / 点外部都走这里）
                    if (!settled) {
                        settled = true
                        val ret = JSObject()
                        ret.put("cookie", readCookie ?: "")
                        invoke.resolve(ret)
                    }
                    web.destroy()
                }

                web.loadUrl("https://pro.yuketang.cn/web")
                dialog.show()
                dialog.window?.setLayout(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                )
            } catch (e: Exception) {
                invoke.reject(e.message ?: "打开雨课堂登录窗口失败")
            }
        }
    }

    /* ── R20-A：外部作业「桌面模式」内嵌浏览（通用，与登录通道互不影响）──
     * 移动端点击外部作业（雨课堂等）详情链接时不再丢给系统浏览器，而是应用内
     * 全屏 WebView 以桌面模式打开（官方网页版未做移动适配，桌面布局可读性最好）。
     * 只读浏览：不注入任何脚本、不回读 Cookie、零数据链路改动；openYktWebLogin
     * 的登录 WebView 各自独立创建/销毁，互不干扰。
     * 布局与销毁语义沿用 R18b 25.3.1 的 openYktWebLogin：Dialog + MATCH_PARENT、
     * WebView weight=1 铺满、底部按钮条常显；关闭（按钮 / 返回键）才 destroy()。 */

    /** 桌面模式 UA：与 tauri.conf.json windows[].userAgent 同一条 Windows Chrome/79
     *  串（主窗口 webvpn 票绑定该 UA 指纹，那条配置不能改，这里也只是复用同串）。
     *  新建的 Dialog WebView 默认 UA 是移动端 Android WebView，须显式指成桌面 UA。 */
    private val desktopUserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/79.0.3945.88 Safari/537.36"

    /** 移动模式 UA：体育部预订系统是老系统、无响应式布局，桌面 UA + 宽视口会把
     *  页面挤成一坨（用户实录 2026-09-21）；移动 UA 让它出移动版布局。 */
    private val mobileUserAgent =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/120.0.0.0 Mobile Safari/537.36"

    /**
     * 打开本应用的系统设置页（2026-09-20）。
     *
     * 用途：定位等运行时权限被用户拒绝两次后，Android 不再弹窗，requestPermissions 静默
     * 返回 denied——此时唯一出路是让用户去系统设置里手动打开。部分 ROM（HyperOS/ColorOS）
     * 首次请求就可能被静默拒绝，所以这个入口必须有。
     */
    @Command
    fun openAppSettings(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val intent = Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", activity.packageName, null),
                )
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                activity.startActivity(intent)
                invoke.resolve()
            } catch (e: Throwable) {
                invoke.reject("打开系统设置失败: ${e.message}")
            }
        }
    }

    /**
     * 把 Rust 侧会话票种进 WebView 的 CookieManager（2026-09-20）。
     *
     * 为什么必须走这里：info app 的官方页之所以永不二次验证，是因为 RN 的网络层与 WebView
     * **共用同一个 Android CookieManager**。Tauri 侧 Rust(reqwest) 自带 jar，WebView 拿不到，
     * 于是我们早先试过 JNI 反射调 CookieManagerAdapter.setCookie——华为新版 WebView glue 的
     * 签名变了，直接 NoSuchMethodError，只能退化成 JS 在目标 origin 写 document.cookie
     * （要求恰好落在同源文档、还会被站点自己的 Set-Cookie 覆盖）→ 表现就是「每次打开都要重新验证」。
     *
     * 这里直接用 android.webkit.CookieManager（**非反射**，与 RN 同一条 API），种完 flush，
     * WebView 之后再导航就天然带会话；种进去的是持久 Cookie，后续打开也在。
     */
    @Command
    fun seedWebViewCookies(invoke: Invoke) {
        val args = invoke.parseArgs(SeedCookiesArgs::class.java)
        activity.runOnUiThread {
            try {
                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)
                var n = 0
                for (pair in args.cookie.split("; ")) {
                    if (!pair.contains("=")) continue
                    cm.setCookie(args.url, "$pair; Path=/; Secure")
                    n++
                }
                cm.flush()
                invoke.resolve()
                Log.i("onethu", "[COOKIE-SEED] $n 条 → ${args.url}")
            } catch (e: Throwable) {
                invoke.reject("种会话 Cookie 失败: ${e.message}")
            }
        }
    }

    /* ── 云盘访问口令：应用内「共享登录态」读取窗（与桌面 open_cloud_token_window 同一份脚本）──
     * 进页面：把 Rust 统一 native jar 的认证票经 CookieManager 种进 WebView（THOS 同款）；
     * 出页面：把 WebView 里新建/续期的票收回去给 Rust 回灌——「进种出灌」双向桥。
     * token 经 document.title 回传，WebChromeClient.onReceivedTitle 接住；
     * 不设 JavascriptInterface（零新增攻击面），绝不打印 Cookie/token 值。 */
    private val cloudCookieOrigins = listOf(
        "https://cloud.tsinghua.edu.cn/",
        "https://id.tsinghua.edu.cn/",
        "https://oauth.tsinghua.edu.cn/",
        "https://webvpn.tsinghua.edu.cn/",
    )

    /** 读回 WebView CookieManager 里四域的认证票（dismiss 前调用；dismiss 即 destroy） */
    private fun collectCloudCookieSeeds(): JSONArray {
        val cm = CookieManager.getInstance()
        cm.flush()
        val arr = JSONArray()
        for (base in cloudCookieOrigins) {
            val header = cm.getCookie(base) ?: continue
            val pairs = JSONArray()
            for (pair in header.split("; ")) {
                val p = pair.trim()
                if (p.isEmpty() || !p.contains("=")) continue
                pairs.put(p)
            }
            if (pairs.length() == 0) continue
            val seed = JSONObject()
            seed.put("url", base)
            seed.put("cookies", pairs)
            arr.put(seed)
        }
        return arr
    }

    private var activeCloudTokenDialog: Dialog? = null
    private var cloudNativeEpoch: Long = 0

    @InvokeArg
    class CookieEpochArgs { var epoch: Long = 0 }

    @Command
    fun closeCloudTokenWebview(invoke: Invoke) {
        val args = invoke.parseArgs(CookieEpochArgs::class.java)
        activity.runOnUiThread {
            cloudNativeEpoch = maxOf(cloudNativeEpoch, args.epoch)
            activeCloudTokenDialog?.dismiss()
            activeCloudTokenDialog = null
            // Clear cookies at all paths on a full account boundary. Preferences,
            // local storage and the native installation identity stay intact.
            CookieManager.getInstance().removeAllCookies {
                CookieManager.getInstance().flush()
                invoke.resolve(JSObject())
            }
        }
    }

    @Command
    fun openCloudTokenWebview(invoke: Invoke) {
        val args = invoke.parseArgs(CloudTokenWebviewArgs::class.java)
        if (!args.url.startsWith("https://")) {
            invoke.reject("拒绝在应用内打开非 https 链接")
            return
        }
        activity.runOnUiThread {
            if (args.epoch < cloudNativeEpoch) { invoke.reject("AUTH_SESSION_CHANGED"); return@runOnUiThread }
            cloudNativeEpoch = args.epoch
            try {
                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)
                // Remove residual auth state before importing the current account.
                // CookieManager is shared by app WebViews, so only clear these domains.
                for (base in cloudCookieOrigins) {
                    for (pair in (cm.getCookie(base) ?: "").split(";")) {
                        val name = pair.substringBefore("=").trim()
                        if (name.isNotBlank()) cm.setCookie(base, "$name=; Max-Age=0; Path=/; Secure")
                    }
                }
                activeCloudTokenDialog?.dismiss()
                // 进页面种票：种子来自 Rust 统一 jar（绝不打印内容）
                try {
                    val seeds = JSONArray(args.cookieSeedsJson.ifBlank { "[]" })
                    var seeded = 0
                    for (i in 0 until seeds.length()) {
                        val seed = seeds.getJSONObject(i)
                        val base = seed.optString("url")
                        val cookies = seed.optJSONArray("cookies") ?: continue
                        for (j in 0 until cookies.length()) {
                            cm.setCookie(base, cookies.optString(j))
                            seeded++
                        }
                    }
                    cm.flush()
                    Log.i("onethu", "[CLOUD-TOKEN] 已种 $seeded 条会话票 → ${args.url}")
                } catch (e: Throwable) {
                    Log.i("onethu", "[CLOUD-TOKEN] 种票解析失败：${e.message}")
                }

                val web = WebView(activity)
                cm.setAcceptThirdPartyCookies(web, true)
                web.settings.javaScriptEnabled = true
                web.settings.domStorageEnabled = true
                // 同主窗口 UA 指纹（wengine/webvpn 票按 UA 绑定，换了 UA 票不算数）
                web.settings.userAgentString = desktopUserAgent
                web.settings.useWideViewPort = true
                web.settings.loadWithOverviewMode = true
                web.settings.setSupportZoom(true)
                web.settings.builtInZoomControls = true
                web.settings.displayZoomControls = false

                // 页面脚本注入（脚本自带 window 守卫，重复注入幂等）
                web.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        if (args.script.isNotBlank()) view?.evaluateJavascript(args.script, null)
                    }
                }

                val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
                activeCloudTokenDialog = dialog
                var settled = false
                var timeoutHit = false
                val timeoutRunnable = Runnable {
                    timeoutHit = true
                    dialog.dismiss()
                }
                val timeoutHandler = Handler(Looper.getMainLooper())
                fun settleResult(ret: JSObject) {
                    if (settled) return
                    settled = true
                    timeoutHandler.removeCallbacks(timeoutRunnable)
                    // 统一在此收票：token 成功与用户中途关闭都把 WebView 侧会话带回去
                    ret.put("cookieSeeds", collectCloudCookieSeeds())
                    invoke.resolve(ret)
                }

                // title 回传通道（桌面同款标记）：拿到 40 位口令 → 收票 → 关窗
                web.webChromeClient = object : WebChromeClient() {
                    override fun onReceivedTitle(view: WebView?, title: String?) {
                        super.onReceivedTitle(view, title)
                        val t = title ?: return
                        val token = t.removePrefix("ONETHU_CTOKEN::")
                        if (token.length != t.length && Regex("^[0-9a-fA-F]{40}$").matches(token)) {
                            val ret = JSObject()
                            ret.put("token", token)
                            settleResult(ret)
                            dialog.dismiss()
                        }
                    }
                }

                // 布局：WebView weight=1 铺满 + 底部按钮条（R18b 同款）
                val root = LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    setBackgroundColor(Color.WHITE)
                }
                root.addView(
                    web,
                    LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f),
                )
                val bottom = LinearLayout(activity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER
                    setPadding(24, 16, 24, 16)
                    setBackgroundColor(Color.WHITE)
                }
                val readBtn = Button(activity).apply {
                    text = "重新读取现有口令"
                    setTextColor(Color.WHITE)
                    setBackgroundColor(Color.parseColor("#1A6FD4"))
                }
                val closeBtn = Button(activity).apply {
                    text = "关闭"
                    setTextColor(Color.parseColor("#1F2329"))
                    setBackgroundColor(Color.parseColor("#E5E5E5"))
                }
                val readLp = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                readLp.marginEnd = 16
                bottom.addView(readBtn, readLp)
                bottom.addView(
                    closeBtn,
                    LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
                )
                root.addView(
                    bottom,
                    LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ),
                )

                dialog.setContentView(root)
                readBtn.setOnClickListener {
                    // 异步加载后手动触发一次读取（脚本暴露的重入口；只读不生成）
                    web.evaluateJavascript(
                        "window.__ONETHU_CLOUD_READ && window.__ONETHU_CLOUD_READ();",
                        null,
                    )
                }
                closeBtn.setOnClickListener { dialog.dismiss() }
                dialog.setOnDismissListener {
                    // 结果只回传一次（token 成功 / 关闭按钮 / 返回键 / 超时都走这里兜底）
                    if (!settled) {
                        val ret = JSObject()
                        ret.put("cancelled", true)
                        if (timeoutHit) ret.put("reason", "timeout")
                        settleResult(ret)
                    }
                    if (activeCloudTokenDialog === dialog) activeCloudTokenDialog = null
                    web.stopLoading()
                    web.destroy()
                }

                web.loadUrl(args.url)
                dialog.show()
                dialog.window?.setLayout(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                )
                timeoutHandler.postDelayed(timeoutRunnable, 10 * 60 * 1000)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "打开云盘访问口令窗口失败")
            }
        }
    }

    /** 全屏 Dialog WebView 打开任意 http(s) 页面（桌面模式 + 可缩放）。
     *  回传 {}：用户点「关闭」或按返回键即销毁，无任何数据回读。 */
    @Command


    fun openWebModal(invoke: Invoke) {
        val args = invoke.parseArgs(OpenWebModalArgs::class.java)
        // scheme 白名单：非 http(s) 一律拒绝（Rust 侧已校验一次，这里兜底）
        if (!args.url.startsWith("http://") && !args.url.startsWith("https://")) {
            invoke.reject("拒绝在应用内 WebView 打开非 http(s) 链接: ${args.url}")
            return
        }
        activity.runOnUiThread {
            try {
                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)

                val web = WebView(activity)
                // 第三方 Cookie（部分站点跳转链需要）；仅作用于本 WebView，不影响登录通道
                cm.setAcceptThirdPartyCookies(web, true)
                web.settings.javaScriptEnabled = true
                web.settings.domStorageEnabled = true
                // UA 按域分流（R21 用户实录）：体育部预订系统（无响应式老站）走移动
                // UA 出移动版布局；其余（webvpn 包装的在线服务页等桌面页）维持桌面模式。
                val uaHost = try { java.net.URI(args.url).host ?: "" } catch (_: Throwable) { "" }
                web.settings.userAgentString =
                    if (uaHost.contains("sports.tsinghua")) mobileUserAgent else desktopUserAgent
                // 视口按 meta 渲染 + 整页概览 + 双指/控件缩放
                web.settings.useWideViewPort = true
                web.settings.loadWithOverviewMode = true
                web.settings.setSupportZoom(true)
                web.settings.builtInZoomControls = true
                web.settings.displayZoomControls = false
                // 深色主题（2026-09-20）：官方页自带配色不跟随应用主题，深色下正文是黑字。
                // 走 WebView 的「算法暗化」（AndroidX WebKit 官方推荐）把整页转深色、
                // 正文转白；旧 WebView 退回 FORCE_DARK_ON 分支。
                if (args.dark) {
                    web.setBackgroundColor(Color.parseColor("#111315"))
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        try {
                            // 平台算法暗化：整页转深色、正文转白。不用 androidx.webkit
                            // 的 WebSettingsCompat —— 插件模块没有该依赖（会 Unresolved
                            // reference）。API 29+ 覆盖全部目标机型（用户机 Android 12+）。
                            @Suppress("DEPRECATION")
                            web.settings.forceDark = WebSettings.FORCE_DARK_ON
                        } catch (_: Throwable) {
                            /* 个别内核禁用该开关：至少背景已是深色 */
                        }
                    }
                }
                // 只读浏览：不设 JavascriptInterface；深色时在每次页面加载完成注入涂白脚本。
                // 体育系统预约页额外注入登录态（injectJs）：先于页面脚本写一次，加载完成
                // 后再写一次并重载一遍，确保 SPA 启动时就已有票（否则先弹登录页）。
                val needInject = args.injectJs.isNotBlank()
                var reinjected = false
                web.webViewClient = object : WebViewClient() {
                    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                        super.onPageStarted(view, url, favicon)
                        if (needInject) runInjectJs(view ?: return, args.injectJs)
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        if (args.dark) view?.evaluateJavascript(DARK_INJECT_JS, null)
                        if (needInject && !reinjected) {
                            reinjected = true
                            runInjectJs(view ?: return, args.injectJs)
                            // 同源才回灌重载（跨域跳转到登录门户时不重载，避免打转）
                            val host = try { java.net.URI(args.url).host } catch (e: Throwable) { null }
                            val now = try { java.net.URI(url ?: "") .host } catch (e: Throwable) { null }
                            if (host != null && host == now) view?.loadUrl(args.url)
                        }
                    }
                }

                // 竖向布局：WebView weight=1 铺满剩余空间，底部按钮条固定常显（R18b 同款）
                val chromeBg = if (args.dark) Color.parseColor("#111315") else Color.WHITE
                val root = LinearLayout(activity).apply {
                    orientation = LinearLayout.VERTICAL
                    setBackgroundColor(chromeBg)
                }
                root.addView(
                    web,
                    LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f),
                )
                val bottom = LinearLayout(activity).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER
                    setPadding(24, 16, 24, 16)
                    setBackgroundColor(chromeBg)
                }
                val browserBtn = Button(activity).apply {
                    text = "在系统浏览器打开"
                    setTextColor(Color.WHITE)
                    setBackgroundColor(Color.parseColor("#1A6FD4"))
                }
                val closeBtn = Button(activity).apply {
                    text = "关闭"
                    setTextColor(if (args.dark) Color.parseColor("#E8E8E8") else Color.parseColor("#1F2329"))
                    setBackgroundColor(if (args.dark) Color.parseColor("#2A2D31") else Color.parseColor("#E5E5E5"))
                }
                val browserLp = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                browserLp.marginEnd = 16
                bottom.addView(browserBtn, browserLp)
                bottom.addView(
                    closeBtn,
                    LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f),
                )
                root.addView(
                    bottom,
                    LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                    ),
                )

                // 全屏 Dialog（部分 ROM 上仍显式设 MATCH_PARENT 兜底）
                val dialog = Dialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
                dialog.setContentView(root)

                var settled = false
                browserBtn.setOnClickListener {
                    // 兜底外链：取 WebView 当前 URL（保留页内跳转），交系统默认浏览器；
                    // 打不开（无浏览器等）只提示、不关窗，用户仍可继续读或手动关闭
                    val target = web.url?.takeIf { it.startsWith("http") } ?: args.url
                    try {
                        activity.startActivity(
                            Intent(Intent.ACTION_VIEW, Uri.parse(target)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                    } catch (e: Exception) {
                        android.widget.Toast.makeText(activity, "无法在系统浏览器打开：${e.message ?: "未知错误"}", android.widget.Toast.LENGTH_SHORT).show()
                    }
                }
                closeBtn.setOnClickListener { dialog.dismiss() }
                dialog.setOnDismissListener {
                    // 关闭时才 destroy()；结果只回传一次（按钮 / 返回键 / 点外部都走这里）
                    if (!settled) {
                        settled = true
                        invoke.resolve(JSObject())
                    }
                    web.destroy()
                }

                // R20-C1：可选注入会话 Cookie（官方作答页需要登录态）。逐条 `name=value`
                // 写入 CookieManager（含 HttpOnly 由系统存储），**绝不打印 Cookie 值**；
                // 空串 = 不注入，R20-A 只读浏览行为不变。注入在 loadUrl 之前同步完成。
                if (args.cookie.isNotBlank()) {
                    // 归属域：优先 cookieUrl；否则取 target url 的 origin（不再写死雨课堂）
                    val seedUrl = args.cookieUrl.ifBlank {
                        try {
                            val u = java.net.URI(args.url)
                            "${u.scheme}://${u.host}/"
                        } catch (e: Throwable) {
                            args.url
                        }
                    }
                    for (pair in args.cookie.split(";")) {
                        val p = pair.trim()
                        if (p.isEmpty() || !p.contains("=")) continue
                        cm.setCookie(seedUrl, "$p; path=/")
                    }
                    cm.flush()
                }

                web.loadUrl(args.url)
                dialog.show()
                dialog.window?.setLayout(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                )
            } catch (e: Exception) {
                invoke.reject(e.message ?: "打开内嵌浏览窗口失败")
            }
        }
    }

    /**
     * 读取任意 URL 在 WebView CookieManager 里的 Cookie（含 HttpOnly），回传 { cookie }。
     *
     * 用途（2026-09-20）：内嵌官方页关掉后，把 WebView 侧可能已刷新的会话票**回灌原生 jar**
     * —— 这就是「共享登录状态」的反向桥：Rust jar 是权威会话，进页面时种进去，出来时收回来，
     * 用户在官方页里完成的登录/续期也能被应用复用。
     */
    @Command
    fun readWebViewCookies(invoke: Invoke) {
        val args = invoke.parseArgs(ReadCookiesArgs::class.java)
        activity.runOnUiThread {
            try {
                val cm = CookieManager.getInstance()
                val ret = JSObject()
                ret.put("cookie", cm.getCookie(args.url) ?: "")
                invoke.resolve(ret)
            } catch (e: Throwable) {
                invoke.reject("读取 WebView Cookie 失败: ${e.message}")
            }
        }
    }

    /** 读取 pro.yuketang.cn 的 Cookie（含 HttpOnly），回传 { cookie } */
    @Command
    fun readYktCookies(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val ret = JSObject()
                ret.put("cookie", readYktCookieHeader())
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "读取雨课堂 Cookie 失败")
            }
        }
    }

    /* ── R18c：扫码期间前台服务保活（QrKeepAliveService）──
     * 前端 YktQrPanel 在二维码就绪时 startQrKeepAlive、成功/取消/过期/卸载时
     * stopQrKeepAlive。命令幂等：重复 start 安全、未启动时 stop 直接返回。
     * API 33+ 先请求 POST_NOTIFICATIONS；被拒时回 { ok:false, reason:"notifications-denied" }
     * （resolve 而非 reject，前端静默降级保留「另一台设备扫码」提示）。 */

    private fun hasNotificationPermission(): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(activity, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED

    @Command
    fun startQrKeepAlive(invoke: Invoke) {
        if (!hasNotificationPermission()) {
            requestPermissionForAliases(arrayOf("notifications"), invoke, "notificationPermissionCallback")
            return
        }
        activity.runOnUiThread { doStartQrKeepAlive(invoke) }
    }

    @PermissionCallback
    fun notificationPermissionCallback(invoke: Invoke) {
        if (!hasNotificationPermission()) {
            invoke.resolve(JSObject().put("ok", false).put("reason", "notifications-denied"))
            return
        }
        activity.runOnUiThread { doStartQrKeepAlive(invoke) }
    }

    private fun doStartQrKeepAlive(invoke: Invoke) {
        try {
            if (QrKeepAliveService.running) {
                invoke.resolve(JSObject().put("ok", true).put("reason", "already-on"))
                return
            }
            val ctx = activity.applicationContext
            ContextCompat.startForegroundService(ctx, Intent(ctx, QrKeepAliveService::class.java))
            invoke.resolve(JSObject().put("ok", true))
        } catch (e: Exception) {
            // 启动失败（ROM 限制等）：不抛错，回 ok:false 让前端降级
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "start-failed"))
        }
    }

    @Command
    fun stopQrKeepAlive(invoke: Invoke) {
        try {
            val ctx = activity.applicationContext
            ctx.stopService(Intent(ctx, QrKeepAliveService::class.java))
            invoke.resolve(JSObject().put("ok", true))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "stop-failed"))
        }
    }

    /* ── 桌面小组件（AppWidgetProvider）──
     * 前端把渲染好的快照推过来（widgetPush），原生存进 SharedPreferences 并立刻重画
     * 所有已放置的小组件；widgetTakeTarget 供 App 启动后取走「用户点的是哪个落点」。
     * 小组件侧不做任何网络/解析——它连 WebView 都没有。 */

    @Command
    fun widgetPush(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(WidgetPushArgs::class.java)
            val ctx = activity.applicationContext
            // 校验一次 JSON：坏快照宁可不写，也不能让小组件渲染时崩
            val root = JSONObject(args.snapshot)
            // 宿主家族按实例（appWidgetId）各存一份内容；插件槽位仍是全局一份
            val instances = root.optJSONObject("instances")
            val live = mutableSetOf<Int>()
            if (instances != null) {
                for (key in instances.keys()) {
                    val id = key.toIntOrNull() ?: continue
                    live.add(id)
                    WidgetStore.saveInstance(ctx, id, instances.getJSONObject(key).toString())
                }
            }
            root.optJSONObject("slots")?.let {
                // Keep only the small widget dictionary globally for unbound placeholders.
                val slotSnapshot = JSONObject().put("slots", it)
                root.optString("locale").takeIf { value -> value.isNotEmpty() }?.let { value -> slotSnapshot.put("locale", value) }
                root.optJSONObject("widgetText")?.let { value -> slotSnapshot.put("widgetText", value) }
                WidgetStore.saveSlots(ctx, slotSnapshot.toString())
            }
            // 已被移除的小组件：顺手清掉它的内容（否则 appWidgetId 复用时会串内容）
            if (instances != null && root.optBoolean("prune", false)) WidgetStore.pruneInstances(ctx, live)
            activity.runOnUiThread { OnethuBaseWidget.refreshAll(ctx) }
            invoke.resolve(JSObject().put("ok", true))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "push-failed"))
        }
    }

    /** 桌面上每一块宿主机小组件的清单：id / provider / 占位宽高。
     *  应用据此为「每一块」算内容——内容绑定在实例上，就必须先知道有哪些实例。 */
    @Command
    fun widgetInstances(invoke: Invoke) {
        try {
            val ctx = activity.applicationContext
            val manager = AppWidgetManager.getInstance(ctx)
            val out = JSONArray()
            if (manager != null) {
                for (cls in OnethuBaseWidget.hostProviders()) {
                    for (id in manager.getAppWidgetIds(ComponentName(ctx, cls))) {
                        val (w, h) = OnethuBaseWidget.sizeOf(manager, id)
                        out.put(
                            JSObject()
                                .put("id", id)
                                .put("provider", cls.simpleName)
                                .put("w", w)
                                .put("h", h)
                                .put("bound", WidgetStore.loadInstance(ctx, id) != null)
                        )
                    }
                }
            }
            invoke.resolve(JSObject().put("ok", true).put("instances", out))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "instances-failed"))
        }
    }

    /**
     * 把系统栏 inset 垫成内容视图 padding（edge-to-edge 下的正确姿势）。
     *
     * 为什么放在插件里而不是各工程的 MainActivity（2026-09-21 实录）：wry/Tauri 内部强制
     * edge-to-edge，WebView 会铺到状态栏底下；而 `env(safe-area-inset-*)` 在 Android WebView
     * 里并不总能拿到值 → 顶栏被状态栏压住。正式工程的 MainActivity 早有一段手写补丁把 inset
     * 转 padding（所以正式版正常），但 **demo 工程是纯生成的**（只有 enableEdgeToEdge()），
     * 于是 demo 版顶栏被压——同一份前端、两种观感。
     * 现在这条能力随插件入库：任何生成工程、任何线，启动时调一次就对齐，不必再改本机工程。
     * IME（软键盘）insets 一并取 max：edge-to-edge 下系统不缩放窗口，不处理键盘会盖住输入框。
     */
    @Command
    fun applyContentInsets(invoke: Invoke) {
        try {
            activity.runOnUiThread {
                try {
                    val content = activity.findViewById<android.view.View>(android.R.id.content)
                    content.setOnApplyWindowInsetsListener { v, insets ->
                        val bars = if (android.os.Build.VERSION.SDK_INT >= 30) {
                            insets.getInsets(android.view.WindowInsets.Type.systemBars())
                        } else {
                            @Suppress("DEPRECATION")
                            android.graphics.Insets.of(
                                insets.systemWindowInsetLeft,
                                insets.systemWindowInsetTop,
                                insets.systemWindowInsetRight,
                                insets.systemWindowInsetBottom,
                            )
                        }
                        val imeBottom = if (android.os.Build.VERSION.SDK_INT >= 30) {
                            insets.getInsets(android.view.WindowInsets.Type.ime()).bottom
                        } else {
                            @Suppress("DEPRECATION")
                            insets.systemWindowInsetBottom
                        }
                        v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, imeBottom))
                        // 已消费：内容自己垫，别再让系统缩窗口（两套一起上会双重留白）
                        if (android.os.Build.VERSION.SDK_INT >= 30) {
                            android.view.WindowInsets.CONSUMED
                        } else {
                            @Suppress("DEPRECATION")
                            insets.consumeSystemWindowInsets()
                        }
                    }
                    content.requestApplyInsets()
                    invoke.resolve(JSObject().put("ok", true))
                } catch (e: Exception) {
                    invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "insets-failed"))
                }
            }
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "insets-exception"))
        }
    }

    /**
     * 更新系统栏主题底色。玻璃控制器用同一实际底色绘制 inset 并决定图标反差。
     */
    @Command
    fun setBarTheme(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SetBarThemeArgs::class.java)
            activity.runOnUiThread {
                try {
                    liquidGlass.setBarThemeOnUi(args.dark, args.color)
                    invoke.resolve(JSObject().put("ok", true))
                } catch (e: Exception) {
                    invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "bartheme-failed"))
                }
            }
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "bartheme-exception"))
        }
    }

    /** 触觉 tick（作业流切卡的段落感）。
     *
     *  走 AOSP 标准「预烘焙效果」（Prebaked）：ROM 在振动 HAL 里为 EFFECT_CLICK 备了
     *  自家标定波形——本机（MIUI）实测与桌面点击同源：Prebaked=CLICK(MEDIUM) ≈ 63ms。
     *  关键点：用的是公开常量而非 MIUI 私有 id，所以换 ROM 由对方 HAL 出自家手感，
     *  这正是跨机型一致性的来源。
     *
     *  降级链（逐级兜底，返回值回传实际路径便于跨机型排查）：
     *  1. API 30+ 且 HAL 报告支持 EFFECT_CLICK → 预烘焙 CLICK；
     *  2. API 26~29（无能力查询 API）→ 仍试预烘焙，异常则降级；
     *  3. 预烘焙不可用 → 自绘 30ms 单击（线性马达起振需 10~20ms，此前 5ms 等于没振）；
     *  4. API < 26 → 旧式 vibrate(30)。
     *  API 33+ 一律挂 USAGE_TOUCH：走触觉通道、尊重用户触感强度设置。 */
    @Command
    fun hapticTick(invoke: Invoke) {
        try {
            activity.runOnUiThread {
                try {
                    val vib = activity.getSystemService(android.content.Context.VIBRATOR_SERVICE) as? android.os.Vibrator
                    if (vib == null || !vib.hasVibrator()) {
                        invoke.resolve(JSObject().put("ok", false).put("reason", "no-vibrator"))
                        return@runOnUiThread
                    }
                    val mode = playHapticTick(vib)
                    invoke.resolve(JSObject().put("ok", true).put("mode", mode))
                } catch (e: Exception) {
                    invoke.resolve(JSObject().put("ok", false).put("reason", "haptic-failed"))
                }
            }
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", "haptic-exception"))
        }
    }

    /** 播放一次切卡 tick，返回实际走的路径（prebaked / waveform / legacy）。 */
    private fun playHapticTick(vib: android.os.Vibrator): String {
        if (Build.VERSION.SDK_INT < 26) {
            @Suppress("DEPRECATION")
            vib.vibrate(30)
            return "legacy"
        }
        // API 30 起才有能力查询，且返回三态（YES/NO/UNKNOWN，UNKNOWN 视为可用，交给 try 兜底）；
        // 30 以下没有查询 API，直接试，失败走 catch 降级。
        val clickSupported = if (Build.VERSION.SDK_INT >= 30) {
            vib.areAllEffectsSupported(android.os.VibrationEffect.EFFECT_CLICK) !=
                android.os.Vibrator.VIBRATION_EFFECT_SUPPORT_NO
        } else {
            true
        }
        if (clickSupported) {
            try {
                val effect = android.os.VibrationEffect.createPredefined(android.os.VibrationEffect.EFFECT_CLICK)
                vibrateWith(vib, effect)
                return "prebaked"
            } catch (_: Exception) {
                // 个别 HAL 不认预烘焙效果：落到自绘波形
            }
        }
        // 自绘兜底：30ms 单次满幅。不要再缩到 5~10ms——那是起振区，只有嗡感没有脆感。
        val shaped = android.os.VibrationEffect.createWaveform(
            longArrayOf(0, 30),
            intArrayOf(0, 255),
            -1,
        )
        vibrateWith(vib, shaped)
        return "waveform"
    }

    /** 统一带触觉通道属性播放：API 33+ 走 USAGE_TOUCH（尊重用户触感强度），旧版本用弃用重载。 */
    private fun vibrateWith(vib: android.os.Vibrator, effect: android.os.VibrationEffect) {
        if (Build.VERSION.SDK_INT >= 33) {
            val attrs = android.os.VibrationAttributes.createForUsage(android.os.VibrationAttributes.USAGE_TOUCH)
            vib.vibrate(effect, attrs)
        } else {
            @Suppress("DEPRECATION")
            vib.vibrate(effect)
        }
    }

    /** 一键把标准形态小组件放到桌面（R21c：ColorOS 等启动器的选择器行为不一致，
     *  用户「绑定完桌面上没有」——这条走系统 requestPinAppWidget，由启动器直接落卡片）。
     *  supported=false 表示该启动器不支持请求式放置，此时 UI 应引导手动添加。 */
    @Command
    fun widgetPin(invoke: Invoke) {
        try {
            val ctx = activity.applicationContext
            val manager = AppWidgetManager.getInstance(ctx)
            val cls = OnethuBaseWidget.hostProviders().firstOrNull()
            if (manager == null || cls == null) {
                invoke.resolve(JSObject().put("ok", false).put("reason", "no-provider"))
                return
            }
            val supported = manager.isRequestPinAppWidgetSupported
            if (!supported) {
                // 不支持请求式放置：把系统登记的 provider 数一并回给 UI，便于自检对照
                invoke.resolve(
                    JSObject().put("ok", true).put("supported", false)
                        .put("registered", manager.installedProviders.count { it.provider.packageName == ctx.packageName })
                )
                return
            }
            // 必须在 UI 线程调用（Activity 上下文相关）
            activity.runOnUiThread {
                try {
                    val ok = manager.requestPinAppWidget(ComponentName(ctx, cls), null, null)
                    invoke.resolve(JSObject().put("ok", true).put("supported", true).put("requested", ok))
                } catch (e: Exception) {
                    invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "pin-failed"))
                }
            }
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "pin-exception"))
        }
    }

    /** 小组件落地状态：桌面上放了几个、每个槽位几个、快照时间与槽位内容。
     *  存在的意义是把「用户说没看到」变成可查的数字——自检链路要用。 */
    @Command
    fun widgetStatus(invoke: Invoke) {
        try {
            val ctx = activity.applicationContext
            val manager = AppWidgetManager.getInstance(ctx)
            var host = 0
            val slots = JSONObject()
            for (entry in OnethuBaseWidget.providerEntries()) {
                val key = entry.first
                val n = manager?.getAppWidgetIds(ComponentName(ctx, entry.second))?.size ?: 0
                // 宿主有四种形态，桌面上的数量要累加（任一形态放置都算「宿主已放置」）
                if (key == null) host += n else slots.put(key, n)
            }
            val snap = WidgetStore.loadSlots(ctx)
            val slotContent = JSONObject()
            snap?.let { s ->
                for (k in s.keys()) slotContent.put(k, s.optJSONObject(k)?.optString("title").orEmpty())
            }
            // 系统侧到底登记了哪几个小组件 provider：这正是「选择器里看不到小组件」的第一现场
            // （provider 由仓库内插件库清单经 manifest merger 合入，换机/构建脚本一变就可能掉）
            val registered = JSONArray()
            val installed = manager?.installedProviders
            for (entry in OnethuBaseWidget.providerEntries()) {
                val name = entry.second.name
                val found = installed?.any { it.provider.className == name } == true
                if (found) registered.put(entry.third)
            }
            invoke.resolve(
                JSObject()
                    .put("ok", true)
                    .put("rom", RomInfo.describeForJs())
                    .put("colorOs", RomInfo.isColorOs)
                    .put("romSignals", RomInfo.signals())
                    .put("hostPlaced", host)
                    .put("slotsPlaced", slots)
                    .put("hasSnapshot", snap != null)
                    .put("snapshotAt", snap?.optLong("updatedAt") ?: 0L)
                    .put("slotTitles", slotContent)
                    .put("providersRegistered", registered)
            )
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "widget-status-failed"))
        }
    }

    @Command
    fun widgetClear(invoke: Invoke) {
        try {
            val ctx = activity.applicationContext
            WidgetStore.clear(ctx)
            activity.runOnUiThread { OnethuBaseWidget.refreshAll(ctx) }
            invoke.resolve(JSObject().put("ok", true))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "clear-failed"))
        }
    }

    /* ── 系统通知（渠道 + 定时）──
     * JS 侧 notifyPlan.ts 算出计划，这里只负责排进 AlarmManager 与权限状态回报。
     * 精确闹钟在 API 31+ 需要用户在系统设置里允许；不可用时降级为不精确投递
     * （setAndAllowWhileIdle，宁晚不丢），状态经 notifyPermission 回报给设置页。 */

    @Command
    fun notifyPermission(invoke: Invoke) {
        // request=false（设置页只查状态）不弹权限框；用户主动开启提醒 / 点「试一下」才请求
        val want = try {
            invoke.parseArgs(NotifyPermissionArgs::class.java).request
        } catch (e: Exception) {
            false
        }
        if (want && !hasNotificationPermission()) {
            requestPermissionForAliases(arrayOf("notifications"), invoke, "notificationPermissionCallback")
            return
        }
        resolveNotifyPermission(invoke)
    }

    /** 通知权限回调（与扫码保活共用 alias，但走各自回调以免串状态） */
    @PermissionCallback
    fun notifyPermissionCallback(invoke: Invoke) {
        resolveNotifyPermission(invoke)
    }

    private fun resolveNotifyPermission(invoke: Invoke) {
        val ctx = activity.applicationContext
        invoke.resolve(
            JSObject()
                .put("ok", true)
                .put("granted", hasNotificationPermission())
                .put("exact", OnethuNotifyReceiver.canExact(ctx))
                .put("canPostPromoted", OnethuLiveCapsule.canPostPromotedNotifications(ctx))
                .put("promotedSupported", Build.VERSION.SDK_INT >= 36)
                .put("sdkInt", Build.VERSION.SDK_INT)
                .put("android", true)
        )
    }

    @Command
    fun notifySchedule(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(NotifyScheduleArgs::class.java)
            val ctx = activity.applicationContext
            val arr = JSONArray(args.items)
            var scheduled = 0
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                if (OnethuNotifyReceiver.schedule(ctx, item)) scheduled++
            }
            invoke.resolve(
                JSObject().put("ok", true).put("scheduled", scheduled)
                    .put("exact", OnethuNotifyReceiver.canExact(ctx))
            )
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "schedule-failed"))
        }
    }

    @Command
    fun notifyCancel(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(NotifyCancelArgs::class.java)
            val ctx = activity.applicationContext
            val arr = JSONArray(args.ids)
            var cancelled = 0
            for (i in 0 until arr.length()) {
                val id = arr.optString(i)
                if (id.isEmpty()) continue
                OnethuNotifyReceiver.cancel(ctx, id)
                cancelled++
            }
            invoke.resolve(JSObject().put("ok", true).put("cancelled", cancelled))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "cancel-failed"))
        }
    }

    @Command
    fun notifyPending(invoke: Invoke) {
        try {
            val ctx = activity.applicationContext
            val ids = JSONArray()
            for ((id, _) in NotifyStore.all(ctx)) ids.put(id)
            invoke.resolve(JSObject().put("ok", true).put("ids", ids))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "pending-failed"))
        }
    }

    /**
     * 立即投递一条通知（事件驱动，如校园卡余额预警）。
     *
     * 与 notifySchedule 的分工：那条是「将来某刻发」（AlarmManager + 库条目），这里要的是
     * 「现在发」，故直接进通知栏、不写库、不排闹钟——`notify_pending` 因此不会把它算作
     * 待投递条目（排程对齐的那轮同步也就不会误撤它）。同 id 重发即覆盖同一条通知。
     *
     * 权限：这里**不**发起运行时授权请求（判定发生在一次普通的余额刷新里，弹框很唐突），
     * 未授权时如实回报 `reason = notifications-denied`，卡片据此说明原因。
     */
    @Command
    fun notifyPost(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(NotifyPostArgs::class.java)
            if (args.id.isEmpty()) {
                invoke.resolve(JSObject().put("ok", false).put("reason", "missing-id"))
                return
            }
            if (!hasNotificationPermission()) {
                invoke.resolve(JSObject().put("ok", false).put("reason", "notifications-denied"))
                return
            }
            val item = JSONObject()
                .put("title", args.title)
                .put("body", args.body)
                .put("channel", args.channel)
                .put("target", args.target)
            val ok = NotifyCenter.post(activity.applicationContext, args.id, item)
            invoke.resolve(JSObject().put("ok", ok).put("granted", hasNotificationPermission()))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "post-failed"))
        }
    }

    /** 撤回已展示的通知（余额恢复正常 / 关掉预警时调用；不改动待投递的排程） */
    @Command
    fun notifyDismiss(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(NotifyDismissArgs::class.java)
            val ctx = activity.applicationContext
            val arr = JSONArray(args.ids)
            var dismissed = 0
            for (i in 0 until arr.length()) {
                val id = arr.optString(i)
                if (id.isEmpty()) continue
                NotifyCenter.dismiss(ctx, id)
                dismissed++
            }
            invoke.resolve(JSObject().put("ok", true).put("dismissed", dismissed))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "dismiss-failed"))
        }
    }

    /** 立即发一条测试通知（设置页「试一下」按钮）：渠道与权限链路自证。 */
    @Command
    fun notifyTest(invoke: Invoke) {
        if (!hasNotificationPermission()) {
            requestPermissionForAliases(arrayOf("notifications"), invoke, "notifyTestCallback")
            return
        }
        doNotifyTest(invoke)
    }

    @PermissionCallback
    fun notifyTestCallback(invoke: Invoke) {
        doNotifyTest(invoke)
    }

    private fun doNotifyTest(invoke: Invoke) {
        val ctx = activity.applicationContext
        val item = JSONObject()
            .put("title", "OneTHU 提醒测试")
            .put("body", "看到这条说明通知渠道已就绪。")
            .put("channel", "briefing")
            .put("target", "settings")
        val ok = NotifyCenter.post(ctx, "test-" + System.currentTimeMillis(), item)
        invoke.resolve(JSObject().put("ok", ok).put("granted", hasNotificationPermission()))
    }

    /** 打开系统通知相关设置页。Android 的「渠道管理」与「精确闹钟授权」都在系统设置里，
     *  应用只能带用户跳过去——所以这个入口是渠道管理链路的一部分，不是可选项。 */
    @Command
    fun notifyOpenSettings(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(NotifyOpenSettingsArgs::class.java)
            val ctx = activity.applicationContext
            if (args.what == "promoted") {
                val ok = OnethuLiveCapsule.openPromotedSettings(ctx)
                invoke.resolve(JSObject().put("ok", ok))
                return
            }
            val intent = when (args.what) {
                "exact-alarm" -> Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM)
                "app" -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                else -> {
                    // 渠道级：指向我们自己的某个通知渠道（渠道不存在时系统回落应用通知页）
                    val channel = NotifyCenter.channelOf(args.channel)
                    Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                        .putExtra(Settings.EXTRA_CHANNEL_ID, channel)
                }
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(intent)
            invoke.resolve(JSObject().put("ok", true))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "open-settings-failed"))
        }
    }

    /** 查询 Android 灵动胶囊（Android 16 实况通知 + 常驻倒计时）权限与运行状态。 */
    @Command
    fun notifyCapsuleStatus(invoke: Invoke) {
        try {
            val st = OnethuLiveCapsule.statusJson(activity.applicationContext)
            invoke.resolve(JSObject(st.toString()))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "capsule-status-failed"))
        }
    }

    /** 同步前端课表/作业 DDL 快照到离线常驻灵动胶囊，立即刷新并排定下一次闹钟节拍。 */
    @Command
    fun notifyCapsuleSync(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(NotifyCapsuleSyncArgs::class.java)
            val st = OnethuLiveCapsule.syncFromJs(activity.applicationContext, args.payload)
            invoke.resolve(JSObject(st.toString()))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "capsule-sync-failed"))
        }
    }

    /** 设置页「测试灵动胶囊」：先补通知授权，再发 15 秒实况胶囊并回报精确诊断。 */
    @Command
    fun notifyCapsuleTest(invoke: Invoke) {
        if (!hasNotificationPermission()) {
            requestPermissionForAliases(arrayOf("notifications"), invoke, "notifyCapsuleTestCallback")
            return
        }
        doNotifyCapsuleTest(invoke)
    }

    @PermissionCallback
    fun notifyCapsuleTestCallback(invoke: Invoke) {
        doNotifyCapsuleTest(invoke)
    }

    private fun doNotifyCapsuleTest(invoke: Invoke) {
        val ctx = activity.applicationContext
        val (ok, detail) = OnethuLiveCapsule.postTestCapsule(ctx)
        invoke.resolve(
            JSObject()
                .put("ok", ok)
                .put("detail", detail)
                .put("granted", hasNotificationPermission())
                .put("canPostPromoted", OnethuLiveCapsule.canPostPromotedNotifications(ctx))
                .put("promotedSupported", Build.VERSION.SDK_INT >= 36)
                .put("sdkInt", Build.VERSION.SDK_INT)
        )
    }

    /** 一键跳转到 Android 16 系统实况通知授权页（低版本回落应用通知设置页）。 */
    @Command
    fun notifyCapsuleOpenSettings(invoke: Invoke) {
        val ok = OnethuLiveCapsule.openPromotedSettings(activity.applicationContext)
        invoke.resolve(JSObject().put("ok", ok))
    }

    @Command
    fun notifyTakeTarget(invoke: Invoke) {
        try {
            val target = LaunchTarget.take(activity.applicationContext)
            invoke.resolve(JSObject().put("ok", true).put("target", target))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "take-failed"))
        }
    }

    @Command
    fun widgetTakeTarget(invoke: Invoke) {
        try {
            val target = LaunchTarget.take(activity.applicationContext)
            invoke.resolve(JSObject().put("ok", true).put("target", target))
        } catch (e: Exception) {
            invoke.resolve(JSObject().put("ok", false).put("reason", e.message ?: "take-failed"))
        }
    }

    /** 动态取色（§3.4）：读系统 Material You 调色板。
     *  API 31 起 framework 自带 system_accent1_* / system_neutral1_* 等资源，取的就是系统自己那份
     *  调色板，前端只做「档位 → System 角色」的映射，不做色彩运算（保持零依赖）。
     *  API < 31：supported=false，前端降级到「清华紫」主题。
     *  资源名走 getIdentifier（framework 资源，包名 android）：厂商 ROM 裁掉某档时跳过该档，
     *  不因为一个缺失资源让整条命令失败。 */
    @Command
    fun getDynamicColor(invoke: Invoke) {
        val ret = JSObject()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            ret.put("supported", false)
            invoke.resolve(ret)
            return
        }
        try {
            val tones = intArrayOf(0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000)
            val families = linkedMapOf(
                "primary" to "system_accent1",
                "secondary" to "system_accent2",
                "tertiary" to "system_accent3",
                "neutral" to "system_neutral1",
                "neutralVariant" to "system_neutral2",
            )
            val palette = JSObject()
            for ((family, prefix) in families) {
                val bag = JSObject()
                for (tone in tones) {
                    val id = activity.resources.getIdentifier("${prefix}_$tone", "color", "android")
                    if (id == 0) continue
                    val argb = activity.resources.getColor(id, activity.theme)
                    bag.put(tone.toString(), String.format(Locale.US, "#%06X", 0xFFFFFF and argb))
                }
                if (bag.length() > 0) palette.put(family, bag)
            }
            if (palette.length() == 0) {
                ret.put("supported", false)
            } else {
                ret.put("supported", true)
                ret.put("palette", palette)
            }
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject(e.message ?: "读取系统取色失败")
        }
    }

    /** 根级返回键退出：finish 当前 Activity（Tauri core app exit 在本项目 ACL 下被拒）。 */
    @Command
    fun mobileExit(invoke: Invoke) {
        invoke.resolve()
        activity.runOnUiThread { activity.finishAffinity() }
    }

    /* ── 碰一碰（NFC ReaderMode）──
     * 只读标签/对方 HCE 模拟的 NDEF 文本；读取完自动关 ReaderMode。
     * 发送端 HCE 服务后续批次接入；当前先把「接收」跑通。 */
    @Command
    fun nfcAvailable(invoke: Invoke) {
        val adapter = NfcAdapter.getDefaultAdapter(activity)
        val ret = JSObject()
        ret.put("available", adapter != null)
        ret.put("enabled", adapter?.isEnabled == true)
        invoke.resolve(ret)
    }

    @Command
    fun nfcShareText(invoke: Invoke) {
        val args = invoke.parseArgs(NfcShareArgs::class.java)
        val text = args.text.trim()
        if (text.isEmpty()) {
            invoke.reject("没有可分享的碰一碰内容")
            return
        }
        NfcHceService.payload = text
        invoke.resolve(JSObject().put("ok", true))
    }

    @Command
    fun nfcReadTag(invoke: Invoke) {
        val adapter = NfcAdapter.getDefaultAdapter(activity)
        if (adapter == null) {
            invoke.reject("这台设备没有 NFC")
            return
        }
        if (!adapter.isEnabled) {
            invoke.reject("NFC 未开启：到系统设置里打开 NFC 再碰")
            return
        }
        val handler = Handler(Looper.getMainLooper())
        var done = false
        val flags = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or
            NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V or
            NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK
        val timeout = Runnable {
            if (done) return@Runnable
            done = true
            try { adapter.disableReaderMode(activity) } catch (_: Exception) {}
            invoke.reject("超时：10 秒内没有读到 NFC 内容")
        }
        val callback = NfcAdapter.ReaderCallback { tag: Tag ->
            if (done) return@ReaderCallback
            done = true
            handler.post {
                try { adapter.disableReaderMode(activity) } catch (_: Exception) {}
                try {
                    val text = ndefTextOf(tag)
                    if (text.isNullOrBlank()) invoke.reject("这个 NFC 标签没有可读文本（需要 NDEF 文本/URI）")
                    else invoke.resolve(JSObject().put("text", text))
                } catch (e: Exception) {
                    invoke.reject(e.message ?: "读取 NFC 标签失败")
                }
            }
        }
        adapter.enableReaderMode(activity, callback, flags, null)
        handler.postDelayed(timeout, 10_000)
    }

    private fun ndefTextOf(tag: Tag): String? {
        val ndef = Ndef.get(tag) ?: return null
        val msg = ndef.cachedNdefMessage ?: ndef.ndefMessage ?: return null
        for (rec in msg.records) {
            if (rec.tnf == NdefRecord.TNF_WELL_KNOWN && rec.type.contentEquals(NdefRecord.RTD_TEXT)) {
                val payload = rec.payload
                if (payload.isEmpty()) continue
                val status = payload[0].toInt() and 0xFF
                val langLen = status and 0x3F
                val start = 1 + langLen
                if (start > payload.size) continue
                return String(payload, start, payload.size - start, StandardCharsets.UTF_8)
            }
            if (rec.tnf == NdefRecord.TNF_ABSOLUTE_URI || rec.tnf == NdefRecord.TNF_WELL_KNOWN && rec.type.contentEquals(NdefRecord.RTD_URI)) {
                return String(rec.payload, StandardCharsets.UTF_8)
            }
        }
        return null
    }

    /* ── 检查更新：把下载好的安装包交给系统安装页 ──
     * 由主 crate 的 updater_open_installer 经 run_mobile_plugin("installApk") 调用。
     * **只拉起安装页，绝不静默安装**：不碰 PackageInstaller 的静默接口，
     * 确认与授权都由 ROM 自己的安装页接手。 */

    /** 已下载的更新包 → content:// → ACTION_VIEW。
     *
     * 为什么要 FileProvider：Android 7 起把 file:// 交给别的应用会抛 FileUriExposedException，
     * 必须换成 content:// 并显式授予读权限（本插件的 provider 用的是宿主那份
     * `${applicationId}.fileprovider`，file_paths.xml 已含 `<cache-path path="."/>`，
     * 覆盖下载落点 cacheDir/updates —— 同 onethu-overlay 的取件通道）。
     *
     * Android 8 起还有一道系统闸：来源应用要持有 REQUEST_INSTALL_PACKAGES（本插件清单已声明），
     * 且用户要允许「安装未知应用」。没允许时系统会把 Intent 静默吞掉（点了没反应），
     * 所以这里先查一次，直接给出可操作的原因，而不是让用户猜。 */
    @Command
    fun installApk(invoke: Invoke) {
        val args = invoke.parseArgs(InstallApkArgs::class.java)
        try {
            val file = File(args.path)
            if (args.path.isBlank() || !file.isAbsolute) {
                invoke.reject("安装包路径非法（需要绝对路径）")
                return
            }
            if (!file.exists() || !file.isFile) {
                invoke.reject("安装包不存在，请重新下载")
                return
            }
            if (!file.name.lowercase(Locale.US).endsWith(".apk")) {
                invoke.reject("这个文件不是安装包（.apk），请重新下载")
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                !activity.packageManager.canRequestPackageInstalls()
            ) {
                invoke.reject("尚未允许「安装未知应用」，请在系统设置里允许后重试")
                return
            }
            val uri =
                FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: ActivityNotFoundException) {
            invoke.reject("系统里没有可用的安装器，请在文件管理器里手动打开")
        } catch (e: IllegalArgumentException) {
            invoke.reject("安装包不在可分享目录内，请重新下载")
        } catch (e: Exception) {
            invoke.reject(e.message ?: "拉起系统安装页失败，请重试")
        }
    }
}

@InvokeArg
class NfcShareArgs {
    var text: String = ""
}

@InvokeArg
class GlassModeArgs {
    var enabled: Boolean = true
}

@InvokeArg
class GlassAppearanceArgs {
    var dark: Boolean = false
}

@InvokeArg
class GlassStyleArgs {
    var level: String = "balanced"
}

@InvokeArg
class GlassRectsArgs {
    var rectsJson: String = "[]"
}

@InvokeArg
class GlassWallpaperArgs {
    var kind: String = "none"
    var value: String = ""
}

@InvokeArg
class NotifyCapsuleSyncArgs {
    var payload: String = "{}"
}

// Android 系统级实况胶囊（Android 16+ Live Updates / MagicOS 10 / ColorOS 16 / HyperOS 3 灵动胶囊）
// 参考 BgoomDesk 实机验证架构，为 OneTHU 的课程、考试、自定义日程与作业 DDL 提供：
//   1. 常驻实时状态胶囊：上课中进度条、课前 60 分钟倒计时、24 小时内紧急作业 DDL 倒计时、下节课程预告；
//   2. 实时弹出提醒胶囊：到点提醒（课前 / 考试 / 日程 / DDL / 早报 / 低余额）通过 cancel + setOnlyAlertOnce(false)
//      + android.requestPromotedOngoing + ProgressStyle 主动展开系统原生灵动胶囊，45 秒后无缝回落常驻态；
//   3. 离线驱动：前端将未来 48–72 小时结构化时间线写入 SharedPreferences，App 退后台或进程被回收后
//      由 AlarmManager 按关键节点与倒计时节拍独立刷新胶囊，开机自动恢复，零常驻耗电服务。

package app.onethu.mobile

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import kotlin.math.max
import kotlin.math.min

/** 持久化时间线与胶囊配置：脱离 WebView 独立驱动常驻倒计时与重启恢复。 */
object OnethuLiveCapsuleStore {
    private const val PREFS = "onethu_live_capsule"
    private const val KEY_PAYLOAD = "payload_json"
    private const val KEY_MUTED_UNTIL = "muted_until_ms"
    private const val KEY_ACTIVE_ALERT_UNTIL = "active_alert_until_ms"

    fun savePayload(ctx: Context, rawJson: String) {
        ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PAYLOAD, rawJson)
            .apply()
    }

    fun loadPayload(ctx: Context): JSONObject? {
        val raw = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_PAYLOAD, null) ?: return null
        return runCatching { JSONObject(raw) }.getOrNull()
    }

    fun setMutedUntil(ctx: Context, untilMs: Long) {
        ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putLong(KEY_MUTED_UNTIL, untilMs)
            .apply()
    }

    fun getMutedUntil(ctx: Context): Long =
        ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getLong(KEY_MUTED_UNTIL, 0L)

    fun setActiveAlertUntil(ctx: Context, untilMs: Long) {
        ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putLong(KEY_ACTIVE_ALERT_UNTIL, untilMs)
            .apply()
    }

    fun getActiveAlertUntil(ctx: Context): Long =
        ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getLong(KEY_ACTIVE_ALERT_UNTIL, 0L)
}

object OnethuLiveCapsule {
    // 独立双实况通道（遵守 BgoomDesk 实机规则，绝不与静默后台服务共用通道）：
    // - CHANNEL_LIVE_CAPSULE（IMPORTANCE_HIGH）：到点提醒与试弹时主动展开系统灵动胶囊；
    // - CHANNEL_LIVE_CAPSULE_QUIET（IMPORTANCE_DEFAULT + 静音）：常驻倒计时/上课进度，零打扰且满足 Android 16 实况晋升条件。
    const val CHANNEL_LIVE_CAPSULE = "onethu_live_capsule_v1"
    const val CHANNEL_LIVE_CAPSULE_QUIET = "onethu_live_capsule_quiet_v1"
    const val NOTIF_ID_LIVE_CAPSULE = 40961

    private const val ACCENT_PURPLE = 0xFF660874.toInt()
    private const val ACCENT_BLUE = 0xFF0B57D0.toInt()
    private const val ACCENT_AMBER = 0xFFE37400.toInt()
    private const val ACCENT_RED = 0xFFD93025.toInt()
    private const val ACCENT_GREEN = 0xFF188038.toInt()

    private const val CLASS_PREP_WINDOW_MS = 60L * 60_000L
    private const val DEFAULT_DDL_WINDOW_MS = 24L * 3600_000L
    private const val ALERT_POP_HOLD_MS = 45_000L

    data class CapsuleRenderState(
        val mode: String, // "in-class" | "upcoming" | "ddl" | "next-class"
        val chip: String,
        val title: String,
        val body: String,
        val progress: Int,
        val accentColor: Int,
        val target: String,
        val nextTickAt: Long,
    )

    fun ensureChannel(ctx: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL_LIVE_CAPSULE) == null) {
            val ch = NotificationChannel(
                CHANNEL_LIVE_CAPSULE,
                "OneTHU 实况胶囊（实时提醒）",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "课前提醒、作业 DDL 到点与实时通知的系统级灵动胶囊"
                enableVibration(true)
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
        if (nm.getNotificationChannel(CHANNEL_LIVE_CAPSULE_QUIET) == null) {
            val quiet = NotificationChannel(
                CHANNEL_LIVE_CAPSULE_QUIET,
                "OneTHU 实况胶囊（常驻进度）",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "上课中进度条、课前倒计时与 24 小时作业 DDL 的静音常驻胶囊"
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            }
            nm.createNotificationChannel(quiet)
        }
    }

    fun hasNotificationPermission(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true
        return ContextCompat.checkSelfPermission(
            ctx,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun canPostPromotedNotifications(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < 36) return false
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return false
        return runCatching { nm.canPostPromotedNotifications() }.getOrDefault(false)
    }

    fun openPromotedSettings(ctx: Context): Boolean {
        val intent = if (Build.VERSION.SDK_INT >= 36) {
            Intent(Settings.ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        } else {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        }
        return runCatching {
            ctx.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    fun isPersistentEnabled(ctx: Context): Boolean {
        val payload = OnethuLiveCapsuleStore.loadPayload(ctx) ?: return false
        return payload.optBoolean("enabled", false)
    }

    private fun promotedExtras(): Bundle = Bundle().apply {
        putBoolean("android.requestPromotedOngoing", true)
    }

    private fun pendingOpenTarget(ctx: Context, target: String, reqCode: Int): PendingIntent {
        val intent = Intent(ctx, OnethuLaunchReceiver::class.java)
            .putExtra(OnethuLaunchReceiver.EXTRA_TARGET, target)
        return PendingIntent.getBroadcast(
            ctx,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun pendingAction(ctx: Context, action: String, reqCode: Int): PendingIntent {
        val intent = Intent(ctx, OnethuLiveCapsuleReceiver::class.java).apply {
            this.action = action
        }
        return PendingIntent.getBroadcast(
            ctx,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun buildNotification(
        ctx: Context,
        title: String,
        body: String,
        shortChip: String,
        progressPercent: Int,
        accentColor: Int,
        target: String,
        alertPop: Boolean,
        timeoutMs: Long,
        dismissAction: String,
        dismissLabel: String,
    ): Notification {
        ensureChannel(ctx)
        val openPi = pendingOpenTarget(ctx, target, NOTIF_ID_LIVE_CAPSULE + 1)
        val dismissPi = pendingAction(ctx, dismissAction, NOTIF_ID_LIVE_CAPSULE + 2)
        val pct = progressPercent.coerceIn(0, 100)
        val chip = shortChip.trim().take(7).ifEmpty { "OneTHU" }

        val channelId = if (alertPop) CHANNEL_LIVE_CAPSULE else CHANNEL_LIVE_CAPSULE_QUIET
        return if (Build.VERSION.SDK_INT >= 36) {
            val b = Notification.Builder(ctx, channelId)
                .setSmallIcon(R.drawable.onethu_notify_ic)
                .setContentTitle(title)
                .setContentText(body)
                .setOngoing(true)
                .setOnlyAlertOnce(!alertPop)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .setContentIntent(openPi)
                .addExtras(promotedExtras())
                .setShortCriticalText(chip)
                .setStyle(
                    Notification.ProgressStyle()
                        .setProgressSegments(
                            listOf(Notification.ProgressStyle.Segment(100).setColor(accentColor))
                        )
                        .setProgress(pct)
                        .setStyledByProgress(true)
                )
                .addAction(Notification.Action.Builder(null, "查看", openPi).build())
                .addAction(Notification.Action.Builder(null, dismissLabel, dismissPi).build())
            if (timeoutMs > 0L) {
                b.setTimeoutAfter(timeoutMs)
            }
            b.build()
        } else {
            val b = NotificationCompat.Builder(ctx, channelId)
                .setSmallIcon(R.drawable.onethu_notify_ic)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setOngoing(true)
                .setOnlyAlertOnce(!alertPop)
                .setSilent(!alertPop)
                .setColor(accentColor)
                .setProgress(100, pct, false)
                .setContentIntent(openPi)
                .setPriority(if (alertPop) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
                .addAction(0, "查看", openPi)
                .addAction(0, dismissLabel, dismissPi)
            if (timeoutMs > 0L) {
                b.setTimeoutAfter(timeoutMs)
            }
            b.build()
        }
    }

    /** 立即弹出高优提醒胶囊（到点上课 / 考试 / 作业 DDL / 早报 / 校园卡预警），到达时主动展开。 */
    fun popAlert(
        ctx: Context,
        title: String,
        body: String,
        channel: String,
        target: String,
        shortChip: String? = null,
        holdMs: Long = ALERT_POP_HOLD_MS,
    ): Boolean {
        if (!hasNotificationPermission(ctx)) return false
        // 仅在系统支持 Android 16 实况授权或用户开启常驻胶囊时走胶囊槽位；避免低版本重复堆两条通知
        val useCapsuleSlot = (Build.VERSION.SDK_INT >= 36 && canPostPromotedNotifications(ctx)) || isPersistentEnabled(ctx)
        if (!useCapsuleSlot) return false

        ensureChannel(ctx)
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return false
        val chip = shortChip ?: when (channel) {
            "ddl" -> "作业DDL"
            "briefing" -> "今日早报"
            "balance" -> "卡余额"
            else -> "即将上课"
        }
        val accent = when (channel) {
            "ddl" -> ACCENT_RED
            "briefing" -> ACCENT_GREEN
            "balance" -> ACCENT_AMBER
            else -> ACCENT_PURPLE
        }
        val persistent = isPersistentEnabled(ctx)
        // BgoomDesk 实机规则：先 cancel 再以 setOnlyAlertOnce(false) 发送，迫使系统立即弹出并展开灵动胶囊
        nm.cancel(NOTIF_ID_LIVE_CAPSULE)
        val notif = buildNotification(
            ctx = ctx,
            title = title,
            body = body,
            shortChip = chip,
            progressPercent = 100,
            accentColor = accent,
            target = target.ifEmpty { if (channel == "ddl") "learn" else "schedule" },
            alertPop = true,
            timeoutMs = if (persistent) 0L else holdMs,
            dismissAction = if (persistent) OnethuLiveCapsuleReceiver.ACTION_DISMISS_ALERT else OnethuLiveCapsuleReceiver.ACTION_DISMISS_CAPSULE,
            dismissLabel = if (persistent) "收起" else "关闭",
        )
        return try {
            nm.notify(NOTIF_ID_LIVE_CAPSULE, notif)
            val revertAt = System.currentTimeMillis() + holdMs
            OnethuLiveCapsuleStore.setActiveAlertUntil(ctx, revertAt)
            if (persistent) {
                scheduleTick(ctx, revertAt)
            }
            true
        } catch (_: SecurityException) {
            false
        }
    }

    /** 设置页「测试灵动胶囊」：立即试弹并回报精确的 Android 16 授权与合规诊断。 */
    fun postTestCapsule(ctx: Context): Pair<Boolean, String> {
        if (!hasNotificationPermission(ctx)) {
            return false to "未开启通知权限，请先允许 OneTHU 发送通知"
        }
        ensureChannel(ctx)
        val nm = ctx.getSystemService(NotificationManager::class.java)
            ?: return false to "系统通知服务不可用"
        val persistent = isPersistentEnabled(ctx)
        nm.cancel(NOTIF_ID_LIVE_CAPSULE)
        val notif = buildNotification(
            ctx = ctx,
            title = "15分钟后上课 · OneTHU 灵动胶囊",
            body = "六教 6A201 · 实时倒计时与作业 DDL 将在此常驻并到点弹出（15 秒后自动收回）",
            shortChip = "15分后",
            progressPercent = 75,
            accentColor = ACCENT_PURPLE,
            target = "schedule",
            alertPop = true,
            timeoutMs = if (persistent) 0L else 15_000L,
            dismissAction = if (persistent) OnethuLiveCapsuleReceiver.ACTION_DISMISS_ALERT else OnethuLiveCapsuleReceiver.ACTION_DISMISS_CAPSULE,
            dismissLabel = "收起",
        )
        val canPost = canPostPromotedNotifications(ctx)
        val promotable = if (Build.VERSION.SDK_INT >= 36) {
            runCatching { notif.hasPromotableCharacteristics() }.getOrDefault(false)
        } else {
            false
        }
        return try {
            nm.notify(NOTIF_ID_LIVE_CAPSULE, notif)
            if (persistent) {
                val revertAt = System.currentTimeMillis() + 15_000L
                OnethuLiveCapsuleStore.setActiveAlertUntil(ctx, revertAt)
                scheduleTick(ctx, revertAt)
            }
            val detail = when {
                Build.VERSION.SDK_INT < 36 ->
                    "已发送实时倒计时胶囊（Android ${Build.VERSION.RELEASE} / API ${Build.VERSION.SDK_INT}，系统顶部灵动胶囊需 Android 16+）"
                canPost && promotable ->
                    "已触发系统级灵动胶囊（API ${Build.VERSION.SDK_INT} · 实况授权=是 · 合规=是）"
                !canPost ->
                    "已发通知，但系统未开启实况权限（canPostPromoted=false），请先点「去开启系统实况」"
                else ->
                    "已发送实况胶囊（API ${Build.VERSION.SDK_INT} · 授权=$canPost · 合规=$promotable）"
            }
            true to detail
        } catch (e: SecurityException) {
            false to "发送失败：缺少通知权限"
        }
    }

    /** 同步最新课表/DDL 快照并立刻刷新常驻胶囊。 */
    fun syncFromJs(ctx: Context, payloadJson: String): JSONObject {
        OnethuLiveCapsuleStore.savePayload(ctx, payloadJson)
        // 用户在应用内主动切换开关时解除临时暂藏，立刻生效
        val obj = runCatching { JSONObject(payloadJson) }.getOrNull()
        if (obj != null && obj.optBoolean("enabled", false)) {
            if (obj.optBoolean("clearMute", false)) {
                OnethuLiveCapsuleStore.setMutedUntil(ctx, 0L)
            }
        }
        return refreshAndSchedule(ctx, allowPop = false)
    }

    /** 按当前时钟计算最紧急的课程/DDL 状态，刷新胶囊并排定下一次离线刷新闹钟。 */
    fun refreshAndSchedule(ctx: Context, allowPop: Boolean = false): JSONObject {
        val now = System.currentTimeMillis()
        val payload = OnethuLiveCapsuleStore.loadPayload(ctx)
        val enabled = payload?.optBoolean("enabled", false) == true
        if (!enabled || !hasNotificationPermission(ctx)) {
            cancelAll(ctx)
            return statusJson(ctx, active = false, mode = "off", summary = "")
        }

        // 若正处于到点提醒弹出保持期（45 秒内），不提前冲掉弹出胶囊，等保持期结束再切回常驻
        val alertUntil = OnethuLiveCapsuleStore.getActiveAlertUntil(ctx)
        if (alertUntil > now + 1_000L) {
            scheduleTick(ctx, alertUntil)
            return statusJson(ctx, active = true, mode = "alert", summary = "提醒保持中")
        }

        val mutedUntil = OnethuLiveCapsuleStore.getMutedUntil(ctx)
        if (mutedUntil > now) {
            cancelNotificationOnly(ctx)
            scheduleTick(ctx, mutedUntil)
            return statusJson(ctx, active = false, mode = "muted", summary = "已暂藏")
        }

        val state = resolveState(payload!!, now)
        if (state == null) {
            cancelNotificationOnly(ctx)
            val nextWake = computeNextWakeTime(payload, now)
            if (nextWake > now) scheduleTick(ctx, nextWake) else cancelTick(ctx)
            return statusJson(ctx, active = false, mode = "idle", summary = "当前无进行中或近期日程")
        }

        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (nm != null) {
            val notif = buildNotification(
                ctx = ctx,
                title = state.title,
                body = state.body,
                shortChip = state.chip,
                progressPercent = state.progress,
                accentColor = state.accentColor,
                target = state.target,
                alertPop = allowPop,
                timeoutMs = 0L,
                dismissAction = OnethuLiveCapsuleReceiver.ACTION_MUTE_TEMP,
                dismissLabel = "暂藏2h",
            )
            runCatching { nm.notify(NOTIF_ID_LIVE_CAPSULE, notif) }
        }
        if (state.nextTickAt > now) {
            scheduleTick(ctx, state.nextTickAt)
        }
        return statusJson(ctx, active = true, mode = state.mode, summary = state.title)
    }

    fun statusJson(
        ctx: Context,
        active: Boolean = isPersistentEnabled(ctx),
        mode: String = if (isPersistentEnabled(ctx)) "ready" else "off",
        summary: String = "",
    ): JSONObject {
        val sdk = Build.VERSION.SDK_INT
        return JSONObject()
            .put("ok", true)
            .put("supported", true)
            .put("promotedSupported", sdk >= 36)
            .put("sdkInt", sdk)
            .put("androidRelease", Build.VERSION.RELEASE ?: "")
            .put("granted", hasNotificationPermission(ctx))
            .put("canPostPromoted", canPostPromotedNotifications(ctx))
            .put("active", active)
            .put("mode", mode)
            .put("summary", summary)
    }

    fun cancelNotificationOnly(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
        nm.cancel(NOTIF_ID_LIVE_CAPSULE)
    }

    fun cancelAll(ctx: Context) {
        cancelNotificationOnly(ctx)
        cancelTick(ctx)
        OnethuLiveCapsuleStore.setActiveAlertUntil(ctx, 0L)
    }

    private fun tickPendingIntent(ctx: Context): PendingIntent {
        val intent = Intent(ctx, OnethuLiveCapsuleReceiver::class.java).apply {
            action = OnethuLiveCapsuleReceiver.ACTION_TICK
        }
        return PendingIntent.getBroadcast(
            ctx,
            NOTIF_ID_LIVE_CAPSULE + 9,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun scheduleTick(ctx: Context, atMs: Long) {
        val mgr = ctx.getSystemService(AlarmManager::class.java) ?: return
        val fireAt = max(System.currentTimeMillis() + 5_000L, atMs)
        val pi = tickPendingIntent(ctx)
        try {
            if (OnethuNotifyReceiver.canExact(ctx)) {
                mgr.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
            } else {
                mgr.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi)
            }
        } catch (_: SecurityException) {
            runCatching { mgr.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, fireAt, pi) }
        }
    }

    private fun cancelTick(ctx: Context) {
        val mgr = ctx.getSystemService(AlarmManager::class.java) ?: return
        mgr.cancel(tickPendingIntent(ctx))
    }

    private data class EventItem(
        val kind: String,
        val title: String,
        val location: String,
        val startMs: Long,
        val endMs: Long,
        val target: String,
    )

    private data class DdlItem(
        val title: String,
        val course: String,
        val deadlineMs: Long,
        val target: String,
    )

    private fun parseEvents(payload: JSONObject): List<EventItem> {
        val arr = payload.optJSONArray("events") ?: return emptyList()
        val out = ArrayList<EventItem>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val start = o.optLong("startMs", 0L)
            if (start <= 0L) continue
            val rawEnd = o.optLong("endMs", 0L)
            val end = if (rawEnd > start) rawEnd else start + 95L * 60_000L
            out.add(
                EventItem(
                    kind = o.optString("kind", "class"),
                    title = o.optString("title", "课程").ifBlank { "课程" },
                    location = o.optString("location", ""),
                    startMs = start,
                    endMs = end,
                    target = o.optString("target", "schedule").ifBlank { "schedule" },
                ),
            )
        }
        return out.sortedBy { it.startMs }
    }

    private fun parseDdls(payload: JSONObject): List<DdlItem> {
        val arr = payload.optJSONArray("ddls") ?: return emptyList()
        val out = ArrayList<DdlItem>(arr.length())
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val due = o.optLong("deadlineMs", 0L)
            if (due <= 0L) continue
            out.add(
                DdlItem(
                    title = o.optString("title", "作业").ifBlank { "作业" },
                    course = o.optString("course", ""),
                    deadlineMs = due,
                    target = o.optString("target", "learn").ifBlank { "learn" },
                ),
            )
        }
        return out.sortedBy { it.deadlineMs }
    }

    private fun resolveState(payload: JSONObject, now: Long): CapsuleRenderState? {
        val showClass = payload.optBoolean("showClass", true)
        val showDdl = payload.optBoolean("showDdl", true)
        val ddlWindowHours = payload.optInt("ddlWindowHours", 24).coerceIn(1, 72)
        val ddlWindowMs = ddlWindowHours * 3600_000L

        val events = if (showClass) parseEvents(payload) else emptyList()
        val ddls = if (showDdl) parseDdls(payload).filter { it.deadlineMs > now } else emptyList()
        val urgentDdls = ddls.filter { it.deadlineMs - now <= ddlWindowMs }

        // ① 最高优先级：正在进行的课程 / 考试 / 日程
        val activeEv = events.firstOrNull { now >= it.startMs && now < it.endMs }
        if (activeEv != null) {
            val total = max(60_000L, activeEv.endMs - activeEv.startMs)
            val elapsed = (now - activeEv.startMs).coerceIn(0L, total)
            val pct = ((elapsed * 100L) / total).toInt().coerceIn(2, 99)
            val remMin = max(1L, (activeEv.endMs - now + 59_999L) / 60_000L)
            val chip = if (remMin <= 99) "余${remMin}分" else "进行中"
            val verb = when (activeEv.kind) {
                "exam" -> "考试中"
                "event" -> "进行中"
                else -> "上课中"
            }
            val accent = when (activeEv.kind) {
                "exam" -> ACCENT_RED
                "event" -> ACCENT_BLUE
                else -> ACCENT_PURPLE
            }
            val bodyParts = buildList {
                if (activeEv.location.isNotBlank()) add(activeEv.location)
                add("${fmtHm(activeEv.endMs)} 结束 · 剩 ${fmtRemain(activeEv.endMs - now)}")
                if (urgentDdls.isNotEmpty()) add("近期 ${urgentDdls.size} 项 DDL")
            }
            val nextTick = min(activeEv.endMs, now + 2L * 60_000L)
            return CapsuleRenderState(
                mode = "in-class",
                chip = chip,
                title = "$verb · ${activeEv.title}",
                body = bodyParts.joinToString(" · "),
                progress = pct,
                accentColor = accent,
                target = activeEv.target,
                nextTickAt = nextTick,
            )
        }

        // ② 即将开始（60 分钟内）：倒计时胶囊
        val soonEv = events.firstOrNull { it.startMs > now && it.startMs - now <= CLASS_PREP_WINDOW_MS }
        if (soonEv != null) {
            val remMs = soonEv.startMs - now
            val remMin = max(1L, (remMs + 59_999L) / 60_000L)
            val pct = (((CLASS_PREP_WINDOW_MS - remMs) * 100L) / CLASS_PREP_WINDOW_MS).toInt().coerceIn(5, 98)
            val verb = when (soonEv.kind) {
                "exam" -> "开考"
                "event" -> "开始"
                else -> "上课"
            }
            val accent = if (soonEv.kind == "exam") ACCENT_AMBER else ACCENT_BLUE
            val bodyParts = buildList {
                if (soonEv.location.isNotBlank()) add(soonEv.location)
                add("${fmtHm(soonEv.startMs)}–${fmtHm(soonEv.endMs)}")
                if (urgentDdls.isNotEmpty()) add("${urgentDdls.size} 项 DDL 待交")
            }
            val stepMs = if (remMin <= 15) 60_000L else 2L * 60_000L
            return CapsuleRenderState(
                mode = "upcoming",
                chip = "${remMin}分后",
                title = "${remMin}分钟后$verb · ${soonEv.title}",
                body = bodyParts.joinToString(" · "),
                progress = pct,
                accentColor = accent,
                target = soonEv.target,
                nextTickAt = min(soonEv.startMs, now + stepMs),
            )
        }

        // 静默时段检查（深夜 23:00–07:00 不常驻预告，但 2 小时内紧急 DDL 仍提示）
        val inQuiet = isInQuietHours(now, payload.optString("quietFrom", "23:00"), payload.optString("quietTo", "07:00"))

        // ③ 24 小时内紧急作业 DDL 倒计时
        val nextDdl = urgentDdls.firstOrNull()
        if (nextDdl != null && (!inQuiet || nextDdl.deadlineMs - now <= 2L * 3600_000L)) {
            val remMs = nextDdl.deadlineMs - now
            val pct = (((ddlWindowMs - remMs) * 100L) / max(60_000L, ddlWindowMs)).toInt().coerceIn(10, 99)
            val chip = "DDL${fmtShortRemain(remMs)}"
            val label = if (nextDdl.course.isNotBlank()) "${nextDdl.course} · ${nextDdl.title}" else nextDdl.title
            val suffix = if (urgentDdls.size > 1) "（共 ${urgentDdls.size} 项待交）" else ""
            val accent = if (remMs <= 3L * 3600_000L) ACCENT_RED else ACCENT_AMBER
            val nextClassPrep = events.firstOrNull { it.startMs > now }?.let { it.startMs - CLASS_PREP_WINDOW_MS } ?: Long.MAX_VALUE
            val stepMs = if (remMs <= 2L * 3600_000L) 5L * 60_000L else 15L * 60_000L
            return CapsuleRenderState(
                mode = "ddl",
                chip = chip,
                title = "DDL 倒计时 · $label",
                body = "剩 ${fmtRemain(remMs)} · ${fmtDayHm(nextDdl.deadlineMs, now)} 截止$suffix",
                progress = pct,
                accentColor = accent,
                target = nextDdl.target,
                nextTickAt = min(min(nextDdl.deadlineMs, nextClassPrep), now + stepMs),
            )
        }

        if (inQuiet) return null

        // ④ 今日下一节课程预告（非静默时段）
        val todayNext = events.firstOrNull { it.startMs > now && isSameDay(it.startMs, now) }
        if (todayNext != null) {
            val hm = fmtHm(todayNext.startMs)
            val chip = "${hm}课"
            val bodyParts = buildList {
                if (todayNext.location.isNotBlank()) add(todayNext.location)
                add("距开课 ${fmtRemain(todayNext.startMs - now)}")
                if (ddls.isNotEmpty()) add("待交 ${ddls.size} 项作业")
            }
            val prepAt = todayNext.startMs - CLASS_PREP_WINDOW_MS
            val nextTick = if (prepAt > now) min(prepAt, now + 30L * 60_000L) else min(todayNext.startMs, now + 5L * 60_000L)
            return CapsuleRenderState(
                mode = "next-class",
                chip = chip,
                title = "下节 $hm · ${todayNext.title}",
                body = bodyParts.joinToString(" · "),
                progress = 15,
                accentColor = ACCENT_PURPLE,
                target = todayNext.target,
                nextTickAt = nextTick,
            )
        }

        return null
    }

    private fun computeNextWakeTime(payload: JSONObject, now: Long): Long {
        val showClass = payload.optBoolean("showClass", true)
        val showDdl = payload.optBoolean("showDdl", true)
        val ddlWindowMs = payload.optInt("ddlWindowHours", 24).coerceIn(1, 72) * 3600_000L
        var earliest = Long.MAX_VALUE
        if (showClass) {
            for (ev in parseEvents(payload)) {
                val prep = ev.startMs - CLASS_PREP_WINDOW_MS
                if (prep > now) earliest = min(earliest, prep)
                else if (ev.startMs > now) earliest = min(earliest, ev.startMs)
            }
        }
        if (showDdl) {
            for (d in parseDdls(payload)) {
                val enter = d.deadlineMs - ddlWindowMs
                if (enter > now) earliest = min(earliest, enter)
                else if (d.deadlineMs > now) earliest = min(earliest, now + 15L * 60_000L)
            }
        }
        return if (earliest == Long.MAX_VALUE) 0L else earliest
    }

    private fun fmtHm(ms: Long): String {
        val cal = Calendar.getInstance().apply { timeInMillis = ms }
        return "%02d:%02d".format(cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE))
    }

    private fun fmtDayHm(ms: Long, now: Long): String {
        val hm = fmtHm(ms)
        if (isSameDay(ms, now)) return "今天 $hm"
        if (isSameDay(ms, now + 86_400_000L)) return "明天 $hm"
        val cal = Calendar.getInstance().apply { timeInMillis = ms }
        return "${cal.get(Calendar.MONTH) + 1}月${cal.get(Calendar.DAY_OF_MONTH)}日 $hm"
    }

    private fun isSameDay(a: Long, b: Long): Boolean {
        val ca = Calendar.getInstance().apply { timeInMillis = a }
        val cb = Calendar.getInstance().apply { timeInMillis = b }
        return ca.get(Calendar.YEAR) == cb.get(Calendar.YEAR) &&
            ca.get(Calendar.DAY_OF_YEAR) == cb.get(Calendar.DAY_OF_YEAR)
    }

    private fun fmtRemain(ms: Long): String {
        val mins = max(1L, (ms + 59_999L) / 60_000L)
        if (mins < 60L) return "${mins}分钟"
        val h = mins / 60L
        val m = mins % 60L
        return if (m == 0L) "${h}小时" else "${h}小时${m}分"
    }

    private fun fmtShortRemain(ms: Long): String {
        val mins = max(1L, (ms + 59_999L) / 60_000L)
        if (mins < 60L) return "${mins}m"
        val h = mins / 60L
        return if (h < 100L) "${h}h" else "${h / 24L}d"
    }

    private fun isInQuietHours(now: Long, fromHm: String, toHm: String): Boolean {
        val f = parseHmMin(fromHm) ?: return false
        val t = parseHmMin(toHm) ?: return false
        if (f == t) return false
        val cal = Calendar.getInstance().apply { timeInMillis = now }
        val cur = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        return if (f < t) cur in f until t else (cur >= f || cur < t)
    }

    private fun parseHmMin(hm: String): Int? {
        val parts = hm.trim().replace('：', ':').split(':')
        if (parts.size != 2) return null
        val h = parts[0].toIntOrNull() ?: return null
        val m = parts[1].toIntOrNull() ?: return null
        if (h !in 0..23 || m !in 0..59) return null
        return h * 60 + m
    }
}

/** 接收胶囊定时刷新闹钟与用户点击胶囊「收起 / 暂藏 / 关闭」按钮广播。 */
class OnethuLiveCapsuleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        when (intent?.action) {
            ACTION_TICK -> {
                OnethuLiveCapsuleStore.setActiveAlertUntil(context, 0L)
                OnethuLiveCapsule.refreshAndSchedule(context, allowPop = false)
            }
            ACTION_DISMISS_ALERT -> {
                OnethuLiveCapsuleStore.setActiveAlertUntil(context, 0L)
                OnethuLiveCapsule.refreshAndSchedule(context, allowPop = false)
            }
            ACTION_MUTE_TEMP -> {
                // 用户手动暂藏常驻胶囊 2 小时，到期自动恢复；期间到点提醒仍会正常弹出
                OnethuLiveCapsuleStore.setMutedUntil(context, System.currentTimeMillis() + 2L * 3600_000L)
                OnethuLiveCapsuleStore.setActiveAlertUntil(context, 0L)
                OnethuLiveCapsule.refreshAndSchedule(context, allowPop = false)
            }
            ACTION_DISMISS_CAPSULE -> {
                OnethuLiveCapsuleStore.setActiveAlertUntil(context, 0L)
                OnethuLiveCapsule.cancelNotificationOnly(context)
            }
        }
    }

    companion object {
        const val ACTION_TICK = "app.onethu.mobile.action.LIVE_CAPSULE_TICK"
        const val ACTION_DISMISS_ALERT = "app.onethu.mobile.action.LIVE_CAPSULE_DISMISS_ALERT"
        const val ACTION_MUTE_TEMP = "app.onethu.mobile.action.LIVE_CAPSULE_MUTE_TEMP"
        const val ACTION_DISMISS_CAPSULE = "app.onethu.mobile.action.LIVE_CAPSULE_DISMISS"
    }
}

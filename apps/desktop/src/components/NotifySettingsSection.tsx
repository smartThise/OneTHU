import { t as i18n, useLocale as useUiLocale } from "../i18n/index.js";
/**
 * 设置页「通知」区块：提醒开关、提前量、静默时段、权限状态与「试一下」。
 *
 * 设计口径：
 *   · 一切改动立即落盘并立刻重排（不等用户点保存）——提醒这类东西改了没生效最恼人；
 *   · 权限状态如实展示，不假装可用：macOS 未授权 / Android 精确闹钟被拒时把原因与
 *     去处理的方式写清楚（Android 14 起精确闹钟默认拒绝，这条是常态不是异常）；
 *   · 计划预览给出「即将提醒什么」，让用户能自证调度链真的在工作。
 */
import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Switch } from "./Layout.js";
import { loadNotifySettings, saveNotifySettings } from "../state/notifySettings.js";
import {
  cancelNotifications, fetchCapsuleStatus, fetchNotifyStatus, fetchPendingIds,
  openCapsuleSettings, openNotifySettings, scheduleNotifications, sendTestCapsule,
  sendTestNotification, type NativeCapsuleStatus, type NativeNotifyStatus,
} from "../state/notifyBridge.js";
import { fetchWidgetStatus } from "../state/widgetBridge.js";
import { notifyHint } from "../state/notifyStatus.js";
import { groupPluginNotifications } from "../state/notifyIds.js";
import { runNotifyDoctor, type DoctorReport } from "../state/notifyDoctor.js";
import { ensureNotifyRuntime } from "../state/notifySources.js";
import type { NotifyPlanItem, NotifySettings } from "../state/notifyPlan.js";
import { Btn, Select as OGSelect, SettingsRow, Switch as OGSwitch, Text } from "@onethu/gui";

/** 常用提前量（分钟）；0 = 不提醒课程 */
const CLASS_LEADS: Array<[number, string]> = [
  [0, "不提醒"],
  [5, "5 分钟"],
  [10, "10 分钟"],
  [15, "15 分钟"],
  [30, "30 分钟"],
];

/** 早报时刻候选；null = 关闭 */
const BRIEFING_OPTIONS: Array<[string | null, string]> = [
  [null, "关闭"],
  ["07:00", "07:00"],
  ["07:30", "07:30"],
  ["08:00", "08:00"],
  ["12:00", "12:00"],
];

const QUIET_FROM = ["21:00", "22:00", "23:00", "00:00"];
const QUIET_TO = ["06:00", "07:00", "08:00", "09:00"];

function fmtAt(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  const today = new Date();
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return `${sameDay ? i18n("components.notifysettingssection.d5f5a7a01073") : `${d.getMonth() + 1}/${d.getDate()}`} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function NotifySettingsSection(): ReactNode {
  const uiLocale = useUiLocale();

  const [s, setS] = useState<NotifySettings>(() => loadNotifySettings());
  const [status, setStatus] = useState<NativeNotifyStatus | null>(null);
  const [capsule, setCapsule] = useState<NativeCapsuleStatus | null>(null);
  const [plan, setPlan] = useState<NotifyPlanItem[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<DoctorReport | null>(null);
  /** 插件排下的待投递通知（按插件归组）：用户能看见、能撤 */
  const [pluginNotifs, setPluginNotifs] = useState<Array<{ pluginId: string; ids: string[] }>>([]);

  /** 只查状态（request=false）：首次打开设置页不该弹系统授权框 */
  const refreshStatus = async (request = false): Promise<void> => {
    const st = await fetchNotifyStatus(request);
    setStatus(st);
    if (st.backend === "android") {
      setCapsule(await fetchCapsuleStatus());
    }
  };

  const patch = (p: Partial<NotifySettings>): void => {
    const next = saveNotifySettings(p);
    setS(next);
    // 开启提醒时顺带请求授权（此时用户意图明确，弹框不唐突）
    if (p.enabled === true) void refreshStatus(true);
    // 改动即重排：关掉总开关时运行时内部会「撤干净」而不是留着旧排程
    void (async () => {
      const rt = await ensureNotifyRuntime();
      const r = await rt.syncNow({ clearCapsuleMute: p.liveCapsule === true || p.enabled === true });
      setPlan(rt.plan());
      if (status?.backend === "android") {
        setCapsule(await fetchCapsuleStatus());
      }
      setMsg(r.error ? i18n("components.notifysettingssection.62a0cf48abea", { error: String(r.error) }) : i18n("components.notifysettingssection.20684a2b9005", { scheduled: String(r.scheduled), cancelled: String(r.cancelled) }));
    })();
  };

  const refreshPluginNotifs = async (): Promise<void> => {
    setPluginNotifs(groupPluginNotifications(await fetchPendingIds()));
  };

  useEffect(() => {
    void refreshStatus();
    void refreshPluginNotifs();
    void (async () => {
      const rt = await ensureNotifyRuntime();
      await rt.syncNow();
      setPlan(rt.plan());
      const st = await fetchNotifyStatus(false);
      setStatus(st);
      if (st.backend === "android") {
        setCapsule(await fetchCapsuleStatus());
      }
    })().catch(() => undefined);

    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void refreshStatus(false);
      }
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, []);

  const onTest = async (): Promise<void> => {
    setBusy(true);
    try {
      // 测试即用户主动行为：先补一次授权请求（未授权时会弹系统框）
      const st = await fetchNotifyStatus(true);
      setStatus(st);
      const sent = await sendTestNotification();
      setMsg(sent ? i18n("components.notifysettingssection.711abc74c394") : i18n("components.notifysettingssection.4a6d7abd964b", { value: String(st.granted ? i18n("components.notifysettingssection.44f704a819d7") : i18n("components.notifysettingssection.e8b6b0ba7d86")) }));
    } catch (e) {
      setMsg(i18n("components.notifysettingssection.4a6d7abd964b", { value: String(String(e).slice(0, 80)) }));
    } finally {
      setBusy(false);
    }
  };

  const onTestCapsule = async (): Promise<void> => {
    setBusy(true);
    try {
      const st = await fetchNotifyStatus(true);
      setStatus(st);
      const res = await sendTestCapsule();
      setMsg(res.detail || (res.ok ? i18n("components.notifysettingssection.711abc74c394") : i18n("notify.capsule.testFail")));
      setCapsule(await fetchCapsuleStatus());
    } catch (e) {
      setMsg(i18n("components.notifysettingssection.4a6d7abd964b", { value: String(String(e).slice(0, 80)) }));
    } finally {
      setBusy(false);
    }
  };

  const hint = notifyHint({
    backend: status?.backend ?? "none",
    granted: status?.granted === true,
    exact: status?.exact !== false,
  });

  /** 一键自检：逐层探（后端/授权/精确提醒/小组件/排程回读/真实投递），给出可贴回的结论 */
  const onDiagnose = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await runNotifyDoctor({
        status: fetchNotifyStatus,
        scheduleProbe: (probe) => scheduleNotifications([{ ...probe, channel: "briefing", target: "" }]),
        pending: fetchPendingIds,
        cancel: cancelNotifications,
        testSend: sendTestNotification,
        widgetStatus: fetchWidgetStatus,
      });
      setReport(r);
      setMsg(null);
      // R21：诊断即刷新状态——此前「自检」与「重新检测」两个按钮语义重叠
      void refreshStatus();
      void refreshPluginNotifs();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsRow
        title={i18n("components.notifysettingssection.8f29b3132ccf")}
        sub={i18n("components.notifysettingssection.5d932bda6083")}
        control={<OGSwitch checked={s.enabled} onChange={(v) => patch({ enabled: v })} aria-label={i18n("components.notifysettingssection.98790a2b6ade")} />}
      />

      {s.enabled ? (
      <>
      <SettingsRow
        title={i18n("components.notifysettingssection.f6ecd7571f77")}
        sub={i18n("components.notifysettingssection.75d999ba8224")}
        control={
          <OGSelect
            size="sm"
            value={String(s.classLead)}
            onChange={(v) => patch({ classLead: Number(v) })}
            options={CLASS_LEADS.map(([v, label]) => ({ value: String(v), label }))}
          />
        }
      />

      <SettingsRow
        title={i18n("components.notifysettingssection.3df7b5791ab9")}
        sub={i18n("components.notifysettingssection.601739d6d696")}
        control={<OGSwitch checked={s.ddl} onChange={(v) => patch({ ddl: v })} aria-label={i18n("components.notifysettingssection.3df7b5791ab9")} />}
      />

      <SettingsRow
        title={i18n("components.notifysettingssection.fe593e7c8ef9")}
        sub={i18n("components.notifysettingssection.3ebea03d50ba")}
        control={
          <OGSelect
            size="sm"
            value={s.briefingAt ?? ""}
            onChange={(v) => patch({ briefingAt: v === "" ? null : v })}
            options={BRIEFING_OPTIONS.map(([v, label]) => ({ value: v ?? "", label }))}
          />
        }
      />

      <div className="setting-row">
        <div>
          <div className="setting-title">{i18n("components.notifysettingssection.8749b8afaa46")}</div>
          <div className="setting-desc">{i18n("components.notifysettingssection.96ded56015c2")}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <OGSelect size="sm" value={s.quietFrom} onChange={(v) => patch({ quietFrom: v })} options={QUIET_FROM.map((v) => ({ value: v, label: v }))} />
          <Text slot="label" tone="faint">—</Text>
          <OGSelect size="sm" value={s.quietTo} onChange={(v) => patch({ quietTo: v })} options={QUIET_TO.map((v) => ({ value: v, label: v }))} />

        </div>
      </div>

      {status?.backend === "android" ? (
      <>
      <SettingsRow
        title={i18n("notify.capsule.title")}
        sub={i18n("notify.capsule.sub")}
        control={
          <OGSwitch
            checked={s.liveCapsule !== false}
            onChange={(v) => patch({ liveCapsule: v })}
            aria-label={i18n("notify.capsule.title")}
          />
        }
      />

      {s.liveCapsule !== false ? (
      <>
      <SettingsRow
        title={i18n("notify.capsule.classesTitle")}
        sub={i18n("notify.capsule.classesSub")}
        control={
          <OGSwitch
            checked={s.liveCapsuleClasses !== false}
            onChange={(v) => patch({ liveCapsuleClasses: v })}
            aria-label={i18n("notify.capsule.classesTitle")}
          />
        }
      />

      <SettingsRow
        title={i18n("notify.capsule.ddlTitle")}
        sub={i18n("notify.capsule.ddlSub")}
        control={
          <OGSwitch
            checked={s.liveCapsuleDdl !== false}
            onChange={(v) => patch({ liveCapsuleDdl: v })}
            aria-label={i18n("notify.capsule.ddlTitle")}
          />
        }
      />
      </>
      ) : null}

      <SettingsRow
        title={i18n("notify.capsule.statusTitle")}
        sub={
          capsule === null
            ? i18n("notify.capsule.checking")
            : !capsule.granted
              ? <Text slot="label" tone="error">{i18n("notify.capsule.noNotifyPerm")}</Text>
              : s.liveCapsule === false
                ? i18n("notify.capsule.disabled")
                : capsule.promotedSupported && !capsule.canPostPromoted
                  ? <Text slot="label" tone="error">{i18n("notify.capsule.promotedNeedPerm")}</Text>
                  : capsule.promotedSupported && capsule.canPostPromoted
                    ? (capsule.active && capsule.summary
                      ? i18n("notify.capsule.promotedReady", { summary: capsule.summary })
                      : i18n("notify.capsule.promotedReadyIdle"))
                    : (capsule.active && capsule.summary
                      ? i18n("notify.capsule.fallbackReady", { summary: capsule.summary })
                      : i18n("notify.capsule.fallbackIdle"))
        }
        control={
          <>
            <Btn variant="outline" size="sm" disabled={busy} onClick={() => void onTestCapsule()}>
              {i18n("notify.capsule.testBtn")}
            </Btn>
            {capsule?.promotedSupported && !capsule.canPostPromoted ? (
              <Btn
                variant="ghost"
                size="sm"
                onClick={() => {
                  void openCapsuleSettings().then((okOpen) => {
                    if (!okOpen) setMsg(i18n("notify.capsule.openSettingsFail"));
                  });
                }}
              >
                {i18n("notify.capsule.openPromoted")}
              </Btn>
            ) : null}
          </>
        }
      />
      </>
      ) : null}
      </>
      ) : null}

      <SettingsRow
        title={i18n("components.notifysettingssection.c159d4097131")}
        sub={
          status === null
            ? i18n("components.notifysettingssection.3a1abf3422d2")
            : hint.level === "error"
              ? <Text slot="label" tone="error">{hint.text}</Text>
              : hint.text
        }
        control={
          <>
            <Btn variant="outline" size="sm" disabled={busy || status?.backend === "none"} onClick={() => void onTest()}>{i18n("components.notifysettingssection.5e0022a1e907")}</Btn>
            <Btn variant="ghost" size="sm" disabled={busy} titleAttr={i18n("components.notifysettingssection.161e7274c791")} onClick={() => void onDiagnose()}>
              {busy ? i18n("components.notifysettingssection.fb11aa6f2982") : i18n("components.notifysettingssection.40ff6300f981")}
            </Btn>
            {hint.action ? (
              <Btn
                variant="ghost"
                size="sm"
                titleAttr={i18n("components.notifysettingssection.78c085c9614b", { label: String(hint.action.label) })}
                onClick={() => {
                  void openNotifySettings(hint.action!.kind).then((okOpen) => {
                    if (!okOpen) setMsg(i18n("components.notifysettingssection.35211f5bd0b3"));
                  });
                }}
              >
                {hint.action.label}
              </Btn>
            ) : null}
          </>
        }
      />

      {pluginNotifs.length > 0 ? (
      <SettingsRow
        title={i18n("components.notifysettingssection.7c9860a87f42")}
        sub={
          <>
            {pluginNotifs.map((g) => i18n("components.notifysettingssection.175f2b8dd07a", { pluginId: String(g.pluginId), length: String(g.ids.length) })).join("；")}
            <Text slot="label" tone="faint">{i18n("components.notifysettingssection.e402488b7e96")}</Text>
          </>
        }
        control={
          <>
            <Btn variant="ghost" size="sm" onClick={() => void refreshPluginNotifs()}>{i18n("components.notifysettingssection.aee887434131")}</Btn>
            <Btn
              variant="ghost"
              tone="error"
              size="sm"
              onClick={() => {
                const all = pluginNotifs.flatMap((g) => g.ids);
                void cancelNotifications(all).then(() => {
                  setMsg(i18n("components.notifysettingssection.76bc5a31c67a", { length: String(all.length) }));
                  return refreshPluginNotifs();
                });
              }}
            >{i18n("components.notifysettingssection.4eb2834cf11f")}</Btn>
          </>
        }
      />
      ) : null}

      {s.enabled ? (
      <SettingsRow
        title={i18n("components.notifysettingssection.dcf38337ab96")}
        sub={
          plan.length === 0
            ? i18n("components.notifysettingssection.43726fd0c89d")
            : plan.slice(0, 3).map((it) => `${fmtAt(it.at)} ${it.title}`).join("；") +
              (plan.length > 3 ? i18n("components.notifysettingssection.2d0bc5924351", { length: String(plan.length) }) : "")
        }
        control={
          <Btn
            variant="ghost"
            size="sm"
            onClick={() => {
              void (async () => {
                const rt = await ensureNotifyRuntime();
                const r = await rt.syncNow();
                setPlan(rt.plan());
                if (status?.backend === "android") {
                  setCapsule(await fetchCapsuleStatus());
                }
                setMsg(r.error ? i18n("components.notifysettingssection.62a0cf48abea", { error: String(r.error) }) : i18n("components.notifysettingssection.ff1625eb34eb", { scheduled: String(r.scheduled), cancelled: String(r.cancelled) }));
              })();
            }}
          >{i18n("components.notifysettingssection.6160bb36e036")}</Btn>
        }
      />
      ) : null}

      {report ? (
        <div style={{ padding: "8px 2px", borderTop: "1px solid var(--border-soft)", marginTop: 6 }}>
          <div style={{ fontSize: "var(--text-sm)", fontWeight: 500, color: report.ok ? "var(--text-1)" : "var(--red)", marginBottom: 6 }}>
            {report.summary}
          </div>
          {report.steps.map((st) => (
            <div key={st.id} style={{ display: "flex", gap: 8, fontSize: "var(--text-xs)", lineHeight: "18px", marginTop: 3 }}>
              <span style={{ flex: "none", width: 54, color: st.status === "fail" ? "var(--red)" : st.status === "warn" ? "var(--amber)" : "var(--green)" }}>
                {st.status === "fail" ? i18n("components.notifysettingssection.2caa51eaf305") : st.status === "warn" ? i18n("components.notifysettingssection.f56c6c82203b") : i18n("components.notifysettingssection.1e9f2561b7cf")}
              </span>
              <span style={{ flex: "none", width: 76, color: "var(--text-2)" }}>{st.label}</span>
              <span style={{ color: "var(--text-3)", minWidth: 0 }}>{st.detail}</span>
            </div>
          ))}
          <div style={{ fontSize: "var(--text-xs)", color: "var(--text-3)", marginTop: 6 }}>{i18n("components.notifysettingssection.bfd7f2d9791f")}</div>
        </div>
      ) : null}

      {msg ? (
        <div style={{ fontSize: "var(--text-sm)", color: "var(--text-3)", padding: "6px 2px" }}>{msg}</div>
      ) : null}
    </>
  );
}

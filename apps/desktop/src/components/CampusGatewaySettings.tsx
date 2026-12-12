import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Btn, Card, Field, Inline, Input, SearchField, Segment, SettingsList, SettingsRow, Stack, Switch, Tag, Text } from "@onethu/gui";
import { t, useLocale } from "../i18n/index.js";
import {
  campusGatewayRequest,
  type CampusGatewayAction,
  type CampusGatewayBannerMode,
  type CampusGatewayBannerModeReply,
  type CampusGatewayCredentials,
  type CampusGatewaySite,
  type CampusGatewaySitesReply,
  type CampusGatewayStatus,
} from "../lib/campusGateway.js";
import { changeCliInstallation, desktopCliSupported, refreshCliInstallation, type CliInstallation } from "../lib/sharedRuntime.js";
import { syncCliRuntime } from "../state/cliRuntime.js";
import { isTauri } from "../lib/transport.js";
import "./CampusGatewaySettings.css";

type GatewayError = { code?: string; copy?: boolean };
type GatewayNotice = "browser" | "password" | "site-added" | "site-removed" | null;

const SITE_NAMES: Readonly<Record<string, readonly [string, string]>> = {
  "info.tsinghua.edu.cn": ["信息门户", "Info Portal"],
  "learn.tsinghua.edu.cn": ["网络学堂", "Learn"],
  "git.tsinghua.edu.cn": ["清华 GitLab", "Tsinghua GitLab"],
  "stu.cs.tsinghua.edu.cn": ["计算机系学生平台", "CS Student Platform"],
  "cloud.tsinghua.edu.cn": ["清华云盘", "Tsinghua Cloud"],
  "card.tsinghua.edu.cn": ["校园卡", "Campus Card"],
  "zhjw.cic.tsinghua.edu.cn": ["教务系统", "Academic Affairs"],
  "zhjwxk.cic.tsinghua.edu.cn": ["选课系统", "Course Selection"],
  "seat.lib.tsinghua.edu.cn": ["图书馆座位", "Library Seats"],
  "cab.lib.tsinghua.edu.cn": ["图书馆研讨间", "Library Rooms"],
  "newetds.lib.tsinghua.edu.cn": ["学位论文服务系统", "Tsinghua Theses"],
  "usereg.tsinghua.edu.cn": ["校园网账户", "Campus Network Account"],
  "madmodel.cs.tsinghua.edu.cn": ["MadModel", "MadModel"],
  "lib.tsinghua.edu.cn": ["清华大学图书馆", "Tsinghua Library"],
  "discover.lib.tsinghua.edu.cn": ["水木搜索", "Library Discovery"],
  "www.xiaoda.tsinghua.edu.cn": ["清小搭", "Qingxiaoda"],
  "myhome.tsinghua.edu.cn": ["家园网", "MyHome"],
  "m.myhome.tsinghua.edu.cn": ["家园网移动版", "MyHome Mobile"],
  "dzpj.tsinghua.edu.cn": ["电子票据", "E-Receipts"],
  "app.cs.tsinghua.edu.cn": ["计算机系应用", "CS Apps"],
  "jxgl.cic.tsinghua.edu.cn": ["教学管理", "Teaching Admin"],
  "yhdf.tsinghua.edu.cn": ["用户电费", "Dorm Electricity"],
  "zzjl.graduate.tsinghua.edu.cn": ["研究生资助奖励", "Graduate Aid"],
};

function siteDisplayName(host: string, locale: string): string {
  const pair = SITE_NAMES[host];
  if (!pair) return host;
  return locale.toLowerCase().startsWith("zh") ? pair[0] : pair[1];
}

function gatewayError(error: unknown): GatewayError {
  // Native errors can contain process output. Display only an error identifier,
  // never a command line, proxy password or a campus credential.
  const raw = typeof error === "object" && error && "code" in error ? String(error.code) : String(error ?? "");
  const code = /\b(?:GATEWAY|CLI|DAEMON|CAMPUS|PROXY|CERTIFICATE)_[A-Z0-9_]+\b/.exec(raw)?.[0];
  return { code };
}

function isRuntimeIncompatibleError(code?: string): boolean {
  return code === "DAEMON_UNKNOWN_METHOD" || code === "GATEWAY_RUNTIME_UPDATE_REQUIRED";
}

function errorText(error: GatewayError): string {
  if (error.copy) return t("gateway.copyError");
  if (isRuntimeIncompatibleError(error.code)) return t("gateway.runtimeIncompatible");
  if (error.code === "GATEWAY_EXISTING_PROXY_ENABLED") return t("gateway.existingProxy");
  if (error.code === "GATEWAY_PROXY_PLAN_CHANGED" || error.code === "GATEWAY_PROXY_SETTINGS_CHANGED") return t("gateway.planChanged");
  if (error.code === "GATEWAY_AUTHENTICATED_PROXY_UNSUPPORTED") return t("gateway.authenticatedProxy");
  if (error.code === "GATEWAY_PROXY_RESTORE_FAILED") return t("gateway.restoreError");
  if (error.code === "GATEWAY_LOGIN_REQUIRED") return t("gateway.loginRequired");
  if (error.code === "GATEWAY_SITE_INVALID") return t("gateway.customSiteInvalid");
  if (error.code === "GATEWAY_IDENTITY_HOST_FORBIDDEN") return t("gateway.identityHostForbidden");
  if (error.code === "GATEWAY_CUSTOM_SITES_LIMIT") return t("gateway.customSitesLimit");
  return error.code ? t("gateway.errorCode", { code: error.code }) : t("gateway.error");
}

function normalizeBannerMode(mode: unknown): CampusGatewayBannerMode {
  return mode === "always" || mode === "off" || mode === "first" ? mode : "first";
}

function bannerModeDescription(mode: CampusGatewayBannerMode): string {
  if (mode === "always") return t("gateway.bannerAlwaysDesc");
  if (mode === "off") return t("gateway.bannerOffDesc");
  return t("gateway.bannerFirstDesc");
}

function noticeText(notice: GatewayNotice): string {
  if (notice === "browser") return t("gateway.browserOpened");
  if (notice === "password") return t("gateway.passwordCopied");
  if (notice === "site-added") return t("gateway.siteAdded");
  if (notice === "site-removed") return t("gateway.siteRemoved");
  return "";
}

export function CampusGatewaySettings({ standalone = false }: { standalone?: boolean } = {}) {
  const locale = useLocale();
  const ios = typeof navigator !== "undefined" && (/iPad|iPhone|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
  const supported = desktopCliSupported() && !ios;
  const [installation, setInstallation] = useState<CliInstallation | null>(null);
  const [status, setStatus] = useState<CampusGatewayStatus | null>(null);
  const [sites, setSites] = useState<CampusGatewaySite[] | null>(null);
  const [bannerMode, setBannerMode] = useState<CampusGatewayBannerMode>("first");
  const [supportsInAppControl, setSupportsInAppControl] = useState(true);
  const [customSiteInput, setCustomSiteInput] = useState("");
  const [siteQuery, setSiteQuery] = useState("");
  const [siteBusyHost, setSiteBusyHost] = useState<string | null>(null);
  const [busy, setBusy] = useState<CampusGatewayAction | "copy" | "install-runtime" | null>(null);
  const [loading, setLoading] = useState(supported);
  const [error, setError] = useState<GatewayError | null>(null);
  const [notice, setNotice] = useState<GatewayNotice>(null);
  const [advanced, setAdvanced] = useState(false);
  const [credentials, setCredentials] = useState<CampusGatewayCredentials | null>(null);
  const active = useRef(true);
  const pending = useRef(false);

  const syncSitesFromStatus = useCallback(async (nextStatus: CampusGatewayStatus) => {
    if (Array.isArray(nextStatus.sites)) {
      setSites(nextStatus.sites);
      setBannerMode(normalizeBannerMode(nextStatus.bannerMode));
      setSupportsInAppControl(true);
      return;
    }
    if (!standalone) {
      setSites(null);
      return;
    }
    try {
      const reply = await campusGatewayRequest<CampusGatewaySitesReply>("sites");
      if (!active.current) return;
      if (Array.isArray(reply?.sites)) {
        setSites(reply.sites);
        setBannerMode(normalizeBannerMode(reply.bannerMode));
        setSupportsInAppControl(true);
      } else {
        setSites(null);
        setSupportsInAppControl(false);
      }
    } catch {
      if (active.current) {
        setSites(null);
        setSupportsInAppControl(false);
      }
    }
  }, [standalone]);

  const refresh = useCallback(async () => {
    const nextInstallation = await refreshCliInstallation();
    if (!active.current) return;
    setInstallation(nextInstallation);
    if (!nextInstallation?.available) {
      setStatus(null);
      setSites(null);
      setCredentials(null);
      return;
    }
    const nextStatus = await campusGatewayRequest<CampusGatewayStatus>("status");
    if (!active.current) return;
    setStatus(nextStatus);
    if (!nextStatus.running) setCredentials(null);
    if (nextStatus.lastError) setError(gatewayError(nextStatus.lastError));
    await syncSitesFromStatus(nextStatus);
  }, [syncSitesFromStatus]);

  useEffect(() => {
    active.current = true;
    if (!supported) return () => { active.current = false; };
    const reload = () => {
      if (pending.current) return;
      pending.current = true;
      setLoading(true);
      setError(null);
      void refresh().catch((e) => { if (active.current) setError(gatewayError(e)); })
        .finally(() => { pending.current = false; if (active.current) setLoading(false); });
    };
    reload();
    window.addEventListener("onethu-cli-installation", reload);
    window.addEventListener("focus", reload);
    return () => {
      active.current = false;
      window.removeEventListener("onethu-cli-installation", reload);
      window.removeEventListener("focus", reload);
    };
  }, [refresh, supported]);

  useEffect(() => {
    if (!credentials) return;
    const hide = () => { if (document.hidden) setCredentials(null); };
    const timeout = window.setTimeout(() => setCredentials(null), 60_000);
    document.addEventListener("visibilitychange", hide);
    return () => { window.clearTimeout(timeout); document.removeEventListener("visibilitychange", hide); };
  }, [credentials]);

  async function installRuntime() {
    if (pending.current || !isTauri) return;
    pending.current = true;
    setBusy("install-runtime");
    setError(null);
    try {
      await changeCliInstallation("install");
      await syncCliRuntime();
      await refresh();
    } catch (e) {
      if (active.current) setError(gatewayError(e));
    } finally {
      pending.current = false;
      if (active.current) setBusy(null);
    }
  }

  async function run(action: CampusGatewayAction) {
    if (pending.current) return;
    pending.current = true;
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      if (action === "status") await refresh();
      else if (action === "credentials") {
        const result = await campusGatewayRequest<CampusGatewayCredentials>(action);
        if (!result || typeof result.username !== "string" || typeof result.password !== "string") throw new Error("GATEWAY_INVALID_CREDENTIALS_REPLY");
        if (active.current) setCredentials(result);
      } else {
        await campusGatewayRequest(action);
        if (active.current && action === "open-browser") setNotice("browser");
        await refresh();
      }
    } catch (e) { if (active.current) setError(gatewayError(e)); }
    finally { pending.current = false; if (active.current) setBusy(null); }
  }

  async function toggleSite(host: string, enabled: boolean) {
    if (pending.current) return;
    pending.current = true;
    setSiteBusyHost(host);
    setError(null);
    setNotice(null);
    try {
      const reply = await campusGatewayRequest<CampusGatewaySitesReply>("set-site", { host, enabled });
      if (active.current && Array.isArray(reply?.sites)) setSites(reply.sites);
      await refresh();
    } catch (e) {
      if (active.current) setError(gatewayError(e));
    } finally {
      pending.current = false;
      if (active.current) setSiteBusyHost(null);
    }
  }

  async function handleAddSite() {
    const raw = customSiteInput.trim();
    if (!raw || pending.current) return;
    pending.current = true;
    setBusy("add-site");
    setError(null);
    setNotice(null);
    try {
      const reply = await campusGatewayRequest<CampusGatewaySitesReply>("add-site", { url: raw });
      if (active.current) {
        if (Array.isArray(reply?.sites)) setSites(reply.sites);
        setCustomSiteInput("");
        setNotice("site-added");
      }
      await refresh();
    } catch (e) {
      if (active.current) setError(gatewayError(e));
    } finally {
      pending.current = false;
      if (active.current) setBusy(null);
    }
  }

  async function handleRemoveSite(host: string) {
    if (pending.current) return;
    pending.current = true;
    setSiteBusyHost(`remove:${host}`);
    setError(null);
    setNotice(null);
    try {
      const reply = await campusGatewayRequest<CampusGatewaySitesReply>("remove-site", { host });
      if (active.current) {
        if (Array.isArray(reply?.sites)) setSites(reply.sites);
        setNotice("site-removed");
      }
      await refresh();
    } catch (e) {
      if (active.current) setError(gatewayError(e));
    } finally {
      pending.current = false;
      if (active.current) setSiteBusyHost(null);
    }
  }

  async function handleBannerModeChange(next: string) {
    const mode = normalizeBannerMode(next);
    if (mode === bannerMode || pending.current) return;
    pending.current = true;
    setBusy("set-banner-mode");
    setError(null);
    setNotice(null);
    try {
      const reply = await campusGatewayRequest<CampusGatewayBannerModeReply>("set-banner-mode", { mode });
      if (active.current) setBannerMode(normalizeBannerMode(reply?.bannerMode ?? mode));
      await refresh();
    } catch (e) {
      if (active.current) setError(gatewayError(e));
    } finally {
      pending.current = false;
      if (active.current) setBusy(null);
    }
  }

  async function copyPassword() {
    if (!credentials || pending.current) return;
    pending.current = true;
    setBusy("copy");
    setError(null);
    try {
      await navigator.clipboard.writeText(credentials.password);
      if (active.current) setNotice("password");
    } catch { if (active.current) setError({ copy: true }); }
    finally { pending.current = false; if (active.current) setBusy(null); }
  }

  const filteredSites = useMemo(() => {
    if (!sites) return null;
    const sorted = [...sites].sort((a, b) => {
      if (Boolean(a.custom) !== Boolean(b.custom)) return a.custom ? -1 : 1;
      return a.host.localeCompare(b.host);
    });
    const q = siteQuery.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter((s) => {
      const name = siteDisplayName(s.host, locale).toLowerCase();
      return s.host.toLowerCase().includes(q) || name.includes(q);
    });
  }, [sites, siteQuery, locale]);

  if (!supported) {
    const content = (
      <div className="campus-gateway-settings">
        <SettingsRow id="row-campus-gateway" title={t("gateway.title")} sub={t("gateway.desktopOnly")} />
        <p className="campus-gateway-message">{t("gateway.platformScope")}</p>
      </div>
    );
    return standalone ? <Card>{content}</Card> : content;
  }

  const disabled = loading || !!busy || !!siteBusyHost;
  const ready = installation?.available === true;
  const running = status?.running === true;
  const certificateReady = status?.certificate?.ready === true;
  const trusted = status?.certificate?.trusted === true;
  const systemEnabled = status?.systemProxy?.enabled === true;
  const recoveryRequired = status?.systemProxy?.recoveryRequired === true;
  const systemSupported = status?.systemProxy?.supported === true;
  const activeEndpoint = status?.systemEndpoint ?? status?.endpoint;
  const endpoint = activeEndpoint ? `${activeEndpoint.host}:${activeEndpoint.port}` : "";
  const manualEndpoint = status?.endpoint ? `${status.endpoint.host}:${status.endpoint.port}` : "";
  const requestCount = status?.systemTraffic?.requests ?? 0;
  const activeSiteCount = sites ? sites.filter((s) => s.enabled).length : (status?.allowedOrigins?.length ?? 0);
  const stateText = loading ? t("gateway.checking") : !ready ? t("gateway.installRequired") : !status
    ? (isRuntimeIncompatibleError(error?.code) ? t("gateway.runtimeIncompatible") : t("gateway.unavailable"))
    : running ? t("gateway.running", { endpoint }) : t("gateway.stopped");

  const statusTone = recoveryRequired ? "warning" : running ? "success" : "neutral";
  const statusTagLabel = recoveryRequired
    ? t("gateway.statusRecovery")
    : running
      ? (systemEnabled ? t("gateway.statusSystemActive") : t("gateway.statusRunning"))
      : t("gateway.stopped");

  const mainHeaderRow = (
    <SettingsRow
      id="row-campus-gateway"
      title={t("gateway.title")}
      sub={<>{t("gateway.description")}<br /><span role="status">{stateText}</span></>}
      control={
        <Inline gap={2} wrap>
          <Btn variant="ghost" disabled={disabled} loading={busy === "status"} onClick={() => void run("status")}>
            {busy === "status" ? t("gateway.refreshing") : t("gateway.refresh")}
          </Btn>
          <Btn
            variant={running ? "outline" : "solid"}
            tone={running ? "default" : "brand"}
            disabled={disabled || !ready || !status}
            loading={busy === "start" || busy === "stop"}
            onClick={() => void run(running ? "stop" : "start")}
          >
            {busy === "start" ? t("gateway.starting") : busy === "stop" ? t("gateway.stopping") : running ? t("gateway.stop") : t("gateway.start")}
          </Btn>
          {recoveryRequired ? (
            <Btn variant="outline" disabled={disabled} loading={busy === "system-disable"} onClick={() => void run("system-disable")}>
              {busy === "system-disable" ? t("gateway.systemDisabling") : t("gateway.systemDisable")}
            </Btn>
          ) : null}
        </Inline>
      }
    />
  );

  const runtimeInstallRow = standalone && !ready && !loading ? (
    <SettingsRow
      id="row-gateway-runtime-install"
      title={t("cli.package.title")}
      sub={installation?.installed ? t("cli.package.upgrade") : t("cli.package.description")}
      control={
        <Btn
          variant="solid"
          tone="brand"
          disabled={disabled || !isTauri}
          loading={busy === "install-runtime"}
          onClick={() => void installRuntime()}
        >
          {busy === "install-runtime"
            ? t("cli.package.installing")
            : installation?.installed
              ? t("cli.package.update")
              : t("cli.package.install")}
        </Btn>
      }
    />
  ) : null;

  const primaryRows = ready && status ? (
    <>
      <SettingsRow
        title={t("gateway.certificate")}
        sub={certificateReady ? trusted ? t("gateway.trusted") : status.certificate?.trusted === false ? t("gateway.untrusted") : t("gateway.trustUnknown") : t("gateway.certificateMissing")}
        control={
          <Inline gap={2} wrap>
            {!trusted ? (
              <Btn variant="outline" disabled={disabled || !certificateReady} loading={busy === "trust"} onClick={() => void run("trust")}>
                {busy === "trust" ? t("gateway.trusting") : t("gateway.trust")}
              </Btn>
            ) : null}
            {certificateReady ? (
              <Btn variant="ghost" disabled={disabled || status.certificate?.trusted === false || systemEnabled || recoveryRequired} loading={busy === "untrust"} onClick={() => void run("untrust")}>
                {busy === "untrust" ? t("gateway.untrusting") : t("gateway.untrust")}
              </Btn>
            ) : null}
          </Inline>
        }
      />
      <SettingsRow
        title={t("gateway.systemProxy")}
        sub={recoveryRequired ? t("gateway.recoveryRequired") : !systemSupported ? t("gateway.systemUnsupported") : systemEnabled ? t("gateway.systemEnabled") : t("gateway.systemDescription")}
        control={!recoveryRequired ? (
          <Btn
            variant={systemEnabled ? "outline" : "tonal"}
            disabled={disabled || (!systemEnabled && (!systemSupported || !running || !trusted))}
            loading={busy === "system-enable" || busy === "system-disable"}
            onClick={() => void run(systemEnabled ? "system-disable" : "system-enable")}
          >
            {busy === "system-enable" ? t("gateway.systemEnabling") : busy === "system-disable" ? t("gateway.systemDisabling") : systemEnabled ? t("gateway.systemDisable") : t("gateway.systemEnable")}
          </Btn>
        ) : undefined}
      />
      {systemEnabled && !recoveryRequired && status.systemProxy?.coexistence && status.systemProxy.activeServices?.length ? (
        <p className="campus-gateway-message" role="status">{t("gateway.coexistence", { services: status.systemProxy.activeServices.join(" · ") })}</p>
      ) : null}
      <p className="campus-gateway-message">{t("gateway.authorizationScope")}</p>
      {status.capabilities?.trustedMiniPrograms ? (
        <SettingsRow
          title={t("gateway.prepareClients")}
          sub={t("gateway.prepareClientsDescription")}
          control={
            <Btn variant="outline" disabled={disabled || !running} loading={busy === "client-prepare"} onClick={() => void run("client-prepare")}>
              {t("gateway.prepareClients")}
            </Btn>
          }
        />
      ) : null}
      <SettingsRow
        title={t("gateway.account")}
        sub={status.account?.account || undefined}
        value={status.account?.authenticated ? t("gateway.accountReady") : t("gateway.accountPending")}
      />
    </>
  ) : null;

  const advancedRows = ready && status ? (
    <>
      <SettingsRow
        title={t("gateway.advanced")}
        sub={t("gateway.advancedDescription")}
        control={
          <Btn variant="ghost" aria-expanded={advanced} aria-controls="campus-gateway-advanced" onClick={() => { setAdvanced((v) => !v); setCredentials(null); }}>
            {advanced ? t("gateway.collapse") : t("gateway.expand")}
          </Btn>
        }
      />
      {advanced ? (
        <div id="campus-gateway-advanced" className="campus-gateway-advanced">
          <SettingsRow
            title={t("gateway.browserTitle")}
            sub={t("gateway.browserDescription")}
            control={
              <Btn variant="outline" disabled={disabled || !running} loading={busy === "open-browser"} onClick={() => void run("open-browser")}>
                {busy === "open-browser" ? t("gateway.browserOpening") : t("gateway.openBrowser")}
              </Btn>
            }
          />
          <p className="campus-gateway-message">{t("gateway.platformScope")}</p>
          {status.certificate?.fingerprint ? (
            <p className="campus-gateway-message campus-gateway-monospace">{t("gateway.fingerprint", { fingerprint: status.certificate.fingerprint })}</p>
          ) : null}
          {status.allowedOrigins?.length ? (
            <p className="campus-gateway-message campus-gateway-monospace">{t("gateway.origins", { origins: status.allowedOrigins.join(" · ") })}</p>
          ) : null}
          <SettingsRow
            title={t("gateway.credentials")}
            sub={<>{t("gateway.credentialsDescription")}{manualEndpoint ? <><br /><span className="campus-gateway-monospace">{manualEndpoint}</span></> : null}</>}
            control={
              <Btn variant="ghost" disabled={disabled || !running} loading={busy === "credentials"} onClick={() => credentials ? setCredentials(null) : void run("credentials")}>
                {busy === "credentials" ? t("gateway.revealing") : credentials ? t("gateway.hideCredentials") : t("gateway.revealCredentials")}
              </Btn>
            }
          />
          {credentials ? (
            <div className="campus-gateway-credentials">
              <Field label={t("gateway.proxyUsername")}>
                <Input value={credentials.username} readOnly autoComplete="off" />
              </Field>
              <Field label={t("gateway.proxyPassword")}>
                <Input value={credentials.password} readOnly autoComplete="off" />
              </Field>
              <Btn variant="outline" disabled={disabled} loading={busy === "copy"} onClick={() => void copyPassword()}>
                {busy === "copy" ? t("gateway.copying") : t("gateway.copyPassword")}
              </Btn>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  ) : null;

  if (standalone) {
    return (
      <Stack gap={4} className="campus-gateway-settings campus-gateway-standalone" aria-busy={disabled}>
        <Card>
          <Stack gap={3}>
            <div className="campus-gateway-hero-bar">
              <Inline gap={2} wrap align="center">
                <Tag tone={statusTone}>{statusTagLabel}</Tag>
                {activeSiteCount > 0 ? (
                  <Tag tone="neutral">{t("gateway.sitesCount", { count: activeSiteCount })}</Tag>
                ) : null}
                {running && requestCount > 0 ? (
                  <Tag tone="neutral">{t("gateway.trafficSummary", { count: requestCount })}</Tag>
                ) : null}
              </Inline>
              {ready && status ? (
                <Inline gap={2} wrap className="campus-gateway-steps">
                  <Tag tone={running ? "success" : "neutral"}>{t("gateway.step1")}</Tag>
                  <Tag tone={trusted ? "success" : "neutral"}>{t("gateway.step2")}</Tag>
                  <Tag tone={systemEnabled ? "success" : "neutral"}>{t("gateway.step3")}</Tag>
                </Inline>
              ) : null}
            </div>
            <SettingsList>
              {mainHeaderRow}
              {runtimeInstallRow}
            </SettingsList>
            {recoveryRequired ? <p className="campus-gateway-message" role="status">{t("gateway.recoveryRequired")}</p> : null}
            {error ? <p className="campus-gateway-message campus-gateway-error" role="alert">{errorText(error)}</p> : null}
            {notice ? <p className="campus-gateway-message" role="status">{noticeText(notice)}</p> : null}
          </Stack>
        </Card>

        {ready && status ? (
          <Card>
            <Stack gap={2}>
              <Text as="h3" slot="subtitle" weight="semibold" className="campus-gateway-card-title">
                {t("gateway.sectionControls")}
              </Text>
              <p className="campus-gateway-message campus-gateway-flow">{t("gateway.systemFlow")}</p>
              <SettingsList>{primaryRows}</SettingsList>
            </Stack>
          </Card>
        ) : null}

        {ready && status && supportsInAppControl ? (
          <Card>
            <Stack gap={2}>
              <Text as="h3" slot="subtitle" weight="semibold" className="campus-gateway-card-title">
                {t("gateway.bannerSectionTitle")}
              </Text>
              <SettingsList>
                <SettingsRow
                  id="row-gateway-banner-mode"
                  title={t("gateway.bannerModeTitle")}
                  sub={bannerModeDescription(bannerMode)}
                  control={
                    <Segment
                      aria-label={t("gateway.bannerModeTitle")}
                      size="sm"
                      value={bannerMode}
                      onChange={(value) => void handleBannerModeChange(value)}
                      options={[
                        { value: "first", label: t("gateway.bannerFirst"), disabled },
                        { value: "always", label: t("gateway.bannerAlways"), disabled },
                        { value: "off", label: t("gateway.bannerOff"), disabled },
                      ]}
                    />
                  }
                />
              </SettingsList>
            </Stack>
          </Card>
        ) : null}

        {ready && status ? (
          <Card>
            <Stack gap={3}>
              <div className="campus-gateway-sites-head">
                <Stack gap={1}>
                  <Text as="h3" slot="subtitle" weight="semibold">{t("gateway.siteRouting")}</Text>
                  <Text slot="label" tone="quiet">{t("gateway.siteRoutingDesc")}</Text>
                </Stack>
              </div>
              {filteredSites ? (
                <>
                  <div className="campus-gateway-add-row">
                    <Input
                      className="campus-gateway-add-input"
                      value={customSiteInput}
                      onChange={setCustomSiteInput}
                      onEnter={() => void handleAddSite()}
                      placeholder={t("gateway.customSitePlaceholder")}
                      aria-label={t("gateway.customSitePlaceholder")}
                      disabled={disabled}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <Btn
                      variant="tonal"
                      tone="brand"
                      disabled={disabled || !customSiteInput.trim()}
                      loading={busy === "add-site"}
                      onClick={() => void handleAddSite()}
                    >
                      {t("gateway.addSite")}
                    </Btn>
                  </div>
                  <SearchField
                    value={siteQuery}
                    onChange={setSiteQuery}
                    placeholder={t("gateway.siteSearchPlaceholder")}
                    aria-label={t("gateway.siteSearchPlaceholder")}
                  />
                  <SettingsList>
                    {filteredSites.map((site) => (
                      <SettingsRow
                        key={site.host}
                        title={
                          <Inline gap={2} align="center" wrap>
                            <span>{siteDisplayName(site.host, locale)}</span>
                            {site.custom ? <Tag tone="info">{t("gateway.customSiteBadge")}</Tag> : null}
                          </Inline>
                        }
                        sub={<span className="campus-gateway-monospace">{site.host}</span>}
                        control={
                          <Inline gap={2} align="center">
                            {site.custom ? (
                              <Btn
                                variant="ghost"
                                size="sm"
                                disabled={disabled}
                                loading={siteBusyHost === `remove:${site.host}`}
                                onClick={() => void handleRemoveSite(site.host)}
                              >
                                {t("gateway.removeSite")}
                              </Btn>
                            ) : null}
                            <Text slot="micro" tone="quiet">
                              {site.enabled ? t("gateway.siteViaGateway") : t("gateway.siteDirect")}
                            </Text>
                            <Switch
                              checked={site.enabled}
                              disabled={disabled}
                              aria-label={siteDisplayName(site.host, locale)}
                              onChange={(next) => void toggleSite(site.host, next)}
                            />
                          </Inline>
                        }
                      />
                    ))}
                  </SettingsList>
                  {filteredSites.length === 0 ? (
                    <p className="campus-gateway-message">{t("gateway.siteSearchEmpty")}</p>
                  ) : null}
                </>
              ) : (
                <SettingsList>
                  <SettingsRow
                    id="row-gateway-runtime-upgrade"
                    title={t("gateway.runtimeUpgradeTitle")}
                    sub={t("gateway.runtimeUpgradeNeeded")}
                    control={
                      isTauri ? (
                        <Btn
                          variant="outline"
                          disabled={disabled}
                          loading={busy === "install-runtime"}
                          onClick={() => void installRuntime()}
                        >
                          {busy === "install-runtime" ? t("cli.package.installing") : t("cli.package.update")}
                        </Btn>
                      ) : undefined
                    }
                  />
                </SettingsList>
              )}
            </Stack>
          </Card>
        ) : null}

        {ready && status ? (
          <Card>
            <SettingsList>{advancedRows}</SettingsList>
          </Card>
        ) : null}
      </Stack>
    );
  }

  return (
    <div className="campus-gateway-settings" aria-busy={disabled}>
      {mainHeaderRow}
      {recoveryRequired ? <p className="campus-gateway-message" role="status">{t("gateway.recoveryRequired")}</p> : null}
      {error ? <p className="campus-gateway-message campus-gateway-error" role="alert">{errorText(error)}</p> : null}
      {notice ? <p className="campus-gateway-message" role="status">{noticeText(notice)}</p> : null}
      {ready && status ? (
        <>
          <div className="campus-gateway-primary">
            <p className="campus-gateway-message campus-gateway-flow">{t("gateway.systemFlow")}</p>
            {primaryRows}
          </div>
          {advancedRows}
        </>
      ) : null}
    </div>
  );
}

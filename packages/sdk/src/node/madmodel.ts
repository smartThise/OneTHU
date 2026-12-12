/**
 * 清华计算机系 MadModel（madmodel.cs.tsinghua.edu.cn）守护进程内只读代理。
 * 复用现有 NodeSession 的门户 / 统一认证会话取票换 JWT；JWT 仅缓存在守护进程内存闭包中，
 * 按 (epoch, username) 严格隔离并在切换账号或注销时自动失效，绝不向 CLI/浏览器返回原始凭证。
 */
import { load } from 'cheerio';
import { webvpnDecodeUrl, webvpnWrap } from '@onethu/core';
import type { NodeSession } from './session.js';

const SITE = 'https://madmodel.cs.tsinghua.edu.cn';
const SSO_APP = 'd736f067a6705ab942df52f958a0f23b';
const SSO_FORM = `https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/${SSO_APP}/0?/authLogin`;
const SSO_CHECK_SINGLE = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/checkSingle';
const INFO_COOKIE_VPN = 'https://webvpn.tsinghua.edu.cn/wengine-vpn/cookie?method=get&host=info.tsinghua.edu.cn&scheme=https&path=/f/info/gxfw_fg/common/index';
const INFO_ROAM_URL = 'https://info.tsinghua.edu.cn/b/yyfw/vyyfwxx/info/portal_fg/common/onlineAppRedirect';
const MADMODEL_ROAM_ID = '19D04E39D96B36C494F2E48A1A4741FD';
const MODELS_TTL_MS = 6 * 3600_000;
const RENEW_MARGIN_MS = 10 * 60_000;
const TICKET_RE = /[?&]ticket=([^&#\s"'<>]+)/;

export interface MadModelInfo {
  id: string;
  label: string;
  supportImage: boolean;
  thinkingParam: string | null;
  thinkingField: string | null;
  effortOptions: string[];
}

export interface MadModelChatRequest {
  model?: string;
  messages: Array<{ role: string; content: string }>;
  temperature?: number;
  max_tokens?: number;
  enable_thinking?: boolean;
  reasoning_effort?: string;
}

interface CachedToken {
  epoch: number;
  username: string;
  token: string;
  base: string;
  viaTunnel: boolean;
  expiresAt: number;
}

function ticketFrom(value: string): string | null {
  const raw = TICKET_RE.exec(String(value || '').replace(/&amp;/gi, '&'))?.[1];
  if (!raw) return null;
  try {
    const t = decodeURIComponent(raw);
    return t && !/^(?:BAD_CREDENTIALS|ERROR)/i.test(t) && !/[\s#]/.test(t) ? t : null;
  } catch {
    return null;
  }
}

function jwtExpiresAt(token: string): number {
  const parts = token.split('.');
  if (parts.length !== 3) return Date.now() + 5 * 3600_000;
  try {
    const b64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(parts[1]!.length / 4) * 4, '=');
    const payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf8')) as { exp?: unknown };
    const exp = Number(payload?.exp);
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : Date.now() + 5 * 3600_000;
  } catch {
    return Date.now() + 5 * 3600_000;
  }
}

export function parseMadModelList(jsText: string): MadModelInfo[] {
  const text = String(jsText || '');
  const start = text.indexOf('modelList');
  if (start < 0) return [];
  const arrStart = text.indexOf('[', start);
  if (arrStart < 0) return [];
  let depth = 0;
  let end = -1;
  for (let i = arrStart; i < text.length; i++) {
    const ch = text[i];
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end < 0) return [];
  const slice = text.slice(arrStart, end);
  const out: MadModelInfo[] = [];
  const re = /\{[^{}]*label\s*:\s*"([^"]+)"[^{}]*\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(slice)) !== null) {
    const chunk = m[0];
    const label = m[1]!;
    const id = /value\s*:\s*"([^"]+)"/.exec(chunk)?.[1] || label;
    const supportImage = /supportImage\s*:\s*(?:!0|true)/.test(chunk);
    const thinkingParam = /thinkingParam\s*:\s*"([^"]+)"/.exec(chunk)?.[1] ?? null;
    const thinkingField = /thinkingField\s*:\s*"([^"]+)"/.exec(chunk)?.[1] ?? null;
    const effMatch = /effortOptions\s*:\s*\[([^\]]*)\]/.exec(chunk)?.[1] ?? '';
    const effortOptions = [...effMatch.matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
    out.push({ id, label, supportImage, thinkingParam, thinkingField, effortOptions });
  }
  return out;
}

type MadFetch = (url: string, init?: RequestInit) => Promise<Response>;

function makeErr(code: string, message: string): Error & { code: string } {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}

const FALLBACK_MODELS: MadModelInfo[] = [
  { id: 'qwen3.8-27b', label: 'qwen3.8-27b', supportImage: true, thinkingParam: 'enable_thinking', thinkingField: 'reasoning', effortOptions: ['low', 'medium', 'xhigh'] },
  { id: 'DeepSeek-V4.1-Flash', label: 'DeepSeek-V4.1-Flash', supportImage: true, thinkingParam: 'thinking', thinkingField: 'reasoning_content', effortOptions: ['low', 'high', 'max'] },
  { id: 'DeepSeek-R1-W8A8', label: 'DeepSeek-R1-W8A8', supportImage: false, thinkingParam: null, thinkingField: 'content', effortOptions: ['low', 'medium', 'high'] },
];

export function createMadModelBroker(runtime: NodeSession) {
  let cachedToken: CachedToken | null = null;
  let inflight: Promise<CachedToken> | null = null;
  let cachedModels: { at: number; items: MadModelInfo[] } | null = null;

  function activeToken(): CachedToken | null {
    if (!cachedToken) return null;
    if (
      cachedToken.epoch !== runtime.epoch() ||
      cachedToken.username !== runtime.session.username ||
      !runtime.status().authenticated ||
      cachedToken.expiresAt - Date.now() <= RENEW_MARGIN_MS
    ) {
      cachedToken = null;
      return null;
    }
    return cachedToken;
  }

  async function listModels(force = false, signal?: AbortSignal): Promise<MadModelInfo[]> {
    if (!force && cachedModels && cachedModels.items.length > 0 && Date.now() - cachedModels.at < MODELS_TTL_MS) {
      return cachedModels.items;
    }
    const fetchers: Array<{ base: string; fn: MadFetch }> = [
      { base: SITE, fn: runtime.fetchWithoutSession },
      { base: webvpnWrap(SITE), fn: runtime.fetch },
    ];
    for (const { base, fn } of fetchers) {
      try {
        const page = await fn(`${base}/`, { signal, redirect: 'follow' });
        if (!page.ok) continue;
        const html = await page.text();
        const ref = /["']([^"']*assets\/js\/[^"']+\.js)["']/.exec(html)?.[1];
        if (!ref) continue;
        const jsUrl = ref.startsWith('http') ? ref : `${base}${ref.startsWith('/') ? '' : '/'}${ref}`;
        const bundle = await fn(jsUrl, { signal, redirect: 'follow' });
        if (!bundle.ok) continue;
        const items = parseMadModelList(await bundle.text());
        if (items.length > 0) {
          cachedModels = { at: Date.now(), items };
          return items;
        }
      } catch {
        /* 尝试下一路 */
      }
    }
    const fallback = cachedModels?.items ?? FALLBACK_MODELS;
    cachedModels = { at: Date.now(), items: fallback };
    return fallback;
  }

  async function exchangeTicket(ticket: string | null, signal?: AbortSignal): Promise<{ token: string; base: string; viaTunnel: boolean } | null> {
    const q = ticket ? `?ticket=${encodeURIComponent(ticket)}` : '';
    const attempts: Array<{ url: string; base: string; viaTunnel: boolean; fn: MadFetch }> = [
      { url: `${SITE}/model-api/auth-login/check${q}`, base: `${SITE}/v1`, viaTunnel: false, fn: runtime.fetchWithoutSession },
      { url: `${webvpnWrap(`${SITE}/model-api/auth-login/check`)}${q}`, base: webvpnWrap(`${SITE}/v1`), viaTunnel: true, fn: runtime.fetch },
    ];
    for (const a of attempts) {
      try {
        const res = await a.fn(a.url, { signal, redirect: 'manual', headers: { Accept: 'application/json' } });
        if (res.status !== 200) continue;
        const body = (await res.json().catch(() => null)) as { success?: boolean; data?: unknown } | null;
        const tok =
          typeof body?.data === 'string'
            ? body.data
            : body?.data && typeof body.data === 'object'
              ? String((body.data as { token?: unknown }).token ?? '')
              : '';
        if (body?.success === true && tok.length >= 16) {
          return { token: tok, base: a.base, viaTunnel: a.viaTunnel };
        }
      } catch {
        /* 尝试隧道 */
      }
    }
    return null;
  }

  async function fetchPortalTicket(signal?: AbortSignal): Promise<string | null> {
    try {
      const ckRes = await runtime.fetch(INFO_COOKIE_VPN, { signal, redirect: 'follow' });
      if (ckRes.status !== 200) return null;
      const ckText = await ckRes.text();
      const rawCsrf = /(?:^|[;\s])XSRF-TOKEN=([^;\s]+)/.exec(ckText)?.[1];
      if (!rawCsrf) return null;
      let csrf = rawCsrf;
      try { csrf = decodeURIComponent(rawCsrf); } catch { /* ignore */ }
      const roamUrl = `${webvpnWrap(INFO_ROAM_URL)}?${new URLSearchParams({ yyfwid: MADMODEL_ROAM_ID, _csrf: csrf, machine: 'p' })}`;
      const roamRes = await runtime.fetch(roamUrl, { signal, redirect: 'follow', headers: { Accept: 'application/json' } });
      if (roamRes.status !== 200) return null;
      const body = (await roamRes.json().catch(() => null)) as { object?: { roamingurl?: unknown } } | null;
      if (typeof body?.object?.roamingurl !== 'string') return null;
      const rawTarget = body.object.roamingurl.replace(/&amp;/gi, '&');
      const decoded = webvpnDecodeUrl(rawTarget) || rawTarget;
      const target = new URL(decoded);
      if (target.origin !== SITE || target.pathname !== '/authLogin') return null;
      const ticket = ticketFrom(target.href);
      if (!ticket) return null;
      /* 落地一次 /authLogin?ticket=... 以兼容站点票据激活语义 */
      await runtime.fetchWithoutSession(target.href, { signal, redirect: 'follow' }).catch(() => undefined);
      return ticket;
    } catch {
      return null;
    }
  }

  async function fetchSsoTicket(fn: MadFetch, startUrl: string, signal?: AbortSignal): Promise<string | null> {
    let url = startUrl;
    for (let hop = 0; hop < 6; hop++) {
      const res = await fn(url, { method: 'GET', signal, redirect: 'manual' });
      const loc = res.headers.get('location') ?? '';
      const fromLoc = ticketFrom(webvpnDecodeUrl(loc) || loc);
      if (fromLoc) return fromLoc;
      if (res.status >= 300 && res.status < 400 && loc) {
        url = new URL(loc, url).href;
        continue;
      }
      if (res.status !== 200) return null;
      const html = await res.text();
      const fromHtml = ticketFrom(html);
      if (fromHtml) return fromHtml;
      if (/sm2publicKey|i_pass\b/i.test(html)) return null;
      const $ = load(html);
      const form = $('form').filter((_i, el) => ($(el).attr('action') ?? '').includes('checkSingle')).first();
      if (!form.length) return null;
      const actionRaw = form.attr('action') ?? SSO_CHECK_SINGLE;
      const actionUrl = new URL(actionRaw, url).href;
      const data = new URLSearchParams();
      form.find('input[type=hidden][name]').each((_i, el) => {
        const name = $(el).attr('name')!;
        if (!/pass|singleLogin|deviceName|finger/i.test(name)) data.set(name, $(el).attr('value') ?? '');
      });
      data.set('i_rememberme', 'on');
      data.set('fingerPrint', runtime.session.fingerprint ?? '');
      data.set('fingerGenPrint', runtime.session.finger3 ?? '');
      data.set('fingerGenPrint3', runtime.session.finger3 ?? '');
      const postRes = await fn(actionUrl, {
        method: 'POST',
        signal,
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: data.toString(),
      });
      const postLoc = postRes.headers.get('location') ?? '';
      const tPost = ticketFrom(webvpnDecodeUrl(postLoc) || postLoc);
      if (tPost) return tPost;
      const postHtml = await postRes.text();
      return ticketFrom(postHtml);
    }
    return null;
  }

  async function ensureToken(force = false, signal?: AbortSignal): Promise<CachedToken> {
    if (!force) {
      const hit = activeToken();
      if (hit) return hit;
    }
    if (!runtime.status().authenticated || !runtime.session.username) {
      throw makeErr('SCHOOL_SESSION_REQUIRED', 'OneTHU 校园会话未登录');
    }
    if (inflight) return inflight;
    const expectedEpoch = runtime.epoch();
    const expectedUser = runtime.session.username;
    inflight = (async () => {
      let exchanged = await exchangeTicket(null, signal);
      let stage = 'direct-check';
      if (!exchanged) {
        const ticketPortal = await fetchPortalTicket(signal);
        if (ticketPortal) {
          stage = 'portal-roam';
          exchanged = await exchangeTicket(ticketPortal, signal);
        }
      }
      if (!exchanged) {
        const ticketDirect = await fetchSsoTicket(runtime.fetchCampusDirect, SSO_FORM, signal).catch(() => null);
        if (ticketDirect) {
          stage = 'sso-direct';
          exchanged = await exchangeTicket(ticketDirect, signal);
        }
      }
      if (!exchanged) {
        const ticketVpn = await fetchSsoTicket(runtime.fetch, webvpnWrap(SSO_FORM), signal).catch(() => null);
        if (ticketVpn) {
          stage = 'sso-webvpn';
          exchanged = await exchangeTicket(ticketVpn, signal);
        }
      }
      runtime.assertCurrent(expectedEpoch);
      if (runtime.session.username !== expectedUser) {
        throw makeErr('AUTH_SESSION_CHANGED', '校园账号会话已切换');
      }
      if (!exchanged) {
        throw makeErr('MADMODEL_AUTH_REQUIRED', `未能自动换取 MadModel 凭证（最后尝试 ${stage}），可能需要刷新 info/id 统一认证会话`);
      }
      const entry: CachedToken = {
        epoch: expectedEpoch,
        username: expectedUser,
        token: exchanged.token,
        base: exchanged.base,
        viaTunnel: exchanged.viaTunnel,
        expiresAt: jwtExpiresAt(exchanged.token),
      };
      cachedToken = entry;
      return entry;
    })().finally(() => {
      inflight = null;
    });
    return inflight;
  }

  async function status(verify = false, signal?: AbortSignal) {
    const models = await listModels(verify, signal);
    const existing = activeToken();
    if (existing) {
      return {
        ready: true,
        cached: true,
        route: existing.viaTunnel ? 'webvpn' : 'direct',
        expiresAt: existing.expiresAt,
        defaultModel: models.find((m) => m.id === 'qwen3.8-27b')?.id ?? models[0]?.id ?? 'qwen3.8-27b',
        models,
        errorCode: null,
      };
    }
    if (!verify) {
      return {
        ready: false,
        cached: false,
        route: null,
        expiresAt: null,
        defaultModel: models.find((m) => m.id === 'qwen3.8-27b')?.id ?? models[0]?.id ?? 'qwen3.8-27b',
        models,
        errorCode: runtime.status().authenticated ? 'MADMODEL_UNINITIALIZED' : 'SCHOOL_SESSION_REQUIRED',
      };
    }
    try {
      const minted = await ensureToken(false, signal);
      return {
        ready: true,
        cached: false,
        route: minted.viaTunnel ? 'webvpn' : 'direct',
        expiresAt: minted.expiresAt,
        defaultModel: models.find((m) => m.id === 'qwen3.8-27b')?.id ?? models[0]?.id ?? 'qwen3.8-27b',
        models,
        errorCode: null,
      };
    } catch (e) {
      const err = e as { code?: string; message?: string };
      return {
        ready: false,
        cached: false,
        route: null,
        expiresAt: null,
        defaultModel: models.find((m) => m.id === 'qwen3.8-27b')?.id ?? models[0]?.id ?? 'qwen3.8-27b',
        models,
        errorCode: err?.code ?? 'MADMODEL_UNAVAILABLE',
        message: err?.message ?? 'MadModel 暂不可用',
      };
    }
  }

  async function chat(req: MadModelChatRequest, signal?: AbortSignal) {
    const requestedModel = (req.model ?? '').trim();
    /* 显式指定模型时直接读取内存表，绝不阻塞聊天去重爬首页 2MB 前端脚本 */
    const models = requestedModel ? (cachedModels?.items ?? FALLBACK_MODELS) : await listModels(false, signal);
    const modelId = requestedModel || models.find((m) => m.id === 'qwen3.8-27b')?.id || models[0]?.id || 'qwen3.8-27b';
    const profile = models.find((m) => m.id === modelId);
    const messages = Array.isArray(req.messages)
      ? req.messages
          .filter((m) => m && typeof m.role === 'string' && typeof m.content === 'string')
          .map((m) => ({ role: m.role, content: m.content }))
      : [];
    if (messages.length === 0) throw makeErr('MADMODEL_BAD_REQUEST', 'messages 不能为空');

    const body: Record<string, unknown> = {
      model: modelId,
      messages,
      stream: false,
      temperature: typeof req.temperature === 'number' && Number.isFinite(req.temperature) ? req.temperature : 0.1,
      max_tokens: typeof req.max_tokens === 'number' && req.max_tokens > 0 ? Math.min(4096, Math.floor(req.max_tokens)) : 256,
    };
    const wantThinking = req.enable_thinking === true;
    if (!wantThinking) {
      if (profile?.thinkingParam === 'thinking' || /deepseek/i.test(modelId)) body.thinking = { type: 'disabled' };
      else if (profile?.thinkingParam !== 'none') body.enable_thinking = false;
    } else {
      if (profile?.thinkingParam === 'thinking' || /deepseek/i.test(modelId)) body.thinking = { type: 'enabled' };
      else if (profile?.thinkingParam === 'enable_thinking' || /qwen/i.test(modelId)) body.enable_thinking = true;
    }
    if (typeof req.reasoning_effort === 'string' && req.reasoning_effort.trim()) {
      body.reasoning_effort = req.reasoning_effort.trim();
    }

    const sendOnce = async (tok: CachedToken) => {
      const fn = tok.viaTunnel ? runtime.fetch : runtime.fetchWithoutSession;
      const t0 = Date.now();
      const res = await fn(`${tok.base}/chat/completions`, {
        method: 'POST',
        signal,
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${tok.token}`,
        },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, text, latencyMs: Date.now() - t0 };
    };

    let tok = await ensureToken(false, signal);
    let r = await sendOnce(tok);
    if (r.status === 401) {
      cachedToken = null;
      tok = await ensureToken(true, signal);
      r = await sendOnce(tok);
    }
    if (r.status < 200 || r.status >= 300) {
      let detail = r.text.slice(0, 240);
      try {
        const parsed = JSON.parse(r.text) as { error?: { message?: string }; message?: string };
        detail = parsed?.error?.message ?? parsed?.message ?? detail;
      } catch { /* ignore */ }
      throw makeErr(`MADMODEL_HTTP_${r.status}`, `MadModel HTTP ${r.status}: ${detail}`);
    }
    const payload = JSON.parse(r.text) as {
      model?: string;
      choices?: Array<{ message?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown } }>;
      usage?: Record<string, unknown>;
    };
    const msg = payload.choices?.[0]?.message;
    const content = typeof msg?.content === 'string' ? msg.content : '';
    const reasoning =
      typeof msg?.reasoning === 'string'
        ? msg.reasoning
        : typeof msg?.reasoning_content === 'string'
          ? msg.reasoning_content
          : '';
    const u = payload.usage ?? null;
    const stats = u
      ? {
          inputCount: Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0,
          outputCount: Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0,
          totalCount: Number(u.total_tokens ?? 0) || 0,
        }
      : null;
    return {
      model: payload.model ?? modelId,
      route: tok.viaTunnel ? 'webvpn' : 'direct',
      latencyMs: r.latencyMs,
      content,
      reasoningLength: reasoning.length,
      stats,
      choices: [{ message: { role: 'assistant', content } }],
    };
  }

  return {
    listModels,
    status,
    chat,
    clear() {
      cachedToken = null;
      cachedModels = null;
    },
  };
}

import { randomBytes } from 'node:crypto';

export const BANNER_MODES = Object.freeze(['first', 'always', 'off']);
export const DEFAULT_BANNER_MODE = 'first';
export const MAX_BANNER_HTML_BYTES = 4 * 1024 * 1024;

export function normalizeBannerMode(value) {
  return BANNER_MODES.includes(value) ? value : DEFAULT_BANNER_MODE;
}

/** Decide whether a proxied HTTP response should receive the OneTHU Gateway takeover pill.
 * Only top-level uncompressed 200 HTML documents for ordinary browser sessions qualify. */
export function shouldInjectBanner({ req, status, headers, mode, isClientRequest = false }) {
  if (mode !== 'first' && mode !== 'always') return false;
  if (isClientRequest) return false;
  if (!req || req.method !== 'GET' || status !== 200) return false;
  if (!headers || headers['content-range']) return false;
  const encoding = String(headers['content-encoding'] ?? '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') return false;
  if (!/\btext\/html\b/i.test(String(headers['content-type'] ?? ''))) return false;
  const dest = req.headers?.['sec-fetch-dest'];
  if (dest !== undefined) return dest === 'document';
  return /\btext\/html\b/i.test(String(req.headers?.accept ?? ''));
}

function appendCspNonce(cspValue, nonceToken) {
  const directives = cspValue.split(';').map(part => part.trim()).filter(Boolean);
  let hasScript = false;
  let hasScriptElem = false;
  let hasStyle = false;
  let hasStyleElem = false;
  let hasDefault = false;
  const updated = directives.map(dir => {
    const lower = dir.toLowerCase();
    if (/^script-src-elem(?:\s|$)/.test(lower)) {
      hasScriptElem = true;
      return `${dir} ${nonceToken}`;
    }
    if (/^script-src(?:\s|$)/.test(lower)) {
      hasScript = true;
      return `${dir} ${nonceToken}`;
    }
    if (/^style-src-elem(?:\s|$)/.test(lower)) {
      hasStyleElem = true;
      return `${dir} ${nonceToken}`;
    }
    if (/^style-src(?:\s|$)/.test(lower)) {
      hasStyle = true;
      return `${dir} ${nonceToken}`;
    }
    if (/^default-src(?:\s|$)/.test(lower)) {
      hasDefault = true;
    }
    return dir;
  });
  const needsDefault = hasDefault && ((!hasScript && !hasScriptElem) || (!hasStyle && !hasStyleElem));
  if (needsDefault) {
    for (let i = 0; i < updated.length; i++) {
      if (/^default-src(?:\s|$)/i.test(updated[i])) {
        if (!updated[i].includes(nonceToken)) updated[i] = `${updated[i]} ${nonceToken}`;
        break;
      }
    }
  }
  return updated.join('; ');
}

/** Serialize a string into pure 7-bit ASCII JS literal so injection stays safe on UTF-8 and GBK pages alike. */
function asciiJson(value) {
  return JSON.stringify(String(value ?? ''))
    .replace(/[^\x20-\x7e]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
    .replace(/<\//g, '<\\/');
}

function buildBannerScript({ host, mode, nonce }) {
  const safeHost = asciiJson(host || '');
  const safeMode = mode === 'always' ? '"always"' : '"first"';
  const safeNonce = asciiJson(nonce);
  const css = `
:host{all:initial;position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang SC","Helvetica Neue",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.pill{position:relative;display:inline-flex;align-items:center;gap:11px;padding:9px 16px 9px 9px;border-radius:18px;overflow:hidden;color:#f3f3f0;background:rgba(28,28,27,.86);border:1px solid rgba(255,255,248,.14);box-shadow:0 18px 42px -12px rgba(0,0,0,.62),0 2px 8px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,248,.2),inset 0 -1px 0 rgba(0,0,0,.22);backdrop-filter:blur(24px) saturate(160%);-webkit-backdrop-filter:blur(24px) saturate(160%);opacity:0;transform:translate3d(0,-22px,0) scale(.94);animation:ot-in .58s cubic-bezier(.16,1,.3,1) forwards,ot-out .48s cubic-bezier(.4,0,.2,1) 2.45s forwards}
@media(prefers-color-scheme:light){.pill{color:#171716;background:rgba(255,255,255,.88);border-color:rgba(23,23,22,.1);box-shadow:0 14px 36px -12px rgba(17,17,16,.18),0 2px 6px rgba(17,17,16,.06),inset 0 1px 0 rgba(255,255,255,.96),inset 0 -1px 0 rgba(23,23,22,.04)}}
.sheen{position:absolute;inset:0;background:linear-gradient(108deg,transparent 26%,rgba(255,255,255,.14) 48%,transparent 68%);transform:translateX(-125%);animation:ot-sheen 1.05s cubic-bezier(.22,1,.36,1) .24s forwards;pointer-events:none}
@media(prefers-color-scheme:light){.sheen{background:linear-gradient(108deg,transparent 26%,rgba(255,255,255,.78) 48%,transparent 68%)}}
.mark{position:relative;display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:#111110;color:#f7f7f5;border:1px solid rgba(255,255,248,.16);box-shadow:0 2px 6px rgba(0,0,0,.32),inset 0 1px 0 rgba(255,255,248,.14);flex:none;transform:scale(.9);animation:ot-mark .5s cubic-bezier(.16,1,.3,1) .06s forwards}
@media(prefers-color-scheme:light){.mark{background:#171716;color:#ffffff;border-color:rgba(23,23,22,.16);box-shadow:0 2px 6px rgba(17,17,16,.18),inset 0 1px 0 rgba(255,255,255,.16)}}
.bl{display:inline-grid;grid-template-columns:auto auto auto auto auto;font-size:9px;line-height:1.02;text-align:center;user-select:none}
.bl .p{font-family:"SF Mono",Menlo,Consolas,"Courier New",monospace;font-weight:400;transform:scaleY(1.06)}
.bl .w{grid-column:2/5;display:flex;justify-content:space-between;align-items:baseline;font-family:Georgia,"Playfair Display","Times New Roman",serif;font-weight:500;font-size:1.14em;letter-spacing:-.035em;line-height:1}
.bl .w i{font-style:normal;display:block}
.bl .u{font-family:Inter,"SF Pro Display","Helvetica Neue",system-ui,-apple-system,sans-serif;font-weight:800}
.copy{position:relative;display:flex;flex-direction:column;gap:2px;line-height:1.2}
.top{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:620;letter-spacing:-.015em;white-space:nowrap}
.dot{width:6.5px;height:6.5px;border-radius:50%;background:#4fbd7f;flex:none;animation:ot-pulse 1.6s ease-in-out infinite}
@media(prefers-color-scheme:light){.dot{background:#18734b}}
.host{font-family:"SF Mono",ui-monospace,Menlo,Consolas,monospace;font-size:11px;color:rgba(243,243,240,.58);max-width:270px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(prefers-color-scheme:light){.host{color:#6b6b65}}
.bar{position:absolute;left:16px;right:16px;bottom:1px;height:1.5px;border-radius:1.5px;background:rgba(255,255,248,.28);transform-origin:left center;transform:scaleX(0);animation:ot-bar 2.2s cubic-bezier(.22,1,.36,1) .2s forwards}
@media(prefers-color-scheme:light){.bar{background:rgba(23,23,22,.22)}}
@keyframes ot-in{0%{opacity:0;transform:translate3d(0,-22px,0) scale(.94)}100%{opacity:1;transform:translate3d(0,0,0) scale(1)}}
@keyframes ot-out{0%{opacity:1;transform:translate3d(0,0,0) scale(1)}100%{opacity:0;transform:translate3d(0,-12px,0) scale(.97)}}
@keyframes ot-mark{0%{transform:scale(.9)}100%{transform:scale(1)}}
@keyframes ot-sheen{0%{transform:translateX(-125%)}100%{transform:translateX(135%)}}
@keyframes ot-pulse{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes ot-bar{0%{transform:scaleX(0)}100%{transform:scaleX(1)}}
@media(prefers-reduced-motion:reduce){.pill{transform:none;animation:ot-fade-in .22s ease forwards,ot-fade-out .28s ease 2.2s forwards}.mark{transform:none;animation:none}.sheen,.bar{display:none}.dot{animation:none}@keyframes ot-fade-in{from{opacity:0}to{opacity:1}}@keyframes ot-fade-out{from{opacity:1}to{opacity:0}}}
`.trim();

  const js = `(function(){try{if(window.top!==window.self)return;var m=${safeMode};var k='__onethu_gw_seen_v1__';if(m==='first'){try{if(sessionStorage.getItem(k)==='1')return;sessionStorage.setItem(k,'1');}catch(e){}}var run=function(){if(!document.documentElement||document.getElementById('__onethu-gw-host__'))return;var h=document.createElement('div');h.id='__onethu-gw-host__';var s=h.attachShadow?h.attachShadow({mode:'closed'}):h;var st=document.createElement('style');st.nonce=${safeNonce};st.textContent=${asciiJson(css)};var p=document.createElement('div');p.className='pill';p.setAttribute('role','status');p.setAttribute('aria-live','polite');p.innerHTML='<span class="sheen"></span><span class="mark" aria-hidden="true"><span class="bl"><span class="p">(</span><span class="w"><i>O</i><i>n</i><i>e</i></span><span></span><span class="p"> </span><span class="u">T</span><span class="u">H</span><span class="u">U</span><span class="p">)</span></span></span><span class="copy"><span class="top"><span>OneTHU Gateway</span><span class="dot" aria-hidden="true"></span></span><span class="host"></span></span><span class="bar"></span>';p.querySelector('.host').textContent=${safeHost};s.appendChild(st);s.appendChild(p);document.documentElement.appendChild(h);setTimeout(function(){try{h.remove();}catch(e){}},3100);};if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',run,{once:true});}else{run();}}catch(e){}finally{var cs=document.currentScript;if(cs&&cs.parentNode)cs.parentNode.removeChild(cs);}})();`;

  return `<script nonce="${nonce}">${js}</script>`;
}

/** Inject the OneTHU Gateway takeover animation cleanly into an HTML buffer.
 * Uses latin1 (byte-preserving) + pure ASCII JS so UTF-8 and legacy GBK pages stay intact.
 * Returns null if the body is not a full HTML document (e.g. meta-refresh bounce or fragment). */
export function injectTakeoverBanner(htmlBuffer, { host, mode, headers }) {
  if (!Buffer.isBuffer(htmlBuffer) || !htmlBuffer.length || htmlBuffer.length > MAX_BANNER_HTML_BYTES) return null;
  const text = htmlBuffer.toString('latin1');
  // Skip non-document fragments and intermediate SSO meta-refresh bounce shells.
  if (!/<(?:!doctype\s+html|html|head|body)\b/i.test(text)) return null;
  if (/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?/i.test(text) && text.length < 4096) return null;

  const nonce = randomBytes(16).toString('base64');
  const snippet = buildBannerScript({ host, mode, nonce });

  let injected;
  const bodyClose = text.search(/<\/body\s*>/i);
  if (bodyClose !== -1) {
    injected = text.slice(0, bodyClose) + snippet + text.slice(bodyClose);
  } else {
    const htmlClose = text.search(/<\/html\s*>/i);
    if (htmlClose !== -1) injected = text.slice(0, htmlClose) + snippet + text.slice(htmlClose);
    else injected = text + snippet;
  }

  const nextHeaders = { ...headers };
  delete nextHeaders['content-length'];
  delete nextHeaders['etag'];
  delete nextHeaders['content-md5'];
  delete nextHeaders['digest'];
  delete nextHeaders['content-digest'];
  delete nextHeaders['repr-digest'];

  const nonceToken = `'nonce-${nonce}'`;
  for (const key of ['content-security-policy', 'content-security-policy-report-only']) {
    if (typeof nextHeaders[key] === 'string' && nextHeaders[key].trim()) {
      nextHeaders[key] = appendCspNonce(nextHeaders[key], nonceToken);
    }
  }

  const body = Buffer.from(injected, 'latin1');
  nextHeaders['content-length'] = String(body.byteLength);
  return { body, headers: nextHeaders };
}

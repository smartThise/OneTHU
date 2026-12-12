import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { shouldInjectBanner, injectTakeoverBanner } from '../src/banner.mjs';
import { createCampusGateway } from '../src/index.mjs';

test('banner injection only targets uncompressed 200 top-level HTML documents when enabled', () => {
  const base = {
    req: { method: 'GET', headers: { 'sec-fetch-dest': 'document', accept: 'text/html' } },
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    mode: 'first',
    isClientRequest: false,
  };
  assert.equal(shouldInjectBanner(base), true);
  assert.equal(shouldInjectBanner({ ...base, mode: 'always' }), true);
  assert.equal(shouldInjectBanner({ ...base, mode: 'off' }), false);
  assert.equal(shouldInjectBanner({ ...base, isClientRequest: true }), false);
  assert.equal(shouldInjectBanner({ ...base, req: { method: 'POST', headers: { 'sec-fetch-dest': 'document' } } }), false);
  assert.equal(shouldInjectBanner({ ...base, req: { method: 'GET', headers: { 'sec-fetch-dest': 'iframe' } } }), false);
  assert.equal(shouldInjectBanner({ ...base, status: 302 }), false);
  assert.equal(shouldInjectBanner({ ...base, headers: { 'content-type': 'application/json' } }), false);
  assert.equal(shouldInjectBanner({ ...base, headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } }), false);
});

test('banner injects Shadow DOM takeover animation, preserves GBK bytes, and patches CSP Level 3 nonces safely', () => {
  const html = Buffer.from('<!doctype html><html><head><title>Learn</title></head><body><main>Hello</main></body></html>', 'utf8');
  const first = injectTakeoverBanner(html, {
    host: 'learn.tsinghua.edu.cn',
    mode: 'first',
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'self'; script-src 'self'; script-src-elem 'self'; style-src 'self'; style-src-elem 'self'",
      etag: '"abc"',
    },
  });
  assert.ok(first);
  const body = first.body.toString('utf8');
  assert.match(body, /__onethu-gw-host__/);
  assert.match(body, /OneTHU Gateway/);
  assert.match(body, /learn\.tsinghua\.edu\.cn/);
  assert.match(body, /sessionStorage\.getItem/);
  assert.equal(first.headers.etag, undefined);
  assert.equal(first.headers['content-length'], String(first.body.byteLength));
  const nonceMatch = /<script nonce="([^"]+)">/.exec(body);
  assert.ok(nonceMatch);
  const token = `'nonce-${nonceMatch[1]}'`;
  assert.ok(first.headers['content-security-policy'].includes(`script-src-elem 'self' ${token}`));
  assert.ok(first.headers['content-security-policy'].includes(`style-src-elem 'self' ${token}`));

  // Legacy GBK campus pages (e.g. zhjw) must preserve raw non-UTF-8 bytes bit-for-bit.
  const gbkPrefix = Buffer.from('<!doctype html><html><head><meta charset="gbk"></head><body>', 'ascii');
  const gbkPayload = Buffer.from([0xb2, 0xe2, 0xca, 0xd4, 0xc7, 0xe5, 0xbb, 0xaa]); // "测试清华" in GBK
  const gbkSuffix = Buffer.from('</body></html>', 'ascii');
  const gbkDoc = Buffer.concat([gbkPrefix, gbkPayload, gbkSuffix]);
  const gbkPatched = injectTakeoverBanner(gbkDoc, {
    host: 'zhjw.cic.tsinghua.edu.cn',
    mode: 'always',
    headers: { 'content-type': 'text/html; charset=gbk' },
  });
  assert.ok(gbkPatched);
  assert.notEqual(gbkPatched.body.indexOf(gbkPayload), -1, 'GBK payload bytes must remain untouched');
  assert.match(gbkPatched.body.toString('latin1'), /var m="always"/);
  assert.match(gbkPatched.body.toString('latin1'), /class="dot"/);

  // Meta-refresh SSO bounce shells must not be injected.
  const bounce = Buffer.from('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=https://learn.tsinghua.edu.cn/">', 'utf8');
  assert.equal(injectTakeoverBanner(bounce, { host: 'learn.tsinghua.edu.cn', mode: 'always', headers: {} }), null);
});

test('createCampusGateway injects takeover banner according to live bannerMode and skips non-documents', async () => {
  let mode = 'first';
  const token = 'a'.repeat(40);
  const authHeader = `Basic ${Buffer.from(`onethu:${token}`).toString('base64')}`;
  const sampleHtml = '<!doctype html><html><head><title>Portal</title></head><body><h1>Campus</h1></body></html>';
  const gateway = createCampusGateway({
    allowedOrigins: ['http://zhjw.cic.tsinghua.edu.cn'],
    token,
    bannerMode: () => mode,
    session: {
      epoch: () => 1,
      assertCurrent: () => {},
      async request(url) {
        if (url.endsWith('/api/data')) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(sampleHtml, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    },
  });
  const endpoint = await gateway.listen();
  const proxyGet = (path, headers) => new Promise((resolve, reject) => {
    const req = http.request({
      host: endpoint.host,
      port: endpoint.port,
      method: 'GET',
      path: `http://zhjw.cic.tsinghua.edu.cn${path}`,
      headers: {
        Host: 'zhjw.cic.tsinghua.edu.cn',
        'Proxy-Authorization': authHeader,
        'Sec-Fetch-Site': 'none',
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    const firstDoc = await proxyGet('/', { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' });
    assert.equal(firstDoc.status, 200);
    assert.match(firstDoc.body, /__onethu-gw-host__/);
    assert.match(firstDoc.body, /var m="first"/);

    mode = 'always';
    const alwaysDoc = await proxyGet('/', { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' });
    assert.match(alwaysDoc.body, /var m="always"/);

    const iframeDoc = await proxyGet('/', { 'Sec-Fetch-Dest': 'iframe', Accept: 'text/html' });
    assert.equal(iframeDoc.body, sampleHtml);

    const jsonApi = await proxyGet('/api/data', { 'Sec-Fetch-Dest': 'empty', Accept: 'application/json' });
    assert.equal(jsonApi.body, '{"ok":true}');

    mode = 'off';
    const offDoc = await proxyGet('/', { 'Sec-Fetch-Dest': 'document', Accept: 'text/html' });
    assert.equal(offDoc.body, sampleHtml);
  } finally {
    await gateway.close();
  }
});

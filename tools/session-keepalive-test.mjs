import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createSessionKeepalive } from '../apps/desktop/src/lib/reload.ts';

function fixture(overrides = {}) {
  const account = { username: 'test-account', fingerprint: 'test-device', state: 'ready' };
  const calls = [];
  let time = 100_000;
  const check = createSessionKeepalive({
    account: () => account,
    loginPending: () => false,
    ensure: async () => { calls.push('ensure'); return true; },
    persist: async () => { calls.push('persist'); },
    publish: async () => { calls.push('publish'); },
    now: () => time,
    ...overrides,
  });
  return { account, calls, check, advance: ms => { time += ms; } };
}

test('a verified keepalive persists and publishes the same account', async () => {
  const f = fixture();
  assert.equal(await f.check(), true);
  assert.deepEqual(f.calls, ['ensure', 'persist', 'publish']);
});

test('gateway readiness waits for strict publication and propagates a failed handoff', async () => {
  let release;
  const pending = fixture({ publish: () => new Promise(resolve => { release = resolve; }) });
  let acknowledged = false;
  const checking = pending.check().then(value => { acknowledged = value; });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(acknowledged, false);
  release();
  await checking;
  assert.equal(acknowledged, true);
  const failed = fixture({ publish: async () => { throw new Error('handoff unavailable'); } });
  await assert.rejects(failed.check(), /handoff unavailable/);
});

test('timer and foreground events join one in-flight check', async () => {
  let complete;
  const f = fixture({ ensure: () => new Promise(resolve => { complete = resolve; }) });
  const first = f.check();
  assert.equal(f.check(), first);
  complete(true);
  assert.equal(await first, true);
  assert.deepEqual(f.calls, ['persist', 'publish']);
});

test('foreground event bursts are throttled while a later wake-up checks again', async () => {
  const f = fixture();
  await f.check();
  assert.equal(await f.check(), false);
  f.advance(15_000);
  assert.equal(await f.check(), true);
  assert.equal(f.calls.filter(call => call === 'ensure').length, 2);
});

test('an unverified session cannot be persisted or promoted to ready', async () => {
  const f = fixture({ ensure: async () => false });
  assert.equal(await f.check(), false);
  assert.deepEqual(f.calls, []);
  f.account.state = 'idle';
  assert.equal(await f.check(), false);
  assert.equal(f.account.state, 'idle');
});

test('interactive two-factor authentication is left alone', async () => {
  const f = fixture({ loginPending: () => true });
  assert.equal(await f.check(), false);
  assert.deepEqual(f.calls, []);
});

test('an account switch retires the old probe before persistence', async () => {
  let complete;
  const f = fixture({ ensure: () => new Promise(resolve => { complete = resolve; }) });
  const checking = f.check();
  f.account.username = 'another-account';
  complete(true);
  assert.equal(await checking, false);
  assert.deepEqual(f.calls, []);
});

test('logout during persistence prevents publication', async () => {
  let finish;
  const f = fixture({ persist: () => new Promise(resolve => { finish = resolve; }) });
  const checking = f.check();
  await Promise.resolve();
  f.account.state = 'idle';
  finish();
  assert.equal(await checking, false);
  assert.deepEqual(f.calls, ['ensure']);
});

test('a failed probe can be retried after the cooldown', async () => {
  let fail = true;
  const f = fixture({ ensure: async () => { if (fail) throw new Error('network unavailable'); return true; } });
  await assert.rejects(f.check(), /network unavailable/);
  fail = false;
  f.advance(15_000);
  assert.equal(await f.check(), true);
  assert.deepEqual(f.calls, ['persist', 'publish']);
});

test('the main-window installer covers desktop and mobile foreground events', async () => {
  const source = await readFile(new URL('../apps/desktop/src/lib/reload.ts', import.meta.url), 'utf8');
  for (const event of ['visibilitychange', 'focus', 'pageshow', 'online']) {
    assert(source.includes(`addEventListener("${event}", tick)`));
  }
  assert(source.includes('if (keepaliveInstalled) return;'));
  assert(source.includes('ensure: infoLib.libEnsureSession'));
  assert(source.includes('ensure: () => clients.learn.resume()'));
  assert.match(source, /await checkInfo\(\)[\s\S]*?KEEPALIVE verified and published[\s\S]*?checkLearn\(\)/);
  assert(source.includes('document.visibilityState === "hidden" && !shared.usesSharedRuntime()'));
  assert(source.includes('shared.usesSharedRuntime() ? clients.publishUniversitySessionForGateway() : clients.publishUniversitySession()'));
});

test('an unavailable Info probe or failed gateway handoff still checks Learn', async () => {
  const raw = await readFile(new URL('../apps/desktop/src/lib/reload.ts', import.meta.url), 'utf8');
  const source = raw.replaceAll('export ', '')
    .replaceAll('import("./clients.js")', 'Promise.resolve(clients)')
    .replaceAll('import("./infoLib.js")', 'Promise.resolve(infoLib)')
    .replaceAll('import("./sharedRuntime.js")', 'Promise.resolve(shared)');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const stage of ['probe', 'handoff']) {
    const calls = [];
    let complete;
    const learned = new Promise(resolve => { complete = resolve; });
    const error = Object.assign(new Error('fixture unavailable'), { code: 'AUTH_PROBE_UNAVAILABLE' });
    const clients = {
      session: { username: 'fixture', fingerprint: 'test-device', state: 'ready' },
      persist: async () => { calls.push('persist'); },
      publishUniversitySessionForGateway: async () => { throw error; },
      publishUniversitySession: async () => { calls.push('learn-publish'); complete(); },
      learn: { resume: async () => { calls.push('learn-probe'); return true; } },
      logLine: async line => { calls.push(line); },
    };
    const deps = {
      clients, infoLib: { libLoginPending: () => false, libEnsureSession: async () => {
        if (stage === 'probe') throw error;
        return true;
      } },
      shared: { usesSharedRuntime: () => true },
      window: { addEventListener() {} }, document: { addEventListener() {} }, setInterval() {},
    };
    new Function(...Object.keys(deps), `${js};installKeepalive();`)(...Object.values(deps));
    await learned;
    assert(calls.includes('KEEPALIVE info AUTH_PROBE_UNAVAILABLE'));
    assert.deepEqual(calls.slice(-3), ['learn-probe', 'persist', 'learn-publish']);
  }
});

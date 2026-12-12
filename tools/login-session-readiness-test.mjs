/** Production recovery behavior with isolated transports; no school requests. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { LearnClient } from "../packages/core/src/learn/client.ts";

let checks = 0;
async function check(name, run) { await run(); checks++; console.log(`PASS ${name}`); }
const credentials = () => ({ username: "fixture", password: "fixture-only", fingerprint: "fixture" });
for (const [name, hook, html, expected, requests] of [
  ["host rejection never falls back to standalone password login", async () => false, "", false, 0],
  ["host exception never falls back to standalone password login", async () => { throw new Error("offline"); }, "", false, 0],
  ["host success still requires a real learning CSRF", async () => true, '<a href="/do/off/ui/auth/login/form/fixture">登录</a>', false, 1],
  ["host success with a learning session is accepted", async () => true, '<input name="_csrf" value="fixture-csrf">', true, 1],
]) await check(name, async () => {
  const calls = [];
  const client = new LearnClient({ text: async url => { calls.push(url); return html; } });
  client.credentialProvider = credentials;
  client.reloginHook = hook;
  assert.equal(await client.silentRelogin(), expected);
  assert.equal(calls.length, requests);
  assert.ok(calls.every(url => !url.includes("/f/login") && !url.includes("login/check")));
});
await check("standalone clients keep their passwordless fallback", async () => {
  const calls = [];
  const client = new LearnClient({ text: async url => { calls.push(url); return '<input name="_csrf" value="fixture-csrf">'; } });
  assert.equal(await client.silentRelogin(), true);
  assert.ok(calls.some(url => url.includes("/f/login")));
});

function productionFunction(path, name) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration);
  // Replace only the transport/module boundary, retaining the actual function body.
  return declaration.getText(ast).replaceAll('import("../lib/infoLib.js")', "loadInfoLib()").replaceAll('import("./infoLib.js")', "loadInfoLib()");
}
function desktopRecovery({ tokens = [], ensure, roam, read } = {}) {
  const calls = [];
  const session = { state: "ready", username: "fixture-user", fingerprint: "fixture-device" };
  let epoch = 0;
  const learn = new LearnClient({
    text: async raw => {
      const url = new URL(raw);
      const token = url.searchParams.get("_csrf");
      calls.push("course:" + token);
      if (token === "renewed") return JSON.stringify({ resultList: [] });
      throw new Error("HTTP 401");
    },
  });
  learn.applyCsrf("expired");
  const loadInfoLib = async () => ({
    libEnsureSession: async () => { calls.push("university"); return ensure ? ensure() : true; },
    libRoamLearn: async () => { calls.push("roam"); return roam ? roam() : true; },
    libLoginPending: () => false,
  });
  const probeLearnSession = async ({ check }) => {
    calls.push("learn-probe");
    check();
    const csrf = read ? await read() : tokens.shift();
    check();
    return { ready: Boolean(csrf), csrf, page: "fixture", diagnostic: "fixture" };
  };
  const source = productionFunction("apps/desktop/src/lib/clients.ts", "recoverLearnSession");
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const deps = {
    loadInfoLib, learn, session, probeLearnSession,
    nativeSessionEpoch: async () => epoch,
    assertNativeSessionEpoch: async expected => { assert.equal(expected, epoch); },
    nativeFetch: async () => {}, learnHttp: {}, clientLoginRequest: null, resumeGeneration: 0, lastLearnRoamAttempt: null,
    logLine: async line => { calls.push(line); },
  };
  learn.reloginHook = new Function(...Object.keys(deps), `${js};return recoverLearnSession;`)(...Object.values(deps));
  return { learn, calls, session, changeEpoch: () => { epoch++; } };
}
await check("concurrent expired reads reuse verified learning SSO and retry with the new token", async () => {
  const f = desktopRecovery({ tokens: ["renewed"] });
  await Promise.all([f.learn.getCourseList("fixture"), f.learn.getCourseList("fixture")]);
  assert.deepEqual(f.calls, ["course:expired", "course:expired", "learn-probe", "course:renewed", "course:renewed"]);
});
await check("campus recovery rechecks passwordless SSO before a targeted roam", async () => {
  const f = desktopRecovery({ tokens: [null, "renewed"] });
  await f.learn.getCourseList("fixture");
  assert.deepEqual(f.calls, ["course:expired", "learn-probe", "university", "learn-probe", "course:renewed"]);
});
await check("targeted roaming results are verified before replaying a request", async () => {
  const f = desktopRecovery({ tokens: [null, null, "renewed"] });
  await f.learn.getCourseList("fixture");
  assert.deepEqual(f.calls, ["course:expired", "learn-probe", "university", "learn-probe", "roam", "learn-probe", "course:renewed"]);
});
await check("a service failure or 2FA stops silent recovery without another roam", async () => {
  const network = desktopRecovery({ read: async () => { throw Error("HTTP 503"); } });
  await assert.rejects(network.learn.getCourseList("fixture"));
  assert.deepEqual(network.calls, ["course:expired", "learn-probe", "LEARN-RECOVERY UNAVAILABLE"]);
  const challenge = desktopRecovery({ ensure: async () => { throw Object.assign(Error("challenge"), { code: "AUTH_2FA_REQUIRED" }); } });
  await assert.rejects(challenge.learn.getCourseList("fixture"));
  assert.deepEqual(challenge.calls, ["course:expired", "learn-probe", "university", "LEARN-RECOVERY AUTH_2FA_REQUIRED"]);
});
await check("a native account epoch change retires a verified result before publishing it", async () => {
  const f = desktopRecovery({ read: async () => { f.changeEpoch(); return "renewed"; } });
  await assert.rejects(f.learn.getCourseList("fixture"));
  assert.equal(f.learn.csrfToken, null);
  assert(!f.calls.includes("course:renewed"));
});
await check("repeated refresh throttles form roaming but can still reuse live SSO immediately", async () => {
  const f = desktopRecovery({ tokens: [null, null, null, null, "renewed"], roam: () => false });
  await assert.rejects(f.learn.getCourseList("fixture"));
  await assert.rejects(f.learn.getCourseList("fixture"));
  await f.learn.getCourseList("fixture");
  assert.equal(f.calls.filter(call => call === "roam").length, 1);
  assert.equal(f.learn.csrfToken, "renewed");
});
await check("2FA and trusted login share bounded learning-session preparation", async () => {
  const source = readFileSync(new URL("../apps/desktop/src/lib/clients.ts", import.meta.url), "utf8");
  assert.equal((source.match(/await resumeLearnAfterLogin\(\)/g) ?? []).length, 2);
  let resumes = 0, roams = 0;
  const learn = { applyCsrf() {} };
  const probeLearnSession = async () => ({ready:++resumes===2,csrf:"fixture",page:"fixture",diagnostic:"fixture"});
  const loadInfoLib = async () => ({ libRoamLearn: async () => { roams++; return true; } });
  const code = productionFunction("apps/desktop/src/lib/clients.ts", "resumeLearnAfterLogin");
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const prepare = new Function("loadInfoLib", "learn", "logLine", "probeLearnSession", "nativeFetch", "learnHttp", "resumeGeneration", `${js};return resumeLearnAfterLogin;`)(loadInfoLib, learn, async () => {}, probeLearnSession, async()=>{}, {}, 0);
  await prepare();
  assert.deepEqual([resumes, roams], [2, 1]);
});
console.log(`login-session-readiness-test: ${checks} checks passed`);

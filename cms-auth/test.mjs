// Tests for worker.js, with GitHub's replies faked. Run from the repository root: node --test cms-auth/
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import worker from './worker.js';

const SITE = 'https://morgangroup-jic.github.io';
const BASE = 'https://morgan-group-website-login.example.workers.dev';
const env = {
  GITHUB_CLIENT_ID: 'Iv23test',
  GITHUB_CLIENT_SECRET: 'test-secret',
  ALLOWED_ORG: 'MorganGroup-JIC',
  ALLOWED_ORIGINS: SITE,
};

// Fake GitHub: each test sets what the token and membership endpoints answer, and calls are recorded
let calls, github;
beforeEach(() => {
  calls = [];
  github = {
    token: { access_token: 'ghu_good', refresh_token: 'ghr_good', expires_in: 28800 },
    membership: { status: 200, body: { state: 'active', role: 'member' } },
  };
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    if (String(url) === 'https://github.com/login/oauth/access_token') return Response.json(github.token);
    if (String(url).startsWith('https://api.github.com/user/memberships/orgs/')) {
      return Response.json(github.membership.body, { status: github.membership.status });
    }
    if (String(url).startsWith('https://api.github.com/applications/')) return new Response(null, { status: 204 });
    throw new Error(`unexpected fetch ${url}`);
  };
});

const get = (path, headers = {}) => worker.fetch(new Request(BASE + path, { headers }), env);

/** Start a sign-in and come back from GitHub with the given code, as the browser would. */
const signIn = async (code = 'abc') => {
  const start = await get('/auth?provider=github&site_id=morgangroup-jic.github.io');
  const state = new URL(start.headers.get('Location')).searchParams.get('state');
  const cookie = start.headers.get('Set-Cookie').split(';')[0];
  return get(`/callback?code=${code}&state=${state}`, { Cookie: cookie });
};

/** Run the popup page's script with a fake opener; `answerFrom` is the origin that answers the handshake. */
const runPopup = async (res, answerFrom) => {
  const html = await res.text();
  const script = html.match(/<script nonce="[0-9a-f]+">([\s\S]*?)<\/script>/)[1];
  const posted = [];
  let listener;
  const msg = { textContent: '' };
  vm.runInNewContext(script, {
    window: { opener: { postMessage: (data, target) => posted.push({ data, target }) }, addEventListener: (_t, fn) => { listener = fn; } },
    document: { getElementById: () => msg },
  });
  assert.deepEqual(posted.shift(), { data: 'authorizing:github', target: '*' }, 'announces itself first');
  listener({ data: 'authorizing:github', origin: answerFrom });
  return posted;
};

test('/auth sends the person to GitHub with a one-off state, also kept in a cookie', async () => {
  const res = await get('/auth?provider=github&site_id=morgangroup-jic.github.io');
  assert.equal(res.status, 302);
  const to = new URL(res.headers.get('Location'));
  assert.equal(to.origin + to.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(to.searchParams.get('client_id'), 'Iv23test');
  assert.equal(to.searchParams.get('allow_signup'), 'false');
  assert.match(to.searchParams.get('state'), /^[0-9a-f]{32}$/);
  const cookie = res.headers.get('Set-Cookie');
  assert.ok(cookie.startsWith(`__Host-editor-sign-in=${to.searchParams.get('state')};`));
  for (const attr of ['HttpOnly', 'Secure', 'Path=/', 'SameSite=Lax', 'Max-Age=600']) assert.ok(cookie.includes(attr), attr);
});

test('/auth refuses other Git services and a missing secret', async () => {
  assert.match(await (await get('/auth?provider=gitlab')).text(), /UNSUPPORTED_BACKEND/);
  const res = await worker.fetch(new Request(`${BASE}/auth?provider=github`), { ...env, GITHUB_CLIENT_SECRET: '' });
  assert.match(await res.text(), /MISCONFIGURED_CLIENT/);
});

test('/callback without the matching state cookie is refused before contacting GitHub', async () => {
  assert.match(await (await get('/callback?code=abc&state=' + 'a'.repeat(32))).text(), /CSRF_DETECTED/);
  const wrong = await get('/callback?code=abc&state=' + 'a'.repeat(32), { Cookie: '__Host-editor-sign-in=' + 'b'.repeat(32) });
  assert.match(await wrong.text(), /CSRF_DETECTED/);
  assert.match(await (await get('/callback?state=abc')).text(), /AUTH_CODE_REQUEST_FAILED/);
  assert.equal(calls.length, 0);
});

test('a member signs in: the token goes to the website, and to no other site', async () => {
  const res = await signIn();
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.match(res.headers.get('Set-Cookie'), /Max-Age=0/, 'state cookie cleared');
  assert.match(res.headers.get('Content-Security-Policy'), /script-src 'nonce-[0-9a-f]+'/);

  const tokenCall = calls.find((c) => c.url.endsWith('/access_token'));
  assert.deepEqual(JSON.parse(tokenCall.body), { code: 'abc', client_id: 'Iv23test', client_secret: 'test-secret' });
  const check = calls.find((c) => c.url.includes('/memberships/'));
  assert.equal(check.url, 'https://api.github.com/user/memberships/orgs/MorganGroup-JIC');
  assert.equal(check.headers.Authorization, 'Bearer ghu_good');
  assert.ok(check.headers['User-Agent'], 'GitHub requires a User-Agent');

  const toSite = await runPopup(res.clone(), SITE);
  assert.equal(toSite.length, 1);
  assert.equal(toSite[0].target, SITE);
  assert.ok(toSite[0].data.startsWith('authorization:github:success:'));
  assert.deepEqual(JSON.parse(toSite[0].data.slice('authorization:github:success:'.length)), {
    provider: 'github', token: 'ghu_good', refreshToken: 'ghr_good',
  });

  assert.deepEqual(await runPopup(await signIn(), 'https://evil.example'), [], 'no token for another site');
  assert.deepEqual(await runPopup(await signIn(), 'http://localhost:8080'), [], 'nor for a local page');
});

test('a non-member is turned away, and their new token is revoked and never sent', async () => {
  github.membership = { status: 404, body: { message: 'Not Found' } };
  const res = await signIn();
  const html = await res.clone().text();
  assert.ok(!html.includes('ghu_good'), 'token not in the page');
  assert.match(html, /Only members of the MorganGroup-JIC organisation/);
  const revoke = calls.find((c) => c.method === 'DELETE');
  assert.equal(revoke.url, 'https://api.github.com/applications/Iv23test/token');
  assert.equal(revoke.headers.Authorization, 'Basic ' + btoa('Iv23test:test-secret'));
  assert.deepEqual(JSON.parse(revoke.body), { access_token: 'ghu_good' });
  const [posted] = await runPopup(res, SITE);
  assert.ok(posted.data.startsWith('authorization:github:error:'));
  assert.equal(JSON.parse(posted.data.slice('authorization:github:error:'.length)).errorCode, 'NOT_ORG_MEMBER');
});

test('a pending invitation, or GitHub refusing the check, also stops the sign-in', async () => {
  github.membership = { status: 200, body: { state: 'pending' } };
  assert.match(await (await signIn()).text(), /INVITATION_PENDING/);
  github.membership = { status: 403, body: { message: 'Resource not accessible by integration' } };
  const html = await (await signIn()).text();
  assert.match(html, /MEMBERSHIP_CHECK_FAILED/);
  assert.ok(!html.includes('ghu_good'));
});

test('an error from GitHub is shown, safely escaped', async () => {
  github.token = { error: 'bad_verification_code', error_description: '</script><script>alert(1)</script>' };
  const html = await (await signIn()).text();
  assert.ok(!html.includes('<script>alert(1)'), 'no injected script');
  assert.match(html, /&lt;\/script&gt;/, 'shown as text');
  assert.equal(calls.filter((c) => c.url.includes('/memberships/')).length, 0);
});

test('token renewal: only from the website, and membership is checked again', async () => {
  const refresh = (origin, body = { grant_type: 'refresh_token', refresh_token: 'ghr_good' }) =>
    worker.fetch(new Request(`${BASE}/auth`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }), env);

  const pre = await worker.fetch(new Request(`${BASE}/auth`, { method: 'OPTIONS', headers: { Origin: SITE } }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), SITE);
  const preEvil = await worker.fetch(new Request(`${BASE}/auth`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env);
  assert.equal(preEvil.headers.get('Access-Control-Allow-Origin'), null);

  github.token = { access_token: 'ghu_new', refresh_token: 'ghr_new', expires_in: 28800 };
  const ok = await refresh(SITE);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), SITE);
  assert.equal((await ok.json()).access_token, 'ghu_new');
  assert.deepEqual(JSON.parse(calls.find((c) => c.url.endsWith('/access_token')).body), {
    grant_type: 'refresh_token', refresh_token: 'ghr_good', client_id: 'Iv23test', client_secret: 'test-secret',
  });

  assert.equal((await refresh('https://evil.example')).status, 403);
  assert.equal((await refresh(SITE, { grant_type: 'password' })).status, 400);

  calls = [];
  github.membership = { status: 404, body: {} };
  const removed = await refresh(SITE);
  assert.equal(removed.status, 403);
  const body = await removed.json();
  assert.equal(body.error, 'access_denied');
  assert.ok(!JSON.stringify(body).includes('ghu_new'));
  assert.ok(calls.some((c) => c.method === 'DELETE'), 'renewed token revoked');
});

test('anything else is a 404', async () => {
  assert.equal((await get('/')).status, 404);
  assert.equal((await worker.fetch(new Request(`${BASE}/callback`, { method: 'POST' }), env)).status, 404);
});

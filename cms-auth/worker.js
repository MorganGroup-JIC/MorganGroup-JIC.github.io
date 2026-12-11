/**
 * Sign-in service for the Morgan Group website editor (Sveltia CMS at
 * https://morgangroup-jic.github.io/admin/), run on Cloudflare Workers.
 *
 * "Sign In with GitHub" in the editor opens this service in a popup, which sends the person to
 * GitHub to approve the lab's GitHub App. When GitHub sends them back, the service:
 *   1. swaps GitHub's one-time code for their access token. This needs the app's client secret,
 *      which is why a service is needed at all: a public web page can't keep a secret;
 *   2. checks they are a member of the MorganGroup-JIC organisation, and turns them away if not;
 *   3. hands the token to the editor page, and to no other site.
 * GitHub still limits what the token can do: the app is installed on the website repository only,
 * and only people with write access to that repository can save changes.
 *
 * Tokens from a GitHub App expire after 8 hours. The editor renews them through this service
 * (POST /auth), and membership is checked again each time, so someone who leaves the organisation
 * loses access within a working day.
 *
 * It speaks the same protocol as Sveltia CMS Authenticator (https://github.com/sveltia/sveltia-cms-auth).
 *
 * Settings (wrangler.toml, or Settings > Variables and secrets in the Cloudflare dashboard):
 *   GITHUB_CLIENT_ID      the GitHub App's client ID (secret)
 *   GITHUB_CLIENT_SECRET  the GitHub App's client secret (secret; never commit it)
 *   ALLOWED_ORG           organisation whose members may sign in
 *   ALLOWED_ORIGINS       sites that may receive a token, comma-separated, e.g. https://morgangroup-jic.github.io
 */

const PROVIDER = 'github';
const STATE_COOKIE = '__Host-editor-sign-in';
const USER_AGENT = 'morgan-group-website-login';

/** Messages shown on the editor's sign-in screen, by error code. */
const MESSAGES = {
  UNSUPPORTED_BACKEND: 'This sign-in service only works with GitHub.',
  MISCONFIGURED_CLIENT: 'The sign-in service is not set up yet: its GitHub App client ID or secret is missing.',
  AUTH_CODE_REQUEST_FAILED: 'GitHub did not complete the sign-in. Please try again.',
  CSRF_DETECTED: 'The sign-in took too long or was started elsewhere. Please try again.',
  TOKEN_REQUEST_FAILED: 'Could not reach GitHub to finish signing in. Please try again later.',
  MALFORMED_RESPONSE: 'GitHub sent an unexpected reply. Please try again later.',
  NOT_ORG_MEMBER: 'Only members of the {org} organisation on GitHub can edit this website.',
  INVITATION_PENDING: 'You have been invited to the {org} organisation on GitHub. Accept the invitation (check your email or github.com/{org}), then sign in again.',
  MEMBERSHIP_CHECK_FAILED: 'GitHub would not confirm your membership of {org}, so the sign-in was stopped. If you are a member, ask an organisation owner to check that the sign-in app can read members (see the website README).',
};

const settings = (env) => ({
  clientId: env.GITHUB_CLIENT_ID,
  clientSecret: env.GITHUB_CLIENT_SECRET,
  org: env.ALLOWED_ORG || 'MorganGroup-JIC',
  origins: (env.ALLOWED_ORIGINS || 'https://morgangroup-jic.github.io')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
});

const message = (code, org) => MESSAGES[code].replaceAll('{org}', org);

/** JSON for an inline script: `<` is escaped so the data can never close the script element. */
const toScript = (value) => JSON.stringify(value ?? null).replaceAll('<', '\\u003c');

const escapeHTML = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * The page GitHub's redirect lands on, inside the editor's popup. It passes the result to the
 * window that opened it, after the usual handshake: it announces itself, the editor answers, and
 * the answer's origin (set by the browser, so it can't be faked) says which site opened the popup.
 * A token only goes to an allowed site; an error carries no secret, so it goes to whoever asked.
 */
const resultPage = ({ token, refreshToken, error, errorCode }, cfg) => {
  const ok = !error;
  const content = ok ? { provider: PROVIDER, token, refreshToken } : { provider: PROVIDER, error, errorCode };
  const result = `authorization:${PROVIDER}:${ok ? 'success' : 'error'}:${JSON.stringify(content)}`;
  const nonce = crypto.randomUUID().replaceAll('-', '');
  const text = ok ? 'Signing in…' : error;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Website editor sign-in</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#101216;color:#e6e8ec;margin:40px;max-width:520px}</style>
</head><body><p id="msg">${escapeHTML(text)}</p>
<script nonce="${nonce}">
(() => {
  const handshake = ${toScript(`authorizing:${PROVIDER}`)};
  const result = ${toScript(result)};
  const hasToken = ${toScript(ok)};
  const allowed = ${toScript(cfg.origins)};
  if (!window.opener) {
    document.getElementById('msg').textContent = 'Open the website editor and sign in from there.';
    return;
  }
  window.addEventListener('message', ({ data, origin }) => {
    if (data !== handshake) return;
    if (hasToken && !allowed.includes(origin)) return;
    window.opener.postMessage(result, origin);
  });
  window.opener.postMessage(handshake, '*');
})();
</script></body></html>`;

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
      'Set-Cookie': `${STATE_COOKIE}=; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=0`,
    },
  });
};

const errorPage = (code, cfg) => resultPage({ error: message(code, cfg.org), errorCode: code }, cfg);

/** Ask GitHub for a token, with the app's credentials added. Returns the parsed reply, or an error code. */
const requestToken = async (params, cfg) => {
  let res;
  try {
    res = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body: JSON.stringify({ ...params, client_id: cfg.clientId, client_secret: cfg.clientSecret }),
    });
  } catch {
    return { code: 'TOKEN_REQUEST_FAILED' };
  }
  let body;
  try {
    body = await res.json();
  } catch {
    return { code: 'MALFORMED_RESPONSE' };
  }
  if (!body || (!body.access_token && !body.error)) return { code: 'MALFORMED_RESPONSE' };
  return { body };
};

/** Is the token's owner an active member of the organisation? Returns an error code, or null if they are. */
const checkMembership = async (token, cfg) => {
  let res;
  try {
    res = await fetch(`https://api.github.com/user/memberships/orgs/${encodeURIComponent(cfg.org)}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': USER_AGENT,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch {
    return 'MEMBERSHIP_CHECK_FAILED';
  }
  if (res.status === 404) return 'NOT_ORG_MEMBER'; // GitHub's answer for someone outside the organisation
  if (!res.ok) return 'MEMBERSHIP_CHECK_FAILED';
  const body = await res.json().catch(() => null);
  if (body?.state === 'active') return null;
  if (body?.state === 'pending') return 'INVITATION_PENDING';
  return 'NOT_ORG_MEMBER';
};

/** Cancel a token we won't hand over, so it doesn't linger on the person's account. Best effort. */
const revokeToken = async (token, cfg) => {
  try {
    await fetch(`https://api.github.com/applications/${encodeURIComponent(cfg.clientId)}/token`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Basic ${btoa(`${cfg.clientId}:${cfg.clientSecret}`)}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ access_token: token }),
    });
  } catch {
    // The token is never sent anywhere, so a failed revocation only leaves it unused
  }
};

/** GET /auth: the start of sign-in. Sends the person to GitHub, with a one-off state value. */
const handleAuth = (request, cfg) => {
  const provider = new URL(request.url).searchParams.get('provider');
  if (provider !== PROVIDER) return errorPage('UNSUPPORTED_BACKEND', cfg);
  if (!cfg.clientId || !cfg.clientSecret) return errorPage('MISCONFIGURED_CLIENT', cfg);

  const state = crypto.randomUUID().replaceAll('-', '');
  const params = new URLSearchParams({ client_id: cfg.clientId, state, allow_signup: 'false' });
  return new Response(null, {
    status: 302,
    headers: {
      Location: `https://github.com/login/oauth/authorize?${params}`,
      'Cache-Control': 'no-store',
      // Lax, so the browser sends it back when GitHub redirects here; expires in 10 minutes
      'Set-Cookie': `${STATE_COOKIE}=${state}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=600`,
    },
  });
};

/** GET /callback: GitHub sends the person back here with a one-time code. */
const handleCallback = async (request, cfg) => {
  const params = new URL(request.url).searchParams;
  const code = params.get('code');
  const state = params.get('state');
  const cookie = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${STATE_COOKIE}=([0-9a-f]{32})(?:;|$)`));

  if (!code || !state) return errorPage('AUTH_CODE_REQUEST_FAILED', cfg);
  if (!cookie || cookie[1] !== state) return errorPage('CSRF_DETECTED', cfg);
  if (!cfg.clientId || !cfg.clientSecret) return errorPage('MISCONFIGURED_CLIENT', cfg);

  const { body, code: failure } = await requestToken({ code }, cfg);
  if (failure) return errorPage(failure, cfg);
  if (body.error) return resultPage({ error: body.error_description || body.error, errorCode: 'AUTH_CODE_REQUEST_FAILED' }, cfg);

  const refusal = await checkMembership(body.access_token, cfg);
  if (refusal) {
    await revokeToken(body.access_token, cfg);
    return errorPage(refusal, cfg);
  }
  return resultPage({ token: body.access_token, refreshToken: body.refresh_token }, cfg);
};

/** CORS headers for the editor's token-renewal request, only for an allowed site. */
const corsHeaders = (request, cfg) => {
  const origin = request.headers.get('Origin');
  if (!origin || !cfg.origins.includes(origin)) return null;
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST',
    'Access-Control-Allow-Headers': 'Accept, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
};

const json = (body, status, headers = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

/** POST /auth: the editor renews an expired token. Membership is checked again before handing it over. */
const handleRefresh = async (request, cfg) => {
  const cors = corsHeaders(request, cfg);
  if (!cors) return json({ error: 'unsupported_origin' }, 403);

  const params = await request.json().catch(() => null);
  const refreshToken = params?.refresh_token;
  if (params?.grant_type !== 'refresh_token' || typeof refreshToken !== 'string' || !refreshToken) {
    return json({ error: 'invalid_request' }, 400, cors);
  }
  if (!cfg.clientId || !cfg.clientSecret) return json({ error: 'misconfigured_client' }, 500, cors);

  const { body, code: failure } = await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken }, cfg);
  if (failure) return json({ error: 'token_request_failed' }, 502, cors);
  // GitHub reports a bad or expired refresh token as an `error` in a 200 reply; the editor handles it
  if (body.error) return json(body, 200, cors);

  const refusal = await checkMembership(body.access_token, cfg);
  if (refusal) {
    await revokeToken(body.access_token, cfg);
    return json({ error: 'access_denied', error_description: message(refusal, cfg.org) }, 403, cors);
  }
  return json(body, 200, cors);
};

export default {
  async fetch(request, env) {
    const cfg = settings(env);
    const { pathname } = new URL(request.url);
    const { method } = request;

    if (method === 'GET' && (pathname === '/auth' || pathname === '/oauth/authorize')) return handleAuth(request, cfg);
    if (method === 'GET' && (pathname === '/callback' || pathname === '/oauth/redirect')) return handleCallback(request, cfg);
    if (pathname === '/auth' || pathname === '/oauth/access_token') {
      if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, cfg) || {} });
      if (method === 'POST') return handleRefresh(request, cfg);
    }
    return new Response('Sign-in service for the Morgan Group website editor.\n', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  },
};

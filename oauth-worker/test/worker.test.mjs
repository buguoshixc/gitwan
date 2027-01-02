import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const WORKER_ORIGIN = 'https://oauth.gitwan.workers.dev';
const DEFAULT_ORIGIN = 'https://buguoshixc.github.io';
const VALID_CODE = 'valid_code_123';
const VALID_REDIRECT = `${DEFAULT_ORIGIN}/gitwan/`;
const VALID_DEVICE_CODE = 'device_code_valid_123';
const originalFetch = globalThis.fetch;

function baseEnv(overrides = {}) {
  return {
    GITHUB_CLIENT_ID: 'Ov23liTestClientId',
    GITHUB_CLIENT_SECRET: 'test-client-secret',
    ALLOWED_ORIGINS: DEFAULT_ORIGIN,
    ALLOW_LOCAL_DEV: 'false',
    RATE_LIMIT_PER_MINUTE: '0',
    ...overrides,
  };
}

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makePostRequest(
  path,
  {
    origin = DEFAULT_ORIGIN,
    body = '{}',
    headers = {},
    ip,
  } = {},
) {
  const reqHeaders = new Headers({
    'Content-Type': 'application/json',
    ...headers,
  });
  if (origin !== null) {
    reqHeaders.set('Origin', origin);
  }
  if (ip) {
    reqHeaders.set('CF-Connecting-IP', ip);
  }
  return new Request(`${WORKER_ORIGIN}${path}`, {
    method: 'POST',
    headers: reqHeaders,
    body,
  });
}

function makeExchangeRequest({
  origin = DEFAULT_ORIGIN,
  body = JSON.stringify({ code: VALID_CODE, redirect_uri: VALID_REDIRECT }),
  headers = {},
  ip,
} = {}) {
  return makePostRequest('/api/github/exchange', { origin, body, headers, ip });
}

function makeDeviceCodeRequest({
  origin = DEFAULT_ORIGIN,
  body = JSON.stringify({}),
  headers = {},
  ip,
} = {}) {
  return makePostRequest('/api/github/device/code', { origin, body, headers, ip });
}

function makeDeviceTokenRequest({
  origin = DEFAULT_ORIGIN,
  body = JSON.stringify({ device_code: VALID_DEVICE_CODE }),
  headers = {},
  ip,
} = {}) {
  return makePostRequest('/api/github/device/token', { origin, body, headers, ip });
}

function assertSecurityHeaders(res) {
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(
    res.headers.get('Content-Security-Policy'),
    "default-src 'none'; frame-ancestors 'none'",
  );
}

async function withCapturedConsole(fn) {
  const original = { log: console.log, warn: console.warn, error: console.error };
  const records = { log: [], warn: [], error: [] };
  console.log = (...args) => records.log.push(args.map(String).join(' '));
  console.warn = (...args) => records.warn.push(args.map(String).join(' '));
  console.error = (...args) => records.error.push(args.map(String).join(' '));
  try {
    await fn(records);
  } finally {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  }
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('OPTIONS preflight', () => {
  it('returns 204 with CORS and security headers for an allowed origin', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
      method: 'OPTIONS',
      headers: { Origin: DEFAULT_ORIGIN },
    });
    const res = await worker.fetch(req, baseEnv());

    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assert.equal(res.headers.get('Access-Control-Allow-Methods'), 'GET, HEAD, POST, OPTIONS');
    assert.equal(res.headers.get('Access-Control-Allow-Headers'), 'Content-Type, Accept');
    assert.equal(res.headers.get('Access-Control-Max-Age'), '86400');
    assert.equal(res.headers.get('Vary'), 'Origin');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assertSecurityHeaders(res);
  });

  it('returns 403 with security headers for a disallowed origin', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    const res = await worker.fetch(req, baseEnv());

    assert.equal(res.status, 403);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(res.headers.get('Vary'), 'Origin');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assertSecurityHeaders(res);
  });

  it('returns 403 when Origin header is missing', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
      method: 'OPTIONS',
    });
    const res = await worker.fetch(req, baseEnv());

    assert.equal(res.status, 403);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assertSecurityHeaders(res);
  });

  it('normalizes trailing slashes in both Origin and ALLOWED_ORIGINS', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://custom.example.com///' },
    });
    const res = await worker.fetch(
      req,
      baseEnv({ ALLOWED_ORIGINS: 'https://custom.example.com/' }),
    );

    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://custom.example.com');
  });

  it('allows local dev origins only when ALLOW_LOCAL_DEV=true', async () => {
    for (const localOrigin of [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:4173',
      'http://127.0.0.1:4173',
    ]) {
      const deniedRes = await worker.fetch(
        new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
          method: 'OPTIONS',
          headers: { Origin: localOrigin },
        }),
        baseEnv({ ALLOW_LOCAL_DEV: 'false' }),
      );
      assert.equal(deniedRes.status, 403);

      const allowedRes = await worker.fetch(
        new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
          method: 'OPTIONS',
          headers: { Origin: localOrigin },
        }),
        baseEnv({ ALLOW_LOCAL_DEV: 'true' }),
      );
      assert.equal(allowedRes.status, 204);
      assert.equal(allowedRes.headers.get('Access-Control-Allow-Origin'), localOrigin);
    }
  });
});

describe('GET /health and GET /api/github/config', () => {
  it('returns service status and security headers on GET /health', async () => {
    const req = new Request(`${WORKER_ORIGIN}/health`, {
      method: 'GET',
      headers: { Origin: DEFAULT_ORIGIN },
    });
    const res = await worker.fetch(req, baseEnv());
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('Vary'), 'Origin');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assertSecurityHeaders(res);
    assert.deepEqual(data, {
      ok: true,
      service: 'gitwan-oauth-worker',
      clientIdConfigured: true,
      secretConfigured: true,
      clientId: 'Ov23liTestClientId',
    });
  });

  it('reports missing config cleanly on GET /health without CORS for disallowed origin', async () => {
    const req = new Request(`${WORKER_ORIGIN}/health`, { method: 'GET' });
    const res = await worker.fetch(req, {});
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assertSecurityHeaders(res);
    assert.deepEqual(data, {
      ok: true,
      service: 'gitwan-oauth-worker',
      clientIdConfigured: false,
      secretConfigured: false,
      clientId: '',
    });
  });

  it('returns config flags on GET /api/github/config', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/config`, {
      method: 'GET',
      headers: { Origin: DEFAULT_ORIGIN },
    });
    const res = await worker.fetch(req, baseEnv());
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('Vary'), 'Origin');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assertSecurityHeaders(res);
    assert.deepEqual(data, {
      ok: true,
      clientId: 'Ov23liTestClientId',
      oauthConfigured: true,
      deviceFlowSupported: true,
    });
  });

  it('reports deviceFlowSupported=true and oauthConfigured=false when only clientId is set', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/config`, {
      method: 'GET',
      headers: { Origin: DEFAULT_ORIGIN },
    });
    const res = await worker.fetch(req, baseEnv({ GITHUB_CLIENT_SECRET: '' }));
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(data, {
      ok: true,
      clientId: 'Ov23liTestClientId',
      oauthConfigured: false,
      deviceFlowSupported: true,
    });
  });

  it('reports empty config on GET /api/github/config when unset', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/config`, { method: 'GET' });
    const res = await worker.fetch(req, {});
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assertSecurityHeaders(res);
    assert.deepEqual(data, {
      ok: true,
      clientId: '',
      oauthConfigured: false,
      deviceFlowSupported: false,
    });
  });
});

describe('POST /api/github/exchange', () => {
  it('returns 403 for disallowed origin', async () => {
    const res = await worker.fetch(
      makeExchangeRequest({ origin: 'https://evil.example.com' }),
      baseEnv(),
    );
    const data = await res.json();

    assert.equal(res.status, 403);
    assert.equal(data.error, 'origin_not_allowed');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assertSecurityHeaders(res);
  });

  it('returns 403 for missing origin', async () => {
    const res = await worker.fetch(makeExchangeRequest({ origin: null }), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 403);
    assert.equal(data.error, 'origin_not_allowed');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assertSecurityHeaders(res);
  });

  it('returns 500 when GITHUB_CLIENT_ID or GITHUB_CLIENT_SECRET is missing', async () => {
    for (const overrides of [
      { GITHUB_CLIENT_ID: '' },
      { GITHUB_CLIENT_SECRET: '' },
    ]) {
      const res = await worker.fetch(makeExchangeRequest(), baseEnv(overrides));
      const data = await res.json();

      assert.equal(res.status, 500);
      assert.equal(data.error, 'worker_misconfigured');
      assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
      assertSecurityHeaders(res);
    }
  });

  it('returns 413 when Content-Length header exceeds 8192 bytes', async () => {
    const res = await worker.fetch(
      makeExchangeRequest({
        headers: { 'Content-Length': '8193' },
        body: '{}',
      }),
      baseEnv(),
    );
    const data = await res.json();

    assert.equal(res.status, 413);
    assert.equal(data.error, 'payload_too_large');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
  });

  it('returns 413 when actual body exceeds 8192 ASCII bytes without Content-Length', async () => {
    const oversized = JSON.stringify({
      code: VALID_CODE,
      redirect_uri: `${DEFAULT_ORIGIN}/`,
      pad: 'x'.repeat(8200),
    });
    const res = await worker.fetch(makeExchangeRequest({ body: oversized }), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 413);
    assert.equal(data.error, 'payload_too_large');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  });

  it('returns 413 when multi-byte UTF-8 body exceeds 8192 bytes even with < 8192 characters', async () => {
    // 3000 CJK chars = 9000 UTF-8 bytes (> 8192) while string length is ~3050 (< 8192)
    const multiByteBody = JSON.stringify({
      code: VALID_CODE,
      redirect_uri: `${DEFAULT_ORIGIN}/`,
      pad: '测'.repeat(3000),
    });
    assert.ok(multiByteBody.length < 8192);
    assert.ok(new TextEncoder().encode(multiByteBody).byteLength > 8192);

    const res = await worker.fetch(makeExchangeRequest({ body: multiByteBody }), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 413);
    assert.equal(data.error, 'payload_too_large');
  });

  it('returns 400 on invalid JSON body', async () => {
    const res = await worker.fetch(makeExchangeRequest({ body: '{not-json' }), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 400);
    assert.equal(data.error, 'invalid_json');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  });

  it('returns 400 when code is missing, blank, malformed, or > 256 characters', async () => {
    const badPayloads = [
      { redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: '   ', redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: 12345, redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: 'short', redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: 'bad code!!', redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: 'valid.code12', redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: 'valid/code12', redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: 'a'.repeat(257), redirect_uri: `${DEFAULT_ORIGIN}/` },
    ];
    for (const payload of badPayloads) {
      const res = await worker.fetch(
        makeExchangeRequest({ body: JSON.stringify(payload) }),
        baseEnv(),
      );
      const data = await res.json();
      assert.equal(res.status, 400);
      assert.equal(data.error, 'invalid_code');
    }
  });

  it('accepts valid code lengths of 8 and 256 characters', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });

    for (const code of ['a'.repeat(8), 'A1_-'.repeat(64)]) {
      assert.equal(code.length === 8 || code.length === 256, true);
      const res = await worker.fetch(
        makeExchangeRequest({
          body: JSON.stringify({ code, redirect_uri: VALID_REDIRECT }),
        }),
        baseEnv(),
      );
      assert.equal(res.status, 200);
    }
  });

  it('returns 400 when redirect_uri is missing or not an absolute URL', async () => {
    for (const redirect_uri of ['', '/relative/path', 'not a url']) {
      const res = await worker.fetch(
        makeExchangeRequest({ body: JSON.stringify({ code: VALID_CODE, redirect_uri }) }),
        baseEnv(),
      );
      const data = await res.json();
      assert.equal(res.status, 400);
      assert.equal(data.error, 'invalid_redirect_uri');
    }
  });

  it('returns 400 when redirect_uri is non-HTTPS outside local dev mode', async () => {
    // Non-HTTPS remote origin even if listed in ALLOWED_ORIGINS
    const remoteHttpRes = await worker.fetch(
      makeExchangeRequest({
        origin: 'http://insecure.example.com',
        body: JSON.stringify({
          code: VALID_CODE,
          redirect_uri: 'http://insecure.example.com/callback',
        }),
      }),
      baseEnv({ ALLOWED_ORIGINS: 'http://insecure.example.com', ALLOW_LOCAL_DEV: 'true' }),
    );
    assert.equal(remoteHttpRes.status, 400);
    assert.equal((await remoteHttpRes.json()).error, 'invalid_redirect_uri');

    // Localhost HTTP rejected when ALLOW_LOCAL_DEV is false even if manually in ALLOWED_ORIGINS
    const localDisabledRes = await worker.fetch(
      makeExchangeRequest({
        origin: 'http://localhost:5173',
        body: JSON.stringify({
          code: VALID_CODE,
          redirect_uri: 'http://localhost:5173/callback',
        }),
      }),
      baseEnv({ ALLOWED_ORIGINS: 'http://localhost:5173', ALLOW_LOCAL_DEV: 'false' }),
    );
    assert.equal(localDisabledRes.status, 400);
    assert.equal((await localDisabledRes.json()).error, 'invalid_redirect_uri');
  });

  it('returns 400 on cross-origin redirect_uri mismatch even when both origins are in ALLOWED_ORIGINS', async () => {
    const env = baseEnv({
      ALLOWED_ORIGINS: 'https://app-a.example.com,https://app-b.example.com',
    });
    const res = await worker.fetch(
      makeExchangeRequest({
        origin: 'https://app-a.example.com',
        body: JSON.stringify({
          code: VALID_CODE,
          redirect_uri: 'https://app-b.example.com/callback',
        }),
      }),
      env,
    );
    const data = await res.json();

    assert.equal(res.status, 400);
    assert.equal(data.error, 'redirect_uri_not_allowed');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  });

  it('returns 504 on GitHub fetch TimeoutError and passes an AbortSignal', async () => {
    let receivedSignal = null;
    globalThis.fetch = async (_url, init) => {
      receivedSignal = init?.signal ?? null;
      const err = new DOMException('The operation timed out.', 'TimeoutError');
      throw err;
    };

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.ok(receivedSignal instanceof AbortSignal);
    assert.equal(res.status, 504);
    assert.equal(data.error, 'github_timeout');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
  });

  it('returns 504 on GitHub fetch AbortError', async () => {
    globalThis.fetch = async () => {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    };

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 504);
    assert.equal(data.error, 'github_timeout');
  });

  it('uses AbortController fallback when AbortSignal.timeout is unavailable', async () => {
    const originalTimeout = AbortSignal.timeout;
    let receivedSignal = null;
    try {
      AbortSignal.timeout = undefined;
      globalThis.fetch = async (_url, init) => {
        receivedSignal = init?.signal ?? null;
        return jsonResponse({
          access_token: 'gho_fallback_token',
          token_type: 'bearer',
          scope: 'public_repo',
        });
      };

      const res = await worker.fetch(makeExchangeRequest(), baseEnv());
      const data = await res.json();

      assert.ok(receivedSignal instanceof AbortSignal);
      assert.equal(res.status, 200);
      assert.equal(data.access_token, 'gho_fallback_token');
    } finally {
      AbortSignal.timeout = originalTimeout;
    }
  });

  it('returns 502 on network error reaching GitHub', async () => {
    globalThis.fetch = async () => {
      throw new TypeError('fetch failed');
    };

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 502);
    assert.equal(data.error, 'github_unreachable');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  });

  it('returns 502 bad_upstream_response when GitHub returns a non-JSON response', async () => {
    globalThis.fetch = async () =>
      new Response('<html>503 Service Unavailable</html>', {
        status: 503,
        headers: { 'Content-Type': 'text/html' },
      });

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 502);
    assert.equal(data.error, 'bad_upstream_response');
    assert.match(data.error_description, /503/);
    assertSecurityHeaders(res);
  });

  it('returns 502 bad_upstream_response when GitHub returns JSON array or scalar', async () => {
    for (const payload of ['[]', '"unexpected"', '42', 'null']) {
      globalThis.fetch = async () =>
        new Response(payload, { status: 200, headers: { 'Content-Type': 'application/json' } });

      const res = await worker.fetch(makeExchangeRequest(), baseEnv());
      const data = await res.json();

      assert.equal(res.status, 502);
      assert.equal(data.error, 'bad_upstream_response');
    }
  });

  it('returns 400 when GitHub returns an OAuth error payload on HTTP 200', async () => {
    globalThis.fetch = async () =>
      jsonResponse({
        error: 'bad_verification_code',
        error_description: 'The code passed is incorrect or expired.',
      });

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 400);
    assert.equal(data.error, 'bad_verification_code');
    assert.equal(data.error_description, 'The code passed is incorrect or expired.');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  });

  it('returns 502 when GitHub returns a non-OK JSON error response', async () => {
    globalThis.fetch = async () =>
      jsonResponse(
        {
          error: 'server_error',
          error_description: 'GitHub upstream failure',
        },
        500,
      );

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 502);
    assert.equal(data.error, 'server_error');
  });

  it('exchanges code successfully on happy path and sets security/CORS headers', async () => {
    let capturedUrl = null;
    let capturedInit = null;
    globalThis.fetch = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return jsonResponse({
        access_token: 'gho_secret_token_123',
        token_type: 'bearer',
        scope: 'public_repo,read:user,user:follow',
      });
    };

    const res = await worker.fetch(
      makeExchangeRequest({
        origin: DEFAULT_ORIGIN,
        body: JSON.stringify({
          code: '  valid_code_123  ',
          redirect_uri: `${DEFAULT_ORIGIN}/gitwan/`,
        }),
      }),
      baseEnv(),
    );
    const data = await res.json();

    assert.equal(capturedUrl, 'https://github.com/login/oauth/access_token');
    assert.equal(capturedInit.method, 'POST');
    assert.ok(capturedInit.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(capturedInit.body), {
      client_id: 'Ov23liTestClientId',
      client_secret: 'test-client-secret',
      code: 'valid_code_123',
      redirect_uri: `${DEFAULT_ORIGIN}/gitwan/`,
    });

    assert.equal(res.status, 200);
    assert.deepEqual(data, {
      access_token: 'gho_secret_token_123',
      token_type: 'bearer',
      scope: 'public_repo,read:user,user:follow',
    });
    assert.equal(res.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(res.headers.get('Vary'), 'Origin');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assertSecurityHeaders(res);
  });

  it('forwards positive finite expires_in from GitHub App expiring tokens', async () => {
    globalThis.fetch = async () =>
      jsonResponse({
        access_token: 'gho_expiring_token',
        token_type: 'bearer',
        scope: 'public_repo',
        expires_in: 28800,
        refresh_token: 'ghr_should_not_be_forwarded',
      });

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(data.access_token, 'gho_expiring_token');
    assert.equal(data.expires_in, 28800);
    assert.equal(data.refresh_token, undefined);
  });

  it('omits non-numeric or non-finite expires_in', async () => {
    for (const expires_in of ['28800', null, Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      globalThis.fetch = async () =>
        jsonResponse({
          access_token: 'gho_expiring_token',
          token_type: 'bearer',
          scope: 'public_repo',
          expires_in,
        });

      const res = await worker.fetch(makeExchangeRequest(), baseEnv());
      const data = await res.json();

      assert.equal(res.status, 200);
      assert.equal(Object.prototype.hasOwnProperty.call(data, 'expires_in'), false);
    }
  });

  it('allows localhost HTTP redirect_uri when ALLOW_LOCAL_DEV=true', async () => {
    globalThis.fetch = async () =>
      jsonResponse({
        access_token: 'gho_local_token',
        token_type: 'bearer',
        scope: 'public_repo',
      });

    const res = await worker.fetch(
      makeExchangeRequest({
        origin: 'http://localhost:5173',
        body: JSON.stringify({
          code: 'local_code',
          redirect_uri: 'http://localhost:5173/gitwan/',
        }),
      }),
      baseEnv({ ALLOW_LOCAL_DEV: 'true' }),
    );
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(data.access_token, 'gho_local_token');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');
  });
});

describe('Unknown routes', () => {
  it('returns 404 with security headers for unknown path or method', async () => {
    for (const [method, path] of [
      ['GET', '/does-not-exist'],
      ['POST', '/health'],
      ['GET', '/api/github/exchange'],
    ]) {
      const req = new Request(`${WORKER_ORIGIN}${path}`, {
        method,
        headers: { Origin: DEFAULT_ORIGIN },
      });
      const res = await worker.fetch(req, baseEnv());
      const data = await res.json();

      assert.equal(res.status, 404);
      assert.equal(data.error, 'not_found');
      assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      assert.equal(res.headers.get('Vary'), 'Origin');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
      assertSecurityHeaders(res);
    }
  });
});

describe('v1.2 OAuth Worker Hardening', () => {
  it('supports HEAD /health for uptime monitors', async () => {
    const req = new Request(`${WORKER_ORIGIN}/health`, {
      method: 'HEAD',
      headers: { Origin: DEFAULT_ORIGIN },
    });
    const res = await worker.fetch(req, baseEnv());
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assertSecurityHeaders(res);
  });

  it('rejects non-JSON Content-Type on POST /api/github/exchange with 415', async () => {
    const res = await worker.fetch(
      makeExchangeRequest({
        headers: { 'Content-Type': 'text/plain' },
      }),
      baseEnv(),
    );
    assert.equal(res.status, 415);
    assert.equal((await res.json()).error, 'unsupported_media_type');
  });

  it('rejects redirect_uri with credentials, query, hash, or disallowed path prefix', async () => {
    for (const badUri of [
      `${DEFAULT_ORIGIN}/gitwan/?foo=bar`,
      `${DEFAULT_ORIGIN}/gitwan/#hash`,
      'https://user:pass@buguoshixc.github.io/gitwan/',
    ]) {
      const res = await worker.fetch(
        makeExchangeRequest({ body: JSON.stringify({ code: VALID_CODE, redirect_uri: badUri }) }),
        baseEnv(),
      );
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, 'invalid_redirect_uri');
    }

    const wrongPathRes = await worker.fetch(
      makeExchangeRequest({
        body: JSON.stringify({ code: VALID_CODE, redirect_uri: `${DEFAULT_ORIGIN}/other-repo/` }),
      }),
      baseEnv({ ALLOWED_REDIRECT_PATH_PREFIX: '/gitwan/' }),
    );
    assert.equal(wrongPathRes.status, 400);
    assert.equal((await wrongPathRes.json()).error, 'redirect_uri_not_allowed');
  });

  it('aborts chunked ReadableStream bodies exceeding 8192 bytes without buffering full payload', async () => {
    let chunksPulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        chunksPulled++;
        controller.enqueue(new Uint8Array(4096).fill(65));
        if (chunksPulled >= 10) controller.close();
      },
    });
    const req = new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
      method: 'POST',
      headers: {
        Origin: DEFAULT_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: stream,
      duplex: 'half',
    });
    const res = await worker.fetch(req, baseEnv());
    assert.equal(res.status, 413);
    assert.equal((await res.json()).error, 'payload_too_large');
    assert.ok(chunksPulled <= 4, `expected early abort, pulled ${chunksPulled} chunks`);
  });

  it('forwards Retry-After on GitHub 429 and passes valid PKCE code_verifier', async () => {
    let capturedBody = null;
    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return jsonResponse(
        { error: 'slow_down', error_description: 'Too many requests' },
        429,
        { 'Retry-After': '30' },
      );
    };
    const verifier = 'a'.repeat(64);
    const res = await worker.fetch(
      makeExchangeRequest({
        body: JSON.stringify({
          code: VALID_CODE,
          redirect_uri: `${DEFAULT_ORIGIN}/gitwan/`,
          code_verifier: verifier,
        }),
      }),
      baseEnv(),
    );
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('Retry-After'), '30');
    assert.equal(capturedBody.code_verifier, verifier);
  });
});

describe('v1.3 redirect path prefix boundary enforcement', () => {
  it('enforces segment boundaries for /gitwan and /gitwan/ prefixes', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });

    for (const prefix of ['/gitwan', '/gitwan/']) {
      const env = baseEnv({ ALLOWED_REDIRECT_PATH_PREFIX: prefix });

      for (const path of ['/gitwan', '/gitwan/', '/gitwan/oauth/callback']) {
        const res = await worker.fetch(
          makeExchangeRequest({
            body: JSON.stringify({ code: VALID_CODE, redirect_uri: `${DEFAULT_ORIGIN}${path}` }),
          }),
          env,
        );
        assert.equal(res.status, 200, `expected ${path} allowed for prefix ${prefix}`);
      }

      for (const path of [
        '/gitwan-untrusted/',
        '/gitwan-untrusted',
        '/gitwan2',
        '/gitwan-evil/callback',
        '/other/',
      ]) {
        const res = await worker.fetch(
          makeExchangeRequest({
            body: JSON.stringify({ code: VALID_CODE, redirect_uri: `${DEFAULT_ORIGIN}${path}` }),
          }),
          env,
        );
        assert.equal(res.status, 400, `expected ${path} rejected for prefix ${prefix}`);
        assert.equal((await res.json()).error, 'redirect_uri_not_allowed');
      }
    }
  });

  it('supports comma-separated prefixes and root prefix', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });

    const multiEnv = baseEnv({ ALLOWED_REDIRECT_PATH_PREFIX: '/gitwan/, /docs' });
    for (const path of ['/gitwan', '/gitwan/callback', '/docs', '/docs/a']) {
      const res = await worker.fetch(
        makeExchangeRequest({
          body: JSON.stringify({ code: VALID_CODE, redirect_uri: `${DEFAULT_ORIGIN}${path}` }),
        }),
        multiEnv,
      );
      assert.equal(res.status, 200, `expected ${path} allowed`);
    }
    const rejected = await worker.fetch(
      makeExchangeRequest({
        body: JSON.stringify({ code: VALID_CODE, redirect_uri: `${DEFAULT_ORIGIN}/docs-old` }),
      }),
      multiEnv,
    );
    assert.equal(rejected.status, 400);

    const rootEnv = baseEnv({ ALLOWED_REDIRECT_PATH_PREFIX: '/' });
    const rootRes = await worker.fetch(
      makeExchangeRequest({
        body: JSON.stringify({ code: VALID_CODE, redirect_uri: `${DEFAULT_ORIGIN}/anything` }),
      }),
      rootEnv,
    );
    assert.equal(rootRes.status, 200);
  });
});

describe('v1.3 strict RFC 7636 code and code_verifier validation', () => {
  it('rejects non-string code_verifier values instead of silently ignoring them', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
    };

    for (const code_verifier of [1234567890, true, false, {}, [], ['a'.repeat(43)]]) {
      const res = await worker.fetch(
        makeExchangeRequest({
          body: JSON.stringify({
            code: VALID_CODE,
            redirect_uri: VALID_REDIRECT,
            code_verifier,
          }),
        }),
        baseEnv(),
      );
      const data = await res.json();
      assert.equal(res.status, 400);
      assert.equal(data.error, 'invalid_code_verifier');
    }
    assert.equal(fetchCalled, false);
  });

  it('rejects code_verifier strings violating RFC 7636 length or charset', async () => {
    for (const code_verifier of [
      '',
      'a'.repeat(42),
      'a'.repeat(129),
      ' ' + 'a'.repeat(43),
      'a'.repeat(42) + ' ',
      'a'.repeat(43) + '+',
      'a'.repeat(43) + '/',
      'a'.repeat(43) + '=',
      'a'.repeat(43) + '!',
      'é'.repeat(43),
      'valid\nverifier' + 'a'.repeat(40),
    ]) {
      const res = await worker.fetch(
        makeExchangeRequest({
          body: JSON.stringify({
            code: VALID_CODE,
            redirect_uri: VALID_REDIRECT,
            code_verifier,
          }),
        }),
        baseEnv(),
      );
      const data = await res.json();
      assert.equal(res.status, 400, `expected rejection for length ${code_verifier.length}`);
      assert.equal(data.error, 'invalid_code_verifier');
    }
  });

  it('accepts valid RFC 7636 code_verifier strings (43-128 chars, unreserved charset)', async () => {
    const verifiers = [
      'a'.repeat(43),
      'A-Za-z0-9._~-'.repeat(3) + 'Abcd',
      'b'.repeat(128),
    ];
    for (const code_verifier of verifiers) {
      let capturedBody = null;
      globalThis.fetch = async (_url, init) => {
        capturedBody = JSON.parse(init.body);
        return jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
      };

      const res = await worker.fetch(
        makeExchangeRequest({
          body: JSON.stringify({
            code: VALID_CODE,
            redirect_uri: VALID_REDIRECT,
            code_verifier,
          }),
        }),
        baseEnv(),
      );
      const data = await res.json();
      assert.equal(res.status, 200);
      assert.equal(capturedBody.code_verifier, code_verifier);
      assert.equal(data.access_token, 'gho_ok');
    }
  });

  it('allows omitted or null code_verifier', async () => {
    for (const payload of [
      { code: VALID_CODE, redirect_uri: VALID_REDIRECT },
      { code: VALID_CODE, redirect_uri: VALID_REDIRECT, code_verifier: null },
    ]) {
      let capturedBody = null;
      globalThis.fetch = async (_url, init) => {
        capturedBody = JSON.parse(init.body);
        return jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
      };

      const res = await worker.fetch(
        makeExchangeRequest({ body: JSON.stringify(payload) }),
        baseEnv(),
      );
      assert.equal(res.status, 200);
      assert.equal(Object.prototype.hasOwnProperty.call(capturedBody, 'code_verifier'), false);
    }
  });

  it('rejects non-object JSON bodies on all POST endpoints', async () => {
    for (const body of ['null', '[]', '"str"', '42']) {
      const res = await worker.fetch(makeExchangeRequest({ body }), baseEnv());
      const data = await res.json();
      assert.equal(res.status, 400);
      assert.equal(data.error, 'invalid_json');
    }

    for (const request of [
      makeDeviceCodeRequest({ body: 'null' }),
      makeDeviceTokenRequest({ body: '[]' }),
    ]) {
      const res = await worker.fetch(request, baseEnv());
      const data = await res.json();
      assert.equal(res.status, 400);
      assert.equal(data.error, 'invalid_json');
    }
  });
});

describe('v1.3 bounded upstream response streaming', () => {
  it('rejects GitHub responses larger than 16384 bytes with 502 bad_upstream_response', async () => {
    const padded = JSON.stringify({
      access_token: 'gho_token',
      token_type: 'bearer',
      scope: 'public_repo',
      padding: 'x'.repeat(17000),
    });
    assert.ok(new TextEncoder().encode(padded).byteLength > 16384);
    globalThis.fetch = async () => new Response(padded, { status: 200 });

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 502);
    assert.equal(data.error, 'bad_upstream_response');
    assert.match(data.error_description, /16384/);
    assertSecurityHeaders(res);
  });

  it('aborts oversized chunked upstream response streams early', async () => {
    let chunksPulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        chunksPulled++;
        controller.enqueue(new TextEncoder().encode('x'.repeat(8192)));
        if (chunksPulled >= 10) controller.close();
      },
    });
    globalThis.fetch = async () => new Response(stream, { status: 200 });

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 502);
    assert.equal(data.error, 'bad_upstream_response');
    assert.ok(chunksPulled <= 4, `expected early abort, pulled ${chunksPulled} chunks`);
  });

  it('handles an empty JSON object 200 response from GitHub as oauth_exchange_failed 400', async () => {
    globalThis.fetch = async () => jsonResponse({});

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 400);
    assert.equal(data.error, 'oauth_exchange_failed');
    assert.match(data.error_description, /HTTP 200/);
  });
});

describe('v1.3 rate limiting', () => {
  it('uses EXCHANGE_RATE_LIMITER binding and returns 429 with Retry-After and CORS', async () => {
    let calledKey = null;
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
    };
    const env = baseEnv({
      RATE_LIMIT_PER_MINUTE: '100',
      EXCHANGE_RATE_LIMITER: {
        async limit({ key }) {
          calledKey = key;
          return { success: false };
        },
      },
    });

    const res = await worker.fetch(
      makeExchangeRequest({ ip: '198.51.100.10' }),
      env,
    );
    const data = await res.json();

    assert.equal(res.status, 429);
    assert.equal(data.error, 'rate_limited');
    assert.equal(res.headers.get('Retry-After'), '60');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assertSecurityHeaders(res);
    assert.equal(calledKey, '198.51.100.10');
    assert.equal(fetchCalled, false);
  });

  it('proceeds when EXCHANGE_RATE_LIMITER binding allows the request and falls back key cleanly', async () => {
    let calledKey = null;
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
    const env = baseEnv({
      EXCHANGE_RATE_LIMITER: {
        async limit({ key }) {
          calledKey = key;
          return { success: true };
        },
      },
    });

    const res = await worker.fetch(makeExchangeRequest(), env);

    assert.equal(res.status, 200);
    assert.equal(calledKey, 'anonymous');
  });

  it('falls back to the in-memory limiter when the binding throws', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
    const env = baseEnv({
      RATE_LIMIT_PER_MINUTE: '1',
      EXCHANGE_RATE_LIMITER: {
        async limit() {
          throw new Error('binding unavailable');
        },
      },
    });
    const ip = '198.51.100.11';

    const first = await worker.fetch(makeExchangeRequest({ ip }), env);
    assert.equal(first.status, 200);
    const second = await worker.fetch(makeExchangeRequest({ ip }), env);
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error, 'rate_limited');
  });

  it('enforces the per-IP in-memory sliding window and isolates different IPs', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
    const env = baseEnv({ RATE_LIMIT_PER_MINUTE: '2' });
    const ipA = '203.0.113.21';
    const ipB = '203.0.113.22';

    for (let i = 0; i < 2; i++) {
      const res = await worker.fetch(makeExchangeRequest({ ip: ipA }), env);
      assert.equal(res.status, 200);
    }

    const limited = await worker.fetch(makeExchangeRequest({ ip: ipA }), env);
    const data = await limited.json();
    assert.equal(limited.status, 429);
    assert.equal(data.error, 'rate_limited');
    assert.equal(limited.headers.get('Retry-After'), '60');
    assert.equal(limited.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assertSecurityHeaders(limited);

    const otherIp = await worker.fetch(makeExchangeRequest({ ip: ipB }), env);
    assert.equal(otherIp.status, 200);
  });

  it('enforces the default 30 POST requests per 60s per IP', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
    const env = baseEnv();
    delete env.RATE_LIMIT_PER_MINUTE;
    const ip = '203.0.113.23';

    for (let i = 0; i < 30; i++) {
      const res = await worker.fetch(makeExchangeRequest({ ip }), env);
      assert.equal(res.status, 200, `request ${i + 1} should be allowed`);
    }
    const limited = await worker.fetch(makeExchangeRequest({ ip }), env);
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error, 'rate_limited');
  });

  it('disables the in-memory limiter when RATE_LIMIT_PER_MINUTE is "0"', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ access_token: 'gho_ok', token_type: 'bearer', scope: 'public_repo' });
    const env = baseEnv({ RATE_LIMIT_PER_MINUTE: '0' });
    const ip = '203.0.113.24';

    for (let i = 0; i < 35; i++) {
      const res = await worker.fetch(makeExchangeRequest({ ip }), env);
      assert.equal(res.status, 200);
    }
  });

  it('guards device flow endpoints with the same rate limiter', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return jsonResponse({});
    };
    const env = baseEnv({
      EXCHANGE_RATE_LIMITER: {
        async limit() {
          return { success: false };
        },
      },
    });

    for (const req of [
      makeDeviceCodeRequest({ ip: '198.51.100.20' }),
      makeDeviceTokenRequest({ ip: '198.51.100.21' }),
    ]) {
      const res = await worker.fetch(req, env);
      const data = await res.json();
      assert.equal(res.status, 429);
      assert.equal(data.error, 'rate_limited');
      assert.equal(res.headers.get('Retry-After'), '60');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
      assertSecurityHeaders(res);
    }
    assert.equal(fetchCalled, false);
  });
});

describe('v1.3 HEAD endpoints and hardened security headers', () => {
  it('supports HEAD /health with empty body, CORS, and security headers', async () => {
    const req = new Request(`${WORKER_ORIGIN}/health`, {
      method: 'HEAD',
      headers: { Origin: DEFAULT_ORIGIN },
    });
    const res = await worker.fetch(req, baseEnv());

    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('Vary'), 'Origin');
    assertSecurityHeaders(res);
  });

  it('supports HEAD /api/github/config with empty body, CORS, and security headers', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/config`, {
      method: 'HEAD',
      headers: { Origin: DEFAULT_ORIGIN },
    });
    const res = await worker.fetch(req, baseEnv());

    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('Vary'), 'Origin');
    assertSecurityHeaders(res);
  });

  it('supports HEAD endpoints without an allowed origin (no CORS header)', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/config`, { method: 'HEAD' });
    const res = await worker.fetch(req, {});

    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assertSecurityHeaders(res);
  });

  it('sets all hardened security headers on JSON errors and GET responses', async () => {
    for (const [method, path, body] of [
      ['GET', '/health', undefined],
      ['GET', '/api/github/config', undefined],
      ['POST', '/api/github/exchange', '{not-json'],
      ['GET', '/unknown', undefined],
    ]) {
      const headers = { Origin: DEFAULT_ORIGIN };
      if (method === 'POST') headers['Content-Type'] = 'application/json';
      const res = await worker.fetch(
        new Request(`${WORKER_ORIGIN}${path}`, { method, headers, body }),
        baseEnv(),
      );
      assertSecurityHeaders(res);
    }
  });
});

describe('v1.3 GitHub Device Flow CORS proxy', () => {
  it('requests a device code without requiring GITHUB_CLIENT_SECRET', async () => {
    let capturedUrl = null;
    let capturedInit = null;
    globalThis.fetch = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return jsonResponse({
        device_code: 'dev_code_abc_123456',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        verification_uri_complete: 'https://github.com/login/device?user_code=ABCD-1234',
        expires_in: 900,
        interval: 5,
      });
    };

    const res = await worker.fetch(
      makeDeviceCodeRequest({ body: JSON.stringify({}) }),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    const data = await res.json();

    assert.equal(capturedUrl, 'https://github.com/login/device/code');
    assert.equal(capturedInit.method, 'POST');
    assert.equal(capturedInit.headers.Accept, 'application/json');
    assert.equal(capturedInit.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(capturedInit.body), {
      client_id: 'Ov23liTestClientId',
      scope: 'public_repo read:user',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(data, {
      device_code: 'dev_code_abc_123456',
      user_code: 'ABCD-1234',
      verification_uri: 'https://github.com/login/device',
      verification_uri_complete: 'https://github.com/login/device?user_code=ABCD-1234',
      expires_in: 900,
      interval: 5,
    });
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assertSecurityHeaders(res);
  });

  it('accepts a matching client_id and custom scope, omits absent verification_uri_complete', async () => {
    let capturedBody = null;
    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return jsonResponse({
        device_code: 'dev_code_abc_123456',
        user_code: 'ABCD-1234',
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });
    };

    const res = await worker.fetch(
      makeDeviceCodeRequest({
        body: JSON.stringify({
          client_id: 'Ov23liTestClientId',
          scope: 'repo read:user',
        }),
      }),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.deepEqual(capturedBody, {
      client_id: 'Ov23liTestClientId',
      scope: 'repo read:user',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(data, 'verification_uri_complete'), false);
  });

  it('rejects mismatched third-party client_id, malformed client_id, and invalid scope', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return jsonResponse({});
    };

    const cases = [
      { client_id: 'Ov23liOtherThirdParty' },
      { client_id: 'short' },
      { client_id: 'bad client id!' },
      { client_id: 1234567890 },
      { client_id: {} },
      { scope: 123 },
      { scope: 'public_repo;rm -rf' },
      { scope: 'a'.repeat(513) },
    ];
    for (const payload of cases) {
      const res = await worker.fetch(
        makeDeviceCodeRequest({ body: JSON.stringify(payload) }),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      const data = await res.json();
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(payload)}`);
      assert.ok(
        ['client_id_not_allowed', 'invalid_client_id', 'invalid_scope'].includes(data.error),
        `unexpected error ${data.error}`,
      );
    }
    assert.equal(fetchCalled, false);
  });

  it('returns 500 worker_misconfigured on device endpoints when GITHUB_CLIENT_ID is missing', async () => {
    for (const req of [
      makeDeviceCodeRequest(),
      makeDeviceTokenRequest(),
    ]) {
      const res = await worker.fetch(req, baseEnv({ GITHUB_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '' }));
      const data = await res.json();
      assert.equal(res.status, 500);
      assert.equal(data.error, 'worker_misconfigured');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
      assertSecurityHeaders(res);
    }
  });

  it('applies origin, Content-Type, and body size guards to device endpoints', async () => {
    for (const [maker, path] of [
      [makeDeviceCodeRequest, '/api/github/device/code'],
      [makeDeviceTokenRequest, '/api/github/device/token'],
    ]) {
      const denied = await worker.fetch(
        maker({ origin: 'https://evil.example.com', body: JSON.stringify({}) }),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).error, 'origin_not_allowed');

      const wrongType = await worker.fetch(
        maker({ headers: { 'Content-Type': 'text/plain' } }),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      assert.equal(wrongType.status, 415);
      assert.equal((await wrongType.json()).error, 'unsupported_media_type');

      const oversized = await worker.fetch(
        maker({ body: JSON.stringify({ pad: 'x'.repeat(8200) }) }),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      assert.equal(oversized.status, 413);
      assert.equal((await oversized.json()).error, 'payload_too_large');
      assert.ok(path.length > 0);
    }
  });

  it('handles upstream device code errors and missing fields', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ error: 'unauthorized_client', error_description: 'Device flow disabled' });
    const errorRes = await worker.fetch(
      makeDeviceCodeRequest(),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    assert.equal(errorRes.status, 400);
    const errorData = await errorRes.json();
    assert.equal(errorData.error, 'unauthorized_client');

    globalThis.fetch = async () => jsonResponse({ device_code: 'dev_code_abc_123456' });
    const missingRes = await worker.fetch(
      makeDeviceCodeRequest(),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    assert.equal(missingRes.status, 502);
    assert.equal((await missingRes.json()).error, 'bad_upstream_response');

    const huge = JSON.stringify({ device_code: 'dev_code_abc_123456', pad: 'x'.repeat(17000) });
    globalThis.fetch = async () => new Response(huge, { status: 200 });
    const hugeRes = await worker.fetch(
      makeDeviceCodeRequest(),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    assert.equal(hugeRes.status, 502);
    assert.equal((await hugeRes.json()).error, 'bad_upstream_response');
  });

  it('exchanges a device_code for an access token without GITHUB_CLIENT_SECRET', async () => {
    let capturedUrl = null;
    let capturedInit = null;
    globalThis.fetch = async (url, init) => {
      capturedUrl = url;
      capturedInit = init;
      return jsonResponse({
        access_token: 'gho_device_token_123',
        token_type: 'bearer',
        scope: 'public_repo',
        expires_in: 28800,
      });
    };

    const res = await worker.fetch(
      makeDeviceTokenRequest({ body: JSON.stringify({ device_code: VALID_DEVICE_CODE }) }),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    const data = await res.json();

    assert.equal(capturedUrl, 'https://github.com/login/oauth/access_token');
    assert.equal(capturedInit.method, 'POST');
    assert.equal(capturedInit.headers.Accept, 'application/json');
    const sentBody = JSON.parse(capturedInit.body);
    assert.deepEqual(sentBody, {
      client_id: 'Ov23liTestClientId',
      device_code: VALID_DEVICE_CODE,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    assert.equal(Object.prototype.hasOwnProperty.call(sentBody, 'client_secret'), false);
    assert.equal(res.status, 200);
    assert.deepEqual(data, {
      access_token: 'gho_device_token_123',
      token_type: 'bearer',
      scope: 'public_repo',
      expires_in: 28800,
    });
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
    assertSecurityHeaders(res);
  });

  it('returns safe polling states with clean JSON on HTTP 400', async () => {
    for (const state of [
      'authorization_pending',
      'slow_down',
      'expired_token',
      'access_denied',
    ]) {
      globalThis.fetch = async () =>
        jsonResponse({
          error: state,
          error_description: `GitHub Device Flow state: ${state}`,
        });

      const res = await worker.fetch(
        makeDeviceTokenRequest(),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      const data = await res.json();

      assert.equal(res.status, 400);
      assert.equal(data.error, state);
      assert.equal(data.access_token, undefined);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), DEFAULT_ORIGIN);
      assertSecurityHeaders(res);
    }
  });

  it('validates device_code format on POST /api/github/device/token', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return jsonResponse({});
    };

    for (const payload of [
      {},
      { device_code: '' },
      { device_code: 'short' },
      { device_code: 1234567890 },
      { device_code: 'bad device code!' },
      { device_code: 'a'.repeat(257) },
    ]) {
      const res = await worker.fetch(
        makeDeviceTokenRequest({ body: JSON.stringify(payload) }),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      const data = await res.json();
      assert.equal(res.status, 400);
      assert.equal(data.error, 'invalid_device_code');
    }
    assert.equal(fetchCalled, false);
  });

  it('maps non-polling device token upstream failures to 400/502', async () => {
    globalThis.fetch = async () =>
      jsonResponse({ error: 'incorrect_device_code', error_description: 'Bad device code' });
    const clientError = await worker.fetch(
      makeDeviceTokenRequest(),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    assert.equal(clientError.status, 400);
    assert.equal((await clientError.json()).error, 'incorrect_device_code');

    globalThis.fetch = async () =>
      jsonResponse({ error: 'server_error', error_description: 'Upstream down' }, 500);
    const serverError = await worker.fetch(
      makeDeviceTokenRequest(),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    assert.equal(serverError.status, 502);
    assert.equal((await serverError.json()).error, 'server_error');

    globalThis.fetch = async () => jsonResponse({});
    const emptyOk = await worker.fetch(
      makeDeviceTokenRequest(),
      baseEnv({ GITHUB_CLIENT_SECRET: '' }),
    );
    assert.equal(emptyOk.status, 400);
    assert.equal((await emptyOk.json()).error, 'device_flow_failed');
  });
});

describe('v1.3 structured audit logging without secrets', () => {
  it('emits info-level exchange_ok log and never leaks secrets', async () => {
    const secretCode = 'SECRET_CODE_VALUE_123';
    const secretVerifier = 'SECRET_VERIFIER_' + 'v'.repeat(43);
    const secretToken = 'gho_SUPER_SECRET_TOKEN_123';
    const clientSecret = 'SUPER_SECRET_CLIENT_VALUE';
    globalThis.fetch = async () =>
      jsonResponse({ access_token: secretToken, token_type: 'bearer', scope: 'public_repo' });

    await withCapturedConsole(async (records) => {
      const res = await worker.fetch(
        makeExchangeRequest({
          body: JSON.stringify({
            code: secretCode,
            redirect_uri: VALID_REDIRECT,
            code_verifier: secretVerifier,
          }),
        }),
        baseEnv({ GITHUB_CLIENT_SECRET: clientSecret }),
      );
      assert.equal(res.status, 200);
      assert.equal(records.log.length, 1);
      const entry = JSON.parse(records.log[0]);
      assert.equal(entry.level, 'info');
      assert.equal(entry.service, 'gitwan-oauth-worker');
      assert.equal(entry.event, 'exchange_ok');
      assert.equal(entry.origin, DEFAULT_ORIGIN);
      assert.equal(typeof entry.ts, 'string');

      const allLogs = [...records.log, ...records.warn, ...records.error].join('\n');
      for (const secret of [secretCode, secretVerifier, secretToken, clientSecret]) {
        assert.equal(allLogs.includes(secret), false, `secret leaked into logs: ${secret}`);
      }
    });
  });

  it('emits warn-level origin_denied and rate_limited logs without secrets or body values', async () => {
    const secretCode = 'SECRET_CODE_VALUE_456';
    const clientSecret = 'SUPER_SECRET_CLIENT_VALUE';
    await withCapturedConsole(async (records) => {
      const denied = await worker.fetch(
        makeExchangeRequest({
          origin: 'https://evil.example.com',
          body: JSON.stringify({ code: secretCode, redirect_uri: VALID_REDIRECT }),
        }),
        baseEnv({ GITHUB_CLIENT_SECRET: clientSecret }),
      );
      assert.equal(denied.status, 403);

      const limited = await worker.fetch(
        makeExchangeRequest({
          body: JSON.stringify({ code: secretCode, redirect_uri: VALID_REDIRECT }),
        }),
        baseEnv({
          GITHUB_CLIENT_SECRET: clientSecret,
          EXCHANGE_RATE_LIMITER: {
            async limit() {
              return { success: false };
            },
          },
        }),
      );
      assert.equal(limited.status, 429);

      assert.equal(records.warn.length, 2);
      const deniedEntry = JSON.parse(records.warn[0]);
      assert.equal(deniedEntry.level, 'warn');
      assert.equal(deniedEntry.event, 'origin_denied');
      assert.equal(deniedEntry.path, '/api/github/exchange');

      const limitedEntry = JSON.parse(records.warn[1]);
      assert.equal(limitedEntry.level, 'warn');
      assert.equal(limitedEntry.event, 'rate_limited');
      assert.equal(limitedEntry.path, '/api/github/exchange');

      const allLogs = [...records.log, ...records.warn, ...records.error].join('\n');
      for (const secret of [secretCode, clientSecret]) {
        assert.equal(allLogs.includes(secret), false, `secret leaked into logs: ${secret}`);
      }
    });
  });

  it('emits info-level device_code_ok log without device_code or user_code', async () => {
    const deviceCodeSecret = 'DEVICE_CODE_SECRET_987654';
    const userCodeSecret = 'WXYZ-9876';
    globalThis.fetch = async () =>
      jsonResponse({
        device_code: deviceCodeSecret,
        user_code: userCodeSecret,
        verification_uri: 'https://github.com/login/device',
        expires_in: 900,
        interval: 5,
      });

    await withCapturedConsole(async (records) => {
      const res = await worker.fetch(
        makeDeviceCodeRequest(),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      assert.equal(res.status, 200);
      assert.equal(records.log.length, 1);
      const entry = JSON.parse(records.log[0]);
      assert.equal(entry.level, 'info');
      assert.equal(entry.event, 'device_code_ok');
      assert.equal(entry.origin, DEFAULT_ORIGIN);

      const allLogs = [...records.log, ...records.warn, ...records.error].join('\n');
      assert.equal(allLogs.includes(deviceCodeSecret), false);
      assert.equal(allLogs.includes(userCodeSecret), false);
    });
  });

  it('emits error-level worker_misconfigured log without secret values', async () => {
    await withCapturedConsole(async (records) => {
      const res = await worker.fetch(
        makeExchangeRequest(),
        baseEnv({ GITHUB_CLIENT_SECRET: '' }),
      );
      assert.equal(res.status, 500);
      assert.equal(records.error.length, 1);
      const entry = JSON.parse(records.error[0]);
      assert.equal(entry.level, 'error');
      assert.equal(entry.event, 'worker_misconfigured');
      assert.equal(entry.path, '/api/github/exchange');
      assert.deepEqual(entry.missing, ['GITHUB_CLIENT_SECRET']);

      const allLogs = [...records.log, ...records.warn, ...records.error].join('\n');
      assert.equal(allLogs.includes('test-client-secret'), false);
    });
  });
});

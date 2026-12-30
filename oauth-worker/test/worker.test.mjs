import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const WORKER_ORIGIN = 'https://oauth.gitwan.workers.dev';
const DEFAULT_ORIGIN = 'https://buguoshixc.github.io';
const originalFetch = globalThis.fetch;

function baseEnv(overrides = {}) {
  return {
    GITHUB_CLIENT_ID: 'Ov23liTestClientId',
    GITHUB_CLIENT_SECRET: 'test-client-secret',
    ALLOWED_ORIGINS: DEFAULT_ORIGIN,
    ALLOW_LOCAL_DEV: 'false',
    ...overrides,
  };
}

function makeExchangeRequest({
  origin = DEFAULT_ORIGIN,
  body = JSON.stringify({ code: 'valid_code_123', redirect_uri: `${DEFAULT_ORIGIN}/gitwan/` }),
  headers = {},
} = {}) {
  const reqHeaders = new Headers({
    'Content-Type': 'application/json',
    ...headers,
  });
  if (origin !== null) {
    reqHeaders.set('Origin', origin);
  }
  return new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
    method: 'POST',
    headers: reqHeaders,
    body,
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('OPTIONS preflight', () => {
  it('returns 204 with CORS headers for an allowed origin', async () => {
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
  });

  it('returns 403 for a disallowed origin', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    const res = await worker.fetch(req, baseEnv());

    assert.equal(res.status, 403);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(res.headers.get('Vary'), 'Origin');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
  });

  it('returns 403 when Origin header is missing', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/exchange`, {
      method: 'OPTIONS',
    });
    const res = await worker.fetch(req, baseEnv());

    assert.equal(res.status, 403);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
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
    assert.deepEqual(data, {
      ok: true,
      service: 'gitwan-oauth-worker',
      clientIdConfigured: false,
      secretConfigured: false,
      clientId: '',
    });
  });

  it('returns clientId on GET /api/github/config', async () => {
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
    assert.deepEqual(data, { clientId: 'Ov23liTestClientId' });
  });

  it('returns empty clientId on GET /api/github/config when unset', async () => {
    const req = new Request(`${WORKER_ORIGIN}/api/github/config`, { method: 'GET' });
    const res = await worker.fetch(req, {});
    const data = await res.json();

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.deepEqual(data, { clientId: '' });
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
  });

  it('returns 403 for missing origin', async () => {
    const res = await worker.fetch(makeExchangeRequest({ origin: null }), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 403);
    assert.equal(data.error, 'origin_not_allowed');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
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
      code: 'abc',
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
      code: 'abc',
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

  it('returns 400 when code is missing, blank, or > 256 characters', async () => {
    const badPayloads = [
      { redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: '   ', redirect_uri: `${DEFAULT_ORIGIN}/` },
      { code: 12345, redirect_uri: `${DEFAULT_ORIGIN}/` },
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

  it('returns 400 when redirect_uri is missing or not an absolute URL', async () => {
    for (const redirect_uri of ['', '/relative/path', 'not a url']) {
      const res = await worker.fetch(
        makeExchangeRequest({ body: JSON.stringify({ code: 'abc', redirect_uri }) }),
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
          code: 'abc',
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
          code: 'abc',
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
          code: 'valid_code',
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
        return new Response(
          JSON.stringify({
            access_token: 'gho_fallback_token',
            token_type: 'bearer',
            scope: 'public_repo',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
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

  it('returns 502 when GitHub returns a non-JSON response', async () => {
    globalThis.fetch = async () =>
      new Response('<html>503 Service Unavailable</html>', {
        status: 503,
        headers: { 'Content-Type': 'text/html' },
      });

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 502);
    assert.equal(data.error, 'invalid_github_response');
    assert.match(data.error_description, /503/);
  });

  it('returns 400 when GitHub returns an OAuth error payload on HTTP 200', async () => {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: 'bad_verification_code',
          error_description: 'The code passed is incorrect or expired.',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const res = await worker.fetch(makeExchangeRequest(), baseEnv());
    const data = await res.json();

    assert.equal(res.status, 400);
    assert.equal(data.error, 'bad_verification_code');
    assert.equal(data.error_description, 'The code passed is incorrect or expired.');
    assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  });

  it('returns 502 when GitHub returns a non-OK JSON error response', async () => {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          error: 'server_error',
          error_description: 'GitHub upstream failure',
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } },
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
      return new Response(
        JSON.stringify({
          access_token: 'gho_secret_token_123',
          token_type: 'bearer',
          scope: 'public_repo,read:user,user:follow',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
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
  });

  it('allows localhost HTTP redirect_uri when ALLOW_LOCAL_DEV=true', async () => {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          access_token: 'gho_local_token',
          token_type: 'bearer',
          scope: 'public_repo',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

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
        makeExchangeRequest({ body: JSON.stringify({ code: 'abc', redirect_uri: badUri }) }),
        baseEnv(),
      );
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, 'invalid_redirect_uri');
    }

    const wrongPathRes = await worker.fetch(
      makeExchangeRequest({
        body: JSON.stringify({ code: 'abc', redirect_uri: `${DEFAULT_ORIGIN}/other-repo/` }),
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
      return new Response(
        JSON.stringify({ error: 'slow_down', error_description: 'Too many requests' }),
        { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '30' } },
      );
    };
    const verifier = 'a'.repeat(64);
    const res = await worker.fetch(
      makeExchangeRequest({
        body: JSON.stringify({
          code: 'abc',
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

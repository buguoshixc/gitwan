/**
 * GitWan Web Edition — GitHub OAuth Token Exchange Worker (Cloudflare Workers)
 *
 * Zero-dependency ES Module: deploy via `npx wrangler deploy` or paste directly
 * into Cloudflare Dashboard -> Workers & Pages -> Create Worker.
 */

const DEFAULT_ALLOWED_ORIGINS = ['https://buguoshixc.github.io'];
const LOCAL_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];
const MAX_EXCHANGE_BODY_BYTES = 8192;
const GITHUB_FETCH_TIMEOUT_MS = 10_000;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function isLocalDevEnabled(env) {
  return String(env?.ALLOW_LOCAL_DEV ?? '').toLowerCase() === 'true';
}

function getAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS : '';
  const origins = new Set(
    raw
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean),
  );
  if (origins.size === 0) {
    for (const item of DEFAULT_ALLOWED_ORIGINS) origins.add(item);
  }
  if (isLocalDevEnabled(env)) {
    for (const item of LOCAL_DEV_ORIGINS) origins.add(item);
  }
  return origins;
}

function getAllowedRedirectPathPrefixes(env) {
  const raw = typeof env?.ALLOWED_REDIRECT_PATH_PREFIX === 'string' ? env.ALLOWED_REDIRECT_PATH_PREFIX : '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('/'));
}

function isAllowedRedirectProtocol(parsedRedirect, allowLocalDev) {
  if (parsedRedirect.protocol === 'https:') {
    return true;
  }
  return (
    allowLocalDev &&
    parsedRedirect.protocol === 'http:' &&
    (parsedRedirect.hostname === 'localhost' || parsedRedirect.hostname === '127.0.0.1')
  );
}

function createFetchTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return { signal: AbortSignal.timeout(timeoutMs), cancel: () => {} };
  }
  const controller = new AbortController();
  const timerId = setTimeout(() => {
    const err = new Error('The operation timed out.');
    err.name = 'TimeoutError';
    controller.abort(err);
  }, timeoutMs);
  return {
    signal: controller.signal,
    cancel: () => clearTimeout(timerId),
  };
}

function isTimeoutError(err) {
  return Boolean(err && typeof err === 'object' && (err.name === 'TimeoutError' || err.name === 'AbortError'));
}

function matchAllowedOrigin(request, allowedOrigins) {
  const rawOrigin = (request.headers.get('Origin') || '').trim().replace(/\/+$/, '');
  if (!rawOrigin) return null;
  const normalized = rawOrigin.toLowerCase();
  return allowedOrigins.has(normalized) ? normalized : null;
}

async function readTextWithByteLimit(request, maxBytes) {
  if (request.body && typeof request.body.getReader === 'function') {
    const reader = request.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return { tooLarge: true, text: '' };
        }
        chunks.push(value);
      }
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { tooLarge: false, text: TEXT_DECODER.decode(merged) };
  }

  const rawBody = await request.text();
  if (TEXT_ENCODER.encode(rawBody).byteLength > maxBytes) {
    return { tooLarge: true, text: '' };
  }
  return { tooLarge: false, text: rawBody };
}

function logWorkerEvent(level, event, details = {}) {
  const entry = JSON.stringify({
    level,
    service: 'gitwan-oauth-worker',
    event,
    ts: new Date().toISOString(),
    ...details,
  });
  if (level === 'error') {
    console.error(entry);
  } else if (level === 'warn') {
    console.warn(entry);
  }
}

function buildCorsHeaders(matchedOrigin) {
  const headers = {
    Vary: 'Origin',
    'Cache-Control': 'no-store',
  };
  if (matchedOrigin) {
    headers['Access-Control-Allow-Origin'] = matchedOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, HEAD, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Accept';
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

function jsonResponse(body, status, matchedOrigin, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...buildCorsHeaders(matchedOrigin),
      ...extraHeaders,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowedOrigins = getAllowedOrigins(env);
    const matchedOrigin = matchAllowedOrigin(request, allowedOrigins);

    if (request.method === 'OPTIONS') {
      if (!matchedOrigin) {
        return new Response(null, { status: 403, headers: { Vary: 'Origin', 'Cache-Control': 'no-store' } });
      }
      return new Response(null, { status: 204, headers: buildCorsHeaders(matchedOrigin) });
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/health') {
      if (request.method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            ...buildCorsHeaders(matchedOrigin),
          },
        });
      }
      return jsonResponse(
        {
          ok: true,
          service: 'gitwan-oauth-worker',
          clientIdConfigured: Boolean(env?.GITHUB_CLIENT_ID),
          secretConfigured: Boolean(env?.GITHUB_CLIENT_SECRET),
          clientId: env?.GITHUB_CLIENT_ID || '',
        },
        200,
        matchedOrigin,
      );
    }

    if (request.method === 'GET' && url.pathname === '/api/github/config') {
      return jsonResponse(
        {
          clientId: env?.GITHUB_CLIENT_ID || '',
        },
        200,
        matchedOrigin,
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/github/exchange') {
      if (!matchedOrigin) {
        return jsonResponse(
          {
            error: 'origin_not_allowed',
            error_description: 'Request Origin is not in ALLOWED_ORIGINS.',
          },
          403,
          null,
        );
      }

      if (!env?.GITHUB_CLIENT_ID || !env?.GITHUB_CLIENT_SECRET) {
        return jsonResponse(
          {
            error: 'worker_misconfigured',
            error_description: 'GITHUB_CLIENT_ID or GITHUB_CLIENT_SECRET is not configured on this Worker.',
          },
          500,
          matchedOrigin,
        );
      }

      const contentType = (request.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return jsonResponse(
          {
            error: 'unsupported_media_type',
            error_description: 'Content-Type must be application/json.',
          },
          415,
          matchedOrigin,
        );
      }

      const contentLengthHeader = request.headers.get('content-length');
      if (contentLengthHeader !== null) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > MAX_EXCHANGE_BODY_BYTES) {
          return jsonResponse(
            {
              error: 'payload_too_large',
              error_description: `Request body exceeds maximum size of ${MAX_EXCHANGE_BODY_BYTES} bytes.`,
            },
            413,
            matchedOrigin,
          );
        }
      }

      let rawBody;
      try {
        const bodyResult = await readTextWithByteLimit(request, MAX_EXCHANGE_BODY_BYTES);
        if (bodyResult.tooLarge) {
          return jsonResponse(
            {
              error: 'payload_too_large',
              error_description: `Request body exceeds maximum size of ${MAX_EXCHANGE_BODY_BYTES} bytes.`,
            },
            413,
            matchedOrigin,
          );
        }
        rawBody = bodyResult.text;
      } catch {
        return jsonResponse(
          {
            error: 'invalid_json',
            error_description: 'Request body must be valid JSON.',
          },
          400,
          matchedOrigin,
        );
      }

      let payload;
      try {
        payload = JSON.parse(rawBody);
      } catch {
        return jsonResponse(
          {
            error: 'invalid_json',
            error_description: 'Request body must be valid JSON.',
          },
          400,
          matchedOrigin,
        );
      }

      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return jsonResponse(
          {
            error: 'invalid_json',
            error_description: 'Request body must be a JSON object.',
          },
          400,
          matchedOrigin,
        );
      }

      const code = typeof payload.code === 'string' ? payload.code.trim() : '';
      const redirectUri = typeof payload.redirect_uri === 'string' ? payload.redirect_uri.trim() : '';
      const codeVerifier = typeof payload.code_verifier === 'string' ? payload.code_verifier.trim() : '';

      if (!code || code.length > 256) {
        return jsonResponse(
          {
            error: 'invalid_code',
            error_description: 'Missing or invalid OAuth code.',
          },
          400,
          matchedOrigin,
        );
      }

      if (codeVerifier && (codeVerifier.length < 43 || codeVerifier.length > 128)) {
        return jsonResponse(
          {
            error: 'invalid_code_verifier',
            error_description: 'PKCE code_verifier length must be between 43 and 128 characters.',
          },
          400,
          matchedOrigin,
        );
      }

      let parsedRedirect;
      try {
        parsedRedirect = new URL(redirectUri);
      } catch {
        return jsonResponse(
          {
            error: 'invalid_redirect_uri',
            error_description: 'redirect_uri must be a valid absolute URL.',
          },
          400,
          matchedOrigin,
        );
      }

      if (
        !isAllowedRedirectProtocol(parsedRedirect, isLocalDevEnabled(env)) ||
        parsedRedirect.username ||
        parsedRedirect.password ||
        parsedRedirect.search ||
        parsedRedirect.hash
      ) {
        return jsonResponse(
          {
            error: 'invalid_redirect_uri',
            error_description:
              'redirect_uri must be a clean https:// URL without credentials, query, or hash (or http://localhost when ALLOW_LOCAL_DEV is enabled).',
          },
          400,
          matchedOrigin,
        );
      }

      const normalizedRedirectOrigin = parsedRedirect.origin.toLowerCase();
      if (normalizedRedirectOrigin !== matchedOrigin || !allowedOrigins.has(normalizedRedirectOrigin)) {
        return jsonResponse(
          {
            error: 'redirect_uri_not_allowed',
            error_description: 'redirect_uri origin must match request Origin.',
          },
          400,
          matchedOrigin,
        );
      }

      const allowedPrefixes = getAllowedRedirectPathPrefixes(env);
      const isLocalOrigin =
        parsedRedirect.hostname === 'localhost' || parsedRedirect.hostname === '127.0.0.1';
      if (
        allowedPrefixes.length > 0 &&
        !isLocalOrigin &&
        !allowedPrefixes.some((prefix) => parsedRedirect.pathname.startsWith(prefix))
      ) {
        return jsonResponse(
          {
            error: 'redirect_uri_not_allowed',
            error_description: 'redirect_uri path is outside ALLOWED_REDIRECT_PATH_PREFIX.',
          },
          400,
          matchedOrigin,
        );
      }

      const exchangeBody = {
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri,
      };
      if (codeVerifier) {
        exchangeBody.code_verifier = codeVerifier;
      }

      let ghRes;
      let ghData;
      const { signal, cancel } = createFetchTimeoutSignal(GITHUB_FETCH_TIMEOUT_MS);
      try {
        ghRes = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'GitWan-OAuth-Worker',
          },
          body: JSON.stringify(exchangeBody),
          signal,
        });

        try {
          ghData = await ghRes.json();
        } catch (parseErr) {
          if (isTimeoutError(parseErr) || signal?.aborted) {
            throw parseErr;
          }
          logWorkerEvent('warn', 'invalid_github_response', { status: ghRes.status });
          return jsonResponse(
            {
              error: 'invalid_github_response',
              error_description: `GitHub returned non-JSON response (HTTP ${ghRes.status}).`,
            },
            502,
            matchedOrigin,
          );
        }
      } catch (err) {
        if (isTimeoutError(err) || signal?.aborted) {
          logWorkerEvent('warn', 'github_timeout', { origin: matchedOrigin });
          return jsonResponse(
            {
              error: 'github_timeout',
              error_description: 'Timed out waiting for GitHub OAuth token endpoint.',
            },
            504,
            matchedOrigin,
          );
        }
        logWorkerEvent('error', 'github_unreachable', { origin: matchedOrigin });
        return jsonResponse(
          {
            error: 'github_unreachable',
            error_description: 'Failed to reach GitHub OAuth token endpoint.',
          },
          502,
          matchedOrigin,
        );
      } finally {
        cancel();
      }

      if (!ghRes.ok || ghData?.error || !ghData?.access_token) {
        const extraHeaders = {};
        const retryAfter = ghRes.headers?.get('retry-after');
        if (retryAfter) {
          extraHeaders['Retry-After'] = retryAfter;
        }
        const responseStatus = ghRes.status === 429 ? 429 : ghRes.ok ? 400 : 502;
        logWorkerEvent('warn', 'oauth_exchange_failed', {
          upstreamStatus: ghRes.status,
          error: typeof ghData?.error === 'string' ? ghData.error : 'oauth_exchange_failed',
        });
        return jsonResponse(
          {
            error: typeof ghData?.error === 'string' ? ghData.error : 'oauth_exchange_failed',
            error_description:
              typeof ghData?.error_description === 'string'
                ? ghData.error_description
                : `GitHub OAuth token exchange failed (HTTP ${ghRes.status}).`,
          },
          responseStatus,
          matchedOrigin,
          extraHeaders,
        );
      }

      return jsonResponse(
        {
          access_token: ghData.access_token,
          token_type: ghData.token_type || 'bearer',
          scope: ghData.scope || '',
        },
        200,
        matchedOrigin,
      );
    }

    return jsonResponse({ error: 'not_found', error_description: 'Endpoint not found.' }, 404, matchedOrigin);
  },
};

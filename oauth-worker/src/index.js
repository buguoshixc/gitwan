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
];
const MAX_EXCHANGE_BODY_BYTES = 8192;
const GITHUB_FETCH_TIMEOUT_MS = 10_000;
const TEXT_ENCODER = new TextEncoder();

function isLocalDevEnabled(env) {
  return String(env?.ALLOW_LOCAL_DEV ?? '').toLowerCase() === 'true';
}

function getAllowedOrigins(env) {
  const raw = typeof env?.ALLOWED_ORIGINS === 'string' ? env.ALLOWED_ORIGINS : '';
  const origins = new Set(
    raw
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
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
  const origin = (request.headers.get('Origin') || '').trim().replace(/\/+$/, '');
  if (!origin) return null;
  return allowedOrigins.has(origin) ? origin : null;
}

function buildCorsHeaders(matchedOrigin) {
  const headers = {
    Vary: 'Origin',
    'Cache-Control': 'no-store',
  };
  if (matchedOrigin) {
    headers['Access-Control-Allow-Origin'] = matchedOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Accept';
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

function jsonResponse(body, status, matchedOrigin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...buildCorsHeaders(matchedOrigin),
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

    if (request.method === 'GET' && url.pathname === '/health') {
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
        rawBody = await request.text();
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

      if (TEXT_ENCODER.encode(rawBody).byteLength > MAX_EXCHANGE_BODY_BYTES) {
        return jsonResponse(
          {
            error: 'payload_too_large',
            error_description: `Request body exceeds maximum size of ${MAX_EXCHANGE_BODY_BYTES} bytes.`,
          },
          413,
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

      const code = typeof payload?.code === 'string' ? payload.code.trim() : '';
      const redirectUri = typeof payload?.redirect_uri === 'string' ? payload.redirect_uri.trim() : '';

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

      if (!isAllowedRedirectProtocol(parsedRedirect, isLocalDevEnabled(env))) {
        return jsonResponse(
          {
            error: 'invalid_redirect_uri',
            error_description: 'redirect_uri must use https:// (or http://localhost / http://127.0.0.1 when ALLOW_LOCAL_DEV is enabled).',
          },
          400,
          matchedOrigin,
        );
      }

      if (parsedRedirect.origin !== matchedOrigin || !allowedOrigins.has(parsedRedirect.origin)) {
        return jsonResponse(
          {
            error: 'redirect_uri_not_allowed',
            error_description: 'redirect_uri origin must match request Origin.',
          },
          400,
          matchedOrigin,
        );
      }

      let ghRes;
      const { signal, cancel } = createFetchTimeoutSignal(GITHUB_FETCH_TIMEOUT_MS);
      try {
        ghRes = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'GitWan-OAuth-Worker',
          },
          body: JSON.stringify({
            client_id: env.GITHUB_CLIENT_ID,
            client_secret: env.GITHUB_CLIENT_SECRET,
            code,
            redirect_uri: redirectUri,
          }),
          signal,
        });
      } catch (err) {
        if (isTimeoutError(err) || signal?.aborted) {
          return jsonResponse(
            {
              error: 'github_timeout',
              error_description: 'Timed out waiting for GitHub OAuth token endpoint.',
            },
            504,
            matchedOrigin,
          );
        }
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

      let ghData;
      try {
        ghData = await ghRes.json();
      } catch {
        return jsonResponse(
          {
            error: 'invalid_github_response',
            error_description: `GitHub returned non-JSON response (HTTP ${ghRes.status}).`,
          },
          502,
          matchedOrigin,
        );
      }

      if (!ghRes.ok || ghData?.error || !ghData?.access_token) {
        return jsonResponse(
          {
            error: typeof ghData?.error === 'string' ? ghData.error : 'oauth_exchange_failed',
            error_description:
              typeof ghData?.error_description === 'string'
                ? ghData.error_description
                : `GitHub OAuth token exchange failed (HTTP ${ghRes.status}).`,
          },
          ghRes.ok ? 400 : 502,
          matchedOrigin,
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

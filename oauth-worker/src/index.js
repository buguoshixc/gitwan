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
const MAX_UPSTREAM_RESPONSE_BYTES = 16384;
const GITHUB_FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_DEVICE_SCOPE = 'public_repo read:user';
const OAUTH_CODE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
const DEVICE_CODE_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{10,64}$/;
const SCOPE_PATTERN = /^[A-Za-z0-9:._, \-]{1,512}$/;
const DEVICE_POLLING_STATES = new Set([
  'authorization_pending',
  'slow_down',
  'expired_token',
  'access_denied',
]);
const DEFAULT_RATE_LIMIT_PER_MINUTE = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_RETRY_AFTER_SECONDS = '60';
const RATE_LIMIT_MAX_KEYS = 1024;
const LOCAL_RATE_LIMIT_BUCKETS = new Map();
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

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

function matchesPathPrefix(pathname, rawPrefix) {
  const clean = rawPrefix === '/' ? '/' : rawPrefix.replace(/\/+$/, '');
  if (!clean || clean === '/') return true;
  return pathname === clean || pathname.startsWith(`${clean}/`);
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

function getRateLimitKey(request) {
  const cfIp = (request.headers.get('CF-Connecting-IP') || '').trim();
  if (cfIp) return cfIp;
  const forwardedIp = (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim();
  if (forwardedIp) return forwardedIp;
  return 'anonymous';
}

function getLocalRateLimitPerMinute(env) {
  const raw = env?.RATE_LIMIT_PER_MINUTE;
  if (raw === undefined || raw === null) return DEFAULT_RATE_LIMIT_PER_MINUTE;
  const trimmed = String(raw).trim();
  if (trimmed === '') return DEFAULT_RATE_LIMIT_PER_MINUTE;
  if (trimmed === '0') return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_RATE_LIMIT_PER_MINUTE;
  return Math.max(1, Math.floor(parsed));
}

function pruneExpiredRateLimitBuckets(now) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  for (const [key, timestamps] of LOCAL_RATE_LIMIT_BUCKETS) {
    while (timestamps.length > 0 && timestamps[0] <= cutoff) timestamps.shift();
    if (timestamps.length === 0) LOCAL_RATE_LIMIT_BUCKETS.delete(key);
  }
}

function checkLocalRateLimit(key, limitPerMinute, now = Date.now()) {
  if (limitPerMinute <= 0) return { allowed: true };
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  let timestamps = LOCAL_RATE_LIMIT_BUCKETS.get(key);
  if (!timestamps) {
    if (LOCAL_RATE_LIMIT_BUCKETS.size >= RATE_LIMIT_MAX_KEYS) {
      pruneExpiredRateLimitBuckets(now);
      if (LOCAL_RATE_LIMIT_BUCKETS.size >= RATE_LIMIT_MAX_KEYS) {
        const oldestKey = LOCAL_RATE_LIMIT_BUCKETS.keys().next().value;
        if (oldestKey !== undefined) LOCAL_RATE_LIMIT_BUCKETS.delete(oldestKey);
      }
    }
    timestamps = [];
    LOCAL_RATE_LIMIT_BUCKETS.set(key, timestamps);
  } else {
    while (timestamps.length > 0 && timestamps[0] <= cutoff) timestamps.shift();
  }
  if (timestamps.length >= limitPerMinute) {
    return { allowed: false };
  }
  timestamps.push(now);
  return { allowed: true };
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
  } else {
    console.log(entry);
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
      ...SECURITY_HEADERS,
      ...buildCorsHeaders(matchedOrigin),
      ...extraHeaders,
    },
  });
}

function emptyJsonResponse(status, matchedOrigin, extraHeaders = {}) {
  return new Response(null, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...buildCorsHeaders(matchedOrigin),
      ...extraHeaders,
    },
  });
}

function getRetryAfterHeaders(ghRes) {
  const retryAfter = ghRes?.headers?.get?.('retry-after');
  return retryAfter ? { 'Retry-After': retryAfter } : {};
}

async function enforceRateLimit(request, env, matchedOrigin, pathname) {
  const key = getRateLimitKey(request);
  const binding = env?.EXCHANGE_RATE_LIMITER;
  let allowed = null;
  let limiter = 'isolate';
  if (binding && typeof binding.limit === 'function') {
    limiter = 'binding';
    try {
      const outcome = await binding.limit({ key });
      allowed = Boolean(outcome?.success);
    } catch (err) {
      logWorkerEvent('warn', 'rate_limiter_binding_error', {
        message: err instanceof Error ? err.message : String(err),
      });
      allowed = null;
      limiter = 'isolate';
    }
  }
  if (allowed === null) {
    const limitPerMinute = getLocalRateLimitPerMinute(env);
    allowed = checkLocalRateLimit(key, limitPerMinute).allowed;
  }
  if (!allowed) {
    logWorkerEvent('warn', 'rate_limited', { path: pathname, limiter });
    return jsonResponse(
      {
        error: 'rate_limited',
        error_description: 'Too many requests. Please retry later.',
      },
      429,
      matchedOrigin,
      { 'Retry-After': RATE_LIMIT_RETRY_AFTER_SECONDS },
    );
  }
  return null;
}

async function readJsonObjectBody(request, matchedOrigin) {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    return {
      errorResponse: jsonResponse(
        {
          error: 'unsupported_media_type',
          error_description: 'Content-Type must be application/json.',
        },
        415,
        matchedOrigin,
      ),
    };
  }

  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_EXCHANGE_BODY_BYTES) {
      return {
        errorResponse: jsonResponse(
          {
            error: 'payload_too_large',
            error_description: `Request body exceeds maximum size of ${MAX_EXCHANGE_BODY_BYTES} bytes.`,
          },
          413,
          matchedOrigin,
        ),
      };
    }
  }

  let rawBody;
  try {
    const bodyResult = await readTextWithByteLimit(request, MAX_EXCHANGE_BODY_BYTES);
    if (bodyResult.tooLarge) {
      return {
        errorResponse: jsonResponse(
          {
            error: 'payload_too_large',
            error_description: `Request body exceeds maximum size of ${MAX_EXCHANGE_BODY_BYTES} bytes.`,
          },
          413,
          matchedOrigin,
        ),
      };
    }
    rawBody = bodyResult.text;
  } catch {
    return {
      errorResponse: jsonResponse(
        {
          error: 'invalid_json',
          error_description: 'Request body must be valid JSON.',
        },
        400,
        matchedOrigin,
      ),
    };
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return {
      errorResponse: jsonResponse(
        {
          error: 'invalid_json',
          error_description: 'Request body must be valid JSON.',
        },
        400,
        matchedOrigin,
      ),
    };
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      errorResponse: jsonResponse(
        {
          error: 'invalid_json',
          error_description: 'Request body must be a JSON object.',
        },
        400,
        matchedOrigin,
      ),
    };
  }

  return { payload };
}

async function requestGitHubJson(endpoint, payload, matchedOrigin) {
  const { signal, cancel } = createFetchTimeoutSignal(GITHUB_FETCH_TIMEOUT_MS);
  try {
    const ghRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'GitWan-OAuth-Worker',
      },
      body: JSON.stringify(payload),
      signal,
    });

    const bodyResult = await readTextWithByteLimit(ghRes, MAX_UPSTREAM_RESPONSE_BYTES);
    if (bodyResult.tooLarge) {
      logWorkerEvent('warn', 'bad_upstream_response', {
        upstreamStatus: ghRes.status,
        reason: 'response_too_large',
      });
      return {
        errorResponse: jsonResponse(
          {
            error: 'bad_upstream_response',
            error_description: `GitHub response exceeded the maximum size of ${MAX_UPSTREAM_RESPONSE_BYTES} bytes.`,
          },
          502,
          matchedOrigin,
        ),
      };
    }

    let ghData;
    try {
      ghData = JSON.parse(bodyResult.text);
    } catch (parseErr) {
      if (isTimeoutError(parseErr) || signal?.aborted) {
        throw parseErr;
      }
      logWorkerEvent('warn', 'bad_upstream_response', {
        upstreamStatus: ghRes.status,
        reason: 'malformed_json',
      });
      return {
        errorResponse: jsonResponse(
          {
            error: 'bad_upstream_response',
            error_description: `GitHub returned a malformed JSON response (HTTP ${ghRes.status}).`,
          },
          502,
          matchedOrigin,
        ),
      };
    }

    if (!ghData || typeof ghData !== 'object' || Array.isArray(ghData)) {
      logWorkerEvent('warn', 'bad_upstream_response', {
        upstreamStatus: ghRes.status,
        reason: 'unexpected_json_shape',
      });
      return {
        errorResponse: jsonResponse(
          {
            error: 'bad_upstream_response',
            error_description: `GitHub returned an unexpected JSON response (HTTP ${ghRes.status}).`,
          },
          502,
          matchedOrigin,
        ),
      };
    }

    return { ghRes, ghData };
  } catch (err) {
    if (isTimeoutError(err) || signal?.aborted) {
      logWorkerEvent('warn', 'github_timeout', { origin: matchedOrigin });
      return {
        errorResponse: jsonResponse(
          {
            error: 'github_timeout',
            error_description: 'Timed out waiting for GitHub OAuth endpoint.',
          },
          504,
          matchedOrigin,
        ),
      };
    }
    logWorkerEvent('error', 'github_unreachable', { origin: matchedOrigin });
    return {
      errorResponse: jsonResponse(
        {
          error: 'github_unreachable',
          error_description: 'Failed to reach GitHub OAuth endpoint.',
        },
        502,
        matchedOrigin,
      ),
    };
  } finally {
    cancel();
  }
}

async function handleExchange(request, env, matchedOrigin, allowedOrigins) {
  if (!env?.GITHUB_CLIENT_ID || !env?.GITHUB_CLIENT_SECRET) {
    const missing = [];
    if (!env?.GITHUB_CLIENT_ID) missing.push('GITHUB_CLIENT_ID');
    if (!env?.GITHUB_CLIENT_SECRET) missing.push('GITHUB_CLIENT_SECRET');
    logWorkerEvent('error', 'worker_misconfigured', {
      path: '/api/github/exchange',
      missing,
    });
    return jsonResponse(
      {
        error: 'worker_misconfigured',
        error_description: 'GITHUB_CLIENT_ID or GITHUB_CLIENT_SECRET is not configured on this Worker.',
      },
      500,
      matchedOrigin,
    );
  }

  const bodyResult = await readJsonObjectBody(request, matchedOrigin);
  if (bodyResult.errorResponse) return bodyResult.errorResponse;
  const { payload } = bodyResult;

  const code = typeof payload.code === 'string' ? payload.code.trim() : '';
  const redirectUri = typeof payload.redirect_uri === 'string' ? payload.redirect_uri.trim() : '';
  const rawCodeVerifier = payload.code_verifier;

  if (!OAUTH_CODE_PATTERN.test(code)) {
    return jsonResponse(
      {
        error: 'invalid_code',
        error_description: 'Missing or invalid OAuth code.',
      },
      400,
      matchedOrigin,
    );
  }

  if (rawCodeVerifier !== undefined && rawCodeVerifier !== null) {
    if (typeof rawCodeVerifier !== 'string' || !CODE_VERIFIER_PATTERN.test(rawCodeVerifier)) {
      return jsonResponse(
        {
          error: 'invalid_code_verifier',
          error_description:
            'PKCE code_verifier must be a string of 43-128 characters using [A-Za-z0-9._~-].',
        },
        400,
        matchedOrigin,
      );
    }
  }
  const codeVerifier = typeof rawCodeVerifier === 'string' ? rawCodeVerifier : '';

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
    !allowedPrefixes.some((prefix) => matchesPathPrefix(parsedRedirect.pathname, prefix))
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

  const upstream = await requestGitHubJson(
    'https://github.com/login/oauth/access_token',
    exchangeBody,
    matchedOrigin,
  );
  if (upstream.errorResponse) return upstream.errorResponse;
  const { ghRes, ghData } = upstream;

  if (!ghRes.ok || ghData.error || !ghData.access_token) {
    const extraHeaders = getRetryAfterHeaders(ghRes);
    const responseStatus = ghRes.status === 429 ? 429 : ghRes.ok ? 400 : 502;
    const errorCode = typeof ghData.error === 'string' ? ghData.error : 'oauth_exchange_failed';
    logWorkerEvent('warn', 'oauth_exchange_failed', {
      upstreamStatus: ghRes.status,
      error: errorCode,
    });
    return jsonResponse(
      {
        error: errorCode,
        error_description:
          typeof ghData.error_description === 'string'
            ? ghData.error_description
            : `GitHub OAuth token exchange failed (HTTP ${ghRes.status}).`,
      },
      responseStatus,
      matchedOrigin,
      extraHeaders,
    );
  }

  logWorkerEvent('info', 'exchange_ok', { origin: matchedOrigin });

  return jsonResponse(
    {
      access_token: ghData.access_token,
      token_type: ghData.token_type || 'bearer',
      scope: ghData.scope || '',
      ...(typeof ghData.expires_in === 'number' &&
      Number.isFinite(ghData.expires_in) &&
      ghData.expires_in > 0
        ? { expires_in: ghData.expires_in }
        : {}),
    },
    200,
    matchedOrigin,
  );
}

async function handleDeviceCode(request, env, matchedOrigin) {
  const configuredClientId =
    typeof env?.GITHUB_CLIENT_ID === 'string' ? env.GITHUB_CLIENT_ID.trim() : '';
  if (!configuredClientId) {
    logWorkerEvent('error', 'worker_misconfigured', {
      path: '/api/github/device/code',
      missing: ['GITHUB_CLIENT_ID'],
    });
    return jsonResponse(
      {
        error: 'worker_misconfigured',
        error_description: 'GITHUB_CLIENT_ID is not configured on this Worker.',
      },
      500,
      matchedOrigin,
    );
  }

  const bodyResult = await readJsonObjectBody(request, matchedOrigin);
  if (bodyResult.errorResponse) return bodyResult.errorResponse;
  const { payload } = bodyResult;

  let clientId = configuredClientId;
  if (payload.client_id !== undefined && payload.client_id !== null) {
    if (typeof payload.client_id !== 'string') {
      return jsonResponse(
        {
          error: 'invalid_client_id',
          error_description: 'client_id must be a string.',
        },
        400,
        matchedOrigin,
      );
    }
    const requestedClientId = payload.client_id.trim();
    if (!CLIENT_ID_PATTERN.test(requestedClientId)) {
      return jsonResponse(
        {
          error: 'invalid_client_id',
          error_description: 'client_id format is invalid.',
        },
        400,
        matchedOrigin,
      );
    }
    if (requestedClientId !== configuredClientId) {
      return jsonResponse(
        {
          error: 'client_id_not_allowed',
          error_description: 'client_id must match the configured GITHUB_CLIENT_ID.',
        },
        400,
        matchedOrigin,
      );
    }
    clientId = requestedClientId;
  }

  let scope = DEFAULT_DEVICE_SCOPE;
  if (payload.scope !== undefined && payload.scope !== null) {
    if (typeof payload.scope !== 'string') {
      return jsonResponse(
        {
          error: 'invalid_scope',
          error_description: 'scope must be a string.',
        },
        400,
        matchedOrigin,
      );
    }
    const requestedScope = payload.scope.trim();
    if (requestedScope) {
      if (!SCOPE_PATTERN.test(requestedScope)) {
        return jsonResponse(
          {
            error: 'invalid_scope',
            error_description: 'scope contains unsupported characters or is too long.',
          },
          400,
          matchedOrigin,
        );
      }
      scope = requestedScope;
    }
  }

  const upstream = await requestGitHubJson(
    'https://github.com/login/device/code',
    { client_id: clientId, scope },
    matchedOrigin,
  );
  if (upstream.errorResponse) return upstream.errorResponse;
  const { ghRes, ghData } = upstream;

  if (!ghRes.ok || ghData.error) {
    const extraHeaders = getRetryAfterHeaders(ghRes);
    const errorCode = typeof ghData.error === 'string' ? ghData.error : 'device_code_failed';
    const responseStatus = ghRes.status === 429 ? 429 : ghRes.ok ? 400 : 502;
    logWorkerEvent('warn', 'device_code_failed', {
      upstreamStatus: ghRes.status,
      error: errorCode,
    });
    return jsonResponse(
      {
        error: errorCode,
        error_description:
          typeof ghData.error_description === 'string'
            ? ghData.error_description
            : `GitHub Device Flow code request failed (HTTP ${ghRes.status}).`,
      },
      responseStatus,
      matchedOrigin,
      extraHeaders,
    );
  }

  if (
    typeof ghData.device_code !== 'string' ||
    !ghData.device_code ||
    typeof ghData.user_code !== 'string' ||
    !ghData.user_code
  ) {
    logWorkerEvent('warn', 'bad_upstream_response', {
      upstreamStatus: ghRes.status,
      reason: 'missing_device_code_fields',
    });
    return jsonResponse(
      {
        error: 'bad_upstream_response',
        error_description: 'GitHub Device Flow response is missing device_code or user_code.',
      },
      502,
      matchedOrigin,
    );
  }

  const verificationUri =
    typeof ghData.verification_uri === 'string' && ghData.verification_uri
      ? ghData.verification_uri
      : typeof ghData.verification_url === 'string' && ghData.verification_url
        ? ghData.verification_url
        : 'https://github.com/login/device';

  logWorkerEvent('info', 'device_code_ok', { origin: matchedOrigin });

  return jsonResponse(
    {
      device_code: ghData.device_code,
      user_code: ghData.user_code,
      verification_uri: verificationUri,
      ...(typeof ghData.verification_uri_complete === 'string' && ghData.verification_uri_complete
        ? { verification_uri_complete: ghData.verification_uri_complete }
        : {}),
      expires_in:
        typeof ghData.expires_in === 'number' && Number.isFinite(ghData.expires_in)
          ? ghData.expires_in
          : 900,
      interval:
        typeof ghData.interval === 'number' && Number.isFinite(ghData.interval)
          ? ghData.interval
          : 5,
    },
    200,
    matchedOrigin,
  );
}

async function handleDeviceToken(request, env, matchedOrigin) {
  const configuredClientId =
    typeof env?.GITHUB_CLIENT_ID === 'string' ? env.GITHUB_CLIENT_ID.trim() : '';
  if (!configuredClientId) {
    logWorkerEvent('error', 'worker_misconfigured', {
      path: '/api/github/device/token',
      missing: ['GITHUB_CLIENT_ID'],
    });
    return jsonResponse(
      {
        error: 'worker_misconfigured',
        error_description: 'GITHUB_CLIENT_ID is not configured on this Worker.',
      },
      500,
      matchedOrigin,
    );
  }

  const bodyResult = await readJsonObjectBody(request, matchedOrigin);
  if (bodyResult.errorResponse) return bodyResult.errorResponse;
  const { payload } = bodyResult;

  const deviceCode = typeof payload.device_code === 'string' ? payload.device_code.trim() : '';
  if (!DEVICE_CODE_PATTERN.test(deviceCode)) {
    return jsonResponse(
      {
        error: 'invalid_device_code',
        error_description: 'Missing or invalid device_code.',
      },
      400,
      matchedOrigin,
    );
  }

  const upstream = await requestGitHubJson(
    'https://github.com/login/oauth/access_token',
    {
      client_id: configuredClientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    },
    matchedOrigin,
  );
  if (upstream.errorResponse) return upstream.errorResponse;
  const { ghRes, ghData } = upstream;

  const accessToken = typeof ghData.access_token === 'string' ? ghData.access_token : '';
  if (ghRes.ok && !ghData.error && accessToken) {
    return jsonResponse(
      {
        access_token: accessToken,
        token_type: ghData.token_type || 'bearer',
        scope: ghData.scope || '',
        ...(typeof ghData.expires_in === 'number' &&
        Number.isFinite(ghData.expires_in) &&
        ghData.expires_in > 0
          ? { expires_in: ghData.expires_in }
          : {}),
      },
      200,
      matchedOrigin,
    );
  }

  const extraHeaders = getRetryAfterHeaders(ghRes);
  const errorCode =
    typeof ghData.error === 'string' && ghData.error ? ghData.error : 'device_flow_failed';
  if (DEVICE_POLLING_STATES.has(errorCode)) {
    return jsonResponse(
      {
        error: errorCode,
        error_description:
          typeof ghData.error_description === 'string'
            ? ghData.error_description
            : `GitHub Device Flow authorization state: ${errorCode}.`,
      },
      400,
      matchedOrigin,
      extraHeaders,
    );
  }

  const responseStatus = ghRes.status === 429 ? 429 : ghRes.ok ? 400 : 502;
  logWorkerEvent('warn', 'device_token_failed', {
    upstreamStatus: ghRes.status,
    error: errorCode,
  });
  return jsonResponse(
    {
      error: errorCode,
      error_description:
        typeof ghData.error_description === 'string'
          ? ghData.error_description
          : `GitHub Device Flow token request failed (HTTP ${ghRes.status}).`,
    },
    responseStatus,
    matchedOrigin,
    extraHeaders,
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowedOrigins = getAllowedOrigins(env);
    const matchedOrigin = matchAllowedOrigin(request, allowedOrigins);

    if (request.method === 'OPTIONS') {
      if (!matchedOrigin) {
        return new Response(null, {
          status: 403,
          headers: {
            ...SECURITY_HEADERS,
            Vary: 'Origin',
            'Cache-Control': 'no-store',
          },
        });
      }
      return new Response(null, {
        status: 204,
        headers: {
          ...SECURITY_HEADERS,
          ...buildCorsHeaders(matchedOrigin),
        },
      });
    }

    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/health') {
      if (request.method === 'HEAD') {
        return emptyJsonResponse(200, matchedOrigin);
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

    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/api/github/config') {
      if (request.method === 'HEAD') {
        return emptyJsonResponse(200, matchedOrigin);
      }
      const clientId = typeof env?.GITHUB_CLIENT_ID === 'string' ? env.GITHUB_CLIENT_ID : '';
      return jsonResponse(
        {
          ok: true,
          clientId,
          oauthConfigured: Boolean(clientId && env?.GITHUB_CLIENT_SECRET),
          deviceFlowSupported: Boolean(clientId),
        },
        200,
        matchedOrigin,
      );
    }

    const postHandlers = {
      '/api/github/exchange': handleExchange,
      '/api/github/device/code': handleDeviceCode,
      '/api/github/device/token': handleDeviceToken,
    };

    if (request.method === 'POST' && Object.prototype.hasOwnProperty.call(postHandlers, url.pathname)) {
      if (!matchedOrigin) {
        logWorkerEvent('warn', 'origin_denied', {
          path: url.pathname,
          origin: (request.headers.get('Origin') || '').slice(0, 200),
        });
        return jsonResponse(
          {
            error: 'origin_not_allowed',
            error_description: 'Request Origin is not in ALLOWED_ORIGINS.',
          },
          403,
          null,
        );
      }

      const rateLimitResponse = await enforceRateLimit(request, env, matchedOrigin, url.pathname);
      if (rateLimitResponse) return rateLimitResponse;

      return postHandlers[url.pathname](request, env, matchedOrigin, allowedOrigins);
    }

    return jsonResponse({ error: 'not_found', error_description: 'Endpoint not found.' }, 404, matchedOrigin);
  },
};

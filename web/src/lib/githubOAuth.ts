import { isSafeHttpUrl } from './urlSafety';

export const DEFAULT_GITHUB_OAUTH_CLIENT_ID = 'Ov23liDVFjowXjqd9X1G';
export const GITHUB_OAUTH_SCOPES = 'public_repo read:user user:follow';
export const GITHUB_PAT_CREATE_URL =
  'https://github.com/settings/tokens/new?description=GitWan+Web&scopes=public_repo,read:user,user:follow';

const OAUTH_STATE_STORAGE_KEY = 'gitwan_web_oauth_state_v1';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const PROBE_TIMEOUT_MS = 6_000;
const CONFIG_TIMEOUT_MS = 4_000;
const EXCHANGE_TIMEOUT_MS = 15_000;

export interface OAuthWorkerHealth {
  ok: boolean;
  latencyMs: number;
  clientId?: string;
  secretConfigured?: boolean;
  error?: string;
}

interface StoredOAuthState {
  state: string;
  workerBaseUrl: string;
  redirectUri: string;
  returnHash: string;
  createdAt: number;
  codeVerifier?: string;
  code_verifier?: string;
}

export type OAuthCallbackResult =
  | { status: 'none' }
  | { status: 'error'; message: string }
  | { status: 'ready'; code: string; redirectUri: string; workerBaseUrl: string; codeVerifier?: string };

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function generateRandomStateHex(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generateCodeVerifier(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

export async function computeCodeChallengeS256(codeVerifier: string): Promise<string> {
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function createPkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
}> {
  const codeVerifier = generateCodeVerifier(32);
  const codeChallenge = await computeCodeChallengeS256(codeVerifier);
  return { codeVerifier, codeChallenge, codeChallengeMethod: 'S256' };
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10_000,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new Error('OAuth Worker 请求超时，请检查服务地址与网络连通性');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function saveOAuthState(payload: StoredOAuthState): void {
  try {
    sessionStorage.setItem(OAUTH_STATE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    throw new Error('当前浏览器禁用了 sessionStorage，无法完成 OAuth 状态校验');
  }
}

function readAndClearOAuthState(): StoredOAuthState | null {
  try {
    const raw = sessionStorage.getItem(OAUTH_STATE_STORAGE_KEY);
    sessionStorage.removeItem(OAUTH_STATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOAuthState>;
    if (
      typeof parsed?.state !== 'string' ||
      typeof parsed?.workerBaseUrl !== 'string' ||
      typeof parsed?.redirectUri !== 'string' ||
      typeof parsed?.createdAt !== 'number'
    ) {
      return null;
    }
    return {
      state: parsed.state,
      workerBaseUrl: parsed.workerBaseUrl,
      redirectUri: parsed.redirectUri,
      returnHash: typeof parsed.returnHash === 'string' ? parsed.returnHash : '',
      createdAt: parsed.createdAt,
      codeVerifier:
        typeof parsed.codeVerifier === 'string'
          ? parsed.codeVerifier
          : typeof parsed.code_verifier === 'string'
            ? parsed.code_verifier
            : undefined,
    };
  } catch {
    try {
      sessionStorage.removeItem(OAUTH_STATE_STORAGE_KEY);
    } catch {
      // ignore
    }
    return null;
  }
}

export async function probeOAuthWorker(workerBaseUrl: string): Promise<OAuthWorkerHealth> {
  const base = trimSlash(workerBaseUrl);
  if (!isSafeHttpUrl(base, { allowLocalHttp: true })) {
    return {
      ok: false,
      latencyMs: 0,
      error: 'Worker 地址格式无效：需以 https:// 开头（本地调试支持 http://localhost:...）',
    };
  }

  const started = performance.now();
  try {
    const res = await fetchWithTimeout(`${base}/health`, { cache: 'no-store' }, PROBE_TIMEOUT_MS);
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      clientId?: string;
      secretConfigured?: boolean;
      error?: string;
    };
    const ok = Boolean(data?.ok);
    return {
      ok,
      latencyMs,
      clientId: typeof data?.clientId === 'string' ? data.clientId : '',
      secretConfigured: Boolean(data?.secretConfigured),
      error: ok ? undefined : data?.error || '健康检查返回异常',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - started),
      error: err instanceof Error ? err.message : '无法连接到 OAuth Worker',
    };
  }
}

export async function startOAuthRedirect(params: {
  workerBaseUrl: string;
  clientId?: string;
  returnHash?: string;
}): Promise<void> {
  const base = trimSlash(params.workerBaseUrl);
  if (!isSafeHttpUrl(base, { allowLocalHttp: true })) {
    throw new Error('请先配置有效的 OAuth Worker 地址（需以 https:// 开头）');
  }

  let resolvedClientId = (params.clientId ?? '').trim();
  if (!resolvedClientId) {
    try {
      const res = await fetchWithTimeout(
        `${base}/api/github/config`,
        { cache: 'no-store' },
        CONFIG_TIMEOUT_MS,
      );
      if (res.ok) {
        const data = (await res.json()) as { clientId?: unknown };
        if (typeof data?.clientId === 'string' && data.clientId.trim()) {
          resolvedClientId = data.clientId.trim();
        }
      }
    } catch {
      // Fallback to default public OAuth Client ID
    }
  }
  if (!resolvedClientId) {
    resolvedClientId = DEFAULT_GITHUB_OAUTH_CLIENT_ID;
  }

  const state = generateRandomStateHex(32);
  const { codeVerifier, codeChallenge, codeChallengeMethod } = await createPkcePair();
  const redirectUri = `${window.location.origin}${window.location.pathname}`;
  const returnHash = params.returnHash ?? window.location.hash ?? '#/profile';

  saveOAuthState({
    state,
    workerBaseUrl: base,
    redirectUri,
    returnHash,
    createdAt: Date.now(),
    codeVerifier,
    code_verifier: codeVerifier,
  });

  const authParams = new URLSearchParams({
    client_id: resolvedClientId,
    redirect_uri: redirectUri,
    scope: GITHUB_OAUTH_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: codeChallengeMethod,
  });

  window.location.assign(`https://github.com/login/oauth/authorize?${authParams.toString()}`);
}

export function consumeOAuthCallbackFromLocation(): OAuthCallbackResult {
  const searchParams = new URLSearchParams(window.location.search);
  const code = searchParams.get('code');
  const returnedState = searchParams.get('state');
  const oauthError = searchParams.get('error');
  const oauthErrorDesc = searchParams.get('error_description');

  if (!code && !oauthError) {
    return { status: 'none' };
  }

  const stored = readAndClearOAuthState();

  // Immediately strip sensitive/one-time OAuth query params from the address bar
  searchParams.delete('code');
  searchParams.delete('state');
  searchParams.delete('iss');
  searchParams.delete('error');
  searchParams.delete('error_description');
  searchParams.delete('error_uri');

  const remainingSearch = searchParams.toString();
  const rawNextHash = window.location.hash || stored?.returnHash || '';
  const nextHash = rawNextHash.startsWith('#') ? rawNextHash : '';
  const cleanUrl = `${window.location.pathname}${remainingSearch ? `?${remainingSearch}` : ''}${nextHash}`;
  try {
    window.history.replaceState(null, '', cleanUrl);
  } catch {
    // ignore history errors
  }

  if (oauthError) {
    const desc = oauthErrorDesc ? `：${oauthErrorDesc}` : '';
    return {
      status: 'error',
      message: `GitHub 授权已取消或失败 (${oauthError}${desc})`,
    };
  }

  if (!stored) {
    return {
      status: 'error',
      message: 'OAuth 授权状态已过期或丢失，请重新发起 GitHub 登录',
    };
  }

  if (Date.now() - stored.createdAt > OAUTH_STATE_TTL_MS) {
    return {
      status: 'error',
      message: 'OAuth 授权已超时（超过 10 分钟），请重新点击 GitHub 登录',
    };
  }

  if (!returnedState || returnedState !== stored.state) {
    return {
      status: 'error',
      message: 'OAuth 状态校验失败（可能存在跨站请求伪造），已拒绝本次登录',
    };
  }

  const cleanCode = (code ?? '').trim();
  if (!cleanCode) {
    return {
      status: 'error',
      message: 'GitHub 未返回有效的授权码 (code)',
    };
  }

  const ready: Extract<OAuthCallbackResult, { status: 'ready' }> = {
    status: 'ready',
    code: cleanCode,
    redirectUri: stored.redirectUri,
    workerBaseUrl: stored.workerBaseUrl,
  };
  if (stored.codeVerifier) {
    ready.codeVerifier = stored.codeVerifier;
  }
  return ready;
}

export async function exchangeOAuthCode(params: {
  workerBaseUrl: string;
  code: string;
  redirectUri: string;
  codeVerifier?: string;
}): Promise<{ accessToken: string; scope: string }> {
  const base = trimSlash(params.workerBaseUrl);
  if (!isSafeHttpUrl(base, { allowLocalHttp: true })) {
    throw new Error('OAuth Worker 地址无效');
  }

  const res = await fetchWithTimeout(
    `${base}/api/github/exchange`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      cache: 'no-store',
      body: JSON.stringify({
        code: params.code,
        redirect_uri: params.redirectUri,
        ...(params.codeVerifier ? { code_verifier: params.codeVerifier } : {}),
      }),
    },
    EXCHANGE_TIMEOUT_MS,
  );

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    // non-JSON error
  }

  if (!res.ok) {
    const detail =
      (typeof data.error_description === 'string' && data.error_description) ||
      (typeof data.error === 'string' && data.error) ||
      `HTTP ${res.status}`;
    throw new Error(`GitHub 令牌交换失败：${detail}`);
  }

  const accessToken = typeof data.access_token === 'string' ? data.access_token.trim() : '';
  if (!accessToken) {
    const detail =
      (typeof data.error_description === 'string' && data.error_description) ||
      (typeof data.error === 'string' && data.error) ||
      '未返回 access_token';
    throw new Error(`GitHub 令牌交换失败：${detail}`);
  }

  return {
    accessToken,
    scope: typeof data.scope === 'string' ? data.scope : '',
  };
}

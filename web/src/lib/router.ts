import type { ActiveTab } from '../types/gitwan';

export type ParsedHashRoute =
  | { kind: 'tab'; tab: Exclude<ActiveTab, 'daily'>; channel?: string; query?: string }
  | { kind: 'daily'; date?: string }
  | { kind: 'repo'; repoId: string; mode: 'detail' | 'readme' }
  | { kind: 'compare'; repoIds: string[] };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const MAX_COMPARE_ROUTE_REPOS = 4;

function isValidRepoSegment(seg: string): boolean {
  return Boolean(seg && seg !== '.' && seg !== '..' && REPO_SEGMENT_RE.test(seg));
}

export function parseHashRoute(rawHash: string): ParsedHashRoute {
  const withoutHash = (rawHash ?? '').replace(/^#\/?/, '');
  const queryIdx = withoutHash.indexOf('?');
  const pathPart = queryIdx >= 0 ? withoutHash.slice(0, queryIdx) : withoutHash;
  const queryPart = queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : '';
  const cleaned = pathPart.replace(/\/+$/, '');
  const params = new URLSearchParams(queryPart);

  if (!cleaned || cleaned === 'discover') {
    const channel = params.get('ch')?.trim() || params.get('channel')?.trim() || undefined;
    const query = params.get('q')?.trim() || params.get('query')?.trim() || undefined;
    if (channel || query) {
      return {
        kind: 'tab',
        tab: 'discover',
        ...(channel ? { channel } : {}),
        ...(query ? { query } : {}),
      };
    }
    return { kind: 'tab', tab: 'discover' };
  }
  if (cleaned === 'subscribe') {
    return { kind: 'tab', tab: 'subscribe' };
  }
  if (cleaned === 'profile') {
    return { kind: 'tab', tab: 'profile' };
  }
  if (cleaned === 'daily') {
    return { kind: 'daily' };
  }

  if (cleaned === 'compare') {
    const rawRepos = params.get('repos') ?? '';
    const seen = new Set<string>();
    const repoIds: string[] = [];
    for (const raw of rawRepos.split(',')) {
      let decoded = raw.trim();
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // keep raw value
      }
      const parts = decoded.split('/').filter(Boolean);
      if (parts.length !== 2) continue;
      const [owner, name] = parts;
      if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) continue;
      const id = `${owner}/${name}`;
      const lower = id.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      repoIds.push(id);
      if (repoIds.length >= MAX_COMPARE_ROUTE_REPOS) break;
    }
    if (repoIds.length > 0) {
      return { kind: 'compare', repoIds };
    }
    return { kind: 'tab', tab: 'discover' };
  }

  const parts = cleaned.split('/').filter(Boolean);
  if (parts[0] === 'daily' && parts.length === 2 && DATE_RE.test(parts[1])) {
    return { kind: 'daily', date: parts[1] };
  }

  if (parts[0] === 'repo' && (parts.length === 3 || (parts.length === 4 && parts[3] === 'readme'))) {
    let owner = parts[1];
    let name = parts[2];
    try {
      owner = decodeURIComponent(owner);
      name = decodeURIComponent(name);
    } catch {
      return { kind: 'tab', tab: 'discover' };
    }
    if (isValidRepoSegment(owner) && isValidRepoSegment(name)) {
      return {
        kind: 'repo',
        repoId: `${owner}/${name}`,
        mode: parts.length === 4 ? 'readme' : 'detail',
      };
    }
  }

  return { kind: 'tab', tab: 'discover' };
}

export function buildShareUrl(hashPath: string): string {
  const normalized = hashPath.replace(/^#?\/?/, '');
  if (typeof window === 'undefined') return `#/${normalized}`;
  return `${window.location.origin}${window.location.pathname}#/${normalized}`;
}

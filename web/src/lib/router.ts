import type { ActiveTab } from '../types/gitwan';

export type ParsedHashRoute =
  | { kind: 'tab'; tab: Exclude<ActiveTab, 'daily'> }
  | { kind: 'daily'; date?: string }
  | { kind: 'repo'; repoId: string; mode: 'detail' | 'readme' };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REPO_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

function isValidRepoSegment(seg: string): boolean {
  return Boolean(seg && seg !== '.' && seg !== '..' && REPO_SEGMENT_RE.test(seg));
}

export function parseHashRoute(rawHash: string): ParsedHashRoute {
  const cleaned = (rawHash ?? '')
    .replace(/^#\/?/, '')
    .split('?')[0]
    .replace(/\/+$/, '');

  if (!cleaned || cleaned === 'discover') {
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

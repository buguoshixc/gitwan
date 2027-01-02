export interface MaintenancePulse {
  level: 'active' | 'maintained' | 'stale' | 'unknown';
  emoji: string;
  label: string;
  days: number | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Derives a maintenance pulse from the latest pushedAt timestamp:
 * 🟢 active <= 30d, 🟡 maintained <= 180d, ⚪ stale > 180d.
 */
export function getMaintenancePulse(
  pushedAt?: string | null,
  now = Date.now(),
): MaintenancePulse {
  if (!pushedAt) {
    return { level: 'unknown', emoji: '⚪', label: '暂无动态', days: null };
  }
  const ts = Date.parse(pushedAt);
  if (!Number.isFinite(ts)) {
    return { level: 'unknown', emoji: '⚪', label: '暂无动态', days: null };
  }
  const days = Math.max(0, Math.floor((now - ts) / DAY_MS));
  if (days <= 30) {
    return { level: 'active', emoji: '🟢', label: '近期活跃', days };
  }
  if (days <= 180) {
    return { level: 'maintained', emoji: '🟡', label: '稳定维护', days };
  }
  return { level: 'stale', emoji: '⚪', label: '停滞预警', days };
}

export function isNewStarRepo(createdAt?: string | null, now = Date.now()): boolean {
  if (!createdAt) return false;
  const ts = Date.parse(createdAt);
  if (!Number.isFinite(ts)) return false;
  const age = now - ts;
  return age <= 30 * DAY_MS;
}

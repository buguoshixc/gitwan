import type { InterestEvidence, RepoItem } from '../types/gitwan';

const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ACTIVE_EVIDENCES = 36;

function timeDecayedRawWeight(ev: InterestEvidence, now = Date.now()): number {
  const weight = Number.isFinite(ev.weight) ? Math.max(0, ev.weight) : 0;
  const updatedAt = Number.isFinite(ev.updatedAt) ? ev.updatedAt : now;
  const age = Math.max(0, now - updatedAt);
  return weight * Math.pow(0.5, age / HALF_LIFE_MS);
}

export function decayedWeight(ev: InterestEvidence, now = Date.now()): number {
  if (ev.blocked) return 0;
  const raw = timeDecayedRawWeight(ev, now);
  const sourceCount = Array.isArray(ev.sourceRepos) ? ev.sourceRepos.length : 0;
  // Read-time anti-noise gate: implicit signals need >= 2 distinct repos or strong explicit weight >= 2.5
  if (sourceCount < 2 && ev.weight < 2.5) {
    return raw * 0.35;
  }
  return raw;
}

export function recordRepoInterest(
  current: InterestEvidence[],
  repo: RepoItem,
  signalStrength: number, // e.g. 1.0 view, 3.0 star/read-later/deep-read
): InterestEvidence[] {
  const now = Date.now();
  const safeStrength = Number.isFinite(signalStrength) ? Math.max(0, signalStrength) : 0;
  const byKey = new Map(
    current.map((e) => [
      e.key,
      { ...e, sourceRepos: Array.isArray(e.sourceRepos) ? [...e.sourceRepos] : [] },
    ]),
  );

  const keys: Array<{ key: string; label: string; mult: number }> = [];
  if (repo.language) {
    keys.push({ key: `lang:${repo.language.toLowerCase()}`, label: repo.language, mult: 1.0 });
  }
  if (repo.category && repo.category !== 'search') {
    keys.push({ key: `cat:${repo.category}`, label: `技术栈:${repo.category}`, mult: 0.9 });
  }
  for (const topic of (repo.topics ?? []).slice(0, 3)) {
    const clean = String(topic).trim().toLowerCase();
    if (!clean) continue;
    keys.push({ key: `topic:${clean}`, label: `#${clean}`, mult: 0.8 });
  }

  for (const { key, label, mult } of keys) {
    const prev = byKey.get(key);
    if (prev?.blocked) continue;
    // Use pure time decay (without the 0.35 read-time anti-noise gate) so stored weight isn't permanently penalized
    const base = prev ? timeDecayedRawWeight(prev, now) : 0;
    const repos = prev ? prev.sourceRepos : [];
    const lowerRepoId = repo.id.toLowerCase();
    if (!repos.some((id) => id.toLowerCase() === lowerRepoId)) {
      repos.push(repo.id);
    }
    byKey.set(key, {
      key,
      label,
      weight: Math.min(20, Number((base + safeStrength * mult).toFixed(2))),
      sourceRepos: repos.slice(-10),
      updatedAt: now,
      blocked: false,
    });
  }

  // Keep user-blocked tags intact separately so active browsing never evicts explicit blocks
  const all = Array.from(byKey.values());
  const blocked = all.filter((e) => e.blocked);
  const active = all
    .filter((e) => !e.blocked)
    .sort((a, b) => decayedWeight(b, now) - decayedWeight(a, now))
    .slice(0, MAX_ACTIVE_EVIDENCES);

  return [...active, ...blocked];
}

export function rerankCandidates(params: {
  candidates: RepoItem[];
  evidences: InterestEvidence[];
  followedOwners: Set<string>;
  seenRepoIds?: Set<string>;
  round?: number;
}): RepoItem[] {
  const { candidates, evidences, followedOwners, seenRepoIds, round = 0 } = params;
  const now = Date.now();
  const weightMap = new Map<string, number>();
  const blockedKeys = new Set<string>();
  for (const ev of evidences) {
    const key = String(ev.key ?? '').trim().toLowerCase();
    if (!key) continue;
    if (ev.blocked) {
      blockedKeys.add(key);
      continue;
    }
    const w = decayedWeight(ev, now);
    if (w > 0.2) weightMap.set(key, w);
  }

  const seenLower = seenRepoIds
    ? new Set(Array.from(seenRepoIds, (id) => id.toLowerCase()))
    : null;

  const scored = candidates.map((repo, idx) => {
    const stars = Math.max(0, Number(repo.stars) || 0);
    const starsDelta24h = Math.max(0, Number(repo.starsDelta24h) || 0);
    let score = Math.log10(1 + stars) * 12 + Math.min(35, starsDelta24h * 0.25);
    if (repo.coverType !== 'poster') score += 6;
    if (repo.reFeatured) score += 8;
    if (repo.owner && followedOwners.has(repo.owner.toLowerCase())) score += 18;
    if (blockedKeys.size > 0) {
      const blockedPenalty = -2.2;
      if (repo.language && blockedKeys.has(`lang:${repo.language.toLowerCase()}`)) {
        score += blockedPenalty;
      }
      if (repo.category && blockedKeys.has(`cat:${repo.category.toLowerCase()}`)) {
        score += blockedPenalty;
      }
      for (const topic of (repo.topics ?? []).slice(0, 8)) {
        if (blockedKeys.has(`topic:${String(topic).toLowerCase()}`)) {
          score += blockedPenalty;
        }
      }
    }
    if (repo.language) score += (weightMap.get(`lang:${repo.language.toLowerCase()}`) ?? 0) * 4.5;
    if (repo.category) score += (weightMap.get(`cat:${repo.category}`) ?? 0) * 4.0;
    for (const topic of (repo.topics ?? []).slice(0, 4)) {
      score += (weightMap.get(`topic:${String(topic).toLowerCase()}`) ?? 0) * 3.5;
    }
    if (seenLower?.has(repo.id.toLowerCase())) {
      score -= 40;
    }
    // Deterministic gentle variety per shuffle round
    const hash = ((repo.id.length * 31 + idx * 17 + round * 53) % 19) * 0.65;
    return { repo, score: score + hash };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.repo);
}

/**
 * Re-ranks live GitHub Search results for a custom channel using its popularityWeight
 * and boostWords keywords (matched against name, description, topics and language).
 */
export function rankCustomChannelItems(
  items: RepoItem[],
  rule: { boostWords?: string[]; popularityWeight?: number },
): RepoItem[] {
  const boostWords = (rule.boostWords ?? [])
    .map((w) => String(w).trim().toLowerCase())
    .filter(Boolean);
  const rawPop = Number(rule.popularityWeight);
  const popularityWeight = Number.isFinite(rawPop) ? Math.min(1, Math.max(0, rawPop)) : 0.5;
  const popularityFactor = 0.35 + popularityWeight * 1.3;

  const scored = items.map((repo, idx) => {
    const stars = Math.max(0, Number(repo.stars) || 0);
    const delta = Math.max(0, Number(repo.starsDelta24h) || 0);
    let score = Math.log10(1 + stars) * 12 * popularityFactor + Math.min(35, delta * 0.25);
    if (boostWords.length > 0) {
      const hay = [
        repo.name,
        repo.owner,
        repo.desc,
        repo.zhTitle,
        repo.painPoint,
        repo.language ?? '',
        ...(repo.topics ?? []),
      ]
        .join(' ')
        .toLowerCase();
      let hits = 0;
      for (const word of boostWords) {
        if (hay.includes(word)) hits += 1;
      }
      score += hits * 22;
    }
    return { repo, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((s) => s.repo);
}

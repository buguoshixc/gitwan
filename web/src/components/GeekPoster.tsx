import type { RepoItem } from '../types/gitwan';
import { languageColor } from '../lib/constants';

function hexToHsl(hex: string): [number, number, number] {
  let clean = (hex ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (!/^[0-9a-f]{6}$/i.test(clean)) {
    return [239, 84, 67];
  }
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

/**
 * Dynamic geek poster card rendered whenever a repo has no README/social cover image
 * or when a remote image fails to load. Mirrors Flutter GeekPosterCard.
 */
export function GeekPoster({ repo, compact = false }: { repo: RepoItem; compact?: boolean }) {
  const base = languageColor(repo.language);
  const [h, s] = hexToHsl(base);
  const satDark = Math.min(78, Math.max(25, Math.round(s * 0.72)));
  const satMid = Math.min(85, Math.max(28, Math.round(s * 0.8)));

  const darkStart = `hsl(${h}, ${satDark}%, 14%)`;
  const midTone = `hsl(${h}, ${satMid}%, 25%)`;
  const glow = `hsla(${h}, ${Math.min(90, s + 10)}%, 62%, 0.25)`;

  return (
    <div
      className="relative h-full w-full overflow-hidden select-none"
      style={{ background: `linear-gradient(135deg, ${darkStart} 0%, ${midTone} 100%)` }}
    >
      {/* Dot matrix overlay */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.12) 1px, transparent 1px)',
          backgroundSize: '14px 14px',
        }}
      />
      {/* Corner glow orb */}
      <div
        className="pointer-events-none absolute -right-7 -bottom-7 h-28 w-28 rounded-full blur-md"
        style={{ background: glow }}
      />
      {/* Repo typography */}
      <div
        className={`relative flex h-full min-w-0 flex-col justify-end overflow-hidden ${
          compact ? 'p-3 pt-10' : 'p-4 pt-10'
        }`}
      >
        <span className="truncate font-mono text-[11px] text-white/75">{repo.owner}</span>
        <div
          className={`mt-0.5 line-clamp-2 break-words font-extrabold tracking-tight text-white leading-tight ${
            compact ? 'text-[14.5px]' : 'text-[18px]'
          }`}
        >
          {repo.name}
        </div>
        {repo.highlights && repo.highlights.length > 0 && (
          <div className="mt-1.5 inline-flex max-w-full">
            <span className="truncate rounded-md border border-white/20 bg-white/14 px-2 py-0.5 text-[10.5px] font-semibold text-white">
              {repo.highlights[0]}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

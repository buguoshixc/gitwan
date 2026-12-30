import { GitCompareArrows, Trash2, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { MAX_COMPARE_REPOS } from '../lib/compare';

export function CompareTray() {
  const {
    compareRepos,
    toggleCompareRepo,
    clearCompareRepos,
    openCompareModal,
    compareModalOpen,
    activeReaderRepo,
  } = useApp();

  if (compareRepos.length === 0 || compareModalOpen || activeReaderRepo) {
    return null;
  }

  return (
    <div
      role="region"
      aria-label="项目对比托盘"
      className="pointer-events-none fixed inset-x-0 bottom-16 z-40 flex justify-center px-3 md:bottom-4"
    >
      <div
        className="pointer-events-auto flex max-w-3xl flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2.5 shadow-2xl backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--gw-card) 94%, transparent)',
          borderColor: 'var(--gw-accent)',
        }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-extrabold"
            style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            对比台 ({compareRepos.length}/{MAX_COMPARE_REPOS})
          </span>

          {compareRepos.map((repo) => (
            <span
              key={repo.id}
              className="inline-flex max-w-[160px] items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[11px] font-semibold"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-canvas)',
                color: 'var(--gw-ink-primary)',
              }}
            >
              <span className="truncate">{repo.name}</span>
              <button
                type="button"
                onClick={() => toggleCompareRepo(repo)}
                aria-label={`从对比台移除 ${repo.id}`}
                className="shrink-0 opacity-65 transition-opacity hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={clearCompareRepos}
            className="inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition-opacity hover:opacity-80"
            style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-muted)' }}
            title="清空对比台"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">清空</span>
          </button>

          <button
            type="button"
            onClick={openCompareModal}
            disabled={compareRepos.length < 2}
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-45"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
            title={compareRepos.length < 2 ? '再选 1 个仓库即可并排对比' : '打开项目对比矩阵'}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            {compareRepos.length < 2 ? '再选 1 个对比' : '开始对比'}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { RepoItem } from '../types/gitwan';
import { RepoMasonryCard } from './RepoMasonryCard';

function getColumnCount(width: number): number {
  if (width >= 1360) return 5;
  if (width >= 1040) return 4;
  if (width >= 720) return 3;
  return 2;
}

/**
 * Balanced left-to-right masonry grid: 2 cols on mobile, 3 on tablet, 4-5 on desktop.
 */
export function MasonryGrid({
  items,
  onOpen,
  onTopicClick,
}: {
  items: RepoItem[];
  onOpen: (repo: RepoItem) => void;
  onTopicClick?: (topic: string) => void;
}) {
  const [colCount, setColCount] = useState<number>(() =>
    typeof window !== 'undefined' ? getColumnCount(window.innerWidth) : 4,
  );

  useEffect(() => {
    const onResize = () => setColCount(getColumnCount(window.innerWidth));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  if (items.length === 0) return null;

  const columns: RepoItem[][] = Array.from({ length: colCount }, () => []);
  const colHeights: number[] = Array.from({ length: colCount }, () => 0);

  for (const item of items) {
    let minIdx = 0;
    for (let i = 1; i < colCount; i++) {
      if (colHeights[i] < colHeights[minIdx]) minIdx = i;
    }
    columns[minIdx].push(item);
    const isRealtimeRaw = Boolean(item.isRealtimeSearch && !item.aiEnriched);
    const aspect = isRealtimeRaw
      ? 1.18
      : Math.min(1.28, Math.max(0.78, item.aspectHint || 1.05));
    const extraReason = item.aiRecommendReason ? 0.16 : 0;
    colHeights[minIdx] += 1 / aspect + 0.58 + extraReason;
  }

  return (
    <div
      className="grid items-start gap-3 sm:gap-3.5"
      style={{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }}
    >
      {columns.map((col, idx) => (
        <div key={idx} className="flex flex-col gap-3 sm:gap-3.5">
          {col.map((repo) => (
            <RepoMasonryCard
              key={repo.id}
              repo={repo}
              onOpen={onOpen}
              onTopicClick={onTopicClick}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

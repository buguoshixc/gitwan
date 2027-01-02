import { useEffect, useRef, useState } from 'react';
import type { RepoItem } from '../types/gitwan';
import { RepoMasonryCard } from './RepoMasonryCard';

const EMPTY_ID_SET = new Set<string>();
const noopToggle = () => undefined;

function getColumnCount(width: number): number {
  if (width >= 1360) return 5;
  if (width >= 1040) return 4;
  if (width >= 720) return 3;
  return 2;
}

interface MasonryLayout {
  colCount: number;
  ids: string[];
  itemColumns: Map<string, number>;
}

function estimateItemHeight(item: RepoItem): number {
  const isRealtimeRaw = Boolean(item.isRealtimeSearch && !item.aiEnriched);
  const aspect = isRealtimeRaw ? 1.18 : Math.min(1.28, Math.max(0.78, item.aspectHint || 1.05));
  const extraReason = item.aiRecommendReason ? 0.16 : 0;
  return 1 / aspect + 0.58 + extraReason;
}

/**
 * Assigns items to columns. When the new list is a pure append of the previous one at the same
 * column count, existing items keep their original column and only new items are balanced into
 * the shortest columns — so infinite-scroll appends never move/remount already-rendered cards.
 * Any other change (resize changing colCount, sort/filter/channel switch) rebalances from scratch.
 */
function buildColumns(
  items: RepoItem[],
  colCount: number,
  previous: MasonryLayout | null,
): { columns: RepoItem[][]; layout: MasonryLayout } {
  const columns: RepoItem[][] = Array.from({ length: colCount }, () => []);
  const colHeights: number[] = Array.from({ length: colCount }, () => 0);
  const itemColumns = new Map<string, number>();

  const canKeepAssignments = Boolean(
    previous &&
      previous.colCount === colCount &&
      previous.ids.length <= items.length &&
      previous.ids.every((id, index) => items[index]?.id === id),
  );

  for (const item of items) {
    let colIdx = canKeepAssignments ? previous?.itemColumns.get(item.id) : undefined;
    if (colIdx === undefined || colIdx < 0 || colIdx >= colCount) {
      colIdx = 0;
      for (let i = 1; i < colCount; i++) {
        if (colHeights[i] < colHeights[colIdx]) colIdx = i;
      }
    }
    itemColumns.set(item.id, colIdx);
    columns[colIdx].push(item);
    colHeights[colIdx] += estimateItemHeight(item);
  }

  return {
    columns,
    layout: { colCount, ids: items.map((item) => item.id), itemColumns },
  };
}

/**
 * Balanced left-to-right masonry grid: 2 cols on mobile, 3 on tablet, 4-5 on desktop.
 */
export function MasonryGrid({
  items,
  onOpen,
  onTopicClick,
  starredIds = EMPTY_ID_SET,
  compareIds = EMPTY_ID_SET,
  imageProxyTemplate = '',
  onToggleStar,
  onToggleCompare,
}: {
  items: RepoItem[];
  onOpen: (repo: RepoItem) => void;
  onTopicClick?: (topic: string) => void;
  starredIds?: Set<string>;
  compareIds?: Set<string>;
  imageProxyTemplate?: string;
  onToggleStar?: (repo: RepoItem) => void;
  onToggleCompare?: (repo: RepoItem) => void;
}) {
  const [colCount, setColCount] = useState<number>(() =>
    typeof window !== 'undefined' ? getColumnCount(window.innerWidth) : 4,
  );
  const layoutRef = useRef<MasonryLayout | null>(null);

  useEffect(() => {
    let rafId = 0;
    const onResize = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        setColCount(getColumnCount(window.innerWidth));
      });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  if (items.length === 0) return null;

  const { columns, layout } = buildColumns(items, colCount, layoutRef.current);
  layoutRef.current = layout;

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
              isStarred={starredIds.has(repo.id)}
              inCompare={compareIds.has(repo.id)}
              imageProxyTemplate={imageProxyTemplate}
              onOpen={onOpen}
              onToggleStar={onToggleStar ?? noopToggle}
              onToggleCompare={onToggleCompare ?? noopToggle}
              onTopicClick={onTopicClick}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

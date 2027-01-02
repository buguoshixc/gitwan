export type CoverType = 'readme' | 'social' | 'poster';

export type TrendingSource =
  | 'trending_daily'
  | 'trending_weekly'
  | 'new_7d'
  | 'rising_30d'
  | 'stack';

export interface StackConfig {
  id: string;
  name: string;
  description: string;
  queries: string[];
  topics: string[];
  languages: string[];
  keywords: string[];
  minStars: number;
}

export interface RawRepoCandidate {
  id: string; // owner/repo
  name: string;
  owner: string;
  avatarUrl: string;
  defaultBranch: string;
  stars: number;
  starsDelta24h: number;
  forks: number;
  language: string | null;
  license: string | null;
  topics: string[];
  category: string;
  desc: string;
  htmlUrl: string;
  createdAt?: string;
  updatedAt?: string;
  pushedAt?: string;
  trendingSource: TrendingSource;
  readmeRaw?: string;
  homepage?: string;
  openIssues?: number;
  ownerType?: 'User' | 'Organization';
}

export interface RepoCardItem {
  id: string;
  name: string;
  owner: string;
  avatarUrl: string;
  defaultBranch: string;
  stars: number;
  starsDelta24h: number;
  forks?: number;
  language: string | null;
  license?: string | null;
  topics: string[];
  category: string;
  zhTitle: string;
  painPoint: string;
  highlights: string[];
  desc: string;
  images: string[];
  coverType: CoverType;
  aspectHint: number;
  htmlUrl: string;
  homepage?: string;
  openIssues?: number;
  ownerType?: 'User' | 'Organization';
  createdAt?: string;
  updatedAt?: string;
  pushedAt?: string;
  trendingSource?: TrendingSource;
  reFeatured?: boolean;
  aiEnriched?: boolean;
}

export interface DailyJson {
  date: string;
  headline: string;
  summary: string;
  items: RepoCardItem[];
}

export interface ChannelJson {
  id: string;
  name: string;
  updatedAt: string;
  items: RepoCardItem[];
}

export interface FeedWeekJson {
  week: string;
  updatedAt: string;
  items: RepoCardItem[];
}

export interface FeedPoolJson {
  schemaVersion: 1;
  updatedAt: string;
  count: number;
  items: RepoCardItem[];
}

export interface ManifestStackEntry {
  id: string;
  name: string;
  count: number;
}

export interface ManifestJson {
  schemaVersion: 1;
  updatedAt: string;
  latestDaily: string;
  availableDailies: string[];
  feedWeeks: string[];
  stacks: ManifestStackEntry[];
  poolPath?: string;
}

export interface HistoryIndexEntry {
  id: string;
  lastFeaturedAt: string; // YYYY-MM-DD
  starsAtFeatured: number;
}

export interface HistoryIndexJson {
  updatedAt: string;
  entries: Record<string, HistoryIndexEntry>;
}

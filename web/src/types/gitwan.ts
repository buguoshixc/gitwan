export type ThemeKind = 'light' | 'dark' | 'sepia';

export type CoverType = 'readme' | 'social' | 'poster';

export type TrendingSource =
  | 'trending_daily'
  | 'trending_weekly'
  | 'new_7d'
  | 'rising_30d'
  | 'stack';

export interface RepoItem {
  id: string; // owner/repo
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
  isRealtimeSearch?: boolean;
  aiRecommendReason?: string;
}

export interface DailyBriefing {
  date: string;
  headline: string;
  summary: string;
  items: RepoItem[];
}

export interface ChannelData {
  id: string;
  name: string;
  updatedAt: string;
  items: RepoItem[];
}

export interface FeedWeekData {
  week: string;
  updatedAt: string;
  items: RepoItem[];
}

export interface ManifestStackEntry {
  id: string;
  name: string;
  count: number;
}

export interface FeedManifest {
  schemaVersion: number;
  updatedAt: string;
  latestDaily: string;
  availableDailies: string[];
  feedWeeks: string[];
  stacks: ManifestStackEntry[];
  poolPath?: string;
}

export interface GitHubUserProfile {
  login: string;
  name: string | null;
  avatarUrl: string;
  bio: string | null;
  publicRepos: number;
  followers: number;
  following: number;
  htmlUrl: string;
}

export interface GitHubRateLimit {
  limit: number;
  remaining: number;
  resetAt?: number; // ms epoch
}

export interface ReleaseAiHighlights {
  newFeatures: string[];
  breakingChanges: string[];
  upgradeAdvice: string;
}

export interface ReleaseRadarItem {
  repoId: string;
  tagName: string;
  releaseName: string;
  body: string;
  publishedAt: string;
  htmlUrl: string;
  isPrerelease: boolean;
  isDraft: boolean;
  isPinned?: boolean;
  isMuted?: boolean;
  aiSummary?: ReleaseAiHighlights;
}

export interface CustomChannelRule {
  id: string;
  name: string;
  query: string;
  lang?: string;
  days: number;
  minStars: number;
  popularityWeight: number;
  boostWords: string[];
  createdAt: string;
}

export interface LocalCollection {
  id: string;
  name: string;
  repoIds: string[];
  createdAt: string;
}

export interface InterestEvidence {
  key: string; // e.g. "lang:Rust", "topic:llm", "cat:ai"
  label: string;
  weight: number;
  sourceRepos: string[];
  updatedAt: number; // ms epoch
  blocked?: boolean;
}

export interface OfflineReadmeCache {
  repoId: string;
  originalMarkdown: string;
  chineseMarkdown?: string;
  chineseFilePath?: string;
  cachedAt: number;
}

export interface AiProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  hint: string;
}

export interface AppSettings {
  theme: ThemeKind;
  readerFontSize: number; // 14 ~ 20
  readerTheme?: string;
  readerLineHeight?: number;
  preferChineseReadme?: boolean;
  followSyncToGithub?: boolean;
  customDataBaseUrl: string;
  imageProxyTemplate: string;
  oauthWorkerUrl: string;
  oauthClientId: string;
  subscribedStacks: string[];
  privacyDisableInterestTracking: boolean;
  aiPresetId: string;
  aiBaseUrl: string;
  aiModel: string;
  aiDailyTokenBudget: number;
  aiTokensUsedToday: number;
  aiTokenDate: string; // YYYY-MM-DD
}

export type ActiveTab = 'discover' | 'daily' | 'subscribe' | 'profile';

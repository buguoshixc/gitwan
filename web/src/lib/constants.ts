import type { AiProviderPreset, AppSettings } from '../types/gitwan';
import { isSafeHttpUrl } from './urlSafety';

export const REPO_OWNER = 'buguoshixc';
export const REPO_NAME = 'gitwan';
export const REPO_GITHUB_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
export const REPO_RELEASES_URL = `${REPO_GITHUB_URL}/releases`;

export const DEFAULT_PAGES_DATA_URL = `https://${REPO_OWNER}.github.io/${REPO_NAME}`;
export const DEFAULT_JSDELIVR_DATA_URL = `https://cdn.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@data`;

export interface BuiltInStack {
  id: string;
  name: string;
  shortName: string;
  emoji: string;
  description: string;
  fallbackQueries: string[];
}

export const BUILT_IN_STACKS: BuiltInStack[] = [
  {
    id: 'ai',
    name: 'AI & Agent',
    shortName: 'AI & Agent',
    emoji: '🤖',
    description: 'LLM、Agent、推理框架与多模态工具',
    fallbackQueries: ['topic:llm stars:>80', 'topic:ai-agent stars:>50'],
  },
  {
    id: 'productivity',
    name: '效率工具',
    shortName: '效率工具',
    emoji: '⚡',
    description: 'CLI、终端增强、知识管理与自动化',
    fallbackQueries: ['topic:productivity stars:>80', 'topic:cli stars:>100'],
  },
  {
    id: 'cross-platform',
    name: 'Flutter / 跨端',
    shortName: 'Flutter / 跨端',
    emoji: '📱',
    description: 'Flutter、Tauri、Electron 与移动跨端',
    fallbackQueries: ['topic:flutter stars:>40', 'topic:tauri stars:>60'],
  },
  {
    id: 'web',
    name: '前端 & Web',
    shortName: '前端 & Web',
    emoji: '🌐',
    description: 'TypeScript、React、Vue、CSS 动效与工程',
    fallbackQueries: ['topic:typescript stars:>120', 'topic:nextjs stars:>80'],
  },
  {
    id: 'backend',
    name: '后端 & 云原生',
    shortName: '后端 & 云原生',
    emoji: '☁️',
    description: 'Go、数据库、K8s、Docker 与微服务',
    fallbackQueries: ['topic:golang stars:>100', 'topic:docker stars:>100'],
  },
  {
    id: 'rust-sys',
    name: 'Rust / 系统',
    shortName: 'Rust / 系统',
    emoji: '🦀',
    description: 'Rust、Zig、C/C++、编译器与底层设施',
    fallbackQueries: ['language:Rust stars:>80', 'language:Zig stars:>50'],
  },
  {
    id: 'hardware',
    name: '硬件 & 机器人',
    shortName: '硬件 & 机器人',
    emoji: '🦾',
    description: 'ESP32、ROS、嵌入式、IoT 与开源硬件',
    fallbackQueries: ['topic:robotics stars:>40', 'topic:esp32 stars:>40'],
  },
  {
    id: 'fun-game',
    name: '游戏 & 创意',
    shortName: '游戏 & 创意',
    emoji: '🎮',
    description: '游戏引擎、Shader、生成艺术与极客整活',
    fallbackQueries: ['topic:game-engine stars:>50', 'topic:gamedev stars:>50'],
  },
];

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    requiresKey: true,
    hint: '高性价比中文极客解读推荐',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    requiresKey: true,
    hint: '官方 OpenAI Chat Completions 接口',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    requiresKey: true,
    hint: '一站式路由多家模型，浏览器直连友好',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    requiresKey: true,
    hint: '国内高速 OpenAI 兼容托管服务',
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:7b',
    requiresKey: false,
    hint: '零费用本地模型（需允许浏览器跨域 OLLAMA_ORIGINS=*）',
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容接口',
    baseUrl: '',
    defaultModel: '',
    requiresKey: true,
    hint: '填写任意兼容 /v1/chat/completions 的端点',
  },
];

export const GUEST_RADAR_SEEDS = [
  'flutter/flutter',
  'astral-sh/uv',
  'ollama/ollama',
  'tauri-apps/tauri',
  'zed-industries/zed',
  'vitejs/vite',
];

export function getLocalDateKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  readerFontSize: 15.5,
  customDataBaseUrl: '',
  imageProxyTemplate: '',
  oauthWorkerUrl: '',
  oauthClientId: '',
  subscribedStacks: ['ai', 'productivity', 'web', 'rust-sys'],
  privacyDisableInterestTracking: false,
  aiPresetId: 'deepseek',
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiModel: 'deepseek-chat',
  aiDailyTokenBudget: 120000,
  aiTokensUsedToday: 0,
  aiTokenDate: getLocalDateKey(),
};

const LANGUAGE_COLORS: Record<string, string> = {
  rust: '#DEA584',
  python: '#3572A5',
  typescript: '#3178C6',
  javascript: '#F1E05A',
  dart: '#00B4AB',
  go: '#00ADD8',
  'c++': '#F34B7D',
  c: '#555555',
  java: '#B07219',
  kotlin: '#A97BFF',
  swift: '#F05138',
  zig: '#EC915C',
  vue: '#41B883',
  'c#': '#178600',
  shell: '#89E051',
  svelte: '#FF3E00',
  ruby: '#701516',
  php: '#4F5D95',
};

export function languageColor(language?: string | null): string {
  if (!language) return '#6366F1';
  return LANGUAGE_COLORS[language.toLowerCase()] ?? '#6366F1';
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(value));
}

export function formatRelativeDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  return iso.slice(0, 10);
}

export function rewriteImageUrl(url: string, template: string): string {
  const cleanUrl = url.trim();
  const tpl = template.trim();
  if (!cleanUrl || !tpl) return cleanUrl;
  if (!isSafeHttpUrl(cleanUrl)) return cleanUrl;
  if (tpl.includes('{url}')) {
    const sample = tpl.replaceAll('{url}', encodeURIComponent(cleanUrl));
    return isSafeHttpUrl(sample) ? sample : cleanUrl;
  }
  if (!isSafeHttpUrl(tpl)) return cleanUrl;
  return `${tpl.replace(/\/+$/, '')}/${cleanUrl}`;
}

export function buildAgentInstallPrompt(repo: {
  id: string;
  htmlUrl: string;
  zhTitle?: string;
  desc?: string;
  language?: string | null;
}): string {
  return `请帮我安装并配置开源项目 ${repo.id}（${repo.htmlUrl}）。
项目简介：${repo.zhTitle && repo.zhTitle.trim().length > 0 ? repo.zhTitle : repo.desc || repo.id}
主要语言：${repo.language || '未知'}
请先检查当前环境依赖，阅读仓库 README 中的安装步骤，在安全的前提下帮我完成克隆、依赖安装与最小可运行验证。`;
}

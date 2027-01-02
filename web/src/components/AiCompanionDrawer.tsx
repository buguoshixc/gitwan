import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Marked } from 'marked';
import { KeyRound, Languages, Send, Sparkles, Square, X } from 'lucide-react';
import type { RepoItem } from '../types/gitwan';
import type { ReadmeSection } from '../lib/readmePreprocessor';
import { buildAiContextSlice } from '../lib/readmePreprocessor';
import { sanitizeRichHtml } from '../lib/safeHtml';
import { aiComplete, aiStreamChat } from '../lib/aiClient';
import { useApp } from '../context/AppContext';

const aiMarked = new Marked({ gfm: true, breaks: true });

function renderAiMarkdown(md: string): string {
  const html = aiMarked.parse(md) as string;
  return sanitizeRichHtml(html);
}

interface ChatMsg {
  id: number;
  role: 'user' | 'assistant';
  content: string;
}

const ChatMessageBubble = memo(function ChatMessageBubble({ msg }: { msg: ChatMsg }) {
  const renderedHtml = useMemo(
    () => (msg.role === 'assistant' && msg.content ? renderAiMarkdown(msg.content) : ''),
    [msg.role, msg.content],
  );

  return (
    <div
      className={`min-w-0 overflow-x-hidden rounded-xl p-3 text-xs leading-relaxed ${
        msg.role === 'user' ? 'ml-6 whitespace-pre-wrap break-words' : 'mr-2 border'
      }`}
      style={{
        backgroundColor: msg.role === 'user' ? 'var(--gw-accent-solid)' : 'var(--gw-canvas)',
        color: msg.role === 'user' ? '#fff' : 'var(--gw-ink-primary)',
        borderColor: 'var(--gw-border)',
      }}
    >
      {msg.role === 'user' || !msg.content ? (
        msg.content || '思考中…'
      ) : (
        <div
          className="gw-markdown gw-markdown-compact"
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
      )}
    </div>
  );
});

const QUICK_PROMPTS = [
  '30 秒讲清楚这个项目解决什么痛点、核心架构是什么？',
  '如何在本地快速安装、运行并跑通最小示例？',
  '它相比同类开源方案有哪些优势和潜在局限？',
];

export function AiCompanionDrawer({
  repo,
  markdown,
  sections,
  onClose,
}: {
  repo: RepoItem;
  markdown: string;
  sections: ReadmeSection[];
  onClose: () => void;
}) {
  const {
    getAiRuntimeConfig,
    showToast,
    setActiveTab,
  } = useApp();

  const [mode, setMode] = useState<'chat' | 'translate'>('chat');
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [selectedSectionIdx, setSelectedSectionIdx] = useState<number>(sections[0]?.index ?? 0);
  const [translatedText, setTranslatedText] = useState('');
  const [translating, setTranslating] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const translateAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const translateReqIdRef = useRef(0);
  const nextMsgIdRef = useRef(1);
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);

  const runtimeCfg = getAiRuntimeConfig();
  const missingConfigReason = !runtimeCfg.baseUrl.trim() || !runtimeCfg.model.trim()
    ? '尚未配置 AI 接口地址或模型名称'
    : runtimeCfg.requiresKey && !runtimeCfg.apiKey.trim()
      ? '尚未配置 AI API Key（或切换本地 Ollama 免费模型）'
      : null;

  const translatedHtml = useMemo(
    () => (translatedText ? renderAiMarkdown(translatedText) : ''),
    [translatedText],
  );

  // Abort any in-flight stream & invalidate translations on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      translateAbortRef.current?.abort();
      translateAbortRef.current = null;
      translateReqIdRef.current += 1;
    };
  }, []);

  // Reset state & abort in-flight work if repo changes
  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    translateReqIdRef.current += 1;
    setMessages([]);
    setInput('');
    setStreaming(false);
    setTranslatedText('');
    setTranslating(false);
    shouldAutoScrollRef.current = true;
  }, [repo.id]);

  // Keep selectedSectionIdx valid when sections change (e.g. English <-> Chinese toggle)
  useEffect(() => {
    translateAbortRef.current?.abort();
    translateAbortRef.current = null;
    translateReqIdRef.current += 1;
    setTranslating(false);
    setTranslatedText('');
    if (sections.length === 0) {
      setSelectedSectionIdx(0);
    } else if (!sections.some((s) => s.index === selectedSectionIdx)) {
      setSelectedSectionIdx(sections[0].index);
    }
  }, [sections]);

  // Smart auto-scroll to bottom when messages arrive/stream
  useEffect(() => {
    const el = chatListRef.current;
    if (!el || !shouldAutoScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, mode]);

  const handleJumpToAiSettings = () => {
    abortRef.current?.abort();
    onClose();
    // Navigate directly to profile without triggering async history.back() races from modal closers
    setActiveTab('profile');
  };

  const sendQuestion = async (question: string) => {
    const clean = question.trim();
    if (!clean || streaming) return;

    const cfg = getAiRuntimeConfig();
    if (!cfg.baseUrl.trim() || !cfg.model.trim() || (cfg.requiresKey && !cfg.apiKey.trim())) {
      showToast('请先前往「我的 → AI 模型中心」完成接口与 API Key 配置', 'error');
      return;
    }

    const userMsg: ChatMsg = { id: nextMsgIdRef.current++, role: 'user', content: clean };
    const assistantId = nextMsgIdRef.current++;
    const nextHistory = [...messages, userMsg];
    shouldAutoScrollRef.current = true;
    setMessages([...nextHistory, { id: assistantId, role: 'assistant', content: '' }]);
    setInput('');
    setStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    let acc = '';
    try {
      const contextSlice = buildAiContextSlice(markdown, 7200);
      const systemPrompt = `你是 GitWan 的开源项目 AI 伴读助手。基于以下仓库 ${repo.id} 的 README 精简上下文，用简洁清晰的中文回答开发者提问，可给出关键命令或代码片段。\n\n--- README 节选 ---\n${contextSlice}`;

      for await (const delta of aiStreamChat(cfg, {
        systemPrompt,
        messages: nextHistory.map(({ role, content }) => ({ role, content })),
        signal: controller.signal,
      })) {
        if (!mountedRef.current || controller.signal.aborted) break;
        acc += delta;
        const snapshot = acc;
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: snapshot } : m)),
        );
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if ((err as Error).name === 'AbortError') {
        if (!acc) {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: '（已停止生成）' } : m)),
          );
        }
      } else {
        const msg = err instanceof Error ? err.message : 'AI 伴读请求失败';
        showToast(msg, 'error');
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: acc ? `${acc}\n\n⚠️ 生成中断：${msg}` : `⚠️ ${msg}` }
              : m,
          ),
        );
      }
    } finally {
      if (mountedRef.current) {
        if (controller.signal.aborted && !acc) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId && !m.content ? { ...m, content: '（已停止生成）' } : m,
            ),
          );
        }
        setStreaming(false);
      }
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const translateSection = async () => {
    const sec = sections.find((s) => s.index === selectedSectionIdx) ?? sections[0];
    if (!sec || translating) return;

    const cfg = getAiRuntimeConfig();
    if (!cfg.baseUrl.trim() || !cfg.model.trim() || (cfg.requiresKey && !cfg.apiKey.trim())) {
      showToast('请先前往「我的 → AI 模型中心」完成接口与 API Key 配置', 'error');
      return;
    }

    const reqId = ++translateReqIdRef.current;
    translateAbortRef.current?.abort();
    const controller = new AbortController();
    translateAbortRef.current = controller;
    setTranslating(true);
    setTranslatedText('');
    try {
      const res = await aiComplete(cfg, {
        systemPrompt:
          '你是技术文档翻译专家。将用户提供的 GitHub README 章节准确翻译为自然流畅的简体中文 Markdown，保留代码块、命令行与专业术语。',
        userPrompt: sec.markdown.slice(0, 6000),
        signal: controller.signal,
      });
      if (!mountedRef.current || translateReqIdRef.current !== reqId) return;
      setTranslatedText(res.content);
    } catch (err) {
      if (!mountedRef.current || translateReqIdRef.current !== reqId) return;
      if ((err as Error).name !== 'AbortError') {
        showToast(err instanceof Error ? err.message : '章节翻译失败', 'error');
      }
    } finally {
      if (translateAbortRef.current === controller) {
        translateAbortRef.current = null;
      }
      if (mountedRef.current && translateReqIdRef.current === reqId) {
        setTranslating(false);
      }
    }
  };

  return (
    <aside
      className="flex h-full w-full flex-col border-l xl:w-[390px]"
      style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{ borderColor: 'var(--gw-border)' }}
      >
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4" style={{ color: 'var(--gw-accent)' }} />
          <span className="text-sm font-bold" style={{ color: 'var(--gw-ink-primary)' }}>
            AI 伴读助手
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭 AI 伴读"
          className="rounded-lg p-1"
          style={{ color: 'var(--gw-ink-muted)' }}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Missing AI configuration banner */}
      {missingConfigReason && (
        <div
          className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5 text-xs"
          style={{
            borderColor: 'var(--gw-border)',
            backgroundColor: 'var(--gw-accent-soft)',
            color: 'var(--gw-ink-primary)',
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--gw-accent)' }} />
            <span className="truncate">{missingConfigReason}</span>
          </div>
          <button
            type="button"
            onClick={handleJumpToAiSettings}
            className="shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold text-white"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            去配置
          </button>
        </div>
      )}

      {/* Mode Switch */}
      <div
        role="tablist"
        aria-label="AI 伴读模式"
        className="flex gap-1.5 border-b p-2.5"
        style={{ borderColor: 'var(--gw-border)' }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'chat'}
          onClick={() => setMode('chat')}
          className="flex-1 rounded-lg py-1.5 text-xs font-bold transition-colors"
          style={{
            backgroundColor: mode === 'chat' ? 'var(--gw-accent-soft)' : 'transparent',
            color: mode === 'chat' ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
          }}
        >
          流式问答伴读
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'translate'}
          onClick={() => setMode('translate')}
          className="flex-1 rounded-lg py-1.5 text-xs font-bold transition-colors"
          style={{
            backgroundColor: mode === 'translate' ? 'var(--gw-accent-soft)' : 'transparent',
            color: mode === 'translate' ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
          }}
        >
          单章节按需翻译
        </button>
      </div>

      {mode === 'chat' ? (
        <>
          <div
            ref={chatListRef}
            onScroll={() => {
              const el = chatListRef.current;
              if (!el) return;
              shouldAutoScrollRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
            }}
            className="flex-1 space-y-3 overflow-y-auto p-3.5"
          >
            {messages.length === 0 ? (
              <div className="space-y-2.5">
                <p className="text-xs leading-relaxed" style={{ color: 'var(--gw-ink-muted)' }}>
                  已按章节智能切片提取核心 README 上下文（省 Token），点击下方快捷问题或自由提问：
                </p>
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void sendQuestion(q)}
                    className="block w-full rounded-xl border p-2.5 text-left text-xs font-medium transition-colors hover:opacity-85"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            ) : (
              messages.map((m) => <ChatMessageBubble key={m.id} msg={m} />)
            )}
          </div>

          <form
            className="flex items-center gap-2 border-t p-3"
            style={{ borderColor: 'var(--gw-border)' }}
            onSubmit={(e) => {
              e.preventDefault();
              void sendQuestion(input);
            }}
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="针对本文档向 AI 提问…"
              className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-canvas)',
                color: 'var(--gw-ink-primary)',
              }}
            />
            {streaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="shrink-0 rounded-xl p-2 text-white"
                style={{ backgroundColor: 'var(--gw-danger)' }}
                title="停止生成"
                aria-label="停止生成"
              >
                <Square className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="发送提问"
                className="shrink-0 rounded-xl p-2 text-white disabled:opacity-50"
                style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                disabled={!input.trim()}
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </form>
        </>
      ) : (
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3.5">
          <div className="text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
            仅翻译选中的单个章节，避免整篇长文浪费 Token：
          </div>
          {sections.length > 0 ? (
            <select
              value={selectedSectionIdx}
              onChange={(e) => setSelectedSectionIdx(Number(e.target.value))}
              className="rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-canvas)',
                color: 'var(--gw-ink-primary)',
              }}
            >
              {sections.map((s) => (
                <option key={s.index} value={s.index}>
                  {s.heading} ({s.markdown.length} 字)
                </option>
              ))}
            </select>
          ) : (
            <div className="rounded-xl border px-3 py-2 text-xs" style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-muted)' }}>
              当前文档无可翻译章节
            </div>
          )}
          <button
            type="button"
            onClick={() => void translateSection()}
            disabled={translating || sections.length === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <Languages className="h-4 w-4" />
            {translating ? '正在翻译该章节…' : '翻译所选章节'}
          </button>
          {translatedText && (
            <div
              className="gw-markdown gw-markdown-compact min-w-0 flex-1 overflow-y-auto rounded-xl border p-3 text-xs leading-relaxed"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-canvas)',
                color: 'var(--gw-ink-primary)',
              }}
              dangerouslySetInnerHTML={{ __html: translatedHtml }}
            />
          )}
        </div>
      )}
    </aside>
  );
}

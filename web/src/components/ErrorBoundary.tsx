import React from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error ?? '未知渲染错误');
    return { hasError: true, errorMessage: message };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[GitWan ErrorBoundary]', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetView = () => {
    try {
      window.history.replaceState(null, '', '#/discover');
    } catch {
      // ignore history errors
    }
    this.setState({ hasError: false, errorMessage: '' });
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        className="flex min-h-screen items-center justify-center p-4"
        style={{ backgroundColor: 'var(--gw-canvas)', color: 'var(--gw-ink-primary)' }}
      >
        <div
          className="w-full max-w-md rounded-2xl border p-6 text-center shadow-lg"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <div
            className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl"
            style={{ backgroundColor: 'rgba(248, 81, 73, 0.14)', color: 'var(--gw-danger)' }}
          >
            <AlertTriangle className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-lg font-extrabold">页面渲染遇到了意外问题</h1>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: 'var(--gw-ink-muted)' }}>
            你的本地收藏、笔记与设置均已安全保存在浏览器中，不会丢失。
          </p>
          {this.state.errorMessage && (
            <pre
              className="mt-3 max-h-28 overflow-auto rounded-xl border p-2.5 text-left font-mono text-[11px]"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-canvas)',
                color: 'var(--gw-danger)',
              }}
            >
              {this.state.errorMessage}
            </pre>
          )}
          <div className="mt-5 flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={this.handleResetView}
              className="inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-primary)' }}
            >
              <Home className="h-3.5 w-3.5" />
              重置视图并重试
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
              style={{ backgroundColor: 'var(--gw-accent-solid)' }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新加载页面
            </button>
          </div>
        </div>
      </div>
    );
  }
}

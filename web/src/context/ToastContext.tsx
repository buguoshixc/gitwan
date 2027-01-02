import React, { createContext, useCallback, useContext, useState } from 'react';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

type ShowToastFn = (message: string, tone?: ToastTone) => void;

// Split action and state contexts so transient toasts never re-render AppProvider consumers
const ToastActionsContext = createContext<ShowToastFn | null>(null);
const ToastStateContext = createContext<ToastItem[]>([]);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const showToast = useCallback<ShowToastFn>((message, tone = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3200);
    }
  }, []);

  return (
    <ToastActionsContext.Provider value={showToast}>
      <ToastStateContext.Provider value={toasts}>{children}</ToastStateContext.Provider>
    </ToastActionsContext.Provider>
  );
}

export function useToastActions(): ShowToastFn {
  const ctx = useContext(ToastActionsContext);
  if (!ctx) throw new Error('useToastActions must be used inside ToastProvider');
  return ctx;
}

export function useToastState(): ToastItem[] {
  return useContext(ToastStateContext);
}

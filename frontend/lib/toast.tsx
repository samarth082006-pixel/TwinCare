"use client";

import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { createContext, ReactNode, useCallback, useContext, useMemo, useRef, useState } from "react";

type Tone = "ok" | "error" | "info";
type Toast = { id: number; tone: Tone; title: string; body?: string };
type Api = { toast: (t: { tone?: Tone; title: string; body?: string }) => void };

const Ctx = createContext<Api>({ toast: () => {} });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const toast = useCallback<Api["toast"]>(({ tone = "ok", title, body }) => {
    const id = next.current++;
    setItems((xs) => [...xs.slice(-3), { id, tone, title, body }]);
    setTimeout(() => dismiss(id), tone === "error" ? 8000 : 4500);
  }, [dismiss]);
  const api = useMemo(() => ({ toast }), [toast]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed right-6 bottom-6 z-[60] flex w-[360px] max-w-[calc(100vw-48px)] flex-col gap-2" role="region" aria-label="Notifications">
        {items.map((t) => {
          const Icon = t.tone === "ok" ? CheckCircle2 : t.tone === "error" ? AlertCircle : Info;
          return (
            <div key={t.id} role={t.tone === "error" ? "alert" : "status"} className="toast-in pointer-events-auto flex items-start gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3 shadow-[0_8px_24px_rgba(0,0,0,0.35)]">
              <Icon className={`mt-0.5 size-4 shrink-0 ${t.tone === "ok" ? "text-ok" : t.tone === "error" ? "text-crit" : "text-accent"}`} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-ink">{t.title}</p>
                {t.body && <p className="mt-0.5 text-[12px] text-ink-3">{t.body}</p>}
              </div>
              <button onClick={() => dismiss(t.id)} aria-label="Dismiss" className="rounded p-0.5 text-ink-3 hover:text-ink"><X className="size-3.5" /></button>
            </div>
          );
        })}
      </div>
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);

"use client";

/* Simple view (default) for healthcare managers; Advanced view adds technical detail.
   Switching only changes what is shown: the data and every operation stay the same. */
import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";

export type ViewMode = "simple" | "advanced";
const KEY = "twincare.view";
const Ctx = createContext<{ mode: ViewMode; setMode: (m: ViewMode) => void }>({ mode: "simple", setMode: () => {} });

export function ViewModeProvider({ children }: { children: ReactNode }) {
  const [mode, set] = useState<ViewMode>("simple");
  useEffect(() => {
    const saved = window.localStorage.getItem(KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after hydration
    if (saved === "advanced" || saved === "simple") set(saved);
  }, []);
  const setMode = useCallback((m: ViewMode) => {
    set(m);
    window.localStorage.setItem(KEY, m);
  }, []);
  useEffect(() => { document.documentElement.dataset.view = mode; }, [mode]);
  return <Ctx.Provider value={{ mode, setMode }}>{children}</Ctx.Provider>;
}

export const useViewMode = () => useContext(Ctx);

/** Rendered only in Advanced view. */
export function Advanced({ children }: { children: ReactNode }) {
  return useViewMode().mode === "advanced" ? <>{children}</> : null;
}

/** Rendered only in Simple view. */
export function SimpleOnly({ children }: { children: ReactNode }) {
  return useViewMode().mode === "simple" ? <>{children}</> : null;
}

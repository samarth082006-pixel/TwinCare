"use client";

import { createContext, ReactNode, useContext } from "react";
import { useApi } from "./hooks";
import type { Health, Overview } from "./types";

type Ctx = {
  overview: Overview | undefined;
  overviewError: string | null;
  reloadOverview: () => Promise<void>;
  health: Health | undefined;
  healthError: string | null;
};

const TwinContext = createContext<Ctx | null>(null);

export function TwinProvider({ children }: { children: ReactNode }) {
  const ov = useApi<Overview>("/api/overview", 5000);
  const h = useApi<Health>("/api/health", 15000);
  return (
    <TwinContext.Provider value={{ overview: ov.data, overviewError: ov.error, reloadOverview: ov.reload, health: h.data, healthError: h.error }}>
      {children}
    </TwinContext.Provider>
  );
}

export function useTwin() {
  const c = useContext(TwinContext);
  if (!c) throw new Error("useTwin must be used inside TwinProvider");
  return c;
}

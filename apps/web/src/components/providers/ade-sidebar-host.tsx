"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

type AdeSidebarHostValue = {
  target: HTMLDivElement | null;
  registerTarget: (target: HTMLDivElement | null) => void;
};

const AdeSidebarHostContext = createContext<AdeSidebarHostValue | null>(null);

export function AdeSidebarHostProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const value = useMemo(() => ({ target, registerTarget: setTarget }), [target]);
  return <AdeSidebarHostContext.Provider value={value}>{children}</AdeSidebarHostContext.Provider>;
}

export function useAdeSidebarHost() {
  const value = useContext(AdeSidebarHostContext);
  if (!value) throw new Error("useAdeSidebarHost must be used within AdeSidebarHostProvider");
  return value;
}

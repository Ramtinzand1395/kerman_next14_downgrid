"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { type CampaignSnapshot } from "@/lib/campaigns/policy";

type Clock = { snapshot: CampaignSnapshot; now: number; readNow: () => number; preview: boolean };
const Context = createContext<Clock | null>(null);
const maxDelay = 2_147_483_647;

export function useCampaignClock() {
  return useContext(Context);
}

export default function CampaignProvider({ initial, preview = false, children }: {
  initial: CampaignSnapshot;
  preview?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const previousPath = useRef(pathname);
  const [clock, setClock] = useState(() => ({ snapshot: initial, anchor: initial.serverNow, mark: 0 }));
  const [now, setNow] = useState(initial.serverNow);
  const readNow = useCallback(() => clock.anchor + (preview ? 0 : Math.max(0, performance.now() - clock.mark)),
    [clock, preview]);

  useEffect(() => {
    setClock({ snapshot: initial, anchor: initial.serverNow, mark: performance.now() });
    setNow(initial.serverNow);
  }, [initial]);

  useEffect(() => {
    if (!preview) return;
    function preventNavigation(event: MouseEvent) {
      if (event.target instanceof Element && event.target.closest("a[href]")) event.preventDefault();
    }
    document.addEventListener("click", preventNavigation, true);
    return () => document.removeEventListener("click", preventNavigation, true);
  }, [preview]);

  useEffect(() => {
    if (preview) return;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    function later(when: number | null) {
      clearTimeout(timer);
      if (when === null) return;
      timer = setTimeout(() => {
        if (when > readNow() + 10) { later(when); return; }
        void refresh();
      }, Math.max(0, Math.min(maxDelay, when - readNow())));
    }
    async function refresh() {
      setNow(readNow());
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch("/api/campaigns/active", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Campaign status unavailable");
        const snapshot: CampaignSnapshot = await response.json();
        if (disposed || request !== controller) return;
        setClock((previous) => ({
          snapshot: {
            ...snapshot,
            campaigns: JSON.stringify(previous.snapshot.campaigns) === JSON.stringify(snapshot.campaigns)
              ? previous.snapshot.campaigns : snapshot.campaigns,
          },
          anchor: snapshot.serverNow, mark: performance.now(),
        }));
        setNow(snapshot.serverNow);
      } catch {
        if (disposed || request !== controller) return;
        const serverNow = readNow();
        setClock({ snapshot: { serverNow, campaigns: [], nextAt: serverNow + 60_000 }, anchor: serverNow, mark: performance.now() });
      } finally { clearTimeout(timeout); }
    }
    const next = clock.snapshot.campaigns.length
      ? Math.min(clock.snapshot.nextAt ?? Infinity, clock.snapshot.serverNow + 60_000)
      : clock.snapshot.nextAt;
    later(next);
    if (previousPath.current !== pathname) {
      previousPath.current = pathname;
      if (pathname.startsWith("/campaigns/") || readNow() - clock.snapshot.serverNow >= 60_000) void refresh();
    }
    const visible = () => { if (!document.hidden) void refresh(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pageshow", restored);
    window.addEventListener("online", visible);
    return () => {
      disposed = true;
      request?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("online", visible);
    };
  }, [clock.snapshot, pathname, preview, readNow]);

  const value = useMemo(() => ({ snapshot: clock.snapshot, now, readNow, preview }), [clock.snapshot, now, preview, readNow]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

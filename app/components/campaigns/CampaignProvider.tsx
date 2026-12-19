"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { mergeSnapshot, nextDisplayBoundary, SNAPSHOT_POLL_INTERVAL, type CampaignSnapshot } from "@/lib/campaigns/policy";
import { campaignSnapshotSchema } from "@/validations/storefront-campaign";

type Clock = { snapshot: CampaignSnapshot; now: number; readNow: () => number; preview: boolean };
const Context = createContext<Clock | null>(null);

export function useCampaignClock() {
  return useContext(Context);
}

export default function CampaignProvider({ initial, preview = false, children }: {
  initial: CampaignSnapshot;
  preview?: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [snapshot, setSnapshot] = useState(initial);
  const [now, setNow] = useState(initial.serverNow);
  const clock = useRef({ snapshot: initial, anchor: initial.serverNow, mark: 0 });
  const refreshRef = useRef<() => void>(() => {});
  const readNow = useCallback(() => clock.current.anchor + (preview ? 0 : Math.max(0, performance.now() - clock.current.mark)), [preview]);

  const acceptSnapshot = useCallback((incoming: CampaignSnapshot) => {
    const previous = clock.current.snapshot;
    const next = preview ? incoming : mergeSnapshot(previous, incoming);
    if (next === previous) return false;
    const anchor = preview ? incoming.serverNow : Math.max(readNow(), incoming.serverNow);
    clock.current = { snapshot: next, anchor, mark: performance.now() };
    setSnapshot(next);
    setNow(anchor);
    return true;
  }, [preview, readNow]);

  useEffect(() => {
    if (clock.current.mark === 0) clock.current.mark = performance.now();
    if (acceptSnapshot(initial) && !preview) refreshRef.current();
  }, [initial, acceptSnapshot, preview]);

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
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      const current = readNow();
      setNow(current);
      const next = nextDisplayBoundary(snapshot, current);
      if (Number.isFinite(next)) timer = setTimeout(tick, Math.min(2_147_483_647, Math.max(1, next - current)));
    }
    tick();
    const visible = () => { if (!document.hidden) { clearTimeout(timer); tick(); } };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pageshow", visible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pageshow", visible);
    };
  }, [snapshot, preview, readNow]);

  useEffect(() => {
    if (preview) return;
    let request: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    let failures = 0;
    function later(delay: number) {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), delay);
    }
    function schedule() {
      const current = readNow();
      const latest = clock.current.snapshot;
      const boundary = latest.nextAt !== null ? latest.nextAt - current : Infinity;
      later(failures ? Math.min(SNAPSHOT_POLL_INTERVAL, 5_000 * 2 ** (failures - 1))
        : Math.max(250, Math.min(SNAPSHOT_POLL_INTERVAL, boundary)));
    }
    async function refresh() {
      if (disposed || request) return;
      clearTimeout(timer);
      setNow(readNow());
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetch("/api/campaigns/active", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Campaign status unavailable");
        const incoming: unknown = await response.json();
        const parsed = campaignSnapshotSchema.safeParse(incoming);
        if (!parsed.success || controller.signal.aborted) throw new Error("Invalid campaign snapshot");
        if (disposed) return;
        if (!acceptSnapshot(parsed.data)) throw new Error("Old campaign snapshot");
        failures = 0;
      } catch {
        if (!disposed) failures = Math.min(failures + 1, 5);
      } finally {
        clearTimeout(timeout);
        request = undefined;
        if (!disposed) schedule();
      }
    }
    refreshRef.current = () => void refresh();
    const latest = clock.current.snapshot;
    if (latest.confirmedAt == null || latest.confirmedAt !== latest.serverNow || (latest.nextAt !== null && latest.nextAt <= readNow())) later(250);
    else schedule();
    const visible = () => { if (!document.hidden) void refresh(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) void refresh(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pageshow", restored);
    window.addEventListener("online", visible);
    return () => {
      disposed = true;
      refreshRef.current = () => {};
      request?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("online", visible);
    };
  }, [preview, readNow, acceptSnapshot]);

  const previousPath = useRef(pathname);
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    if (pathname.startsWith("/campaigns/") || readNow() - (clock.current.snapshot.confirmedAt ?? 0) >= SNAPSHOT_POLL_INTERVAL) {
      refreshRef.current();
    }
  }, [pathname, readNow]);

  const value = useMemo(() => ({ snapshot, now, readNow, preview }), [snapshot, now, preview, readNow]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

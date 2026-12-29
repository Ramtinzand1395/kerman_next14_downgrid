"use client";

import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { usePathname } from "next/navigation";
import useCartStore from "@/stores/cartStore";
import { serviceCartKey } from "@/lib/profileRoutes";

const key = "shop:activity:v1";
const serviceEvent = "shop:service-change";

type Device = {
  browser: string;
  owner: string | null;
  visit: string;
  basket?: string;
  snapshot?: string;
  revision: number;
};

function deviceState(): Device {
  const saved = localStorage.getItem(key);
  if (saved) return JSON.parse(saved);
  return { browser: crypto.randomUUID(), owner: null, visit: "", revision: 0 };
}

export default function StoreMonitor() {
  const { data: session, status } = useSession();
  const path = usePathname();
  const user = session?.user?.id ?? null;
  const role = session?.user?.role;
  const earlyAddition = useRef(false);

  // A new visitor can add an item while NextAuth is resolving the session.
  useEffect(() => {
    if (status !== "loading") return;
    return useCartStore.subscribe((next, prev) => {
      if (next.cart !== prev.cart && prev.hasHydrated) {
        earlyAddition.current ||= next.cart.some(item =>
          item.quantity > (prev.cart.find(line => line.id === item.id)?.quantity ?? 0));
      }
    });
  }, [status]);

  useEffect(() => {
    if (status === "loading" || (role && role !== "user")) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let added = earlyAddition.current;
    earlyAddition.current = false;
    let dirty = false;

    function send() {
      if (!dirty) return;
      dirty = false;
      clearTimeout(timer);
      try {
        const device = deviceState();
        const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" });
        const login = user && !device.owner;
        if (device.owner && device.owner !== user) {
          device.browser = crypto.randomUUID();
          device.visit = "";
          delete device.basket;
          delete device.snapshot;
        }
        device.owner = user;
        const visit = device.visit !== today || Boolean(login);
        const { cart, hasHydrated } = useCartStore.getState();
        const items = cart.map(item => ({
          product: item.productId, variantId: item.variantId || undefined, quantity: item.quantity,
        }));
        const service = user ? sessionStorage.getItem(serviceCartKey) || undefined : undefined;
        const snapshot = JSON.stringify([items, service]);
        const nonempty = items.length > 0 || Boolean(service);
        const changed = hasHydrated && (device.basket || nonempty) && (snapshot !== device.snapshot || login);
        if (!visit && !changed) return;
        device.visit = today;
        const basket = changed ? {
          id: device.basket ?? crypto.randomUUID(),
          revision: Math.max(Date.now(), device.revision + 1),
          items, service, added,
        } : undefined;
        if (basket) {
          device.snapshot = snapshot;
          device.revision = basket.revision;
          device.basket = nonempty ? basket.id : undefined;
        }
        added = false;
        localStorage.setItem(key, JSON.stringify(device));
        void fetch("/api/store-activity", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ browser: device.browser, visit, basket }),
          keepalive: true, cache: "no-store",
        }).catch(() => {
          try {
            if (localStorage.getItem(key) === JSON.stringify(device)) {
              device.visit = "";
              delete device.snapshot;
              localStorage.setItem(key, JSON.stringify(device));
            }
          } catch { /* Optional storage. */ }
        });
      } catch { /* Analytics must never interrupt a cart operation. */ }
    }

    function schedule(increased: boolean) {
      dirty = true;
      added ||= increased;
      clearTimeout(timer);
      timer = setTimeout(send, 550);
    }
    const unsubscribe = useCartStore.subscribe((next, prev) => {
      if (!next.hasHydrated || next.cart === prev.cart) return;
      const before = new Map(prev.cart.map(item => [item.id, item.quantity]));
      schedule(prev.hasHydrated && next.cart.some(item => item.quantity > (before.get(item.id) ?? 0)));
    });
    function serviceChanged(event: Event) {
      schedule(Boolean((event as CustomEvent).detail));
    }
    function flush() {
      if (document.visibilityState === "hidden") send();
    }
    window.addEventListener(serviceEvent, serviceChanged);
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", send);
    const hydrated = useCartStore.persist.onFinishHydration(() => schedule(false));
    schedule(false);
    return () => {
      hydrated();
      unsubscribe();
      window.removeEventListener(serviceEvent, serviceChanged);
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", send);
      send();
    };
  }, [status, role, user, path]);

  return null;
}

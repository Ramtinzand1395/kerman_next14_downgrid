"use client";

import { useLayoutEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/** Profile and checkout steps are pages; filters and tabs keep their position. */
export default function NavigationScroll() {
  const pathname = usePathname();
  const search = useSearchParams();
  const isProfile = pathname === "/my-profile" || pathname.startsWith("/my-profile/");
  const step = pathname === "/my-profile" || pathname === "/cart" ? search.get("step") || "1" : "";
  const key = `${pathname}:${step}`;
  const previous = useRef<string | undefined>(undefined);
  const restoring = useRef(false);

  useLayoutEffect(() => {
    const onPopState = () => { restoring.current = true; };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useLayoutEffect(() => {
    const initialHome = previous.current === undefined && pathname === "/";
    const changed = previous.current !== key;
    previous.current = key;
    const restore = restoring.current;
    restoring.current = false;
    // Profile and checkout history open a different panel at its start.
    // The streamed homepage can already have been scrolled before this mounts.
    if (initialHome || !changed || (restore && pathname !== "/cart" && !isProfile) || window.location.hash) return;
    // Dashboard pages scroll inside main rather than the window.
    const container = document.querySelector<HTMLElement>(".dashboard-main") || document.documentElement;
    const scroll = () => {
      const profile = isProfile && document.getElementById("profile-section");
      if (profile) {
        profile.scrollIntoView({ block: "start", behavior: "instant" as ScrollBehavior });
        return;
      }
      container.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      if (container === document.documentElement) window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
    };
    scroll();
    const frame = requestAnimationFrame(scroll);
    return () => cancelAnimationFrame(frame);
  }, [isProfile, key, pathname]);

  return null;
}

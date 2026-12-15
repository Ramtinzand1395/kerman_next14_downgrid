"use client";

import { useEffect } from "react";

export function ArchiveRedirect({ href }: { href: string }) {
  useEffect(() => {
    const target = new URL(href, window.location.href);
    if (target.href !== window.location.href) window.location.replace(target.href);
  }, [href]);
  return null;
}

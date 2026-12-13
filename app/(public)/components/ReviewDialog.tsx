"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

export default function ReviewDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} onClose={close} aria-labelledby={titleId} dir="rtl"
      className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-2xl bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-950/60 sm:p-6">
      <header className="mb-4 flex items-center justify-between gap-3">
        <h2 id={titleId} className="font-black">{title}</h2>
        <button type="button" onClick={() => dialog.current?.close()} className="rounded-lg border px-3 py-2 text-sm">بستن</button>
      </header>
      {children}
    </dialog>
  );
}

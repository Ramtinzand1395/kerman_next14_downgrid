"use client";

import { useState, useRef } from "react";
import Script from "next/script";
import { toast } from "react-toastify";

type GoogleIdentity = {
  initialize(options: {
    client_id: string;
    nonce: string;
    callback: (response: { credential: string }) => void;
  }): void;
  renderButton(element: HTMLElement, options: { theme: "outline"; size: "large"; text: "continue_with"; width: number }): void;
};

export default function GoogleEmailLink({ onLinked }: { onLinked: () => void }) {
  const [challenge, setChallenge] = useState<{ clientId: string; nonce: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [proofRequired, setProofRequired] = useState(false);
  const [needsOtp, setNeedsOtp] = useState(false);
  const [code, setCode] = useState("");
  const button = useRef<HTMLDivElement>(null);

  async function submit(payload: { action: string; credential?: string; code?: string }) {
    setBusy(true);
    setNeedsOtp(false);
    try {
      const response = await fetch("/api/profile/account/google-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) {
        setNeedsOtp(result.code === "RECENT_MOBILE_AUTH_REQUIRED");
        throw new Error(result.error || "تأیید ایمیل انجام نشد.");
      }
      if (payload.action === "start") setChallenge({ clientId: result.clientId, nonce: result.nonce });
      if (result.emailProofRequired) setProofRequired(true);
      if (result.success) {
        toast.success("ایمیل شما تأیید شد.");
        setProofRequired(false);
        setCode("");
        onLinked();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "تأیید ایمیل انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  function renderGoogleButton() {
    const gis = (window as Window & { google?: { accounts: { id: GoogleIdentity } } }).google?.accounts.id;
    if (!gis || !challenge || !button.current) return;
    gis.initialize({
      client_id: challenge.clientId,
      nonce: challenge.nonce,
      callback: ({ credential }) => {
        setChallenge(null);
        void submit({ action: "link", credential });
      },
    });
    gis.renderButton(button.current, {
      theme: "outline", size: "large", text: "continue_with", width: Math.min(240, button.current.clientWidth),
    });
  }

  return (
    <div className="min-w-0 space-y-3 border-t border-slate-200 pt-3">
      {proofRequired ? (
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void submit({ action: "confirm", code }); }}>
          <label className="block text-sm">کد تأیید ارسال‌شده به ایمیل
            <input dir="ltr" autoComplete="one-time-code" required value={code} onChange={(event) => setCode(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 p-2" />
          </label>
          <button type="submit" disabled={busy} className="rounded-lg bg-indigo-600 px-3 py-2 text-sm text-white disabled:opacity-50">تأیید کد</button>
          <button type="button" disabled={busy} onClick={() => { setProofRequired(false); setCode(""); }}
            className="px-3 py-2 text-sm text-slate-600">شروع دوباره</button>
        </form>
      ) : challenge ? (
        <>
          <div ref={button} className="w-full" />
          <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" onReady={renderGoogleButton}
            onError={() => { setChallenge(null); toast.error("اتصال به گوگل انجام نشد."); }} />
        </>
      ) : (
        <button type="button" disabled={busy} onClick={() => void submit({ action: "start" })}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50">
          تأیید ایمیل با گوگل
        </button>
      )}
      {needsOtp && <a className="block text-sm font-semibold text-indigo-700" href="/auth/login?callbackUrl=%2Fmy-profile%3Fstep%3D1">تأیید دوباره شماره موبایل</a>}
    </div>
  );
}

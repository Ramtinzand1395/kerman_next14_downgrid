
type SmsResult = {
  ok: boolean;
  status: number | null;
  outcome: "sent" | "failed" | "unknown";
  providerId: string | null;
  errorCode: string | null;
  retryable: boolean;
};

export default async function senSMS({
  bodyId,
  to,
  args,
}: {
  bodyId: number;
  to: string;
  args: string[];
}): Promise<SmsResult> {
  const url = process.env.MELIPAYAMAK_SHARED_URL?.trim();
  if (!url) {
    return {
      ok: false,
      status: null,
      outcome: "failed", providerId: null, errorCode: "PROVIDER_NOT_CONFIGURED", retryable: true,
    };
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ bodyId, to, args }),
      // جلوگیری از معلق ماندن درخواست هنگام قطعی/کندی سرویس پیامک
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });

    if (!res.ok) {
      const rejected = res.status >= 400 && res.status < 500 && ![408, 409].includes(res.status);
      return {
        ok: false,
        status: res.status,
        outcome: rejected ? "failed" : "unknown", providerId: null,
        errorCode: rejected ? "PROVIDER_REJECTED" : "PROVIDER_UNCERTAIN",
        retryable: rejected,
      };
    }
    const body = await res.json().catch(() => null);
    const rawId = body?.recId;
    const providerId = typeof rawId === "string" || Number.isSafeInteger(rawId) ? String(rawId) : "";
    if (/^[1-9]\d{0,29}$/.test(providerId)) {
      return { ok: true, status: res.status, outcome: "sent", providerId, errorCode: null, retryable: false };
    }
    // The console returns recId when it accepts a message. Never retain its raw
    // response, which could contain provider credentials or SMS content.
    const rejected = body && Object.hasOwn(body, "recId") && (rawId === null || rawId === 0 || rawId === "0") &&
      typeof body.status === "string" && body.status.trim().length > 0;
    return {
      ok: false, status: res.status, outcome: rejected ? "failed" : "unknown", providerId: null,
      errorCode: rejected ? "PROVIDER_REJECTED" : "PROVIDER_UNCERTAIN", retryable: Boolean(rejected),
    };
  } catch {
    // خطای شبکه / تایم‌اوت اتصال به ملی‌پیامک — نباید کل عملیات را بشکند
    console.error("[business-sms] provider request failed");
    return {
      ok: false,
      status: null,
      outcome: "unknown", providerId: null, errorCode: "PROVIDER_UNREACHABLE", retryable: false,
    };
  }
}

import senSMS from "@/helpers/CustomerSms";
import BusinessSmsEvent from "@/model/BusinessSmsEvent";

export type BusinessSmsState = "pending" | "sending" | "sent" | "delivered" | "failed" | "unknown";

type BusinessSmsInput = {
  eventKey: string;
  eventType: string;
  entityType: string;
  entityId: string;
  bodyId?: number | null;
  to: string;
  args: string[];
  sensitive?: boolean;
};

type ResendCandidate = {
  eventType?: string;
  bodyId?: number | null;
  destination?: string;
  args?: string[];
  sensitive?: boolean;
  status?: BusinessSmsState;
  attemptedAt?: Date | null;
};

export function hasOriginalSmsPayload(event: ResendCandidate) {
  return event.eventType !== "OTP" && event.bodyId !== 401950 && event.sensitive !== true &&
    typeof event.bodyId === "number" && Number.isSafeInteger(event.bodyId) && event.bodyId > 0 &&
    typeof event.destination === "string" && event.destination.length > 0 &&
    Array.isArray(event.args) && event.args.every(arg => typeof arg === "string");
}

export function canResendSms(event: ResendCandidate, now = new Date()) {
  if (!hasOriginalSmsPayload(event)) return false;
  if (event.status === "sending") {
    return Boolean(event.attemptedAt && now.getTime() - new Date(event.attemptedAt).getTime() >= 300_000);
  }
  return ["pending", "sent", "delivered", "failed", "unknown"].includes(event.status || "");
}

export type BusinessSmsResult = {
  eventKey: string;
  state: BusinessSmsState;
  providerStatus: number | null;
  errorCode: string | null;
};

function publicResult(event: {
  eventKey: string;
  status: BusinessSmsState;
  providerStatus?: number | null;
  errorCode?: string | null;
}): BusinessSmsResult {
  return {
    eventKey: event.eventKey,
    state: event.status,
    providerStatus: event.providerStatus ?? null,
    errorCode: event.errorCode ?? null,
  };
}

/**
 * Persists an idempotent business notification before attempting delivery.
 * A given event key is claimed at most once, so request retries cannot resend it.
 * Provider failures are recorded after the business write and never roll it back.
 */
export async function deliverBusinessSms(input: BusinessSmsInput): Promise<BusinessSmsResult> {
  const bodyId = Number(input.bodyId);
  const configured = Number.isSafeInteger(bodyId) && bodyId > 0;
  const sensitive = input.sensitive || input.eventType === "OTP" || bodyId === 401950;
  const now = new Date();
  const inserted = await BusinessSmsEvent.findOneAndUpdate(
    { eventKey: input.eventKey },
    {
      $setOnInsert: {
        eventKey: input.eventKey,
        eventType: input.eventType,
        entityType: input.entityType,
        entityId: input.entityId,
        bodyId: configured ? bodyId : null,
        destination: input.to,
        args: sensitive ? [] : input.args,
        sensitive: Boolean(sensitive),
        status: configured ? "pending" : "failed",
        failedAt: configured ? null : new Date(),
        errorCode: configured ? null : "TEMPLATE_NOT_CONFIGURED",
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );

  if (!configured || inserted.status !== "pending") {
    return publicResult(inserted);
  }

  const claimed = await BusinessSmsEvent.findOneAndUpdate(
    { _id: inserted._id, status: "pending", attempts: 0 },
    {
      $set: { status: "sending", attemptedAt: now },
      $inc: { attempts: 1 },
      $push: { attemptHistory: { number: 1, startedAt: now, status: "sending" } },
    },
    { returnDocument: "after" },
  ).select("+destination +args");

  if (!claimed) {
    const current = await BusinessSmsEvent.findById(inserted._id);
    return publicResult(current || inserted);
  }

  return finishSmsAttempt(claimed._id, 1, {
    bodyId,
    to: claimed.destination,
    args: sensitive ? input.args : claimed.args,
  });
}

async function finishSmsAttempt(id: unknown, number: number, input: { bodyId: number; to: string; args: string[] }) {
  const provider = await senSMS(input);
  const status: BusinessSmsState = provider.outcome;
  const finishedAt = new Date();
  const updated = await BusinessSmsEvent.findOneAndUpdate(
    { _id: id, status: "sending", attempts: number, "attemptHistory.number": number },
    {
      $set: {
        status,
        providerStatus: provider.status,
        providerId: provider.providerId,
        errorCode: provider.errorCode,
        retryable: provider.retryable && input.bodyId !== 401950,
        ...(status === "sent" ? { sentAt: finishedAt } : status === "failed" ? { failedAt: finishedAt } : {}),
        "attemptHistory.$.status": status,
        "attemptHistory.$.finishedAt": finishedAt,
        "attemptHistory.$.providerStatus": provider.status,
        "attemptHistory.$.providerId": provider.providerId,
        "attemptHistory.$.errorCode": provider.errorCode,
      },
    },
    { returnDocument: "after" },
  );
  if (!updated) throw new Error("SMS attempt could not be recorded.");
  return publicResult(updated);
}

export async function retryBusinessSms(id: string, expectedAttempts: number, actorId: string) {
  if (!Number.isSafeInteger(expectedAttempts) || expectedAttempts < 0 || expectedAttempts === Number.MAX_SAFE_INTEGER) return null;
  const now = new Date();
  const previous = await BusinessSmsEvent.findOne({ _id: id, attempts: expectedAttempts })
    .select("+destination +args").lean();
  if (!previous || !canResendSms(previous, now)) return null;

  // Preserve every completed attempt, including the first attempt of older
  // records that predate attemptHistory. All recovered fields are recorded facts.
  const history = previous.attemptHistory ?? [];
  const currentAttempt = history.findIndex((attempt: { number: number }) => attempt.number === expectedAttempts);
  if (expectedAttempts > 0 && currentAttempt === -1) {
    history.push({
      number: expectedAttempts,
      startedAt: previous.attemptedAt,
      finishedAt: previous.sentAt ?? previous.failedAt,
      status: previous.status === "sending" ? "unknown" : previous.status,
      providerStatus: previous.providerStatus,
      providerId: previous.providerId,
      errorCode: previous.errorCode,
      deliveryCheckedAt: previous.deliveryCheckedAt,
      deliveredAt: previous.deliveredAt,
    });
  } else if (currentAttempt >= 0) {
    const attempt = history[currentAttempt];
    if (previous.status === "sending") attempt.status = "unknown";
    if (previous.deliveryCheckedAt) {
      attempt.deliveryStatus = previous.status;
      attempt.deliveryCheckedAt = previous.deliveryCheckedAt;
      attempt.deliveredAt = previous.deliveredAt;
    }
  }
  history.push({ number: expectedAttempts + 1, startedAt: now, status: "sending", actorId });

  // The attempt number and record revision make a confirmed click idempotent.
  // A concurrent initial send or resend cannot claim the same attempt.
  const claimed = await BusinessSmsEvent.findOneAndUpdate({
    _id: id, status: previous.status, attempts: expectedAttempts, updatedAt: previous.updatedAt,
    eventType: { $ne: "OTP" }, bodyId: { $gt: 0, $ne: 401950 }, sensitive: { $ne: true },
  }, {
    $set: {
      status: "sending", retryable: false, attemptedAt: now, attemptHistory: history,
      providerStatus: null, providerId: null, errorCode: null,
      sentAt: null, failedAt: null, deliveredAt: null, deliveryCheckedAt: null,
    },
    $inc: { attempts: 1 },
  }, { returnDocument: "after" }).select("+destination +args");
  if (!claimed) return null;
  // Send the original recipient, template ID and arguments. Current customer,
  // order or appointment data must never change the resent message.
  return finishSmsAttempt(claimed._id, expectedAttempts + 1, {
    bodyId: claimed.bodyId, to: claimed.destination, args: claimed.args,
  });
}

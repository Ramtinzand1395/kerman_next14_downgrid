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
  const now = new Date();
  const claimed = await BusinessSmsEvent.findOneAndUpdate({
    _id: id, status: "failed", retryable: true, eventType: { $ne: "OTP" },
    bodyId: { $gt: 0, $ne: 401950 }, attempts: expectedAttempts,
    attemptedAt: { $lte: new Date(now.getTime() - 120_000) },
  }, {
    $set: { status: "sending", retryable: false, attemptedAt: now },
    $inc: { attempts: 1 },
    $push: { attemptHistory: { number: expectedAttempts + 1, startedAt: now, status: "sending", actorId } },
  }, { returnDocument: "after" }).select("+destination +args");
  if (!claimed) return null;
  return finishSmsAttempt(claimed._id, expectedAttempts + 1, {
    bodyId: claimed.bodyId, to: claimed.destination, args: claimed.args,
  });
}

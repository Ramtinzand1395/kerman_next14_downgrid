import { createHash, randomBytes } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import nodemailer from "nodemailer";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { accountMutationIsSameOrigin, EMAIL_PATTERN, recentMobileAuth } from "@/lib/account-email";
import { withRateLimit } from "@/lib/loyalty/api";
import dbConnect from "@/lib/mongodb";
import EmailLinkChallenge from "@/model/EmailLinkChallenge";
import User from "@/model/User";

const google = new OAuth2Client();
const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("link"), credential: z.string().min(1).max(8192) }).strict(),
  z.object({ action: z.literal("confirm"), code: z.string().trim().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
]);

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const expiresAt = () => new Date(Date.now() + 5 * 60_000);
const fail = (status: number, code: string, error: string) => NextResponse.json({ code, error }, { status });

async function applyLink(userId: string, email: string, subject: string, provider: "google" | "email") {
  const sameVerifiedEmail = { $and: [
    { $eq: ["$email", { $literal: email }] },
    { $eq: ["$verifiedEmailKey", { $literal: email }] },
    { $eq: [{ $type: "$emailVerifiedAt" }, "date"] },
  ] };
  try {
    const result = await User.updateOne({ _id: userId }, [{ $set: {
      email: { $literal: email },
      verifiedEmailKey: { $literal: email },
      googleSubject: { $literal: subject },
      emailVerifiedAt: new Date(),
      emailVerificationProvider: provider,
      newsletter: { $cond: [sameVerifiedEmail, { $eq: ["$newsletter", true] }, false] },
      newsletterSubscribedAt: { $cond: [sameVerifiedEmail, "$newsletterSubscribedAt", "$$REMOVE"] },
    } }], { updatePipeline: true });
    if (!result.matchedCount) return fail(404, "USER_MISSING", "کاربر یافت نشد.");
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === 11000) {
      return fail(409, "IDENTITY_IN_USE", "این ایمیل یا حساب گوگل به حساب دیگری متصل است.");
    }
    throw error;
  }
}

export async function POST(req: Request) {
  if (!accountMutationIsSameOrigin(req) || !req.headers.get("content-type")?.startsWith("application/json")) {
    return fail(403, "INVALID_ORIGIN", "درخواست نامعتبر است.");
  }
  try {
    const session = await getServerSession(authOptions);
    const userId = session?.user?.id;
    if (!userId) return fail(401, "AUTH_REQUIRED", "ابتدا وارد حساب خود شوید.");
    const sessionId = await recentMobileAuth(req, userId);
    if (!sessionId) return fail(403, "RECENT_MOBILE_AUTH_REQUIRED", "برای تغییر ایمیل دوباره با شماره موبایل وارد شوید.");

    const limited = withRateLimit("google-email:" + userId, { limit: 12, windowMs: 5 * 60_000 });
    if (limited) return limited;
    const raw = await req.text();
    const body = raw.length <= 10_000 ? bodySchema.safeParse(JSON.parse(raw || "{}")) : null;
    if (!body?.success) return fail(400, "INVALID_INPUT", "درخواست نامعتبر است.");
    const clientId = process.env.GOOGLE_EMAIL_CLIENT_ID?.trim();
    if (!clientId) return fail(503, "GOOGLE_UNAVAILABLE", "اتصال ایمیل گوگل در دسترس نیست.");

    await dbConnect();
    const indexes = await User.collection.indexes();
    const challengeIndexes = await EmailLinkChallenge.collection.indexes().catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === 26) return [];
      throw error;
    });
    const identityIndexes = [
      ["unique_verified_email_key", "verifiedEmailKey"], ["unique_google_subject", "googleSubject"],
    ];
    if (!identityIndexes.every(([name, field]) => indexes.some((index) =>
      index.name === name && index.unique && Object.keys(index.key).length === 1 && index.key[field] === 1
      && !index.sparse && !index.hidden && !index.prepareUnique && !index.collation
      && Object.keys(index.partialFilterExpression ?? {}).length === 1
      && Object.keys(index.partialFilterExpression?.[field] ?? {}).length === 1
      && index.partialFilterExpression?.[field]?.$type === "string"
      && index.expireAfterSeconds === undefined,
    )) || !challengeIndexes.some((index) => index.name === "expiresAt_1" && index.expireAfterSeconds === 0
      && Object.keys(index.key).length === 1 && index.key.expiresAt === 1
      && !index.unique && !index.hidden && !index.sparse && !index.partialFilterExpression && !index.collation)) {
      return fail(503, "EMAIL_INDEXES_MISSING", "اتصال ایمیل موقتاً در دسترس نیست.");
    }

    const challengeScope = { userId, sessionId };
    if (body.data.action === "start") {
      const nonce = secret();
      await EmailLinkChallenge.create({ ...challengeScope, _id: hash(nonce), kind: "google", expiresAt: expiresAt() });
      return NextResponse.json({ clientId, nonce });
    }

    if (body.data.action === "confirm") {
      const proof = await EmailLinkChallenge.findOneAndDelete({
        ...challengeScope, _id: hash(body.data.code), kind: "email", expiresAt: { $gt: new Date() },
      }).lean();
      if (!proof?.email || !proof.googleSubject) {
        return fail(400, "INVALID_EMAIL_PROOF", "کد ایمیل نامعتبر یا منقضی شده است.");
      }
      return await applyLink(userId, proof.email, proof.googleSubject, "email");
    }

    const claims = await google.verifyIdToken({ idToken: body.data.credential, audience: clientId })
      .then((ticket) => ticket.getPayload())
      .catch(() => undefined);
    const email = claims?.email?.trim().toLowerCase();
    if (!claims || claims.email_verified !== true || !email || email.length > 254 || !EMAIL_PATTERN.test(email)
      || !claims.sub || claims.sub.length > 255 || typeof claims.nonce !== "string"
      || claims.exp <= Math.floor(Date.now() / 1000)) {
      return fail(400, "INVALID_GOOGLE_PROOF", "تأیید ایمیل گوگل انجام نشد.");
    }
    const nonce = await EmailLinkChallenge.findOneAndDelete({
      ...challengeScope, _id: hash(claims.nonce), kind: "google", expiresAt: { $gt: new Date() },
    }).lean();
    if (!nonce) return fail(400, "INVALID_NONCE", "درخواست تأیید ایمیل منقضی شده است.");

    if (email.endsWith("@gmail.com") || claims.hd) return await applyLink(userId, email, claims.sub, "google");

    const smtpUrl = process.env.EMAIL_VERIFICATION_SMTP_URL?.trim();
    const from = process.env.EMAIL_VERIFICATION_FROM?.trim();
    if (!smtpUrl || !from) {
      return fail(503, "EMAIL_PROOF_UNAVAILABLE", "تأیید مستقل این آدرس ایمیل در دسترس نیست.");
    }
    const code = secret();
    const proofId = hash(code);
    await EmailLinkChallenge.create({
      ...challengeScope, _id: proofId, kind: "email", email, googleSubject: claims.sub, expiresAt: expiresAt(),
    });
    try {
      await nodemailer.createTransport(smtpUrl, {
        connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000, requireTLS: true,
      }).sendMail({
        from, to: { name: "", address: email }, subject: "تأیید ایمیل کرمان آتاری",
        text: "این کد را در همان صفحه حساب وارد کنید. اعتبار کد پنج دقیقه است.\n\n" + code,
      });
    } catch {
      await EmailLinkChallenge.deleteOne({ _id: proofId });
      return fail(502, "EMAIL_DELIVERY_FAILED", "ارسال کد تأیید ایمیل انجام نشد.");
    }
    return NextResponse.json({ emailProofRequired: true });
  } catch (error) {
    if (error instanceof SyntaxError) return fail(400, "INVALID_INPUT", "درخواست نامعتبر است.");
    console.error("[google-email] link request failed", error instanceof Error ? error.name : "unknown");
    return fail(500, "EMAIL_LINK_FAILED", "تأیید ایمیل انجام نشد؛ دوباره تلاش کنید.");
  }
}

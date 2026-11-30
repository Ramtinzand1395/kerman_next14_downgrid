import { getToken } from "next-auth/jwt";
import { getSiteUrl } from "@/lib/baseUrl";

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const RECENT_MOBILE_AUTH_MS = 10 * 60_000;

export function accountMutationIsSameOrigin(req: Request) {
  try {
    const origin = new URL(process.env.NEXTAUTH_URL || getSiteUrl()).origin;
    return req.headers.get("origin") === origin;
  } catch {
    return false;
  }
}

export async function recentMobileAuth(req: Request, userId: string) {
  const token = await getToken({ req: req as Parameters<typeof getToken>[0]["req"] });
  if (token?.id !== userId || typeof token.mobileAuthId !== "string"
    || typeof token.mobileAuthAt !== "number") return null;
  const age = Date.now() - token.mobileAuthAt;
  return age >= 0 && age <= RECENT_MOBILE_AUTH_MS ? token.mobileAuthId : null;
}

export const verifiedEmailFilter = {
  email: { $type: "string", $ne: "" },
  verifiedEmailKey: { $type: "string", $ne: "" },
  emailVerifiedAt: { $type: "date" },
  emailVerificationProvider: { $in: ["google", "email"] },
  $expr: { $eq: ["$email", "$verifiedEmailKey"] },
};

export const marketingConsentFilter = {
  ...verifiedEmailFilter,
  newsletter: true,
  newsletterSubscribedAt: { $type: "date" },
};

type AccountEmail = {
  email?: string;
  verifiedEmailKey?: string;
  emailVerifiedAt?: Date;
  emailVerificationProvider?: string;
  newsletter?: boolean;
  newsletterSubscribedAt?: Date;
};

export function publicEmailState(user: AccountEmail) {
  const verified = Boolean(user.email && user.email === user.verifiedEmailKey
    && user.emailVerifiedAt instanceof Date
    && (user.emailVerificationProvider === "google" || user.emailVerificationProvider === "email"));
  return {
    emailVerifiedAt: verified ? user.emailVerifiedAt : null,
    newsletter: verified && user.newsletter === true && user.newsletterSubscribedAt instanceof Date,
  };
}

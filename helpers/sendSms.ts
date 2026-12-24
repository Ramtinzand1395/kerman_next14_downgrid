"use server";
// 
import dbConnect from "@/lib/mongodb";
import {
  normalizeReferralCode,
  referralCodeForSignupOtp,
} from "@/lib/loyalty/referral.policy";
import {
  commitOtpSlot,
  reserveOtpSlot,
  rollbackOtpSlot,
} from "@/lib/rateLimit/otpRateLimit";
import Otp from "@/model/Otp";
import User from "@/model/User";
import { randomUUID } from "node:crypto";
import { deliverBusinessSms } from "@/lib/sms/business";

export type SendOtpResult =
  | { success: true; otpId: string; deliveryUncertain?: boolean }
  | {
      success: false;
      error: string;
      code?: string;
      retryAfter?: number;
    };

export async function sendOtpToUser(
  mobile: string,
  referralCode?: string,
): Promise<SendOtpResult> {
  await dbConnect();

  let slot;
  try {
    // رزرو اسلات Rate Limit به صورت اتمیک قبل از هرگونه تغییر دیتابیس یا حذف OTP قبلی
    slot = await reserveOtpSlot(mobile);
  } catch (rateErr: any) {
    if (rateErr?.code === "OTP_RATE_LIMITED") {
      return {
        success: false,
        error: rateErr.message,
        code: "OTP_RATE_LIMITED",
        retryAfter: rateErr.retryAfter,
      };
    }
    return {
      success: false,
      error: rateErr?.message || "خطا در پردازش درخواست",
    };
  }


  try {
    const normalizedReferralCode = normalizeReferralCode(referralCode ?? "");
    const existingUser = await User.findOne({ mobile })
      .select(
        "pendingReferralCode signupIntentId loyaltySignupCompletedAt storeOrderPendingSignup",
      )
      .lean();
    let signupIntentId: string | undefined;

    const pendingStoreSignup = existingUser?.storeOrderPendingSignup === true;
    if (!existingUser || pendingStoreSignup) {
      signupIntentId = randomUUID();
    } else if (!existingUser.loyaltySignupCompletedAt) {
      if (existingUser.signupIntentId) {
        signupIntentId = existingUser.signupIntentId;
      } else if (existingUser.pendingReferralCode) {
        // بازیابی جریان ثبت نامی که ساخت User در آن موفق و مرحله وفاداری ناقص مانده است.
        signupIntentId = randomUUID();
        const claimed = await User.updateOne(
          {
            _id: existingUser._id,
            pendingReferralCode: existingUser.pendingReferralCode,
            signupIntentId: { $exists: false },
          },
          { $set: { signupIntentId } },
        );
        if (claimed.modifiedCount !== 1) {
          const refreshed = await User.findById(existingUser._id)
            .select("signupIntentId")
            .lean();
          signupIntentId = refreshed?.signupIntentId;
        }
      }
    }

    const referralCodeForOtp = referralCodeForSignupOtp({
      requestedCode: normalizedReferralCode,
      pendingCode: existingUser?.pendingReferralCode,
      isResumingSignup: Boolean(existingUser && signupIntentId && !pendingStoreSignup),
    });

    // پاک کردن OTP قبلی شماره موبایل فقط پس از عبور موفقیت‌آمیز از Rate Limit
    await Otp.deleteMany({ mobile });

    // تولید OTP 5 رقمی
    const otp = Math.floor(10000 + Math.random() * 90000).toString();

    // ذخیره OTP در دیتابیس با انقضای 2 دقیقه (TTL index در مدل)
    const otpDoc = await Otp.create({
      mobile,
      otp,
      referralCode: referralCodeForOtp || undefined,
      signupIntentId,
      createdAt: new Date(),
    });

    let deliveryUncertain = false;
    try {
      const result = await deliverBusinessSms({
        eventKey: `OTP:${otpDoc._id}`,
        eventType: "OTP",
        entityType: "Otp",
        entityId: String(otpDoc._id),
        sensitive: true,
        bodyId: 401950,
        to: mobile,
        args: [otp],
      });
      // A successful HTTP response may lack a parseable receipt even when the SMS arrives.
      // Preserve the challenge only in this confirmed response class; the OTP still must be verified.
      deliveryUncertain = result.state === "unknown" && result.errorCode === "PROVIDER_UNCERTAIN" &&
        result.providerStatus !== null && result.providerStatus >= 200 && result.providerStatus < 300;
      if (result.state !== "sent" && !deliveryUncertain) {
        throw new Error("ارسال کد تأیید موفق نبود. دوباره تلاش کنید.");
      }
    } catch (smsErr) {
      // در صورت خطای سرویس پیامک، OTP ساخته‌شده پاک شده و قفل Rate Limit آزاد می‌شود تا کاربر بی‌دلیل ۲ دقیقه قفل نشود
      await Otp.deleteOne({ _id: otpDoc._id }).catch(() => {});
      await rollbackOtpSlot(slot).catch(() => {});
      throw smsErr;
    }

    // Count accepted and uncertain 2xx attempts alike to prevent resend abuse.
    await commitOtpSlot(slot).catch((err) => {
      console.error("[RateLimit] Failed to commit slot:", err);
    });

    return {
      success: true,
      otpId: otpDoc._id.toString(),
      ...(deliveryUncertain ? { deliveryUncertain: true } : {}),
    };
  } catch (error: any) {
    // در صورتی که قبل از sendSMS خطایی رخ داده باشد، قفل رزرو آزاد شود
    await rollbackOtpSlot(slot).catch(() => {});
    return {
      success: false,
      error: error?.message || "خطا در ارسال کد تایید",
    };
  }
}



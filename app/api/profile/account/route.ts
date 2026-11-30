import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]/options";
import moment from "moment-jalaali";
import dbConnect from "@/lib/mongodb"; // تابع اتصال به MongoDB
import User from "@/model/User";
import { accountMutationIsSameOrigin, EMAIL_PATTERN, publicEmailState, recentMobileAuth, verifiedEmailFilter } from "@/lib/account-email";

const ACCOUNT_FIELDS = "_id username email mobile role newsletter gender birthday createdAt updatedAt emailVerifiedAt emailVerificationProvider newsletterSubscribedAt +verifiedEmailKey";

function publicAccount(user: ReturnType<typeof User.hydrate>) {
  const { verifiedEmailKey, emailVerificationProvider, newsletterSubscribedAt, ...account } = user.toObject();
  return { ...account, ...publicEmailState({ ...account, verifiedEmailKey, emailVerificationProvider, newsletterSubscribedAt }) };
}

function enToFaNumbers(str: string): string {
  const enNumbers = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
  const faNumbers = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
  return str.replace(/[0-9]/g, (w) => faNumbers[enNumbers.indexOf(w)]);
}

function faToEnNumbers(str: string): string {
  const faNumbers = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"];
  const enNumbers = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
  return str.replace(/[۰-۹]/g, (w) => enNumbers[faNumbers.indexOf(w)]);
}
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    await dbConnect();
    const session = await getServerSession(authOptions);
    if (!session?.user?.mobile) {
      return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
    }
    const user = await User.findOne({ mobile: session.user.mobile }).select(
      ACCOUNT_FIELDS,
    );

    if (!user) {
      return NextResponse.json(
        { error: "کاربری با این شماره موبایل یافت نشد" },
        { status: 404 },
      );
    }
    // تبدیل تاریخ میلادی به شمسی با اعداد فارسی
    let birthdayJalali = null;
    if (user.birthday) {
      const jalali = moment(user.birthday).format("jYYYY-jMM-jDD");
      birthdayJalali = enToFaNumbers(jalali);
    }

    return NextResponse.json({
      ...publicAccount(user),
      birthday: birthdayJalali,
    });
  } catch (err) {
    console.error("خطا در دریافت کاربر:", err);
    return NextResponse.json(
      { error: "اطلاعات حساب دریافت نشد؛ دوباره تلاش کنید." },
      { status: 500 },
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    await dbConnect();

    const session = await getServerSession(authOptions);
    if (!session?.user?.mobile) {
      return NextResponse.json({ error: "کاربر وارد نشده" }, { status: 401 });
    }

    if (!accountMutationIsSameOrigin(req)) {
      return NextResponse.json({ error: "درخواست نامعتبر است." }, { status: 403 });
    }
    const data = await req.json().catch(() => null);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return NextResponse.json({ error: "اطلاعات حساب نامعتبر است." }, { status: 400 });
    }
    const account = await User.findOne({ mobile: session.user.mobile }).select(ACCOUNT_FIELDS);
    if (!account) return NextResponse.json({ error: "کاربر یافت نشد" }, { status: 404 });

    const filter: Record<string, unknown> = { _id: account._id };
    const set: Record<string, unknown> = {};
    const unset: Record<string, 1> = {};
    if (typeof data.username === "string") set.username = data.username;
    if (typeof data.gender === "string") set.gender = data.gender;
    if (typeof data.birthday === "string" || data.birthday === null) {
      const birthday = data.birthday && moment(faToEnNumbers(data.birthday), "jYYYY-jMM-jDD", true);
      if (birthday && !birthday.isValid()) {
        return NextResponse.json({ error: "تاریخ تولد نامعتبر است." }, { status: 400 });
      }
      set.birthday = birthday ? birthday.format("YYYY-MM-DD") : null;
    }

    let emailChanged = false;
    if (data.email !== undefined) {
      if (typeof data.email !== "string") {
        return NextResponse.json({ error: "ایمیل نامعتبر است." }, { status: 400 });
      }
      const email = data.email.trim().toLowerCase();
      if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) {
        return NextResponse.json({ error: "ایمیل نامعتبر است." }, { status: 400 });
      }
      emailChanged = email !== (account.email || "").trim().toLowerCase();
      if (emailChanged) {
        if (!await recentMobileAuth(req, String(account._id))) {
          return NextResponse.json({
            code: "RECENT_MOBILE_AUTH_REQUIRED", error: "برای تغییر ایمیل دوباره با شماره موبایل وارد شوید.",
          }, { status: 403 });
        }
        filter.email = account.email ?? null;
        if (email) set.email = email;
        else unset.email = 1;
        for (const field of ["verifiedEmailKey", "emailVerifiedAt", "emailVerificationProvider", "googleSubject"]) {
          unset[field] = 1;
        }
      }
    }

    if (data.newsletter === true) {
      if (emailChanged || !publicEmailState(account).emailVerifiedAt) {
        return NextResponse.json({ code: "EMAIL_UNVERIFIED", error: "ابتدا ایمیل خود را تأیید کنید." }, { status: 409 });
      }
      Object.assign(filter, verifiedEmailFilter, { email: account.email });
      set.newsletter = true;
      set.newsletterSubscribedAt = publicEmailState(account).newsletter ? account.newsletterSubscribedAt : new Date();
    } else if (emailChanged || data.newsletter === false) {
      set.newsletter = false;
      unset.newsletterSubscribedAt = 1;
    }

    if (!Object.keys(set).length && !Object.keys(unset).length) {
      return NextResponse.json({ success: true, user: publicAccount(account) });
    }
    const updatedUser = await User.findOneAndUpdate(
      filter, { $set: set, $unset: unset }, { returnDocument: "after", runValidators: true },
    ).select(ACCOUNT_FIELDS);
    if (!updatedUser) {
      return NextResponse.json({ error: "اطلاعات حساب تغییر کرده است. صفحه را دوباره بارگذاری کنید." }, { status: 409 });
    }
    return NextResponse.json({ success: true, user: publicAccount(updatedUser) });
  } catch (error) {
    console.error("خطا در بروزرسانی کاربر:", error);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

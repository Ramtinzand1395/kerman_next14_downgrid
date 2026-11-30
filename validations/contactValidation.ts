import { z } from "zod";

export const CONTACT_LIMITS = {
  name: { min: 2, max: 100 },
  email: { max: 254 },
  phone: { min: 11, max: 14 },
  subject: { min: 3, max: 150 },
  message: { min: 10, max: 2000 },
} as const;

export const CONTACT_HTML_MARKUP_REGEX = /[<>]/;
export const CONTACT_PHONE_REGEX = /^(?:09\d{9}|(?:\+98|0098)9\d{9})$/;
const CONTROL_CHARACTERS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const normalizeText = (value: string) =>
  value.normalize("NFKC").replace(CONTROL_CHARACTERS_REGEX, "").trim();

const plainText = (fieldLabel: string) =>
  z
    .string({ error: `${fieldLabel} باید متن باشد.` })
    .transform(normalizeText)
    .refine((value) => !CONTACT_HTML_MARKUP_REGEX.test(value), {
      message: `${fieldLabel} نباید شامل HTML باشد.`,
    });

export const contactMessageSchema = z
  .object({
    subject: plainText("موضوع")
      .pipe(z.string().min(CONTACT_LIMITS.subject.min, "موضوع بسیار کوتاه است."))
      .pipe(z.string().max(CONTACT_LIMITS.subject.max, "موضوع بیش از حد طولانی است.")),
    message: plainText("متن پیام")
      .pipe(z.string().min(CONTACT_LIMITS.message.min, "متن پیام بسیار کوتاه است."))
      .pipe(z.string().max(CONTACT_LIMITS.message.max, "متن پیام بیش از حد طولانی است.")),
    requestId: z.uuid(),
    orderId: z.string().regex(/^[0-9a-fA-F]{24}$/, "شناسه سفارش معتبر نیست.").optional(),
  })
  .strict();

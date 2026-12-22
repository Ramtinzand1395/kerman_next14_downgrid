export function asciiDigits(value: string) {
  return value
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
}

export function storeCustomerMobile(value: unknown) {
  if (typeof value !== "string") return null;
  const mobile = asciiDigits(value)
    .replace(/[\s()-]/g, "")
    .replace(/^(?:\+98|0098|98)(?=9\d{9}$)/, "0");
  return /^09\d{9}$/.test(mobile) ? mobile : null;
}

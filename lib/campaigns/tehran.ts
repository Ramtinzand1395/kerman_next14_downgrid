import DateObject from "react-date-object";
import persian from "react-date-object/calendars/persian";
import gregorian from "react-date-object/calendars/gregorian";
import persianEn from "react-date-object/locales/persian_en";

const tehran = "Asia/Tehran";
const persianFormat = new Intl.DateTimeFormat("en-CA-u-ca-persian-nu-latn", {
  timeZone: tehran, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const gregorianFormat = new Intl.DateTimeFormat("en-CA-u-ca-gregory-nu-latn", {
  timeZone: tehran, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

const parts = (date: Date, formatter: Intl.DateTimeFormat) =>
  Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));

export function formatTehran(value: string | null) {
  if (!value) return "";
  const { year, month, day, hour, minute } = parts(new Date(value), persianFormat);
  return [year, month, day].join("/") + " " + hour + ":" + minute;
}

export function parseTehran(input: string): string | null {
  const latin = input.trim().replace(/[۰-۹٠-٩]/g, (digit) =>
    String(digit.charCodeAt(0) - (digit >= "۰" ? 1776 : 1632)));
  if (!latin) return null;
  const match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})$/.exec(latin);
  if (!match) throw new Error("تاریخ شمسی و ساعت را با قالب ۱۴۰۵/۰۹/۳۰ ۲۰:۳۰ وارد کنید");
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const local = new DateObject({ calendar: persian, locale: persianEn, year, month, day });
  if (year < 1300 || year > 1600 || local.year !== year || local.month.number !== month ||
      local.day !== day || hour > 23 || minute > 59) throw new Error("تاریخ یا ساعت معتبر نیست");
  local.convert(gregorian);
  const civil = Date.UTC(local.year, local.month.number - 1, local.day, hour, minute);
  let result = civil;
  for (let attempt = 0; attempt < 3; attempt++) {
    const actual = parts(new Date(result), gregorianFormat);
    const observed = Date.UTC(+actual.year, +actual.month - 1, +actual.day, +actual.hour, +actual.minute);
    if (observed === civil) return new Date(result).toISOString();
    result += civil - observed;
  }
  throw new Error("این ساعت در منطقه زمانی ایران معتبر نیست");
}

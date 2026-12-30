import type { CSSProperties } from "react";
import type { PromotionOffer } from "@/lib/promotions/policy";

export function panelStyle(offer: PromotionOffer): CSSProperties | undefined {
  const style = offer.strip;
  if (!style) return undefined;
  const floating = offer.format === "float";
  const width = style.panelWidth ?? (floating ? 352 : 448);
  const height = style.panelHeight ?? (floating ? 280 : 540);
  return {
    borderRadius: style.radius,
    color: style.foreground,
    backgroundColor: style.background,
    fontSize: style.fontSize,
    width: "min(" + width + "px, calc(100vw - 2rem))",
    maxWidth: "none",
    maxHeight: "min(" + height + "px, " + (floating ? "60dvh" : "90dvh") + ")",
  };
}

export function actionStyle(offer: PromotionOffer): CSSProperties | undefined {
  if (!offer.strip) return undefined;
  const { accent, foreground, background, radius } = offer.strip;
  const fill = accent ?? foreground;
  return {
    backgroundColor: fill,
    color: accent ? readableInk(fill) : background,
    fontSize: "inherit",
    borderRadius: radius == null ? undefined : Math.min(radius, 16),
  };
}

function luminance(hex: string) {
  const values = [1, 3, 5].map(offset => {
    const value = parseInt(hex.slice(offset,offset+2),16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
}

export function readableInk(background: string) {
  return luminance(background) > 0.179 ? "#000000" : "#ffffff";
}

export function contrastRatio(background: string, foreground: string) {
  const a = luminance(background);
  const b = luminance(foreground);
  return (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
}

import Image from "next/image";
import ShippingCountdown from "./ShippingCountdown";

export default function ShippingPoster() {
  return (
    <div className="relative mx-auto mb-4 max-w-md overflow-hidden rounded-xl [container-type:inline-size]">
      <Image
        src="/Same-Day%20Shipping%20Gaming%20Poster1.webp"
        alt="ارسال یک‌روزه سفارش‌های فیزیکی ثبت‌شده پیش از ظهر با تیپاکس یا پست پیشتاز"
        width={1024}
        height={1280}
        sizes="(min-width: 1280px) 352px, (min-width: 560px) 448px, 90vw"
        className="h-auto w-full"
      />
      <ShippingCountdown poster />
    </div>
  );
}

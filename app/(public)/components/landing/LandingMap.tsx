"use client";

import { useEffect, useRef, useState } from "react";

export default function LandingMap({ src }: { src: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const iframe = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (isOpen) iframe.current?.focus({ preventScroll: true });
  }, [isOpen]);

  return (
    <div className="relative grid min-h-[260px] place-items-center bg-blue-50 sm:min-h-full">
      {isOpen ? (
        <iframe
          ref={iframe}
          title="نقشه فروشگاه کرمان آتاری"
          src={src}
          referrerPolicy="no-referrer-when-downgrade"
          className="absolute inset-0 h-full w-full border-0"
        />
      ) : (
        <button
          type="button"
          className="landing-secondary bg-white px-5 text-sm"
          onClick={() => setIsOpen(true)}
        >
          نمایش نقشه
        </button>
      )}
    </div>
  );
}

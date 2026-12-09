"use client";

import { useEffect } from "react";
import { cartItemAddedEvent } from "@/stores/cartStore";
import CartDropdown from "./CartDropdown";
import UserBtn from "./UserBtn";
import { useHeaderDropdown } from "./useHeaderDropdown";

export default function HeaderActions() {
  const { root, active, boundary, toggle, close, open } = useHeaderDropdown<"user" | "cart", HTMLDivElement>();

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1280px)");
    function showCart() {
      if (desktop.matches) open("cart");
    }

    window.addEventListener(cartItemAddedEvent, showCart);
    return () => window.removeEventListener(cartItemAddedEvent, showCart);
  }, [open]);

  return (
    <div ref={root} className="hidden xl:contents">
      <UserBtn
        open={active === "user"}
        boundaryEvents={boundary("user")}
        onToggle={() => toggle("user")}
        onClose={close}
      />
      <CartDropdown
        open={active === "cart"}
        boundaryEvents={boundary("cart")}
        onToggle={() => toggle("cart")}
        onClose={close}
      />
    </div>
  );
}

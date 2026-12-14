import { withAuth } from "next-auth/middleware";
import { NextResponse, type NextRequest, type NextFetchEvent } from "next/server";
import { legacyProfileOrdersPath } from "@/lib/profileRoutes";
import { canAccessDashboardPath } from "@/lib/dashboard-access";
import { isRetiredGamingCategory } from "@/lib/catalog/category-seo";

const requireAccount = withAuth(
  function middleware(req) {
    const role = req.nextauth.token?.role;

    const pathname = req.nextUrl.pathname;

    const isDashboardPath = pathname === "/dashboard" || pathname.startsWith("/dashboard/");
    if (isDashboardPath) {
      if (canAccessDashboardPath(role, pathname)) return NextResponse.next();
      return NextResponse.redirect(new URL(role === "admin" ? "/dashboard/store-order" : "/", req.url));
    }

    // --- مسیر /my-profile فقط برای کاربران وارد شده ---
    if ((pathname.startsWith("/my-profile") || pathname.startsWith("/notifications")) && !role) {
      const loginUrl = new URL("/auth/login", req.url);
      loginUrl.searchParams.set("callbackUrl", `${req.nextUrl.pathname}${req.nextUrl.search}`);
      return NextResponse.redirect(loginUrl);
    }
  },
  {
    pages: { signIn: "/auth/login" },
    callbacks: {
      authorized: ({ token }) => !!token, // توکن وجود داشته باشد
    },
  },
);

export default function middleware(req: NextRequest, event: NextFetchEvent) {
  const { pathname, searchParams } = req.nextUrl;
  if (pathname === "/my-profile") {
    const target = legacyProfileOrdersPath(searchParams);
    if (target) return NextResponse.redirect(new URL(target, req.url));
  }
  const categoryPath = pathname === "/category" || pathname.startsWith("/category/");
  if (categoryPath || pathname === "/products" || pathname === "/products/") {
    const retired = (categoryPath ? /^\/category\/([^/]+)\/?$/.exec(pathname)?.[1] : searchParams.get("category")) ?? "";
    if (!isRetiredGamingCategory(retired)) return NextResponse.next();
    const destination = req.nextUrl.clone();
    destination.pathname = "/category/accessories";
    destination.searchParams.delete("category");
    destination.searchParams.delete("page");
    return NextResponse.redirect(destination, 301);
  }
  // NextAuth populates req.nextauth before calling the protected handler.
  return requireAccount(req as Parameters<typeof requireAccount>[0], event);
}

export const config = {
  matcher: ["/dashboard/:path*", "/my-profile/:path*", "/notifications/:path*", "/category/:path*", "/products"],
};

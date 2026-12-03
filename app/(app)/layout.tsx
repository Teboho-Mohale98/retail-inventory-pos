"use client";

// ---------------------------------------------------------------------------
// app/(app)/layout.tsx
//
// Signed-in application shell. Navigation shows only the pages the person
// has rights to; opening a page they can't use sends them to one they can.
// People without access (waiting for an admin, or removed) get a clear
// screen instead of an empty shell.
//
// Renders an offline banner when Firestore connectivity drops so operators
// never mistake cached data for a broken screen.
// ---------------------------------------------------------------------------

import React, { useEffect } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Boxes,
  FileText,
  LayoutDashboard,
  LogOut,
  PackageCheck,
  Settings,
  ShoppingCart,
  TriangleAlert,
  UserX,
  WifiOff,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useInventory } from "@/hooks/useInventory";
import { logout } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { Permission } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StockPulseLogo } from "@/components/StockPulseLogo";

interface NavItem {
  href: string;
  label: string;
  icon: React.ReactNode;
  /** Shown when the person has ANY of these rights; "admin" = admins only. */
  needs: Permission[] | "admin";
}

const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-4 w-4" />, needs: ["view_dashboard"] },
  { href: "/inventory", label: "Inventory", icon: <Boxes className="h-4 w-4" />, needs: ["view_inventory", "manage_products", "adjust_stock"] },
  { href: "/pos", label: "Point of Sale", icon: <ShoppingCart className="h-4 w-4" />, needs: ["sell"] },
  { href: "/receiving", label: "Receiving Bay", icon: <PackageCheck className="h-4 w-4" />, needs: ["receive_goods"] },
  { href: "/purchase-orders", label: "Purchase Orders", icon: <FileText className="h-4 w-4" />, needs: ["manage_purchase_orders", "receive_goods"] },
  { href: "/settings", label: "Settings", icon: <Settings className="h-4 w-4" />, needs: "admin" },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, profile, loading, error, isAdmin, can } = useAuth();
  const { offline } = useInventory(5);
  const pathname = usePathname();
  const router = useRouter();

  const allowed = (item: NavItem) => (item.needs === "admin" ? isAdmin : item.needs.some((p) => can(p)));
  const visible = profile ? NAV_ITEMS.filter(allowed) : [];
  const current = NAV_ITEMS.find((item) => pathname.startsWith(item.href));
  const onForbiddenPage = !!profile?.active && !!current && !allowed(current);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  // Opened a page you have no rights to (e.g. the default /dashboard)?
  // Go to the first page you can use.
  const firstAllowedHref = visible[0]?.href;
  useEffect(() => {
    if (onForbiddenPage && firstAllowedHref) router.replace(firstAllowedHref);
  }, [onForbiddenPage, firstAllowedHref, router]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Loading session…
      </div>
    );
  }

  if (!user) return null; // redirect effect above takes over.

  // A signed-in session whose profile couldn't be loaded (e.g. network blip or
  // Firestore unreachable) needs an actionable panel, not an empty shell.
  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
        <div className="w-full max-w-md rounded-lg border border-warning/50 bg-warning/10 p-6">
          <div className="flex items-center gap-2 text-warning">
            <TriangleAlert className="h-5 w-5" />
            <h1 className="text-base font-semibold">Session interrupted</h1>
          </div>
          <p className="mt-3 text-sm text-foreground">{error.message}</p>
          <div className="mt-5 flex gap-2">
            <Button size="sm" onClick={() => window.location.reload()}>
              Retry
            </Button>
            <Button size="sm" variant="outline" onClick={() => void logout()}>
              Sign out
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        Setting up your workspace…
      </div>
    );
  }

  if (!profile.active || visible.length === 0) {
    const removed = !profile.active && !!profile.removedAt;
    return (
      <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
        <div className="w-full max-w-md rounded-lg border bg-card p-6 text-center">
          <UserX className="mx-auto h-10 w-10 text-muted-foreground" />
          <h1 className="mt-3 text-lg font-semibold">
            {removed ? "Your access has been removed" : profile.active ? "No pages assigned yet" : "Waiting for access"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {removed
              ? "An admin has removed your access to StockPulse. Contact your manager if you think this is a mistake."
              : profile.active
                ? "Your account is active but has no rights yet. Ask an admin to give you access in Settings."
                : `You're signed in as ${profile.email}. An admin needs to give you access in Settings → People. This page updates by itself once they do.`}
          </p>
          <Button className="mt-5" variant="outline" onClick={() => void logout()}>
            <LogOut className="h-4 w-4" /> Sign out
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen">
      {/* sidebar */}
      <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col border-r bg-card md:flex">
        <div className="flex items-center gap-2 border-b px-4 py-4">
          <StockPulseLogo className="h-8 w-8" />
          <div>
            <p className="text-sm font-bold leading-tight">StockPulse</p>
            <p className="text-[11px] text-muted-foreground">inventory + point of sale</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3" aria-label="Main">
          {visible.map((item) => {
            const active = pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                  active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                {item.icon}
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="border-t p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{profile.displayName || "Operator"}</p>
              <Badge variant="outline" className="mt-1">
                {ROLE_LABELS[profile.role] ?? profile.role}
              </Badge>
            </div>
            <Button size="icon" variant="ghost" onClick={() => void logout()} aria-label="Sign out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </aside>

      {/* mobile top bar */}
      <div className="fixed inset-x-0 top-0 z-40 border-b bg-card md:hidden">
        <div className="flex items-center justify-between p-3">
          <span className="flex items-center gap-2 font-bold">
            <StockPulseLogo className="h-6 w-6" /> StockPulse
          </span>
          <Button size="sm" variant="ghost" onClick={() => void logout()}>
            <LogOut className="h-4 w-4" /> Sign out
          </Button>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-2" aria-label="Main (mobile)">
          {visible.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-md px-3 py-2 text-xs",
                pathname.startsWith(item.href) ? "bg-primary text-primary-foreground" : "text-muted-foreground"
              )}
            >
              {item.icon}
              {item.label}
            </Link>
          ))}
        </nav>
      </div>

      {/* content */}
      <main className="flex-1 px-4 pb-16 pt-28 md:ml-60 md:px-8 md:pt-8">
        {offline && (
          <div className="mb-4 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
            <WifiOff className="h-4 w-4 text-warning" />
            Offline — showing cached data. Changes will sync when the connection returns.
          </div>
        )}
        {onForbiddenPage ? (
          <p className="py-16 text-center text-sm text-muted-foreground">You don&apos;t have access to this page. Taking you to one you can use…</p>
        ) : (
          children
        )}
      </main>
    </div>
  );
}

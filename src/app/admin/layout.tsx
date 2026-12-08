import type { Metadata } from "next";
import Link from "next/link";
import { logoutAction } from "@/app/actions/auth";
import { AdminNav } from "@/components/admin/admin-nav";
import { LogoMark } from "@/components/logo";
import { requireAdmin } from "@/lib/admin";
import { checkoutSettings } from "@/lib/billing";

export const metadata: Metadata = { title: "Back office", robots: { index: false, follow: false } };

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const admin = await requireAdmin();
  const payments = checkoutSettings()?.environment ?? "off";
  return (
    <div className="flex flex-1 flex-col bg-stone-50">
      <header className="border-b border-stone-800 bg-stone-900 text-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <Link href="/admin" className="flex items-center gap-2 font-semibold">
            <LogoMark className="h-7 w-7" />
            Back office
          </Link>
          <AdminNav />
          <div className="ml-auto flex items-center gap-3 text-sm text-stone-300">
            {payments === "sandbox" && <span className="rounded bg-amber-400/20 px-2 py-0.5 text-xs text-amber-200">Paddle sandbox</span>}
            <span className="hidden md:inline">{admin.email}</span>
            <Link href="/dashboard" className="hover:text-white">
              My account
            </Link>
            <form action={logoutAction}>
              <button className="rounded-md px-2 py-1 hover:bg-white/10 hover:text-white">Sign out</button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8">{children}</main>
    </div>
  );
}

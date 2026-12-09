"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "../ui";

const links = [
  { href: "/admin", label: "Overview", exact: true },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/errors", label: "Errors" },
  { href: "/admin/logs", label: "Logs" },
  { href: "/admin/marketing", label: "Marketing" },
  { href: "/admin/emails", label: "Emails" },
  { href: "/admin/payments", label: "Payments" },
  { href: "/admin/data", label: "Database" },
  { href: "/admin/audit", label: "Audit log" },
  { href: "/admin/ai", label: "AI access" },
  { href: "/admin/system", label: "System" },
];

export function AdminNav() {
  const path = usePathname();
  return (
    <nav className="order-last flex w-full gap-1 overflow-x-auto text-sm sm:order-none sm:w-auto">
      {links.map((l) => {
        const active = l.exact ? path === l.href : path.startsWith(l.href);
        return (
          <Link
            key={l.href}
            href={l.href}
            className={cx(
              "whitespace-nowrap rounded-md px-2.5 py-1.5 font-medium",
              active ? "bg-white/15 text-white" : "text-stone-300 hover:bg-white/10 hover:text-white",
            )}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}

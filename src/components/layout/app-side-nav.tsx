"use client";

import Link from "next/link";
import { CalendarDays, CircleDollarSign, ClipboardList, Palette, Users } from "lucide-react";
import clsx from "clsx";
import type { AuthUser } from "@/lib/auth/permissions";
import { getFormalAppNavItems, type AppNavItem } from "@/lib/app-navigation";

type AppSideNavProps = {
  currentPath: string;
  currentUser: AuthUser;
};

const iconByName: Record<AppNavItem["icon"], typeof CalendarDays> = {
  calendar: CalendarDays,
  guide: ClipboardList,
  modeling: Palette,
  finance: CircleDollarSign,
  users: Users,
};

export function AppSideNav({ currentPath, currentUser }: AppSideNavProps) {
  const items = getFormalAppNavItems(currentUser);

  return (
    <nav aria-label="模块导航" className="mt-5 grid gap-2 max-xl:mt-1 max-xl:flex max-xl:flex-wrap max-xl:gap-1">
      {items.map((item) => {
        const Icon = iconByName[item.icon];
        const active = item.href === "/" ? currentPath === "/" : currentPath.startsWith(item.href);

        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={clsx(
              "flex h-10 items-center justify-between rounded-lg px-3 text-sm font-semibold transition max-xl:h-8 max-xl:px-2 max-xl:text-xs",
              active ? "bg-rose-50 text-rose-700" : "text-slate-500 hover:bg-slate-50",
            )}
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <Icon size={16} className="max-sm:hidden" />
              <span className="truncate">{item.label}</span>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}


"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, Wallet, ClipboardList, Box, Users, Folders, Menu, X, ChevronDown, ALargeSmall } from "lucide-react";
import { getFormalAppNavItems } from "@/lib/app-navigation";
import { canEditOperations, authRoleLabels, type AuthUser } from "@/lib/auth/permissions";
import { LogoutButton } from "@/components/auth/logout-button";

const icons = { calendar: CalendarDays, guide: ClipboardList, modeling: Box, finance: Wallet, users: Users, projects: Folders };

export function PlatformMark() {
  return <svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
    <rect width="36" height="36" rx="10" fill="#19b59e"/>
    <path d="M8 9h14a6 6 0 1 1 0 12h-5v-5h5a1 1 0 1 0 0-2H8z" fill="white"/>
    <path d="M8 17h6v11H8z" fill="#abffe7"/>
  </svg>;
}

function ReadingSize() {
  const [large, setLarge] = useState(false);
  useEffect(() => {
    const sync = () => {
      try {
        const enabled = localStorage.getItem("platform-large") === "yes";
        document.documentElement.classList.toggle("read-large", enabled);
        setLarge(enabled);
      } catch { /* The toggle still works when storage is unavailable. */ }
    };
    sync();
    window.addEventListener("reading-size", sync);
    return () => window.removeEventListener("reading-size", sync);
  }, []);
  return <button className="reading-size" type="button" aria-pressed={large} onClick={() => {
    document.documentElement.classList.toggle("read-large", !large);
    setLarge(!large);
    try { localStorage.setItem("platform-large", large ? "no" : "yes"); } catch {}
    window.dispatchEvent(new Event("reading-size"));
  }}><ALargeSmall size={19} />{large ? "标准字号" : "放大文字"}</button>;
}

export function PlatformRail({ user, path, children }: { user: AuthUser; path: string; children?: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const items: { href: string; label: string; icon: keyof typeof icons }[] = getFormalAppNavItems(user);
  if (canEditOperations(user)) items.splice(1, 0, { href: "/projects", icon: "projects", label: "项目维护" });
  const brand = <div className="rail-brand"><PlatformMark/><div><strong>PLZDOT</strong><span>项目管理平台</span></div></div>;
  const content = <>
    <div className="rail-top">{brand}<button aria-label="关闭导航" className="rail-close" onClick={() => dialog.current?.close()}><X/></button></div>
    <nav aria-label="模块导航" className="rail-links" onClick={(e) => {
      if ((e.target as HTMLElement).closest("a,button")) dialog.current?.close();
    }}>
      {items.map(({href, label, icon}) => {
        const active = path === href;
        const Icon = icons[icon];
        return <div key={href}>
          <Link href={href} className="rail-link" aria-current={active ? "page" : undefined}>
            <Icon size={19}/>{label}
          </Link>
          {active && children && <div className="rail-sub">{children}</div>}
        </div>;
      })}
    </nav>
    <div className="rail-footer">
      <ReadingSize />
      <details>
        <summary className="rail-identity">
          <span className="rail-avatar">{user.name.slice(0, 1)}</span>
          <span className="min-w-0 flex-1"><strong className="block truncate">{user.name}</strong>
            <span className="block truncate">{authRoleLabels[user.authRole] ?? user.authRole}</span></span>
          <ChevronDown size={17}/>
        </summary>
        <div className="rail-settings">
          <p className="truncate">登录名 · {user.loginName}</p>
          {user.id !== "auth-disabled" && <Link href={"/account/password?next=" + encodeURIComponent(path)}>修改密码</Link>}
          <LogoutButton isAvailable={user.id !== "auth-disabled"}/>
        </div>
      </details>
    </div>
  </>;
  return <div className="rail-frame">
    <aside className="rail-desktop">{content}</aside>
    <div className="rail-mobile">
      <button type="button" className="rail-toggle" aria-haspopup="dialog" aria-label="打开导航" onClick={() => dialog.current?.showModal()}><Menu size={22}/><PlatformMark/><b>PLZDOT</b></button>
      <ReadingSize/>
    </div>
    <dialog ref={dialog} aria-label="平台导航" className="rail-drawer" onClick={(e) => {
      if (e.target === e.currentTarget) dialog.current?.close();
    }}><div className="rail-panel">{content}</div></dialog>
  </div>;
}

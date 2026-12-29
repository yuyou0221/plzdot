"use client";

import { FormEvent, useState } from "react";
import { PlatformMark } from "@/components/layout/platform-rail";
import { LogIn } from "lucide-react";

export function LoginForm({ nextPath, localTest }: { nextPath: string; localTest?: boolean }) {
  const [loginName, setLoginName] = useState(localTest ? "test-admin" : "admin");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSubmitting(true);
    setMessage(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loginName, password }),
      });
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string };

      if (!response.ok || !result.ok) {
        setMessage(result.message ?? "登录失败。");
        return;
      }

      window.location.assign(nextPath);
    } catch {
      setMessage("登录接口暂时不可用。");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="sheet w-full max-w-[420px] p-7 sm:p-9">
      <div className="flex items-center gap-2 text-lg font-bold tracking-wide"><PlatformMark/>PLZDOT</div>
      <h1 className="mt-6 text-2xl font-semibold">登录项目管理平台</h1>
      <p className="mt-2 text-sm text-slate-600">{localTest ? "使用本机测试账号体验，仅限模拟数据。" : "请输入账号和密码"}</p>

      <div className="mt-5 grid gap-3">
        <label className="grid gap-1.5 text-sm">
          <span className="text-sm font-semibold text-slate-700">登录名</span>
          <input
            autoComplete="username"
            value={loginName}
            onChange={(event) => setLoginName(event.target.value)}
            className="h-11 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900"
            required
          />
        </label>
        <label className="grid gap-1.5 text-sm">
          <span className="text-sm font-semibold text-slate-700">密码</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="h-11 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900"
            required
          />
        </label>
      </div>

      {message ? (
        <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {message}
        </div>
      ) : null}

      <button
        type="submit"
        disabled={isSubmitting}
        className="action-primary mt-6 w-full"
      >
        <LogIn size={16} />
        {isSubmitting ? "登录中" : "登录"}
      </button>
    </form>
  );
}

import type { Metadata } from "next";
import "./globals.css";

const localTest = process.env.APP_ENV === "local-test";

const testServer = process.env.AUTH_SESSION_SCOPE === "follow-up" ? "跟进测试服"
  : process.env.AUTH_SESSION_SCOPE === "team-flow" ? "协作测试服" : "本机测试服";

export const metadata: Metadata = {
  title: localTest ? testServer + " · 项目管理" : "PLZDOT 项目管理平台",
  description: "项目排期与建模排期 P0 工程版",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        {localTest && (
          <div role="note" className="test-note">
            {testServer} · 仅用模拟数据 · 不同步正式服
          </div>
        )}
        {children}
      </body>
    </html>
  );
}

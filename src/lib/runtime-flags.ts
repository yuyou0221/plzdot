import "server-only";

import type { AuthUser } from "@/lib/auth/permissions";

export function isProtectedRuntime() {
  const appEnv = (process.env.APP_ENV || process.env.NEXT_PUBLIC_APP_ENV || process.env.VERCEL_ENV || "").toLowerCase();

  return process.env.NODE_ENV === "production" || appEnv === "staging" || appEnv === "production";
}

export function isDemoDataAllowed() {
  return !isProtectedRuntime() && process.env.ALLOW_DEMO_DATA === "true";
}

// The legacy importer replaces entire tables. Only an explicitly designated local test DB is eligible.
export function canReplaceScheduleTestData() {
  const testDb = process.env.SCHEDULE_TEST_DATABASE_NAME;
  if (isProtectedRuntime() || !testDb || !/^test_[a-z0-9_]+$/i.test(testDb)) return false;
  try {
    const db = new URL(process.env.DATABASE_URL ?? "");
    return ["localhost", "127.0.0.1", "[::1]"].includes(db.hostname)
      && db.pathname === `/${testDb}` && !db.searchParams.has("host") && !db.searchParams.has("database");
  } catch {
    return false;
  }
}

export function canAccessInternalTestTools(user: Pick<AuthUser, "authRole" | "permissionLevel" | "id">) {
  if (user.authRole === "admin" || user.permissionLevel === 0) {
    return true;
  }

  return !isProtectedRuntime() && user.id === "auth-disabled";
}


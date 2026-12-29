import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth/api";
import { FollowUpError, followUpHistory, recordFollowUp } from "@/lib/guide-followups";

async function handle(request: Request) {
  const auth = await requireApiUser();
  if ("response" in auth) return auth.response;
  try {
    const query = new URL(request.url).searchParams;
    const input = request.method === "POST" ? await request.json().catch(() => null)
      : { projectId: query.get("project"), taskNo: Number(query.get("task")) };
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new FollowUpError("请核对请求内容。");
    const result = request.method === "POST" ? await recordFollowUp(input, auth.user) : await followUpHistory(input);
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    const error = e instanceof FollowUpError ? e : new FollowUpError("未能确认跟进记录，请重新载入核对。", 500);
    return NextResponse.json({ message: error.message }, { status: error.status });
  }
}
export { handle as GET, handle as POST };

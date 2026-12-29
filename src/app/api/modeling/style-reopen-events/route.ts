import { NextResponse } from "next/server";
import { requireApiRole } from "@/lib/auth/api";
import { ModelingContractError, reopenApprovedModelingStyle } from "@/lib/modeling-product-guide-contract";
import { consumeModelingWritebackDraftAndRecalculate } from "@/lib/schedule-recalculation";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await requireApiRole(["admin", "manager"]);
  if ("response" in auth) return auth.response;

  let payload: Record<string, unknown>;

  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, message: "请求内容不是有效 JSON。" }, { status: 400 });
  }

  try {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return NextResponse.json({ ok: false, message: "请核对款式信息。" }, { status: 400 });
    }
    const result = await reopenApprovedModelingStyle(payload, auth.user);
    const { writebackDraft, ...publicResult } = result;
    if (payload.action === "repair") {
      return NextResponse.json({
        ok: true, ...publicResult, message: "已登记返修，历史版本已保留。总排期未自动修改，请项目负责人核对影响。",
      });
    }
    const scheduleSync = await consumeModelingWritebackDraftAndRecalculate(writebackDraft, {
      createdBy: auth.user.id,
    });

    return NextResponse.json({
      ok: true,
      message: `已通过款式已重开：${result.styleName}。`,
      ...publicResult,
      projectScheduleReadiness: writebackDraft,
      scheduleSync,
    });
  } catch (error) {
    if (error instanceof ModelingContractError) {
      return NextResponse.json({ ok: false, message: error.message }, { status: error.statusCode });
    }

    return NextResponse.json(
      {
        ok: false,
        message: error instanceof Error && error.message ? `重开已通过款式失败：${error.message}` : "重开已通过款式失败。",
      },
      { status: 500 },
    );
  }
}

import { NextResponse } from "next/server";
import { requireApiRole } from "@/lib/auth/api";
import { changeProject, listMaintenanceProjects, MaintenanceError, projectHistory, ProjectVersionConflict } from "@/lib/project-maintenance";
import { createOfficialScheduleRecalculation } from "@/lib/schedule-recalculation";

export async function GET(request: Request) {
  const auth = await requireApiRole(["admin", "manager"]);
  if ("response" in auth) return auth.response;
  const id = new URL(request.url).searchParams.get("id");
  if (!id || id.length > 160) return NextResponse.json({ message: "缺少项目编号。" }, { status: 400 });
  const rows = await projectHistory(id);
  if (!rows) return NextResponse.json({ message: "项目不可用，请刷新。" }, { status: 404 });
  return NextResponse.json({ rows }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const auth = await requireApiRole(["admin", "manager"]);
  if ("response" in auth) return auth.response;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ message: "项目请求格式无效。" }, { status: 400 });
  }
  let saved;
  try {
    saved = await changeProject(body, auth.user);
  } catch (error) {
    if (error instanceof ProjectVersionConflict ||
        (error && typeof error === "object" && "code" in error && ["P2034", "P2025"].includes(String(error.code)))) {
      const [latest] = typeof body.id === "string" && body.id && body.action !== "create"
        ? await listMaintenanceProjects(body.id) : [];
      return NextResponse.json({ message: "项目已变化，请刷新核对最新资料。", latest }, { status: 409 });
    }
    if (error instanceof MaintenanceError) {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    return NextResponse.json({ message: "项目未能保存，请核对后再试。" }, { status: 500 });
  }
  const schedule = await createOfficialScheduleRecalculation({
    runName: saved.label + " · " + saved.name, runType: "正式测算", source: "project-maintenance",
    createdBy: auth.user.id, skipModelingFactSync: true,
  }).catch(() => ({ ok: false }));
  return NextResponse.json({
    saved: true, id: saved.id, scheduled: schedule.ok,
    message: saved.label + "成功 · " + saved.name + (schedule.ok
      ? "。排期已同步。" : "。数据已保存，排期更新失败，请回到排期页重新测算，勿重复提交。"),
  });
}

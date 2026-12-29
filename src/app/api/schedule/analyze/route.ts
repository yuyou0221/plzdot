import { NextResponse } from "next/server";
import { requireApiRole } from "@/lib/auth/api";
import { prisma } from "@/lib/db/prisma";
import { shanghaiToday } from "@/lib/schedule-domain/business-date";
import { defaultScheduleEnginePort, publishOfficialSchedule } from "@/lib/schedule-engine/service";

export const runtime = "nodejs";

type AnalyzeRequest = {
  source?: string;
  projectIds?: string[];
  today?: string;
};

export async function POST(request: Request) {
  const auth = await requireApiRole(["admin", "manager"]);
  if ("response" in auth) return auth.response;

  let payload: AnalyzeRequest = {};

  try {
    payload = (await request.json()) as AnalyzeRequest;
  } catch {
    payload = {};
  }

  if (payload?.projectIds !== undefined && (!Array.isArray(payload.projectIds) || payload.projectIds.length)) {
    return NextResponse.json({ ok: false, message: "正式测算必须覆盖全部有效项目，不能只发布部分项目。" }, { status: 400 });
  }

  const database = await checkWritableDatabase();
  if (!database.ok) {
    return NextResponse.json(
      {
        ok: false,
        message: "暂时无法连接数据库，未生成新的测算结果。请稍后重试。",
      },
      { status: 503 },
    );
  }

  let runId: string | undefined;
  try {
    const today = payload.today || shanghaiToday();
    const run = await prisma.scheduleRun.create({
      data: {
        runName: `手动测算 ${new Date().toLocaleString("zh-CN", { hour12: false })}`,
        runType: "正式测算",
        sourceImportId: sourceImportIdFromPayload(payload.source),
        scriptName: defaultScheduleEnginePort.engineName,
        scriptVersion: defaultScheduleEnginePort.engineVersion,
        inputSnapshot: {
          source: payload.source ?? "manual",
          projectIds: [],
          today,
        },
        runStatus: "进行中",
      },
    });

    runId = run.id;
    const result = await publishOfficialSchedule(run.id, today);

    return NextResponse.json({
      ok: true,
      scheduleRunId: run.id,
      projectCount: result.projectCount,
      futureTaskCount: result.futureTaskCount,
      message: "测算完成，已写入项目级结果、任务级结果、任务卡和提醒。",
    });
  } catch (error) {
    if (runId) {
      await prisma.scheduleRun.updateMany({
        where: { id: runId, runStatus: "进行中" },
        data: { runStatus: "失败", errorMessage: error instanceof Error ? error.message : "测算失败" },
      });
    }
    return NextResponse.json(
      {
        ok: false,
        message:
          error instanceof Error && error.message
            ? `测算未完成：${error.message}`
            : "未完成测算，请检查数据库连接后重试。",
      },
      { status: 503 },
    );
  }
}

function sourceImportIdFromPayload(source: string | undefined) {
  const prefix = "project-main-import:";

  if (!source?.startsWith(prefix)) {
    return null;
  }

  const importId = source.slice(prefix.length).trim();
  return importId.length > 0 ? importId : null;
}

async function checkWritableDatabase() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

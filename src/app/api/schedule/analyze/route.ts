import { NextResponse } from "next/server";
import { requireApiRole } from "@/lib/auth/api";
import { prisma } from "@/lib/db/prisma";
import { shanghaiToday } from "@/lib/schedule-domain/business-date";
import { officialScheduleRunWhere } from "@/lib/schedule-engine/official-runs";
import { defaultScheduleEnginePort, runAndPersistScheduleAnalysis } from "@/lib/schedule-engine/service";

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

  try {
    const calculatedAt = await nextScheduleCalculatedAt();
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
          projectIds: payload.projectIds ?? [],
          today,
        },
        runStatus: "进行中",
        calculatedAt,
      },
    });

    const analysis = await runAndPersistScheduleAnalysis(run.id, {
      projectIds: payload.projectIds,
      today,
    });
    const result = analysis.payload;

    await prisma.scheduleRun.update({
      where: { id: run.id },
      data: {
        runStatus: "成功",
        calculatedAt,
      },
    });

    return NextResponse.json({
      ok: true,
      scheduleRunId: run.id,
      projectCount: result.projectCount,
      futureTaskCount: result.futureTaskCount,
      message: "测算完成，已写入项目级结果、任务级结果、任务卡和提醒。",
    });
  } catch (error) {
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

async function nextScheduleCalculatedAt() {
  const latestSuccessfulRun = await prisma.scheduleRun.findFirst({
    where: officialScheduleRunWhere(),
    orderBy: { calculatedAt: "desc" },
    select: { calculatedAt: true },
  });
  const now = new Date();

  if (!latestSuccessfulRun || now.getTime() > latestSuccessfulRun.calculatedAt.getTime()) {
    return now;
  }

  return new Date(latestSuccessfulRun.calculatedAt.getTime() + 1000);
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

import { NextResponse } from "next/server";
import { requireApiRole } from "@/lib/auth/api";
import { getProjectDetail } from "@/lib/schedule-repository";
import { prisma } from "@/lib/db/prisma";
import { recordPlannedLaunchDateAdjustment } from "@/lib/schedule-planning-adjustments";

export const runtime = "nodejs";

type UpdateProjectRequest = {
  plannedLaunchDate?: string;
  reason?: string;
  routeType?: string;
  projectTeamId?: string;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const project = await getProjectDetail(id);

  if (!project) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 });
  }

  return NextResponse.json(project);
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireApiRole(["admin", "manager"]);
  if ("response" in auth) return auth.response;

  const { id } = await context.params;
  let payload: UpdateProjectRequest;

  try {
    payload = (await request.json()) as UpdateProjectRequest;
  } catch {
    return NextResponse.json({ ok: false, message: "请求内容不是有效 JSON。" }, { status: 400 });
  }

  const plannedLaunchDate =
    payload.plannedLaunchDate === undefined ? undefined : parseDateOnly(payload.plannedLaunchDate);
  const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";

  if (payload.plannedLaunchDate !== undefined && !plannedLaunchDate) {
    return NextResponse.json({ ok: false, message: "请填写有效的计划上线日期。" }, { status: 400 });
  }

  const data: {
    plannedLaunchDate?: Date;
    routeType?: string | null;
    projectTeamId?: string | null;
  } = {};

  if (plannedLaunchDate) {
    data.plannedLaunchDate = plannedLaunchDate;
  }

  if (payload.routeType !== undefined) {
    data.routeType = normalizeOptionalText(payload.routeType);
  }

  if (payload.projectTeamId !== undefined) {
    data.projectTeamId = normalizeOptionalText(payload.projectTeamId);
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ ok: false, message: "没有可保存的项目字段。" }, { status: 400 });
  }

  try {
    const { project, adjustmentRecord } = await prisma.$transaction(async (tx) => {
      const existingProject = plannedLaunchDate
        ? await tx.project.findUnique({ where: { id }, select: { id: true, plannedLaunchDate: true, projectName: true } })
        : null;

      if (existingProject && plannedLaunchDate && formatDate(plannedLaunchDate) > formatDate(existingProject.plannedLaunchDate) && !reason) {
        throw new MutationError("计划上线延后时必须填写调整原因。", 400);
      }

      const updatedProject = await tx.project.update({
        where: { id },
        data,
        select: { id: true },
      });

      const project = await tx.project.findUniqueOrThrow({
        where: { id: updatedProject.id },
        select: {
          id: true,
          projectName: true,
          plannedLaunchDate: true,
          routeType: true,
          projectTeamId: true,
        },
      });

      const adjustmentRecord =
        existingProject && plannedLaunchDate
          ? await recordPlannedLaunchDateAdjustment(tx, {
              projectId: existingProject.id,
              projectName: existingProject.projectName,
              fromDate: existingProject.plannedLaunchDate,
              toDate: plannedLaunchDate,
              source: "project-patch",
              adjustmentType: "表格视图规划调整",
              cardType: "表格视图项目行",
              reason: reason || undefined,
              createdBy: auth.user.id,
              createdByName: auth.user.name ?? auth.user.loginName ?? "项目排期页面",
            })
          : null;

      return { project, adjustmentRecord };
    });

    return NextResponse.json({
      ok: true,
      project: {
        ...project,
        plannedLaunchDate: formatDate(project.plannedLaunchDate),
      },
      message: adjustmentRecord
        ? `${project.projectName} 已保存。计划上线已从 ${adjustmentRecord.fromValue} ${adjustmentRecord.direction}到 ${adjustmentRecord.toValue}，已记录规划调整。`
        : `${project.projectName} 已保存。`,
    });
  } catch (error) {
    if (error instanceof MutationError) {
      return NextResponse.json({ ok: false, message: error.message }, { status: error.status });
    }

    return NextResponse.json(
      {
        ok: false,
        message:
          error instanceof Error && error.message ? `保存项目规划失败：${error.message}` : "保存项目规划失败。",
      },
      { status: 500 },
    );
  }
}

export async function DELETE() {
  const auth = await requireApiRole(["admin", "manager"]);
  if ("response" in auth) return auth.response;
  return NextResponse.json({ ok: false, message: "请在项目维护中移出规划，系统会保留项目历史。" }, { status: 409 });
}

function normalizeOptionalText(value: string | undefined) {
  const text = value?.trim();
  return text || null;
}

function parseDateOnly(value: string | undefined) {
  if (!value) {
    return null;
  }

  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return null;
  }

  return new Date(Date.UTC(year, month - 1, day, 12));
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0, 12)).getUTCDate();
}

function formatDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

class MutationError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

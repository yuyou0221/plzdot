import "server-only";
import type { GuideTaskEntry } from "@prisma/client";
import { canEditOperations, type AuthUser } from "./auth/permissions";
import { prisma } from "./db/prisma";
import { excludeScheduleSimulationProjectsWhere } from "./schedule-simulation";
import { officialScheduleRunWhere } from "./schedule-engine/official-runs";
import type { FollowUp, FollowUpInfo } from "./guide-followup-types";

const kind = "follow-up";
const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];
const eligible = { status: "启用", loginName: { not: null }, passwordHash: { not: null } };
export class FollowUpError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function read(row: GuideTaskEntry): FollowUp {
  const body = row.body as Pick<FollowUp, "ownerId" | "owner" | "due" | "note" | "closed">;
  return { id: row.id, projectId: row.projectId, taskNo: row.taskNo, author: row.authorName,
    time: row.createdAt.toISOString(), ownerId: body.ownerId, owner: body.owner,
    due: body.due, note: body.note, closed: body.closed };
}

export async function followUpInfo(user: AuthUser): Promise<FollowUpInfo> {
  const projects = await prisma.project.findMany({ where: excludeScheduleSimulationProjectsWhere(), select: { id: true } });
  const [rows, people] = await Promise.all([
    prisma.guideTaskEntry.findMany({ where: { kind, projectId: { in: projects.map(p => p.id) } },
      distinct: ["projectId", "taskNo"], orderBy }),
    prisma.user.findMany({
      where: { ...eligible, ...(!canEditOperations(user) && { id: user.id }) },
      select: { id: true, name: true, roleTitle: true }, orderBy: [{ name: "asc" }, { id: "asc" }],
    }),
  ]);
  return { items: rows.map(read), people };
}

function parse(input: Record<string, unknown>) {
  const { projectId, taskNo } = input;
  if (typeof projectId !== "string" || !projectId || projectId.length > 160 ||
      typeof taskNo !== "number" || !Number.isSafeInteger(taskNo) || taskNo < 1 || taskNo > 10000) {
    throw new FollowUpError("请核对项目和任务。");
  }
  return { projectId, taskNo };
}

export async function followUpHistory(input: Record<string, unknown>) {
  const target = parse(input);
  const active = await prisma.project.findFirst({ where: { id: target.projectId, ...excludeScheduleSimulationProjectsWhere() }, select: { id: true } });
  if (!active) throw new FollowUpError("项目已不在规划中。", 404);
  const entries = await prisma.guideTaskEntry.findMany({ where: { kind, ...target }, orderBy });
  return entries.map(read);
}

export async function recordFollowUp(input: Record<string, unknown>, user: AuthUser) {
  const target = parse(input);
  const { action, version, token } = input;
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!note || note.length > 500) throw new FollowUpError("请填写 1 至 500 字的跟进说明或办结结果。");
  if ((action !== "close" && action !== "save") || typeof version !== "string" ||
      typeof token !== "string" || !/^[0-9a-f-]{36}$/i.test(token)) throw new FollowUpError("无效的跟进操作。");
  const closed = action === "close";
  const requestId = "follow:" + user.id + ":" + token;
  return prisma.$transaction(async tx => {
    // Serialize the version check with other follow-ups and project removal.
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${target.projectId} FOR UPDATE`;
    const project = await tx.project.findFirst({ where: { id: target.projectId, ...excludeScheduleSimulationProjectsWhere() }, select: { id: true } });
    if (!project) throw new FollowUpError("项目已移出或不存在，请刷新核对。", 409);
    const seen = await tx.guideTaskEntry.findUnique({ where: { requestId } });
    if (seen) {
      const row = read(seen);
      if (row.projectId === target.projectId && row.taskNo === target.taskNo && row.closed === closed && row.note === note &&
          (closed || (row.ownerId === input.ownerId && row.due === input.due))) return row;
      throw new FollowUpError("此请求已经处理，请重新核对。", 409);
    }
    const where = { ...target, kind };
    const last = await tx.guideTaskEntry.findFirst({ where, orderBy });
    const prev = last ? read(last) : null;
    if ((prev?.id ?? "") !== version) throw new FollowUpError("跟进记录已更新，请先载入最新版本。", 409);
    const active = prev && !prev.closed ? prev : null;
    const ownerId = closed ? active?.ownerId : input.ownerId;
    if (!canEditOperations(user) && ((active && active.ownerId !== user.id) || ownerId !== user.id))
      throw new FollowUpError("成员只能为自己登记和处理跟进。", 403);
    if (closed && !active) throw new FollowUpError("没有待办结的跟进。", 409);
    if (!ownerId || typeof ownerId !== "string") throw new FollowUpError("请选择跟进人。");
    const due = closed ? active?.due : input.due;
    if (typeof due !== "string" || !/^\d{4}-\d\d-\d\d$/.test(due) || !Number.isFinite(Date.parse(due)) ||
        new Date(due).toISOString().slice(0, 10) !== due) throw new FollowUpError("请填写有效的复查日期。");
    const owner = closed ? active?.owner : (await tx.user.findFirst({
      where: { id: ownerId, ...eligible }, select: { name: true },
    }))?.name;
    if (!owner) throw new FollowUpError("请选择可登录且已启用的跟进人。");
    if (!closed) {
      const run = await tx.scheduleRun.findFirst({ where: officialScheduleRunWhere(), orderBy: { calculatedAt: "desc" }, select: { id: true } });
      const scheduled = run && await tx.scheduleTaskResult.findFirst({ where: { ...target, scheduleRunId: run.id }, select: { id: true } });
      const task = await tx.projectTask.findFirst({ where: target, select: { status: true, actualFinishDate: true } });
      if ((!task && !scheduled) || task?.actualFinishDate || /取消|停用/.test(task?.status ?? "")) {
        throw new FollowUpError("该任务不存在、已停用或已实际完成，不能新增跟进。", 409);
      }
      if (active && active.ownerId === ownerId && active.due === due && active.note === note) {
        throw new FollowUpError("跟进内容没有变化。");
      }
    }
    const entry = await tx.guideTaskEntry.create({ data: {
      ...where, requestId, authorId: user.id, authorName: user.name, body: { owner, ownerId, due, note, closed },
      // PostgreSQL now() is the transaction start time, possibly before a concurrent lock holder.
      createdAt: new Date(Math.max(Date.now(), (last?.createdAt.getTime() ?? 0) + 1)),
    } });
    return read(entry);
  });
}

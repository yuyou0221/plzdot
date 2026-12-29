import "server-only";
import type { Prisma, Project } from "@prisma/client";
import type { AuthUser } from "@/lib/auth/permissions";
import { prisma } from "@/lib/db/prisma";
import { removedFromScheduleStatus, scheduleSimulationDataPrefix } from "@/lib/schedule-simulation";
import { recordPlannedLaunchDateAdjustment } from "@/lib/schedule-planning-adjustments";
import { fields, required, blankValues, type ProjectRow, type ProjectHistory, type Values } from "@/app/projects/fields";

export class MaintenanceError extends Error {}
export class ProjectVersionConflict extends MaintenanceError {}

function archived(p: Pick<Project, "status" | "currentStage">) {
  return [p.status, p.currentStage].some((s) => s?.includes("移出规划"));
}

function valuesOf(p: Project): Values {
  const values = blankValues();
  for (const [key] of fields) {
    const value = p[key];
    values[key] = value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "");
  }
  return values;
}

const scope: Prisma.ProjectWhereInput = {
  OR: [{ sourceImportId: null }, { NOT: { sourceImportId: { startsWith: scheduleSimulationDataPrefix } } }],
  NOT: [{ status: { contains: "取消" } }],
  AND: [{ OR: [{ currentStage: null }, { NOT: { currentStage: { contains: "取消" } } }] }],
};
const mark = "webProjectArchive";

function recoverState(previous?: string | null) {
  // Older Excel removals have no reliable previous stage. Never invent an approval.
  if (previous) {
    const value = JSON.parse(previous);
    if (typeof value.status === "string" && (value.currentStage === null || typeof value.currentStage === "string")
      && !archived(value) && ![value.status, value.currentStage].some((s) => s?.includes("取消"))) {
      return { status: String(value.status), currentStage: value.currentStage as string | null };
    }
  }
  return { status: "规划中", currentStage: null };
}

export async function listMaintenanceProjects(onlyId?: string): Promise<ProjectRow[]> {
  const projects = await prisma.project.findMany({ where: onlyId ? { ...scope, id: onlyId } : scope, orderBy: [{ plannedLaunchDate: "asc" }, { id: "asc" }] });
  const ids = projects.map((p) => p.id);
  const where = { projectId: { in: ids } };
  const [tasks, styles, facts, changes] = await Promise.all([
    prisma.projectTask.groupBy({ by: ["projectId"], where, _count: true }),
    prisma.modelingTask.groupBy({ by: ["projectId"], where, _count: true }),
    prisma.financeProjectFact.findMany({ where, select: { projectId: true } }),
    prisma.scheduleAdjustment.findMany({
      where: { entityType: "Project", entityId: { in: ids }, changedField: mark },
      orderBy: { createdAt: "desc" }, distinct: ["entityId"],
      select: { entityId: true, reason: true, fromValue: true, adjustmentType: true },
    }),
  ]);
  const byId = new Map(changes.map((c) => [c.entityId, c]));
  const taskCounts = new Map(tasks.map((t) => [t.projectId, t._count]));
  const styleCounts = new Map(styles.map((t) => [t.projectId, t._count]));
  const finance = new Set(facts.map((f) => f.projectId));
  return projects.map((p) => {
    const record = byId.get(p.id);
    const removal = record?.adjustmentType === "移出规划" ? record : null;
    const prior = recoverState(removal?.fromValue);
    return {
      id: p.id, version: p.updatedAt.toISOString(), archived: archived(p), stage: p.currentStage || p.status,
      values: valuesOf(p), tasks: taskCounts.get(p.id) ?? 0, styles: styleCounts.get(p.id) ?? 0,
      finance: finance.has(p.id), reason: removal?.reason ?? "", restoreStage: prior.currentStage || prior.status,
    };
  });
}

function text(value: unknown, length = 160) {
  if (typeof value !== "string" || value.trim().length > length) throw new MaintenanceError("请核对字段内容和长度。");
  return value.trim();
}

function date(value: string) {
  const parsed = new Date(value + "T12:00:00Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new MaintenanceError("请填写有效的启动日期和计划上线日期。");
  }
  return parsed;
}

function parseValues(input: unknown, existing: Project | null) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new MaintenanceError("请填写项目信息。");
  const v = existing ? valuesOf(existing) : blankValues();
  for (const [key, label] of fields) {
    if (Object.hasOwn(input, key)) v[key] = text((input as Record<string, unknown>)[key]);
    if (required.has(key) && !v[key]) throw new MaintenanceError("请填写" + label + "。");
  }
  if (!v.projectCode && (!existing || existing.projectCode)) throw new MaintenanceError("请填写项目编号。");
  if (v.styleCount && (!/^\d+$/.test(v.styleCount) || Number(v.styleCount) < 1 || Number(v.styleCount) > 2147483647)) {
    throw new MaintenanceError("计划款数应为正整数。");
  }
  const plannedLaunchDate = date(v.plannedLaunchDate);
  const projectStartDate = date(v.projectStartDate);
  if (projectStartDate > plannedLaunchDate) throw new MaintenanceError("启动日期不能晚于计划上线日期。");
  // Preserve the stored time of day on edits that only change unrelated fields.
  return {
    projectCode: v.projectCode || null, projectName: v.projectName, ipName: v.ipName, licensorName: v.licensorName,
    plannedLaunchDate: existing?.plannedLaunchDate.toISOString().slice(0, 10) === v.plannedLaunchDate
      ? existing.plannedLaunchDate : plannedLaunchDate,
    projectStartDate: existing?.projectStartDate?.toISOString().slice(0, 10) === v.projectStartDate
      ? existing.projectStartDate : projectStartDate,
    projectTeamId: v.projectTeamId || null, projectOwnerId: v.projectOwnerId || null,
    artOwnerId: v.artOwnerId || null, modelingOwnerId: v.modelingOwnerId || null,
    routeType: v.routeType || null, styleCount: v.styleCount ? Number(v.styleCount) : null,
  };
}

export async function changeProject(body: Record<string, unknown>, user: AuthUser) {
  const action = body.action;
  if (action !== "create" && action !== "edit" && action !== "archive" && action !== "restore") {
    throw new MaintenanceError("请选择有效操作。");
  }
  const reason = text(body.reason ?? "", 500);
  const operator = { createdBy: user.id, createdByName: user.name };
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(512760, 2)`;
    const project = action === "create" ? null : await tx.project.findFirst({ where: { ...scope, id: text(body.id) } });
    if (action !== "create" && (!project || project.updatedAt.toISOString() !== body.version)) {
      throw new ProjectVersionConflict("项目已变化，请刷新后核对最新资料。");
    }
    if (project && archived(project) !== (action === "restore")) throw new MaintenanceError("项目状态已改变，请刷新。");
    const changesScope = action === "archive" || action === "restore";
    const label = { create: "新增项目", edit: "更新项目", archive: "移出规划", restore: "恢复规划" }[action];
    let saved: Project;
    if (changesScope && project) {
      if (!reason) throw new MaintenanceError("请填写操作原因。");
      let state: { status: string; currentStage: string | null } = {
        status: removedFromScheduleStatus, currentStage: removedFromScheduleStatus,
      };
      if (action === "restore") {
        if (!project.projectStartDate) throw new MaintenanceError("历史项目缺少启动日期，请先核实主数据。");
        const last = await tx.scheduleAdjustment.findFirst({
          where: { entityId: project.id, entityType: "Project", changedField: mark }, orderBy: { createdAt: "desc" },
        });
        state = recoverState(last?.adjustmentType === "移出规划" ? last.fromValue : null);
      }
      saved = await tx.project.update({ where: { id: project.id, updatedAt: project.updatedAt }, data: state });
    } else {
      const data = parseValues(body.values, project);
      const key = (x: string | null) => (x ?? "").trim().replace(/\s+/g, "").toLowerCase();
      const all = await tx.project.findMany({
        where: { ...(project ? { id: { not: project.id } } : {}) },
        select: { projectCode: true, projectName: true, licensorName: true, ipName: true },
      });
      if (all.some((p) => (data.projectCode && key(p.projectCode) === key(data.projectCode)) ||
        (key(p.projectName) === key(data.projectName) && key(p.ipName) === key(data.ipName) && key(p.licensorName) === key(data.licensorName)))) {
        throw new MaintenanceError("项目编号或项目名称、版权方、IP 组合已存在，请检查在排项目和已移出项目。");
      }
      if (project && data.plannedLaunchDate.toISOString().slice(0, 10) > project.plannedLaunchDate.toISOString().slice(0, 10) && !reason) {
        throw new MaintenanceError("请填写延期原因。");
      }
      saved = project
        ? await tx.project.update({ where: { id: project.id, updatedAt: project.updatedAt }, data })
        : await tx.project.create({ data: { ...data, status: "规划中" } });
      if (project) await recordPlannedLaunchDateAdjustment(tx, {
        ...operator, projectId: project.id, projectName: saved.projectName, fromDate: project.plannedLaunchDate,
        toDate: saved.plannedLaunchDate, source: "project-maintenance", adjustmentType: "网页项目维护", cardType: "项目维护",
        reason: reason || undefined,
      });
    }
    const snapshot = (p: Project) => JSON.stringify(changesScope
      ? { status: p.status, currentStage: p.currentStage } : valuesOf(p));
    await tx.scheduleAdjustment.create({ data: {
      ...operator, entityType: "Project", entityId: saved.id, taskCardId: "project-maintenance:" + saved.id,
      adjustmentType: label, changedField: changesScope ? mark : "webProjectFields",
      fromValue: project ? snapshot(project) : null, toValue: snapshot(saved), reason: reason || null, status: "已保存",
    } });
    return { id: saved.id, name: saved.projectName, label };
  }, { isolationLevel: "Serializable", timeout: 15_000 });
}

function decodedValues(json: string | null): Record<string, unknown> {
  if (json) {
    try {
      const obj = JSON.parse(json);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
    } catch { /* A legacy change without a valid snapshot still has its author and reason. */ }
  }
  return {};
}

export async function projectHistory(projectId: string): Promise<ProjectHistory[] | null> {
  const project = await prisma.project.findFirst({ where: { ...scope, id: projectId }, select: { id: true } });
  if (!project) return null;
  const entries = await prisma.scheduleAdjustment.findMany({
    where: { entityType: "Project", entityId: projectId, changedField: { in: [mark, "webProjectFields"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, adjustmentType: true, reason: true, fromValue: true, toValue: true, createdByName: true, createdAt: true, changedField: true },
  });
  return entries.map(row => {
    const before = decodedValues(row.fromValue);
    const after = decodedValues(row.toValue);
    const keys = row.changedField === mark ? [["status", "状态"], ["currentStage", "项目阶段"]] : fields;
    return {
      id: row.id, action: row.adjustmentType, author: row.createdByName || "未记录经办人",
      time: row.createdAt.toISOString(), reason: row.reason || "",
      edits: keys.flatMap(([key, label]) => {
        const a = String(before[key] ?? "");
        const b = String(after[key] ?? "");
        return a === b ? [] : [{ label, before: a, after: b }];
      }),
    };
  });
}

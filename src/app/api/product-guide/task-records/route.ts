import { guideFileLink } from "@/lib/product-guide-files";
import { NextResponse } from "next/server";
import { requireApiUser } from "@/lib/auth/api";
import { canEditOperations } from "@/lib/auth/permissions";
import { prisma } from "@/lib/db/prisma";
import { getLatestOfficialScheduleRun } from "@/lib/schedule-engine/official-runs";
import { excludeScheduleSimulationProjectsWhere } from "@/lib/schedule-simulation";

class Invalid extends Error {}

function text(v: unknown, max = 200, optional = false) {
  if (typeof v !== "string" || (!optional && !v.trim()) || v.length > max) throw new Invalid("请检查必填内容或文字长度。");
  return v.trim();
}

function link(input: unknown) {
  const value = guideFileLink(text(input, 2048));
  if (!value) throw new Invalid("附件需使用已上传的文件或有效的 HTTP / HTTPS 链接。");
  return value;
}

function date(input: unknown) {
  const d = text(input, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d) {
    throw new Invalid("请填写有效日期。");
  }
  return d;
}

function note(input: unknown) {
  if (!input || typeof input !== "object") throw new Invalid("缺少记录。");
  const row = input as Record<string, unknown>;
  const submittedAt = date(row.submittedAt);
  const expectedFeedbackDate = row.expectedFeedbackDate ? date(row.expectedFeedbackDate) : "";
  if (expectedFeedbackDate && expectedFeedbackDate < submittedAt) throw new Invalid("预计反馈日期不能早于提交日期。");
  if (!Array.isArray(row.attachmentUrls) || row.attachmentUrls.length > 10) throw new Invalid("最多关联 10 个附件。");
  const result = text(row.result);
  if (!["待送审", "已送审", "等反馈", "通过", "不通过", "需修改"].includes(result)) throw new Invalid("请核对结果。");
  return {
    operationLabel: text(row.operationLabel), reviewTarget: text(row.reviewTarget), result, submittedAt, expectedFeedbackDate,
    feedbackContent: text(row.feedbackContent, 3000, true), attachmentUrls: row.attachmentUrls.map(link),
  };
}

function files(input: unknown) {
  if (!Array.isArray(input) || !input.length || input.length > 10) throw new Invalid("每次可关联 1 至 10 个附件。");
  return input.map((f) => ({
    name: text(f?.name), url: link(f?.url), type: text(f?.type), operationLabel: text(f?.operationLabel),
  }));
}

const fail = (message: string, status = 400) => NextResponse.json({ message }, { status });

async function records(request: Request) {
  const auth = await requireApiUser();
  if ("response" in auth) return auth.response;
  const params = new URL(request.url).searchParams;
  const projectId = text(params.get("project"));
  const taskNo = Number(params.get("task"));
  if (!Number.isSafeInteger(taskNo) || taskNo <= 0 || taskNo > 10000) return fail("无效任务。");
  const where = { projectId, taskNo };
  const run = await getLatestOfficialScheduleRun();
  const [task, scheduled, project] = await Promise.all([
    prisma.projectTask.findFirst({ where, select: { status: true, actualFinishDate: true } }),
    run && prisma.scheduleTaskResult.findFirst({ where: { ...where, scheduleRunId: run.id }, select: { id: true } }),
    prisma.project.findFirst({ where: { id: projectId, ...excludeScheduleSimulationProjectsWhere() }, select: { id: true } }),
  ]);
  if (!project || (!scheduled && !task)) return fail("项目已移出或任务不存在。", 404);
  const review = { ...where, eventType: "task_submitted_for_review", processingStatus: "processed" };
  const orderBy = [{ createdAt: "desc" as const }, { id: "desc" as const }];
  if (request.method === "POST") {
    const input = await request.json().catch(() => null);
    const kind = input?.kind;
    if (kind !== "files" && kind !== "draft" && kind !== "feedback") return fail("不支持的记录类型。");
    if (task?.status.includes("取消")) return fail("任务已取消。", 409);
    const feedback = kind === "feedback";
    if (feedback && !canEditOperations(auth.user)) return fail("仅管理者可以确认反馈。", 403);
    const body = kind === "files" ? { files: files(input.files) } : note(input.note);
    const reviewId = feedback ? text(input.reviewId) : "";
    const requestId = feedback ? "reply:" + reviewId : auth.user.id + ":" + text(input.requestId);
    if (feedback && (!("feedbackContent" in body) || !body.feedbackContent || !["通过", "不通过", "需修改"].includes(body.result))) {
      return fail("请填写明确的反馈结果和意见。");
    }
    await prisma.$transaction(async (tx) => {
      const [active] = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
      if (!active || !(await tx.project.findFirst({ where: { id: projectId, ...excludeScheduleSimulationProjectsWhere() }, select: { id: true } }))) {
        throw new Invalid("项目已移出，请刷新核对。");
      }
      const previous = await tx.guideTaskEntry.findUnique({ where: { requestId } });
      if (previous) {
        if (feedback || previous.projectId !== projectId || previous.taskNo !== taskNo || previous.kind !== kind) throw new Invalid("已有记录，请刷新后核对。");
        return;
      }
      if (feedback) {
        const last = await tx.projectTaskFactEventLog.findFirst({ where: review, orderBy });
        const current = await tx.projectTask.findFirst({ where });
        if (last?.id !== reviewId || !current || current.actualFinishDate || !["已送审", "送审中"].includes(current.status)) throw new Invalid("送审版本或任务状态已变化，请刷新。");
      }
      await tx.guideTaskEntry.create({ data: {
        ...where, kind, body, requestId, authorId: auth.user.id, authorName: auth.user.name,
      } });
    });
  }
  const [entries, submissions] = await Promise.all([
    prisma.guideTaskEntry.findMany({ where: { ...where, kind: { not: "follow-up" } }, orderBy, select: { id: true, kind: true, body: true, authorName: true, createdAt: true, requestId: true } }),
    prisma.projectTaskFactEventLog.findMany({ where: review, orderBy, select: { id: true, operatorName: true, createdAt: true, payload: true } }),
  ]);
  return NextResponse.json({
    entries: entries.map(({ requestId, ...e }) => ({ ...e, reviewId: e.kind === "feedback" ? requestId.slice(6) : undefined })),
    submissions: submissions.map(({ payload, ...s }) => {
      const p = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
      return { ...s, target: String(p.reviewTarget ?? "历史送审"), date: String(p.submittedAt ?? ""),
        note: String(p.note ?? ""), feedbackDue: String(p.feedbackDue ?? ""), due: String(p.expectedFinishDate ?? ""),
        files: Array.isArray(p.materials) ? p.materials.slice(0, 20).flatMap((url) => {
          try { return [link(url)]; } catch { return []; }
        }) : [] };
    }),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

async function handle(request: Request) {
  try { return await records(request); }
  catch (e) { return e instanceof Invalid ? fail(e.message) : fail("记录读写失败，请刷新后核对。", 500); }
}
export { handle as GET, handle as POST };

// Use only a new, migrated local database. Synthetic fixtures are retained for inspection.
import assert from "node:assert/strict";
import { prisma } from "../src/lib/db/prisma";
import { getModelingScheduleData } from "../src/lib/modeling-schedule-repository";
import { getModelingProductGuideEvents } from "../src/lib/modeling-product-guide-events";
import { reopenApprovedModelingStyle } from "../src/lib/modeling-product-guide-contract";
import { guideFileLink, isTaskFileKey, taskFilePrefix } from "../src/lib/product-guide-files";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/audit_flow_\d+$/);
  assert.equal(url.search, "");
  assert.equal(process.env.APP_ENV, "local-test");
  const [server] = await prisma.$queryRaw<Array<{ db: string; local: boolean }>>`
    SELECT current_database() db, inet_server_addr()='127.0.0.1' AS local`;
  assert.equal(server.db, url.pathname.slice(1));
  assert(server.local);
  assert.equal(await prisma.project.count(), 0);
  const key = "2026-12/95a8c362-50b5-482d-b7c4-963ab545e244.png";
  assert(isTaskFileKey(key));
  assert.equal(guideFileLink(taskFilePrefix + key), taskFilePrefix + key);
  assert.equal(guideFileLink("file:///private"), null);
  assert.equal(guideFileLink("https://person@example.org/a"), null);
  assert(!isTaskFileKey("../" + key));
  console.log("PASS attachment link and month format");

  const date = new Date("2026-12-21");
  const projects = Array.from({ length: 301 }, (_, i) => ({
    id: "flow-project-" + String(i).padStart(3, "0"), projectCode: "FLOW" + i, projectName: "本机模拟" + i,
    licensorName: "核查", ipName: "样例", projectStartDate: date, plannedLaunchDate: new Date("2027-05-01"),
    status: "进行中", styleCount: 4, currentStage: "红蜡确认",
  }));
  await prisma.project.createMany({ data: projects });
  const target = projects.at(-1)!.id;
  await prisma.projectTask.createMany({ data: projects.map(({id}) => ({
    projectId: id, id: id + "-7", taskNo: 7, taskName: "首款建模", milestoneType: "建模",
    status: "已完成", actualFinishDate: date,
  })) });
  await prisma.modelingTask.createMany({ data: projects.flatMap(({id}) => [1,2,3,4].map((n) => ({
    projectId: id, projectTaskId: id + "-7", id: id + "-style" + n, styleCode: id + "-S" + n, styleName: "模拟款" + n,
    isFirstModelingStyle: n === 1, status: n === 1 ? "已通过" : "待验收", difficulty: "常规款",
    actualFinishDate: n === 1 ? date : null, estimatedWorkdays: 3, reviewRound: 1,
  }))) });
  const modelingTaskId = target + "-style1";
  await prisma.modelingFeedback.createMany({ data: Array.from({ length: 15 }, (_, i) => ({
    modelingTaskId, feedbackType: "建模师提交", roundNo: i + 1, feedbackAt: date, content: "原始交付" + i,
    status: "已处理", submissionSnapshot: { deliverableUrls: ["https://example.org/" + i] },
  })) });
  const before = await getModelingScheduleData();
  assert.equal(before.tasks.length, 1204);
  const item = before.tasks.find((t) => t.id === modelingTaskId)!;
  assert.equal(item.feedbackHistory.length, 15);
  const pending = before.tasks.find((t) => t.id === target + "-style2")!;
  assert.equal(pending.status, "待验收");
  assert(!pending.actualFinishDate);
  assert.equal(before.projectSummaries.find((s) => s.projectId === target)?.approvedStyles, 1);
  console.log("PASS 301 projects, 1204 styles, full delivery history, no synthetic approval");
  const input = { action: "repair", modelingTaskId, projectId: target, version: item.recordVersion, reopenReason: "调整尺寸" };
  await assert.rejects(reopenApprovedModelingStyle({ ...input, version: "expired" }), /已变化/);
  await assert.rejects(reopenApprovedModelingStyle({ ...input, reopenReason: "" }), /原因/);
  await reopenApprovedModelingStyle(input, { id: "local", name: "验收员" });
  const after = await getModelingScheduleData();
  const revised = after.tasks.find((t) => t.id === modelingTaskId)!;
  assert.equal(revised.status, "修改中");
  assert(!revised.actualFinishDate);
  assert.equal(revised.feedbackHistory.length, 16);
  assert.match(revised.feedbackHistory[0].previousAcceptance ?? "", /2026-12-21/);
  assert.equal(revised.feedbackHistory.at(-1)?.deliverables?.[0], "https://example.org/0");
  const task = await prisma.projectTask.findUniqueOrThrow({ where: { id: target + "-7" } });
  assert.equal(task.actualFinishDate?.getTime(), date.getTime());
  console.log("PASS repair reason, stale version, acceptance snapshot, unchanged schedule facts");

  await prisma.modelingProductGuideEvent.createMany({ data: Array.from({ length: 205 }, (_, i) => ({
    projectId: i < 103 ? target : projects[0].id, eventType: "modeling_work_submitted",
    status: i === 100 ? "consumed" : "pending", payload: { i }, createdAt: date,
  })) });
  const filter = { projectIds: [target], limit: 100, status: "pending" };
  const first = await getModelingProductGuideEvents(filter);
  const second = await getModelingProductGuideEvents({ ...filter, cursor: first.at(-1)?.eventId });
  assert.equal(first.length, 100);
  assert.equal(second.length, 2);
  const all = [...first, ...second];
  assert.equal(new Set(all.map((e) => e.eventId)).size, 102);
  assert(all.every((e) => e.projectId === target && e.status === "pending"));
  console.log("PASS 205 events, filter before paging, tied timestamps and cursor");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());

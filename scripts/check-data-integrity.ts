// Run only on a disposable local copy with V5 rules. Leaves its synthetic records for inspection.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { utils, writeFile } from "xlsx";
import { prisma } from "../src/lib/db/prisma";
import { applyProjectMainImport } from "../src/lib/imports/project-main-import";
import { previewProjectMainImport } from "../src/lib/imports/project-main-preview";
import { getProductGuidePrototypeData } from "../src/lib/product-guide-prototype-data";
import { classifyProductGuideWeeklyTask } from "../src/lib/product-guide-weekly-work";
import { getLatestOfficialScheduleRun } from "../src/lib/schedule-engine/official-runs";
import { runAndPersistScheduleAnalysis } from "../src/lib/schedule-engine/service";
import { createOfficialScheduleRecalculation } from "../src/lib/schedule-recalculation";
import { ingestProjectTaskFactEvent, parseProjectTaskFactEvent } from "../src/lib/schedule-task-fact-events-core";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/audit_integrity_\d+$/);
  assert.equal(url.search, "");
  const [server] = await prisma.$queryRaw<Array<{ db: string; local: boolean }>>`SELECT current_database() db, inet_server_addr()='127.0.0.1' AS local`;
  assert.equal(server.db, url.pathname.slice(1));
  assert(server.local);
  const dir = await mkdtemp(join(tmpdir(), "integrity-"));
  const file = join(dir, "cases.xlsx");
  const create = (code: string) => prisma.project.create({ data: {
    projectCode: code, projectName: "核验" + code, ipName: "样例", licensorName: "样例",
    projectStartDate: new Date("2026-08-01"), plannedLaunchDate: new Date("2027-10-20"),
    styleCount: 3, retailPrice: "29", projectTeamId: "测试组", status: "进行中",
  } });
  const save = () => applyProjectMainImport(file, "cases.xlsx", "隔离核验");
  const preview = () => previewProjectMainImport(file, "cases.xlsx");
  const recalc = () => createOfficialScheduleRecalculation({ runName: "隔离核验", runType: "任务事实重算", source: "test" });
  try {
    const a = await create("279991");
    const b = await create("279992");
    const c = await create("279993");
    const master = { 项目ID: a.id, 项目名称: a.projectName, IP: a.ipName, 版权方: a.licensorName, 预估出货日期: "2027-10-20" };
    const row = { 项目ID: a.id, 任务编号: 1, 实际开始日期: "2026-12-01", 实际完成日期: "2026-12-08" };
    function workbook(progress: Record<string, unknown>[], project: Record<string, unknown> = master) {
      const book = utils.book_new();
      utils.book_append_sheet(book, utils.json_to_sheet([project]), "项目信息表2026");
      utils.book_append_sheet(book, utils.json_to_sheet(progress), "实际进度录入表");
      writeFile(book, file);
    }
    const count = await prisma.dataImport.count();
    for (const invalid of [
      { ...row, 记录Key: b.projectCode + "-1" }, { ...row, recordKey: a.projectCode + "-2" },
      { ...row, projectId: b.id }, { ...row, 项目任务ID: "stale" }, { ...row, 项目ID: "stale", 项目名称: a.projectName },
      { ...row, 实际完成日期: "2026-11-30" }, { ...row, 实际开始日期: "2026-02-31" },
    ]) {
      workbook([invalid]);
      assert.equal((await preview()).summary.conflictRows, 1);
      await assert.rejects(save, /实际进度第 2 行/);
    }
    workbook([row, row]);
    await assert.rejects(save, /重复出现/);
    workbook([row], { ...master, 项目编号: b.projectCode });
    await assert.rejects(save);
    workbook([], { ...master, 项目ID: "", 项目名称: "缺启动日的新项目" });
    await assert.rejects(save);
    assert.equal(await prisma.dataImport.count(), count);
    assert.equal(await prisma.projectTask.count({ where: { projectId: { in: [a.id, b.id] } } }), 0);
    console.log("PASS 冲突、重复、无效日期和不完整立项均不落库");

    workbook([row], { ...master, 预估出货日期: "2027-10-22" });
    assert((await preview()).rows.some((r) => r.issues.some((i) => i.message.includes("延期原因"))));
    await assert.rejects(save);
    workbook([row], { ...master, 预估出货日期: "2027-10-22", 延期原因: "样例延期" });
    const ready = await preview();
    const { createImportPreviewToken, validateImportPreviewToken } = await import("../src/lib/imports/preview-token");
    const issue = async (targetVersion: string) => {
      const request = { importType: "project-main" as const, importedBy: "test", fileHash: "test", fileName: "cases.xlsx", targetVersion };
      const token = await createImportPreviewToken(request);
      const checked = await validateImportPreviewToken({ ...request, previewId: token.previewId });
      assert(checked.ok);
      return { id: token.previewId, metadata: checked.metadata };
    };
    const staleToken = await issue(ready.targetVersion);
    await prisma.project.update({ where: { id: a.id }, data: { notes: "另一个成员的修改" } });
    const confirm = (previewToken: typeof staleToken) => applyProjectMainImport(file, "cases.xlsx", "隔离核验", { previewToken });
    await assert.rejects(() => confirm(staleToken), /重新预览/);
    const freshToken = await issue((await preview()).targetVersion);
    const saved = await confirm(freshToken);
    assert.equal(saved.plannedLaunchAdjustmentSummary.delayed, 1);
    await assert.rejects(() => confirm(freshToken));
    console.log("PASS 延期须有原因、旧预览和重复确认被拦截");
    const updated = await prisma.project.findUniqueOrThrow({ where: { id: a.id } });
    for (const key of ["projectCode", "projectTeamId", "projectStartDate", "styleCount", "retailPrice", "status"] as const) {
      assert.deepEqual(updated[key], a[key], key);
    }
    const task = (projectId: string, taskNo = 1) =>
      prisma.projectTask.findFirstOrThrow({ where: { projectId, taskNo } });
    workbook([{ ...row, 实际开始日期: "2026-12-02" }]);
    await save();
    assert.equal((await task(a.id)).status, "已完成");
    assert.equal((await task(a.id)).actualStartDate?.toISOString().slice(0, 10), "2026-12-02");
    assert.equal((await save()).importedTaskFacts, 0);
    workbook([{ ...row, 实际开始日期: "2026-12-10", 实际完成日期: "2026-12-15" }], { ...master, 年度规划: "样例" });
    await save();
    const moved = await task(a.id);
    assert.equal(moved.actualStartDate?.toISOString().slice(0, 10), "2026-12-10");
    assert.equal(moved.actualFinishDate?.toISOString().slice(0, 10), "2026-12-15");
    assert.match((await prisma.project.findUniqueOrThrow({ where: { id: a.id } })).notes!, /另一个成员的修改/);
    for (const day of ["10", "11", "10"]) {
      const date = "2026-12-" + day;
      workbook([{ 项目ID: a.id, 任务编号: 2, 预计完成日期: date }]);
      await save();
      assert.equal((await task(a.id, 2)).expectedFinishDate?.toISOString().slice(0, 10), date);
    }
    console.log("PASS 缺列保留、完成后更正、重复提交和日期改回");

    const send = (projectId: string, eventType: string, payload: Record<string, string>) =>
      ingestProjectTaskFactEvent(parseProjectTaskFactEvent({
        projectId, taskNo: 1, taskKey: "#1", taskName: "核验", eventType, payload, sourceModule: "product-guide",
        occurredAt: new Date().toISOString(), eventId: randomUUID(), operatorId: "check", operatorName: "隔离核验",
      }));
    for (const id of [b.id, c.id]) assert((await send(id, "task_started", { actualStartDate: "2026-12-20" })).ok);
    assert(!(await send(b.id, "task_completed", { actualFinishDate: "2026-12-19" })).ok);
    assert((await send(b.id, "task_blocked", { blockReason: "缺参考图" })).ok);
    assert((await send(c.id, "task_paused", {})).ok);
    for (const id of [b.id, c.id]) {
      assert((await send(id, "task_expected_finish_updated", { expectedFinishDate: "2026-12-31", status: "进行中" })).ok);
    }
    const guideRow = async (id: string) => (await getProductGuidePrototypeData()).scheduleTasks.find(
      (t) => t.projectId === id && t.taskNo === 1,
    )!;
    const first = await recalc();
    assert(first.ok, first.message);
    assert.equal((await guideRow(b.id)).taskStatus, "阻塞");
    const paused = await guideRow(c.id);
    assert.equal(paused.taskStatus, "暂停");
    assert.equal(classifyProductGuideWeeklyTask({ ...paused, statusLabel: paused.taskStatus }), "none");
    assert((await send(b.id, "task_unblocked", {})).ok);
    assert((await send(b.id, "task_submitted_for_review", {
      submittedAt: "2026-12-24", expectedFinishDate: "2026-12-31",
    })).ok);
    const concurrent = await Promise.all([recalc(), recalc(), recalc()]);
    for (const published of concurrent) assert(published.ok, published.message);
    const latestId = (await getLatestOfficialScheduleRun())?.id;
    const good = concurrent.find((run) => run.scheduleRunId === latestId)!;
    assert(good);
    const cards = await prisma.taskCard.findMany({
      where: { projectId: b.id, cardType: "项目任务卡" }, select: { lastRenderedFromRunId: true },
    });
    assert(cards.length > 0 && cards.every((card) => card.lastRenderedFromRunId === latestId));
    console.log("PASS 三次并发正式重算均成功，任务卡属于最新成功批次");
    assert(good.ok, good.message);
    assert.equal((await guideRow(b.id)).taskStatus, "送审中");
    console.log("PASS 阻塞、暂停、送审在真实重算和产品组读取后保留");

    const partial = await prisma.scheduleRun.create({ data: {
      runName: "范围核验", runStatus: "进行中", runType: "正式测算", scriptName: "check", scriptVersion: "check",
    } });
    await assert.rejects(() => runAndPersistScheduleAnalysis(partial.id, { projectIds: [a.id] }), /排期不完整/);
    assert.equal(await prisma.scheduleTaskResult.count({ where: { scheduleRunId: partial.id } }), 0);
    await prisma.scheduleRun.update({ where: { id: partial.id }, data: { runStatus: "失败" } });
    await prisma.project.update({ where: { id: c.id }, data: { projectStartDate: null } });
    const bad = await recalc();
    assert(!bad.ok);
    assert.match(bad.message, /缺启动日期/);
    assert.equal((await getLatestOfficialScheduleRun())?.id, good.scheduleRunId);
    assert.equal((await guideRow(b.id)).taskStatus, "送审中");
    console.log("PASS 局部发布和缺项发布失败，保留上次完整排期");
  } finally {
    await rm(file, { force: true });
    await rm(dir, { recursive: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());

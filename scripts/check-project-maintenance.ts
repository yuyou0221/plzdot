// Run with tsx --conditions react-server on a fresh, migrated loopback database.
// Leaves synthetic rows for inspection. Never reuse this DB for schedule simulations.
import assert from "node:assert/strict";
import { prisma } from "../src/lib/db/prisma";
import { randomUUID } from "node:crypto";
import { reapplyEdits } from "../src/app/projects/fields";
import { followUpHistory, followUpInfo, recordFollowUp } from "../src/lib/guide-followups";
import { changeProject, listMaintenanceProjects, projectHistory } from "../src/lib/project-maintenance";

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/audit_maintenance_\d+$/);
  assert.equal(url.search, "");
  assert.equal(process.env.APP_ENV, "local-test");
  const [server] = await prisma.$queryRaw<Array<{ db: string; local: boolean }>>`
    SELECT current_database() db, inet_server_addr()='127.0.0.1' AS local`;
  assert.equal(server.db, url.pathname.slice(1));
  assert(server.local);
  assert.equal(await prisma.project.count(), 0, "Requires an empty database");
  const user = {
    id: "audit-member", name: "验收员", loginName: "qa", authRole: "manager", permissionLevel: 1, businessRoles: [],
  };
  const values = {
    projectCode: "27T99", projectName: "测试项目", ipName: "测试 IP", licensorName: "示例",
    plannedLaunchDate: "2027-03-01", projectStartDate: "2026-12-01", projectOwnerId: "产品甲",
  };
  const create = (patch: Partial<typeof values>) =>
    changeProject({ action: "create", values: { ...values, ...patch } }, user);
  await assert.rejects(create({ projectStartDate: "2027-03-02" }), /启动日期不能晚于/);
  await assert.rejects(create({ projectStartDate: "2027-02-29" }), /有效的启动日期/);
  const { id } = await create({});
  await assert.rejects(create({ projectName: "另一项目", projectCode: "27 t99" }), /已存在/);
  await assert.rejects(create({ projectCode: "27T98" }), /已存在/);
  assert.equal(await prisma.project.count(), 1);
  const read = async () => {
    const rows = await listMaintenanceProjects();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, id);
    return rows[0];
  };
  const first = await read();
  const edit = { action: "edit", id, version: first.version, values: { plannedLaunchDate: "2027-04-01" } };
  await assert.rejects(changeProject(edit, user), /延期原因/);
  await changeProject({ ...edit, reason: "变更交付时间" }, user);
  const updated = await read();
  assert.equal(updated.values.plannedLaunchDate, "2027-04-01");
  assert.equal(updated.values.projectOwnerId, values.projectOwnerId);
  await assert.rejects(changeProject({ ...edit, reason: "过期修改" }, user), /已变化/);
  const archive = { action: "archive", id, version: updated.version };
  await assert.rejects(changeProject(archive, user), /操作原因/);
  await changeProject({ ...archive, reason: "暂停" }, user);
  const removed = await read();
  assert(removed.archived);
  assert.equal(removed.reason, "暂停");
  await assert.rejects(create({}), /已存在/);
  await changeProject({ action: "restore", id, version: removed.version, reason: "恢复" }, user);
  const restored = await read();
  assert(!restored.archived);
  assert.equal(restored.stage, updated.stage);
  assert.deepEqual(restored.values, updated.values);
  assert.equal(await prisma.scheduleAdjustment.count({
    where: { entityId: id, changedField: "webProjectArchive", createdBy: user.id },
  }), 2);
  console.log("PASS 日期、重复标识、部分更新、延期、并发版本、移出与原 ID 恢复、变更记录");
  const log = await projectHistory(id);
  assert(log && log.length === 4);
  const delay = log.find(row => row.reason === "变更交付时间");
  assert.equal(delay?.author, user.name);
  assert.deepEqual(delay?.edits, [{ label: "计划上线日期", before: "2027-03-01", after: "2027-04-01" }]);
  const local = { ...first.values, plannedLaunchDate: "2027-05-01", styleCount: "3" };
  const remote = { ...updated.values, ipName: "更新后的 IP" };
  assert.throws(() => reapplyEdits(first.values, local, remote, {}), /冲突字段/);
  const merged = reapplyEdits(first.values, local, remote, { plannedLaunchDate: "latest" });
  assert.equal(merged.ipName, remote.ipName);
  assert.equal(merged.styleCount, local.styleCount);
  assert.equal(merged.plannedLaunchDate, remote.plannedLaunchDate);
  assert.equal(reapplyEdits(first.values, local, remote, { plannedLaunchDate: "mine" }).plannedLaunchDate, local.plannedLaunchDate);
  console.log("PASS 网页变更字段、经办人和延期原因，按字段保留个人输入与最新值");

  const member = { ...user, id: "test-worker", name: "跟进员", authRole: "viewer" };
  const other = { ...member, name: "其他成员", id: "test-other" };
  for (const person of [user, member, other]) {
    await prisma.user.create({ data: { id: person.id, name: person.name, authRole: person.authRole,
      loginName: person.id, passwordHash: "local-fixture" } });
  }
  const task = { projectId: id, taskNo: 1 };
  const unchanged = await prisma.projectTask.create({ data: { ...task, taskName: "调研", milestoneType: "原画",
    status: "阻塞", isBlocked: true, ownerId: other.id } });
  const input = { ...task, action: "save", token: randomUUID(), version: "", ownerId: member.id, due: "2027-02-28", note: "核对资料" };
  await assert.rejects(recordFollowUp(input, other), /成员只能/);
  await assert.rejects(recordFollowUp({ ...input, due: "2027-02-29" }, user), /复查日期/);
  await assert.rejects(recordFollowUp({ ...input, taskNo: 999 }, user), /不存在/);
  const firstNote = await recordFollowUp(input, user);
  assert.equal((await recordFollowUp(input, user)).id, firstNote.id);
  await assert.rejects(recordFollowUp({ ...input, note: "覆盖" }, user), /已经处理/);
  assert.deepEqual((await followUpInfo(member)).people.map(row => row.id), [member.id]);
  const finish = { ...input, version: firstNote.id, action: "close", note: "已取得回执", token: randomUUID() };
  await assert.rejects(recordFollowUp(finish, other), /成员只能/);
  await assert.rejects(recordFollowUp({ ...finish, note: "" }, member), /办结结果/);
  const writes = await Promise.allSettled([recordFollowUp(finish, member),
    recordFollowUp({ ...finish, token: randomUUID(), note: "其他人同时处理" }, user)]);
  assert.equal(writes.filter(r => r.status === "fulfilled").length, 1);
  const past = await followUpHistory(task);
  assert.equal(past.length, 2);
  assert(past[0].closed);
  const reopened = await recordFollowUp({ ...input, token: randomUUID(), version: past[0].id, note: "再核对" }, member);
  assert.equal((await followUpInfo(member)).items[0]?.id, reopened.id);
  await changeProject({ action: "archive", id, version: restored.version, reason: "验证隐藏跟进" }, user);
  assert.equal((await followUpInfo(user)).items.length, 0);
  await assert.rejects(followUpHistory(task), /规划/);
  await assert.rejects(recordFollowUp({ ...finish, token: randomUUID(), version: reopened.id }, member), /移出/);
  await changeProject({ action: "restore", id, version: (await read()).version, reason: "核对恢复" }, user);
  assert.equal((await followUpHistory(task))[0].id, reopened.id);
  assert.deepEqual(await prisma.projectTask.findUnique({ where: { id: unchanged.id } }), unchanged);
  assert.equal(await prisma.projectTaskFactEventLog.count(), 0);
  console.log("PASS 跟进权限、日期、幂等、并发办结、再次跟进、移出与恢复，任务事实不变");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());

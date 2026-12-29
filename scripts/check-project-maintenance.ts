// Run with tsx --conditions react-server on a fresh, migrated loopback database.
// Leaves synthetic rows for inspection. Never reuse this DB for schedule simulations.
import assert from "node:assert/strict";
import { prisma } from "../src/lib/db/prisma";
import { changeProject, listMaintenanceProjects } from "../src/lib/project-maintenance";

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
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());

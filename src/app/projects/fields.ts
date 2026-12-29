export const fields = [
  ["projectCode", "项目编号", "text"],
  ["projectName", "项目名称", "text"],
  ["licensorName", "版权方", "text"],
  ["ipName", "IP", "text"],
  ["projectStartDate", "启动日期", "date"],
  ["plannedLaunchDate", "计划上线日期", "date"],
  ["projectTeamId", "项目组", "text"],
  ["projectOwnerId", "产品研发", "text"],
  ["artOwnerId", "研发美术", "text"],
  ["modelingOwnerId", "建模负责人", "text"],
  ["styleCount", "计划款数", "number"],
  ["routeType", "路线", "text"],
] as const;

export type Field = typeof fields[number][0];
export type Values = Record<Field, string>;
export type ProjectRow = {
  id: string;
  version: string;
  values: Values;
  archived: boolean;
  stage: string;
  tasks: number;
  styles: number;
  finance: boolean;
  reason: string;
  restoreStage: string;
};

export type Operation = "create" | "edit" | "archive" | "restore";
export const required = new Set<Field>(["projectName", "licensorName", "ipName", "projectStartDate", "plannedLaunchDate"]);
export function blankValues(): Values {
  return Object.fromEntries(fields.map(([key]) => [key, ""])) as Values;
}

export type ProjectHistory = {
  id: string;
  action: string;
  author: string;
  reason: string;
  time: string;
  edits: { label: string; before: string; after: string }[];
};

export function compareEdits(base: Values, local: Values, current: Values) {
  return fields.map(([key, label]) => {
    const before = base[key];
    const mine = local[key].trim();
    const latest = current[key];
    const conflict = before !== latest && before !== mine && mine !== latest;
    return { key, label, before, mine, latest, conflict };
  });
}

export function reapplyEdits(base: Values, local: Values, current: Values, decisions: Partial<Record<Field, "mine" | "latest">>) {
  const next = { ...current };
  for (const item of compareEdits(base, local, current)) {
    if (item.conflict && !decisions[item.key]) throw new Error("请选择冲突字段的保留值。");
    if (item.mine !== item.before && (!item.conflict || decisions[item.key] === "mine")) next[item.key] = item.mine;
  }
  return next;
}

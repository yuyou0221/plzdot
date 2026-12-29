import "server-only";

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { prisma } from "@/lib/db/prisma";
import { isProtectedRuntime } from "@/lib/runtime-flags";
import { suggestedLaunchDateForMonthIndex } from "@/lib/schedule-domain/planned-launch-rules";
import { removedFromScheduleStatus } from "@/lib/schedule-simulation";
import { canonicalTaskRuleWhere } from "@/lib/schedule-task-rules";

export type ProjectMainImportMode = "merge" | "full-refresh";

type ImportReader = Pick<typeof prisma, "project" | "projectTask" | "taskRule">;

type ExtractedWorkbook = {
  workbook: string;
  sheets: string[];
  projects: Array<Record<string, unknown>>;
  actuals: Array<Record<string, unknown>>;
  taskRules: Array<Record<string, unknown>>;
};

type ExistingProject = {
  id: string;
  projectCode: string | null;
  projectName: string;
  ipName: string | null;
  licensorName: string | null;
  productType: string | null;
  plannedLaunchDate: Date;
  projectTeamId: string | null;
  currentStage: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
};

type ProgressProject = Pick<ExistingProject, "id" | "projectCode" | "projectName">;

type PreviewIssue = {
  severity: "error" | "warning" | "info";
  message: string;
};

type ProjectPreviewRow = {
  delayReason: string;
  rowNumber: number;
  projectId: string;
  projectName: string;
  projectCode: string;
  licensorName: string;
  ipName: string;
  productType: string;
  productLine: string;
  styleCount: number | null;
  retailPrice: string;
  projectLevel: string;
  routeType: string;
  needThreeView: boolean | null;
  plannedLaunchDate: string;
  plannedLaunchMonth: string;
  projectStartDate: string;
  projectTeam: string;
  productOwner: string;
  productArtist: string;
  modelingOwner: string;
  subsidiary: string;
  royaltyRate: string;
  status: string;
  annualPlan: string;
  urgency: string;
  notes: string;
  matchStatus: "matched" | "new" | "conflict" | "invalid" | "unverified";
  matchBy: string;
  matchedProjectId?: string;
  matchedProjectName?: string;
  issues: PreviewIssue[];
};

type FullRefreshProjectPreview = {
  projectId: string;
  projectName: string;
  projectCode: string;
  licensorName: string;
  ipName: string;
  plannedLaunchDate: string;
  status: string;
};

export type ActualTaskFactSample = {
  rowNumber: number;
  projectName: string;
  projectCode: string;
  projectId: string;
  taskName: string;
  taskNo?: number | null;
  reason: string;
};

export type ActualTaskFactsPreview = {
  blockingIssues: string[];
  progressVersion: string;
  actualRowsTotal: number;
  actualRowsMatched: number;
  actualRowsSkipped: number;
  unmatchedProjectRows: number;
  unmatchedTaskRows: number;
  missingDateRows: number;
  actualProjectNameFallbackCount: number;
  actualUnmatchedProjectSamples: ActualTaskFactSample[];
  actualUnmatchedTaskSamples: ActualTaskFactSample[];
  actualSkippedRowSamples: ActualTaskFactSample[];
};

export type ProjectMainImportPreview = {
  targetVersion: string;
  importType: "project-main" | "project-main-full-refresh";
  importMode: ProjectMainImportMode;
  importTypeLabel: string;
  fileName: string;
  sheets: string[];
  parsed: {
    projectRows: number;
    actualRows: number;
    taskRules: number;
  };
  summary: {
    totalRows: number;
    matchedRows: number;
    newRows: number;
    conflictRows: number;
    invalidRows: number;
    unverifiedRows: number;
    errorCount: number;
    warningCount: number;
    infoCount: number;
    requiresRecalculation: boolean;
    staleProjectCount: number;
  };
  globalIssues: PreviewIssue[];
  referenceChanges: {
    newLicensors: string[];
    newIpAssets: string[];
    newProductTypes: string[];
    newTeams: string[];
  };
  monthBuckets: Array<{
    month: string;
    count: number;
    level: "ok" | "warning" | "error";
    message: string;
  }>;
  fullRefresh?: {
    staleProjects: FullRefreshProjectPreview[];
  };
  actualTaskFactsPreview: ActualTaskFactsPreview;
  rows: ProjectPreviewRow[];
};

type CommandResult = {
  stdout: string;
  stderr: string;
};

const PROJECT_ID_FIELDS = ["项目ID", "项目 Id", "项目 ID", "项目id", "系统项目ID", "系统项目 ID"];
const PROJECT_NAME_FIELDS = ["项目名称", "项目管理系统（统一）"];
const PROJECT_CODE_FIELDS = ["项目编号", "项目编码", "业务项目编号"];
const LICENSOR_FIELDS = ["版权方", "授权方"];
const IP_FIELDS = ["IP", "IP名称", "IP 名称"];
const PRODUCT_TYPE_FIELDS = ["产品类型"];
const PRODUCT_LINE_FIELDS = ["产品线", "产品材质", "材质"];
const RETAIL_PRICE_FIELDS = ["零售价", "建议零售价", "售价"];
const PLANNED_LAUNCH_DATE_FIELDS = ["计划上线日期", "预计上线日期", "计划上线", "预计上线时间", "预估出货日期"];
const PLANNED_LAUNCH_MONTH_FIELDS = ["预计上线月份", "上线月份"];
const PROJECT_START_DATE_FIELDS = ["启动日期", "项目启动日期"];
const PROJECT_TEAM_FIELDS = ["项目组", "所属团队"];
const PRODUCT_OWNER_FIELDS = ["产品研发", "项目管理"];
const PRODUCT_ARTIST_FIELDS = ["产品研发美术", "产品美术"];
const MODELING_OWNER_FIELDS = ["建模负责人", "建模负责", "建模对接人"];
const SUBSIDIARY_FIELDS = ["子公司", "所属子公司"];
const ROYALTY_RATE_FIELDS = ["授权金比例", "授权比例", "版权金比例"];
const STATUS_FIELDS = ["项目状态", "当前阶段"];
const STYLE_COUNT_FIELDS = ["预计款式数", "规格", "款式数"];
const PROJECT_LEVEL_FIELDS = ["项目等级"];
const ROUTE_TYPE_FIELDS = ["路线", "红蜡路线or手板路线"];
const NEED_THREE_VIEW_FIELDS = ["是否需要三视图"];
const ANNUAL_PLAN_FIELDS = ["年度规划"];
const LAUNCH_ORDER_FIELDS = ["上线顺序", "上线排序", "月内顺序", "上线序号"];
const URGENCY_FIELDS = ["紧急程度"];
const NOTES_FIELDS = ["备注"];
const CALCULATED_IMPORT_FIELDS = [
  "预测完成时间",
  "预测完成日期",
  "预测上线时间",
  "预测上线日期",
  "预测完成",
  "风险等级",
  "延期判断",
  "延期天数",
  "产能超载",
  "里程碑状态",
  "forecastFinishDate",
  "forecastLaunchDate",
  "riskLevel",
  "delayDays",
  "capacityOverload",
];

export async function previewProjectMainImport(
  workbookPath: string,
  fileName: string,
  options: { mode?: ProjectMainImportMode } = {},
): Promise<ProjectMainImportPreview> {
  return previewExtractedWorkbook(prisma, await extractProjectWorkbook(workbookPath), fileName, options.mode ?? "merge");
}

export async function previewExtractedWorkbook(
  db: ImportReader, workbook: ExtractedWorkbook, fileName: string, mode: ProjectMainImportMode,
): Promise<ProjectMainImportPreview> {
  const projectRecords = workbook.projects.filter(isProjectRecordCandidate);
  const existingProjectResult = await loadExistingProjects(db);
  const existingProjects = existingProjectResult.projects;
  const existingRefs = buildExistingRefs(existingProjects);
  const duplicateIndexes = duplicateIdentityIndexes(projectRecords);
  const suggestedLaunchDateByIndex = buildSuggestedLaunchDateByIndex(projectRecords);
  const matchedProjectIds = new Set<string>();
  const rows = projectRecords.map((record, index) =>
    previewProjectRow(
      record,
      index,
      existingProjects,
      existingRefs,
      duplicateIndexes,
      existingProjectResult.canMatchExisting,
      suggestedLaunchDateByIndex,
      { mode, matchedProjectIds },
    ),
  );
  const seenCodes = new Set<string>();
  for (const row of rows) {
    const code = normalizeKey(row.projectCode);
    if (!code) continue;
    if (seenCodes.has(code) || existingProjects.some((p) => normalizeKey(p.projectCode) === code && p.id !== row.matchedProjectId)) {
      row.matchStatus = "conflict";
      row.issues.push({ severity: "error", message: "项目编号 " + row.projectCode + " 已对应其他项目或在表中重复，请核对项目 ID 和编号。" });
    }
    seenCodes.add(code);
  }
  const issueCounts = countIssues(rows);
  const fullRefresh = mode === "full-refresh" ? buildFullRefreshPreview(existingProjects, rows) : undefined;
  // Apply writes project rows before resolving progress. Include newly created and
  // renamed projects in the preview without assigning permanent IDs.
  const progressProjects = new Map<string, ProgressProject>(existingProjects.map((project) => [project.id, project]));
  for (const row of rows) {
    if (row.matchStatus !== "new" && row.matchStatus !== "matched") continue;
    const id = row.matchedProjectId ?? "";
    const previousCode = progressProjects.get(id)?.projectCode;
    progressProjects.set(id || `new-row:${row.rowNumber}`, { id, projectCode: row.projectCode || previousCode || null, projectName: row.projectName });
  }
  const actualTaskFactsPreview = await previewActualTaskFacts(db, workbook.actuals, workbook.taskRules, [...progressProjects.values()]);
  const affectedIds = new Set([
    ...rows.map((r) => r.matchedProjectId),
    ...(fullRefresh?.staleProjects.map((p) => p.projectId) ?? []),
  ]);
  const versions = existingProjects.filter((p) => affectedIds.has(p.id))
    .map((p) => p.id + ":" + p.updatedAt.toISOString()).sort();
  const targetVersion = createHash("sha256").update(JSON.stringify([
    versions, rows.map((r) => r.matchedProjectId), actualTaskFactsPreview.progressVersion,
  ])).digest("hex");

  return {
    targetVersion,
    importType: mode === "full-refresh" ? "project-main-full-refresh" : "project-main",
    importMode: mode,
    importTypeLabel: mode === "full-refresh" ? "项目主数据全量更新" : "项目主数据导入",
    fileName,
    sheets: workbook.sheets,
    parsed: {
      projectRows: projectRecords.length,
      actualRows: workbook.actuals.length,
      taskRules: workbook.taskRules.length,
    },
    summary: {
      totalRows: rows.length,
      matchedRows: rows.filter((row) => row.matchStatus === "matched").length,
      newRows: rows.filter((row) => row.matchStatus === "new").length,
      conflictRows: rows.filter((row) => row.matchStatus === "conflict").length + actualTaskFactsPreview.blockingIssues.length,
      invalidRows: rows.filter((row) => row.matchStatus === "invalid").length,
      unverifiedRows: rows.filter((row) => row.matchStatus === "unverified").length,
      errorCount: issueCounts.error + actualTaskFactsPreview.blockingIssues.length,
      warningCount: issueCounts.warning + existingProjectResult.globalIssues.filter((issue) => issue.severity === "warning").length,
      infoCount: issueCounts.info + existingProjectResult.globalIssues.filter((issue) => issue.severity === "info").length,
      requiresRecalculation: true,
      staleProjectCount: fullRefresh?.staleProjects.length ?? 0,
    },
    globalIssues: [
      ...existingProjectResult.globalIssues,
      ...actualTaskFactsPreview.blockingIssues.slice(0, 20).map((message) => ({ severity: "error" as const, message })),
    ],
    referenceChanges: collectReferenceChanges(rows, existingRefs),
    monthBuckets: buildMonthBuckets(rows),
    ...(fullRefresh ? { fullRefresh } : {}),
    actualTaskFactsPreview,
    rows,
  };
}

export async function extractProjectWorkbook(workbookPath: string) {
  const scriptPath = path.join(process.cwd(), "legacy", "schedule-engine", "extract_project_excel.py");
  const python = process.env.SCHEDULE_IMPORT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const result = await runCommand(python, [scriptPath, workbookPath]);

  return JSON.parse(result.stdout) as ExtractedWorkbook;
}

function runCommand(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
      },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }

      reject(new Error([stderr.trim(), stdout.trim()].filter(Boolean).join("\n") || `命令退出码 ${code}`));
    });
  });
}

async function loadExistingProjects(db: ImportReader): Promise<{ projects: ExistingProject[]; canMatchExisting: boolean; globalIssues: PreviewIssue[] }> {
  try {
    const projects = await db.project.findMany({
      select: {
        id: true,
        projectCode: true,
        projectName: true,
        ipName: true,
        licensorName: true,
        productType: true,
        plannedLaunchDate: true,
        projectTeamId: true,
        currentStage: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return { projects, canMatchExisting: true, globalIssues: [] };
  } catch {
    return {
      projects: [],
      canMatchExisting: false,
      globalIssues: [{ severity: "warning", message: "当前数据库不可用，本次只能检查 Excel 内容，无法判断项目是否已经存在。" }],
    };
  }
}

function previewProjectRow(
  record: Record<string, unknown>,
  index: number,
  existingProjects: ExistingProject[],
  existingRefs: ReturnType<typeof buildExistingRefs>,
  duplicateIndexes: Set<number>,
  canMatchExisting: boolean,
  suggestedLaunchDateByIndex: Map<number, string>,
  options: { mode: ProjectMainImportMode; matchedProjectIds: Set<string> },
): ProjectPreviewRow {
  const projectId = stringFieldAny(record, PROJECT_ID_FIELDS);
  const projectName = stringFieldAny(record, PROJECT_NAME_FIELDS);
  const projectCode = normalizeCode(fieldAny(record, PROJECT_CODE_FIELDS));
  const licensorName = stringFieldAny(record, LICENSOR_FIELDS);
  const ipName = stringFieldAny(record, IP_FIELDS);
  const productType = stringFieldAny(record, PRODUCT_TYPE_FIELDS);
  const productLine = stringFieldAny(record, PRODUCT_LINE_FIELDS);
  const retailPrice = stringFieldAny(record, RETAIL_PRICE_FIELDS);
  const plannedLaunchDate = plannedLaunchDateFromRecord(record, suggestedLaunchDateByIndex.get(index));
  const plannedLaunchMonth =
    monthFromDateString(plannedLaunchDate) || plannedLaunchMonthFromRecord(record);
  const projectStartDate = dateFromValue(fieldAny(record, PROJECT_START_DATE_FIELDS));
  const projectTeam = stringFieldAny(record, PROJECT_TEAM_FIELDS);
  const productOwner = stringFieldAny(record, PRODUCT_OWNER_FIELDS);
  const productArtist = stringFieldAny(record, PRODUCT_ARTIST_FIELDS);
  const modelingOwner = stringFieldAny(record, MODELING_OWNER_FIELDS);
  const subsidiary = stringFieldAny(record, SUBSIDIARY_FIELDS);
  const royaltyRate = stringFieldAny(record, ROYALTY_RATE_FIELDS);
  const status = stringFieldAny(record, STATUS_FIELDS);
  const styleCount = numberFieldAny(record, STYLE_COUNT_FIELDS);
  const projectLevel = stringFieldAny(record, PROJECT_LEVEL_FIELDS);
  const routeType = stringFieldAny(record, ROUTE_TYPE_FIELDS);
  const needThreeView = booleanFieldAny(record, NEED_THREE_VIEW_FIELDS);
  const annualPlan = stringFieldAny(record, ANNUAL_PLAN_FIELDS);
  const urgency = stringFieldAny(record, URGENCY_FIELDS);
  const notes = stringFieldAny(record, NOTES_FIELDS);
  const delayReason = stringFieldAny(record, ["延期原因", "上线延期原因", "计划上线延期原因"]);
  const issues: PreviewIssue[] = [];

  for (const blockedField of calculatedFieldsInRecord(record)) {
    issues.push({ severity: "error", message: `Excel 包含计算字段「${blockedField}」，项目主数据导入不允许写入。` });
  }
  if (!projectName) {
    issues.push({ severity: "error", message: "项目名称为空，无法导入。" });
  }
  if (!licensorName) {
    issues.push({ severity: "error", message: "版权方为空，项目主数据必填。" });
  }
  if (!ipName) {
    issues.push({ severity: "error", message: "IP 为空，项目主数据必填。" });
  }
  if (duplicateIndexes.has(index)) {
    issues.push({ severity: "warning", message: "文件内出现疑似重复项目，请确认是否为同一项目。" });
  }
  if (projectCode && plannedLaunchMonth) {
    const codeYear = businessCodeYear(projectCode);
    const launchYear = Number(plannedLaunchMonth.slice(0, 4));

    if (codeYear && launchYear && codeYear !== launchYear) {
      issues.push({ severity: "warning", message: `项目编号年份为 ${String(codeYear).slice(-2)}，计划月份为 ${plannedLaunchMonth}，请确认是否正常延期。` });
    }
  }
  if (!plannedLaunchMonth) {
    issues.push({ severity: "warning", message: "没有识别到预计上线月份 / 计划上线日期。" });
  }

  const match = canMatchExisting
    ? matchProject({ projectId, projectName, projectCode, licensorName, ipName }, existingProjects, options)
    : { status: "unverified" as const, matchBy: "数据库不可用，暂不能匹配现有项目", project: undefined };

  if (match.status === "matched" && match.project) {
    options.matchedProjectIds.add(match.project.id);
    if (plannedLaunchDate && plannedLaunchDate > formatDate(match.project.plannedLaunchDate) && !delayReason) {
      issues.push({ severity: "error", message: "上线日期推迟，请在 Excel 的“延期原因”列填写业务原因。" });
    }
  }

  if (match.status === "new" && !projectStartDate) {
    issues.push({ severity: "error", message: "新增项目须填写启动日期，避免排期漏项。" });
  }
  if ((fieldAny(record, PROJECT_START_DATE_FIELDS) !== undefined && !validDate(projectStartDate)) ||
      (plannedLaunchDate && !validDate(plannedLaunchDate))) {
    issues.push({ severity: "error", message: "请核对项目启动日期和计划上线日期。" });
  }
  if (match.status === "new" && !plannedLaunchDate) {
    issues.push({ severity: "error", message: "新增项目缺少计划上线日期，无法创建。" });
  }
  if (match.status === "conflict" && projectId) {
    issues.push({ severity: "error", message: match.matchBy + "，请核对后重新预览。" });
  }
  if (!existingRefs.licensors.has(normalizeKey(licensorName)) && licensorName) {
    issues.push({ severity: "info", message: `将新增版权方：${licensorName}` });
  }
  if (!existingRefs.ips.has(normalizeKey(ipName)) && ipName) {
    issues.push({ severity: "info", message: `将新增 IP：${ipName}` });
  }
  if (!existingRefs.productTypes.has(normalizeKey(productType)) && productType) {
    issues.push({ severity: "info", message: `将新增产品类型：${productType}` });
  }
  if (!existingRefs.teams.has(normalizeKey(projectTeam)) && projectTeam) {
    issues.push({ severity: "info", message: `项目组未在现有项目数据中出现：${projectTeam}` });
  }

  const hasError = issues.some((issue) => issue.severity === "error");

  return {
    rowNumber: index + 2,
    projectId,
    projectName,
    projectCode,
    licensorName,
    ipName,
    productType,
    productLine,
    styleCount,
    retailPrice,
    projectLevel,
    routeType,
    needThreeView,
    plannedLaunchDate,
    plannedLaunchMonth,
    projectStartDate,
    projectTeam,
    productOwner,
    productArtist,
    modelingOwner,
    subsidiary,
    royaltyRate,
    status,
    annualPlan,
    urgency,
    notes,
    delayReason,
    matchStatus: hasError ? "invalid" : match.status,
    matchBy: hasError ? "校验错误" : match.matchBy,
    matchedProjectId: match.project?.id,
    matchedProjectName: match.project?.projectName,
    issues,
  };
}

function matchProject(
  candidate: { projectId: string; projectName: string; projectCode: string; licensorName: string; ipName: string },
  existingProjects: ExistingProject[],
  options: { mode: ProjectMainImportMode; matchedProjectIds: Set<string> },
): { status: "matched" | "new" | "conflict"; matchBy: string; project?: ExistingProject } {
  if (candidate.projectId) {
    const matches = existingProjects.filter((project) => normalizeKey(project.id) === normalizeKey(candidate.projectId));
    if (matches.length === 1) {
      const other = existingProjects.find((p) => p.id !== matches[0].id &&
        normalizeKey(p.projectName) === normalizeKey(candidate.projectName) &&
        normalizeKey(p.licensorName) === normalizeKey(candidate.licensorName) &&
        normalizeKey(p.ipName) === normalizeKey(candidate.ipName));
      if (other && normalizeKey(matches[0].projectName) !== normalizeKey(candidate.projectName)) {
        return { status: "conflict", matchBy: "项目 ID 与名称、版权方、IP 指向不同的项目" };
      }
      if (options.matchedProjectIds.has(matches[0].id)) {
        return { status: "conflict", matchBy: "项目ID在本次 Excel 中被重复匹配" };
      }

      return { status: "matched", matchBy: "项目ID", project: matches[0] };
    }
    return { status: "conflict", matchBy: "项目ID未匹配到现有项目" };
  }

  if (!candidate.projectName || !candidate.licensorName || !candidate.ipName) {
    return { status: "new", matchBy: "缺少完整身份字段，无法匹配现有项目" };
  }

  const identityMatches = existingProjects.filter(
    (project) =>
      normalizeKey(project.projectName) === normalizeKey(candidate.projectName) &&
      normalizeKey(project.ipName) === normalizeKey(candidate.ipName) &&
      normalizeKey(project.licensorName) === normalizeKey(candidate.licensorName),
  );
  if (identityMatches.length === 1) {
    if (options.matchedProjectIds.has(identityMatches[0].id)) {
      return { status: "conflict", matchBy: "项目身份在本次 Excel 中被重复匹配" };
    }

    return { status: "matched", matchBy: "项目名称 + IP + 版权方", project: identityMatches[0] };
  }
  if (identityMatches.length > 1) {
    if (options.mode === "full-refresh") {
      const project = chooseCanonicalProject(identityMatches, candidate, options.matchedProjectIds);
      if (!project) {
        return { status: "conflict", matchBy: "项目名称 + IP + 版权方匹配到多个项目，且都已被本次 Excel 使用" };
      }

      return { status: "matched", matchBy: "全量更新：保留一个重复项目，其余将移出规划", project };
    }

    return { status: "conflict", matchBy: "项目名称 + IP + 版权方匹配到多个项目" };
  }

  if (isProtectedRuntime()) {
    return { status: "new", matchBy: "受保护环境不使用项目名称唯一匹配，需项目ID或项目名称 + IP + 版权方" };
  }

  const nameMatches = existingProjects.filter((project) => normalizeKey(project.projectName) === normalizeKey(candidate.projectName));
  if (nameMatches.length === 1) {
    if (options.matchedProjectIds.has(nameMatches[0].id)) {
      return { status: "conflict", matchBy: "项目名称在本次 Excel 中被重复匹配" };
    }

    return { status: "matched", matchBy: "项目名称唯一匹配", project: nameMatches[0] };
  }
  if (nameMatches.length > 1) {
    if (options.mode === "full-refresh") {
      const project = chooseCanonicalProject(nameMatches, candidate, options.matchedProjectIds);
      if (!project) {
        return { status: "conflict", matchBy: "项目名称匹配到多个项目，且都已被本次 Excel 使用" };
      }

      return { status: "matched", matchBy: "全量更新：按项目名称保留一个重复项目，其余将移出规划", project };
    }

    return { status: "conflict", matchBy: "项目名称匹配到多个项目" };
  }

  return { status: "new", matchBy: "未匹配，将新增" };
}

function buildFullRefreshPreview(existingProjects: ExistingProject[], rows: ProjectPreviewRow[]) {
  const keptProjectIds = new Set(rows.map((row) => row.matchedProjectId).filter(Boolean));
  const staleProjects = existingProjects
    .filter((project) => !keptProjectIds.has(project.id) && !isRemovedFromSchedule(project))
    .map(toFullRefreshProjectPreview)
    .sort((a, b) => a.plannedLaunchDate.localeCompare(b.plannedLaunchDate) || a.projectName.localeCompare(b.projectName, "zh-Hans-CN"));

  return { staleProjects };
}

async function previewActualTaskFacts(
  db: ImportReader,
  actuals: Array<Record<string, unknown>>,
  taskRules: Array<Record<string, unknown>>,
  existingProjects: ProgressProject[],
): Promise<ActualTaskFactsPreview> {
  const result: ActualTaskFactsPreview = {
    blockingIssues: [],
    progressVersion: "",
    actualRowsTotal: actuals.length,
    actualRowsMatched: 0,
    actualRowsSkipped: 0,
    unmatchedProjectRows: 0,
    unmatchedTaskRows: 0,
    missingDateRows: 0,
    actualProjectNameFallbackCount: 0,
    actualUnmatchedProjectSamples: [],
    actualUnmatchedTaskSamples: [],
    actualSkippedRowSamples: [],
  };

  if (actuals.length === 0) {
    return result;
  }

  const version = createHash("sha256");
  const resolve = await createProgressResolver(db, existingProjects, taskRules);
  for (const [index, record] of actuals.entries()) {
    const rowNumber = index + 2;
    const { projectMatch, projectId, projectName, projectCode, taskName, taskNo,
      actualStartDate, actualFinishDate, expectedFinishDate, problem, current } = resolve(record);
    version.update(JSON.stringify([projectMatch.project?.id, taskNo, current?.id, current?.updatedAt]));
    if (problem) {
      result.blockingIssues.push("实际进度第 " + rowNumber + " 行：" + problem);
      result.actualRowsSkipped += 1;
      continue;
    }
    if (!projectMatch.project) {
      result.actualRowsSkipped += 1;
      result.unmatchedProjectRows += 1;
      pushActualSample(result.actualUnmatchedProjectSamples, {
        rowNumber,
        projectName,
        projectCode,
        projectId,
        taskName,
        taskNo,
        reason: projectMatch.reason,
      });
      continue;
    }
    if (projectMatch.usedNameFallback) {
      result.actualProjectNameFallbackCount += 1;
    }

    if (!taskNo || taskNo < 1 || taskNo > 31) {
      result.actualRowsSkipped += 1;
      result.unmatchedTaskRows += 1;
      pushActualSample(result.actualUnmatchedTaskSamples, {
        rowNumber,
        projectName,
        projectCode,
        projectId: projectMatch.project.id,
        taskName,
        taskNo,
        reason: "未匹配到标准任务编号",
      });
      continue;
    }

    if (!actualStartDate && !actualFinishDate && !expectedFinishDate) {
      result.actualRowsSkipped += 1;
      result.missingDateRows += 1;
      pushActualSample(result.actualSkippedRowSamples, {
        rowNumber,
        projectName,
        projectCode,
        projectId: projectMatch.project.id,
        taskName,
        taskNo,
        reason: "没有实际开始、实际完成或预计完成日期",
      });
      continue;
    }

    result.actualRowsMatched += 1;
  }

  result.progressVersion = version.digest("hex");
  return result;
}

function validDate(value: string) {
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Preview and apply use identical project, task and date checks, including hidden export columns.
export async function createProgressResolver(
  db: Pick<typeof prisma, "taskRule" | "projectTask">,
  projects: ProgressProject[],
  taskRules: Array<Record<string, unknown>>,
) {
  const byId = uniqueMap(projects, (p) => normalizeKey(p.id));
  const byCode = uniqueMap(projects, (p) => normalizeKey(p.projectCode));
  const byName = uniqueMap(projects, (p) => normalizeKey(p.projectName));
  const taskNoByName = await buildPreviewTaskNoByName(db, taskRules);
  const facts = await db.projectTask.findMany({
    where: { projectId: { in: projects.map((p) => p.id).filter(Boolean) } },
    select: { id: true, projectId: true, taskNo: true, actualStartDate: true, actualFinishDate: true, expectedFinishDate: true, updatedAt: true },
  });
  const byTask = new Map(facts.map((t) => [t.projectId + ":" + t.taskNo, t]));
  const seen = new Map<ProgressProject, Set<number>>();

  return (record: Record<string, unknown>) => {
    const idKeys = [...PROJECT_ID_FIELDS, "系统 projectId", "projectId"];
    const codeKeys = [...PROJECT_CODE_FIELDS, "projectCode"];
    const disagree = (keys: string[]) => new Set(keys.map((k) => normalizeKey(record[k])).filter(Boolean)).size > 1;
    const projectId = stringFieldAny(record, idKeys);
    const projectName = stringFieldAny(record, ["项目名称", "projectName"]);
    const explicitCode = stringFieldAny(record, codeKeys);
    const taskId = stringFieldAny(record, ["项目任务ID", "projectTaskId"]);
    const taskName = stringFieldAny(record, ["taskName", "任务名称"]);
    const recordKey = stringFieldAny(record, ["recordKey", "记录Key"]);
    // Legacy sheets also use this column for free-form notes.
    const key = recordKey.match(/^(.+)-(\d+)$/);
    const projectCode = explicitCode || key?.[1] || "";
    const keyed = key ? byCode.get(normalizeKey(key[1])) ?? byId.get(normalizeKey(key[1])) : undefined;
    const exact = projectId ? byId.get(normalizeKey(projectId)) : undefined;
    const coded = explicitCode ? byCode.get(normalizeKey(explicitCode)) : undefined;
    const named = byName.get(normalizeKey(projectName));
    const project = exact ?? coded ?? keyed ?? named;
    const usedNameFallback = !!project && !exact && !coded && !keyed;
    const namedNo = taskNoByName.get(normalizeKey(taskName));
    const numbers = ["taskNo", "taskId", "任务编号", "任务ID"]
      .filter((field) => !isBlankValue(record[field])).map((field) => Number(record[field]));
    if (key) numbers.push(Number(key[2]));
    if (namedNo) numbers.push(namedNo);
    const taskNo = numbers[0] || null;
    const current = project?.id && taskNo ? byTask.get(project.id + ":" + taskNo) : undefined;
    let problem = "";
    if (disagree(idKeys) || disagree(codeKeys) || disagree(["recordKey", "记录Key"]) ||
        disagree(["项目任务ID", "projectTaskId"]) || (projectId && exact !== project) || (explicitCode && coded !== project) || (key && keyed !== project) ||
        (!project && (projectId || explicitCode || key)) ||
        (project && projectName && normalizeKey(projectName) !== normalizeKey(project.projectName))) {
      problem = "项目标识冲突或无法验证，请核对项目 ID、编号、名称与记录 Key " + recordKey +
        "。当前项目 " + (project?.projectName || projectName || projectCode) + (keyed ? "，Key 对应 " + keyed.projectName : "");
    } else if (numbers.some((n) => !Number.isInteger(n) || n !== taskNo || n < 1 || n > 31) ||
        (taskId && normalizeKey(taskId) !== normalizeKey(current?.id))) {
      problem = "任务标识冲突，请核对项目任务 ID、记录 Key、任务编号和任务名称（" + numbers.join(" / ") + "）。";
    }
    const readDate = (keys: string[]) => {
      const value = fieldAny(record, keys);
      const date = dateFromValue(value);
      if (value !== undefined && !validDate(date)) problem ||= keys[0] + " 无效，请填写有效日期。";
      return date;
    };
    const actualStartDate = readDate(["实际开始日期", "actualStartDate"]);
    const actualFinishDate = readDate(["实际完成日期", "actualFinishDate"]);
    const expectedFinishDate = readDate(["推进中任务预期完成时间", "预计完成日期", "expectedFinishDate"]);
    const start = actualStartDate || current?.actualStartDate?.toISOString().slice(0, 10);
    const finish = actualFinishDate || current?.actualFinishDate?.toISOString().slice(0, 10);
    if ((actualStartDate || actualFinishDate) && start && finish && start > finish) {
      problem ||= "实际完成日 " + finish + " 早于开始日 " + start + "，请核对。";
    }
    if (project && taskNo && (actualStartDate || actualFinishDate || expectedFinishDate)) {
      const tasks = seen.get(project) ?? new Set<number>();
      if (tasks.has(taskNo)) problem ||= "同一项目的任务 #" + taskNo + " 重复出现，请合并为一行。";
      tasks.add(taskNo);
      seen.set(project, tasks);
    }
    const projectMatch = { project, usedNameFallback, reason: "项目名称未匹配到唯一项目" };
    return { projectId, projectCode, projectName, taskNo, taskName, projectMatch, current, problem,
      actualStartDate, actualFinishDate, expectedFinishDate };
  };
}

function toFullRefreshProjectPreview(project: ExistingProject): FullRefreshProjectPreview {
  return {
    projectId: project.id,
    projectName: project.projectName,
    projectCode: project.projectCode ?? "",
    licensorName: project.licensorName ?? "",
    ipName: project.ipName ?? "",
    plannedLaunchDate: formatDate(project.plannedLaunchDate),
    status: project.status,
  };
}

function chooseCanonicalProject(
  matches: ExistingProject[],
  candidate: { projectCode: string },
  matchedProjectIds: Set<string>,
) {
  const candidateCode = normalizeKey(candidate.projectCode);

  return [...matches]
    .filter((project) => !matchedProjectIds.has(project.id))
    .sort((a, b) => {
      const aCodeMatches = Boolean(candidateCode && normalizeKey(a.projectCode) === candidateCode);
      const bCodeMatches = Boolean(candidateCode && normalizeKey(b.projectCode) === candidateCode);
      if (aCodeMatches !== bCodeMatches) return aCodeMatches ? -1 : 1;

      const aActive = !isRemovedFromSchedule(a);
      const bActive = !isRemovedFromSchedule(b);
      if (aActive !== bActive) return aActive ? -1 : 1;

      const createdOrder = a.createdAt.getTime() - b.createdAt.getTime();
      if (createdOrder !== 0) return createdOrder;

      return a.id.localeCompare(b.id);
    })[0];
}

async function buildPreviewTaskNoByName(db: Pick<typeof prisma, "taskRule">, taskRules: Array<Record<string, unknown>>) {
  const taskNoByName = new Map<string, number>();

  for (const record of taskRules) {
    const taskNo = numberFieldAny(record, ["taskId", "taskNo", "任务编号", "任务ID"]);
    const taskName = stringFieldAny(record, ["taskName", "任务名称"]);
    if (taskNo && taskName) {
      taskNoByName.set(normalizeKey(taskName), taskNo);
    }
  }

  try {
    const dbRules = await db.taskRule.findMany({
      where: canonicalTaskRuleWhere(),
      select: { taskNo: true, taskName: true },
    });
    for (const rule of dbRules) {
      taskNoByName.set(normalizeKey(rule.taskName), rule.taskNo);
    }
  } catch {
    // 预览阶段数据库规则不可读时，仍使用 Excel 内的任务规则判断。
  }

  return taskNoByName;
}

function uniqueMap<T>(items: T[], keyOf: (item: T) => string) {
  const counts = new Map<string, number>();
  const values = new Map<string, T>();

  for (const item of items) {
    const key = keyOf(item);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    values.set(key, item);
  }

  for (const [key, count] of counts.entries()) {
    if (count > 1) {
      values.delete(key);
    }
  }

  return values;
}

function pushActualSample(samples: ActualTaskFactSample[], sample: ActualTaskFactSample) {
  if (samples.length >= 10) {
    return;
  }

  samples.push(sample);
}

function isRemovedFromSchedule(project: Pick<ExistingProject, "status" | "currentStage">) {
  const text = `${project.status ?? ""} ${project.currentStage ?? ""}`;

  return text.includes(removedFromScheduleStatus) || text.includes("移出规划");
}

function buildExistingRefs(existingProjects: ExistingProject[]) {
  return {
    licensors: new Set(existingProjects.map((project) => normalizeKey(project.licensorName)).filter(Boolean)),
    ips: new Set(existingProjects.map((project) => normalizeKey(project.ipName)).filter(Boolean)),
    productTypes: new Set(existingProjects.map((project) => normalizeKey(project.productType)).filter(Boolean)),
    teams: new Set(existingProjects.map((project) => normalizeKey(project.projectTeamId)).filter(Boolean)),
  };
}

function collectReferenceChanges(rows: ProjectPreviewRow[], existingRefs: ReturnType<typeof buildExistingRefs>) {
  return {
    newLicensors: uniqueSorted(rows.map((row) => row.licensorName).filter((value) => value && !existingRefs.licensors.has(normalizeKey(value)))),
    newIpAssets: uniqueSorted(rows.map((row) => row.ipName).filter((value) => value && !existingRefs.ips.has(normalizeKey(value)))),
    newProductTypes: uniqueSorted(rows.map((row) => row.productType).filter((value) => value && !existingRefs.productTypes.has(normalizeKey(value)))),
    newTeams: uniqueSorted(rows.map((row) => row.projectTeam).filter((value) => value && !existingRefs.teams.has(normalizeKey(value)))),
  };
}

function buildMonthBuckets(rows: ProjectPreviewRow[]) {
  const counts = new Map<string, number>();

  for (const row of rows) {
    if (!row.plannedLaunchMonth) continue;
    counts.set(row.plannedLaunchMonth, (counts.get(row.plannedLaunchMonth) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, count]) => {
      if (count > 5) {
        return { month, count, level: "error" as const, message: "超过每月 5 个项目硬上限。" };
      }
      if (count < 2) {
        return { month, count, level: "warning" as const, message: "低于每月 2 个项目硬下限；如果这是部分导入可忽略。" };
      }
      if (count < 3 || count > 4) {
        return { month, count, level: "warning" as const, message: "不在每月 3-4 个项目软目标内。" };
      }

      return { month, count, level: "ok" as const, message: "符合软目标。" };
    });
}

function duplicateIdentityIndexes(records: Array<Record<string, unknown>>) {
  const indexes = new Map<string, number[]>();

  records.forEach((record, index) => {
    const projectId = stringFieldAny(record, PROJECT_ID_FIELDS);
    const projectName = stringFieldAny(record, PROJECT_NAME_FIELDS);
    const licensorName = stringFieldAny(record, LICENSOR_FIELDS);
    const ipName = stringFieldAny(record, IP_FIELDS);
    const key = projectId ? `id:${normalizeKey(projectId)}` : [projectName, licensorName, ipName].map(normalizeKey).join("|");
    if (!key.replace(/\|/g, "")) return;
    indexes.set(key, [...(indexes.get(key) ?? []), index]);
  });

  return new Set(Array.from(indexes.values()).filter((items) => items.length > 1).flat());
}

function isProjectRecordCandidate(record: Record<string, unknown>) {
  const meaningfulKeys = [
    ...PROJECT_ID_FIELDS,
    ...PROJECT_NAME_FIELDS,
    ...PROJECT_CODE_FIELDS,
    ...LICENSOR_FIELDS,
    ...IP_FIELDS,
    ...PRODUCT_TYPE_FIELDS,
    ...PRODUCT_LINE_FIELDS,
    ...RETAIL_PRICE_FIELDS,
    ...PLANNED_LAUNCH_DATE_FIELDS,
    ...PLANNED_LAUNCH_MONTH_FIELDS,
    ...LAUNCH_ORDER_FIELDS,
    ...PROJECT_TEAM_FIELDS,
    ...MODELING_OWNER_FIELDS,
    ...STATUS_FIELDS,
  ];

  return meaningfulKeys.some((key) => stringField(record, key));
}

function countIssues(rows: ProjectPreviewRow[]) {
  return rows.reduce(
    (total, row) => {
      for (const issue of row.issues) {
        total[issue.severity] += 1;
      }
      return total;
    },
    { error: 0, warning: 0, info: 0 },
  );
}

function field(record: Record<string, unknown>, key: string) {
  return record[key];
}

function fieldAny(record: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = field(record, key);
    if (!isBlankValue(value)) {
      return value;
    }
  }

  return undefined;
}

function stringField(record: Record<string, unknown>, key: string) {
  const value = field(record, key);

  if (isBlankValue(value)) {
    return "";
  }

  return String(value).trim();
}

function stringFieldAny(record: Record<string, unknown>, keys: string[]) {
  const value = fieldAny(record, keys);

  return isBlankValue(value) ? "" : String(value).trim();
}

function numberFieldAny(record: Record<string, unknown>, keys: string[]) {
  const value = fieldAny(record, keys);
  if (isBlankValue(value)) return null;
  const number = Number(String(value).trim());

  return Number.isFinite(number) ? number : null;
}

function booleanFieldAny(record: Record<string, unknown>, keys: string[]) {
  const value = fieldAny(record, keys);
  if (isBlankValue(value)) return null;
  if (typeof value === "boolean") return value;

  const text = String(value).trim().toLowerCase();
  if (["是", "yes", "y", "true", "1", "需要"].includes(text)) return true;
  if (["否", "no", "n", "false", "0", "不需要"].includes(text)) return false;

  return null;
}

function calculatedFieldsInRecord(record: Record<string, unknown>) {
  const blockedKeys = new Set(CALCULATED_IMPORT_FIELDS.map(normalizeHeaderKey));

  return Object.keys(record).filter((key) => blockedKeys.has(normalizeHeaderKey(key)) && !isBlankValue(record[key]));
}

function plannedLaunchDateFromRecord(record: Record<string, unknown>, suggestedLaunchDate: string | undefined) {
  const plannedDate = exactDateFromValue(fieldAny(record, PLANNED_LAUNCH_DATE_FIELDS));
  if (plannedDate) {
    return plannedDate;
  }

  return suggestedLaunchDate ?? "";
}

function buildSuggestedLaunchDateByIndex(records: Array<Record<string, unknown>>) {
  const groups = new Map<string, Array<{ index: number; record: Record<string, unknown> }>>();

  records.forEach((record, index) => {
    if (exactDateFromValue(fieldAny(record, PLANNED_LAUNCH_DATE_FIELDS))) {
      return;
    }

    const plannedMonth = plannedLaunchMonthFromRecord(record);
    if (!plannedMonth) {
      return;
    }

    groups.set(plannedMonth, [...(groups.get(plannedMonth) ?? []), { index, record }]);
  });

  const result = new Map<number, string>();

  for (const [month, items] of groups.entries()) {
    const orderedItems = items.sort((a, b) => compareLaunchOrder(a.record, b.record, a.index, b.index));

    orderedItems.forEach((item, index) => {
      result.set(item.index, suggestedLaunchDateForMonthIndex(month, index, orderedItems.length));
    });
  }

  return result;
}

function plannedLaunchMonthFromRecord(record: Record<string, unknown>) {
  return (
    monthFromValue(fieldAny(record, PLANNED_LAUNCH_MONTH_FIELDS)) ||
    monthFromValue(fieldAny(record, PLANNED_LAUNCH_DATE_FIELDS))
  );
}

function compareLaunchOrder(a: Record<string, unknown>, b: Record<string, unknown>, aIndex: number, bIndex: number) {
  const launchOrder = compareNullableNumber(numberFieldAny(a, LAUNCH_ORDER_FIELDS), numberFieldAny(b, LAUNCH_ORDER_FIELDS));
  if (launchOrder !== 0) return launchOrder;

  const projectCodeOrder = compareNullableNumber(
    projectCodeSortValue(normalizeCode(fieldAny(a, PROJECT_CODE_FIELDS))),
    projectCodeSortValue(normalizeCode(fieldAny(b, PROJECT_CODE_FIELDS))),
  );
  if (projectCodeOrder !== 0) return projectCodeOrder;

  return aIndex - bIndex;
}

function compareNullableNumber(a: number | null, b: number | null) {
  if (a !== null && b !== null && a !== b) return a - b;
  if (a !== null && b === null) return -1;
  if (a === null && b !== null) return 1;
  return 0;
}

function projectCodeSortValue(value: string) {
  const digits = value.replace(/\D/g, "");
  if (!digits) return null;
  const number = Number(digits);
  return Number.isFinite(number) ? number : null;
}

function exactDateFromValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatDate(value);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    const excelEpoch = Date.UTC(1899, 11, 30, 12);
    return formatDate(new Date(excelEpoch + Math.round(value) * 24 * 60 * 60 * 1000));
  }

  const text = String(value).trim();
  const dateMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (dateMatch) {
    return `${dateMatch[1]}-${String(Number(dateMatch[2])).padStart(2, "0")}-${String(Number(dateMatch[3])).padStart(2, "0")}`;
  }

  const shortDateMatch = text.match(/^(\d{2})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (shortDateMatch) {
    return `${2000 + Number(shortDateMatch[1])}-${String(Number(shortDateMatch[2])).padStart(2, "0")}-${String(Number(shortDateMatch[3])).padStart(2, "0")}`;
  }

  const chineseMatch = text.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日?$/);
  if (chineseMatch) {
    return `${chineseMatch[1]}-${String(Number(chineseMatch[2])).padStart(2, "0")}-${String(Number(chineseMatch[3])).padStart(2, "0")}`;
  }

  const shortChineseMatch = text.match(/^(\d{2})年(\d{1,2})月(\d{1,2})日?$/);
  if (shortChineseMatch) {
    return `${2000 + Number(shortChineseMatch[1])}-${String(Number(shortChineseMatch[2])).padStart(2, "0")}-${String(Number(shortChineseMatch[3])).padStart(2, "0")}`;
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) || !/\d{1,2}[-/]\d{1,2}/.test(text) ? "" : formatDate(parsed);
}

function isBlankValue(value: unknown) {
  return value === null || value === undefined || String(value).trim() === "";
}

function normalizeHeaderKey(value: unknown) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, "")
    .toLowerCase();
}

function normalizeCode(value: unknown) {
  if (value === null || value === undefined) {
    return "";
  }

  const text = String(value).trim();
  if (!text) return "";
  const number = Number(text);
  return Number.isFinite(number) && Number.isInteger(number) ? String(number) : text.replace(/\.0$/, "");
}

function normalizeKey(value: unknown) {
  return String(value ?? "")
    .trim()
    .replace(/\s+/g, "")
    .toLowerCase();
}

function monthFromValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}`;
  }

  const text = String(value).trim();
  const dateMatch = text.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?/);
  if (dateMatch) {
    return `${dateMatch[1]}-${String(Number(dateMatch[2])).padStart(2, "0")}`;
  }

  const shortDateMatch = text.match(/^(\d{2})[-/](\d{1,2})(?:[-/]\d{1,2})?/);
  if (shortDateMatch) {
    return `${2000 + Number(shortDateMatch[1])}-${String(Number(shortDateMatch[2])).padStart(2, "0")}`;
  }

  const chineseMatch = text.match(/^(\d{4})年(\d{1,2})月/);
  if (chineseMatch) {
    return `${chineseMatch[1]}-${String(Number(chineseMatch[2])).padStart(2, "0")}`;
  }

  const shortChineseMatch = text.match(/^(\d{2})年(\d{1,2})月/);
  if (shortChineseMatch) {
    return `${2000 + Number(shortChineseMatch[1])}-${String(Number(shortChineseMatch[2])).padStart(2, "0")}`;
  }

  return "";
}

function monthFromDateString(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-\d{2}$/);
  return match ? `${match[1]}-${match[2]}` : "";
}

function dateFromValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return formatDate(value);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    const excelEpoch = Date.UTC(1899, 11, 30, 12);
    return formatDate(new Date(excelEpoch + Math.round(value) * 24 * 60 * 60 * 1000));
  }

  const text = String(value).trim();
  const dateMatch = text.match(/^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?/);
  if (dateMatch) {
    return `${dateMatch[1]}-${String(Number(dateMatch[2])).padStart(2, "0")}-${String(Number(dateMatch[3] ?? 1)).padStart(2, "0")}`;
  }

  const shortDateMatch = text.match(/^(\d{2})[-/](\d{1,2})(?:[-/](\d{1,2}))?/);
  if (shortDateMatch) {
    return `${2000 + Number(shortDateMatch[1])}-${String(Number(shortDateMatch[2])).padStart(2, "0")}-${String(Number(shortDateMatch[3] ?? 1)).padStart(2, "0")}`;
  }

  const chineseMatch = text.match(/^(\d{4})年(\d{1,2})月(?:(\d{1,2})日?)?/);
  if (chineseMatch) {
    return `${chineseMatch[1]}-${String(Number(chineseMatch[2])).padStart(2, "0")}-${String(Number(chineseMatch[3] ?? 1)).padStart(2, "0")}`;
  }

  const shortChineseMatch = text.match(/^(\d{2})年(\d{1,2})月(?:(\d{1,2})日?)?/);
  if (shortChineseMatch) {
    return `${2000 + Number(shortChineseMatch[1])}-${String(Number(shortChineseMatch[2])).padStart(2, "0")}-${String(Number(shortChineseMatch[3] ?? 1)).padStart(2, "0")}`;
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? "" : formatDate(parsed);
}

function formatDate(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function businessCodeYear(code: string) {
  const digits = code.replace(/\D/g, "");
  if (digits.length < 2) return null;
  const year = Number(digits.slice(0, 2));

  return Number.isFinite(year) ? 2000 + year : null;
}

function uniqueSorted(values: string[]) {
  return Array.from(new Set(values.map((value) => value.trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

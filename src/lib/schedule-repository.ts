import { prisma } from "@/lib/db/prisma";
import { isDemoDataAllowed } from "@/lib/runtime-flags";
import {
  getPlanningMilestoneDueDate,
  getPlanningMilestoneStatus,
  isActiveScheduleMilestoneTask,
  isCompletedScheduleMilestoneTask,
  isDisplayOnlySideTaskNo,
  isKnownMilestone,
  milestoneByTaskNo,
} from "@/lib/schedule-domain";
import { getLatestOfficialScheduleRun } from "@/lib/schedule-engine/official-runs";
import { excludeScheduleSimulationProjectsWhere } from "@/lib/schedule-simulation";
import {
  type CalendarProject,
  milestones,
  type Milestone,
  type ProjectCard,
  type ProjectCardDelayReason,
  type ProjectDetail,
  type RiskLevel,
  type ScheduleWorkbenchData,
  type ScheduleTaskRow,
  sampleScheduleData,
} from "@/lib/sample-schedule";

const riskMap: Record<string, RiskLevel> = {
  已完成: "done",
  延期完成: "doneLate",
  正常: "normal",
  正常推进: "normal",
  延期风险: "risk",
  必然延期: "delay",
  严重延期: "delay",
  严重: "delay",
  高: "risk",
  中: "risk",
  低: "normal",
  提醒: "normal",
  done: "done",
  doneLate: "doneLate",
  normal: "normal",
  risk: "risk",
  delay: "delay",
};

type ProjectRow = {
  id: string;
  projectCode: string | null;
  projectName: string;
  licensorName: string | null;
  ipName: string | null;
  plannedLaunchDate: Date;
  projectTeamId: string | null;
  projectOwnerId: string | null;
  artOwnerId: string | null;
  routeType: string | null;
  currentStage: string | null;
  status: string;
};

type ProjectResultRow = {
  projectId: string;
  plannedLaunchDate: Date;
  forecastLaunchDate: Date | null;
  delayDays: number | null;
  riskLevel: string;
  currentTaskName: string | null;
  riskMessage: string | null;
  projectProgressPercent: number | null;
  rawResult: unknown;
};

type TaskResultRow = {
  id: string;
  projectTaskId: string;
  projectId: string;
  taskNo: number;
  taskName: string;
  milestoneType: string;
  plannedStartDate: Date | null;
  plannedFinishDate: Date | null;
  forecastStartDate: Date | null;
  forecastFinishDate: Date | null;
  expectedFinishDate: Date | null;
  taskActionType: string | null;
  displayStatus: string | null;
  delayDays: number | null;
  remainingSafeDays: number | null;
  riskLevel: string;
  riskMessage: string | null;
  blockingPredecessorNames: unknown;
  rawResult: unknown;
};

type ProjectTaskIdentityRow = {
  status: string;
  isBlocked: boolean;
  actualFinishDate: Date | null;
  blockReason: string | null;
  id: string;
  projectId: string;
  taskNo: number;
};

type MonthPoint = {
  year: number;
  month: number;
};

type ScheduleWorkbenchOptions = {
  includeTaskRows?: boolean;
  includeProjectDetails?: boolean;
  includeSimulationProjects?: boolean;
  scheduleRunId?: string;
};

export async function getScheduleWorkbenchData(options: ScheduleWorkbenchOptions = {}): Promise<ScheduleWorkbenchData> {
  const includeTaskRows = options.includeTaskRows ?? true;
  const includeProjectDetails = options.includeProjectDetails ?? true;

  try {
    const scheduleRunPromise = options.scheduleRunId
      ? prisma.scheduleRun.findFirst({
          where: { id: options.scheduleRunId, runStatus: "成功" },
        })
      : getLatestOfficialScheduleRun();
    const [projects, latestRun] = await Promise.all([
      prisma.project.findMany({
        where: options.includeSimulationProjects ? undefined : excludeScheduleSimulationProjectsWhere(),
        orderBy: { plannedLaunchDate: "asc" },
      }),
      scheduleRunPromise,
    ]);

    if (projects.length === 0 || !latestRun) {
      return isDemoDataAllowed() ? sampleScheduleData : emptyScheduleData("无正式排期测算");
    }

    const projectIds = projects.map((project) => project.id);
    const [taskResults, projectResults, modelingProgress, alerts, workTasks, projectTasks] = await Promise.all([
      prisma.scheduleTaskResult.findMany({
        where: { scheduleRunId: latestRun.id, projectId: { in: projectIds } },
        orderBy: [{ projectId: "asc" }, { taskNo: "asc" }],
      }),
      prisma.scheduleProjectResult.findMany({
        where: { scheduleRunId: latestRun.id, projectId: { in: projectIds } },
      }),
      prisma.projectModelingProgress.findMany({ where: { projectId: { in: projectIds } } }),
      prisma.alert.findMany({
        where: { status: "未处理", createdFromRunId: latestRun.id },
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
      prisma.workTask.findMany({ where: { projectId: { in: projectIds } }, take: 300 }),
      prisma.projectTask.findMany({
        where: { projectId: { in: projectIds } },
        select: { id: true, projectId: true, taskNo: true, status: true, isBlocked: true, actualFinishDate: true, blockReason: true },
      }),
    ]);

    if (taskResults.length === 0) {
      return isDemoDataAllowed() ? sampleScheduleData : emptyScheduleData("正式排期测算暂无任务结果");
    }

    const scheduledProjectIds = new Set([
      ...taskResults.map((row) => row.projectId),
      ...projectResults.map((result) => result.projectId),
    ]);
    const scheduledProjects = projects.filter((project) => scheduledProjectIds.has(project.id));
    const projectById = new Map(scheduledProjects.map((project) => [project.id, project]));
    const resultByProjectId = new Map(projectResults.map((result) => [result.projectId, result]));
    const modelingByProjectId = new Map(modelingProgress.map((progress) => [progress.projectId, progress]));
    const activeAlerts = alerts.filter((alert) => {
      const project = alert.projectId ? projectById.get(alert.projectId) : null;
      const result = alert.projectId ? resultByProjectId.get(alert.projectId) : undefined;
      const displayLevel = project ? projectDisplayRiskLevel(result) : toRiskLevel(alert.alertType);

      return displayLevel === "risk" || displayLevel === "delay";
    });

    const projectCards = buildMilestoneCards(taskResults, projectById);
    const { months, initialMonth } = buildMonthTimeline(projectCards);
    const calendarMonths = buildPlanningCalendarMonths();
    const calendarProjects = buildCalendarProjects(scheduledProjects, resultByProjectId);
    const factByKey = buildProjectTaskIdentityMap(projectTasks);
    const scheduleTasks = includeTaskRows
      ? buildScheduleTaskRows(taskResults, projectById, resultByProjectId, factByKey)
      : [];
    const projectDetails: Record<string, ProjectDetail> = {};

    if (includeProjectDetails) {
      for (const project of scheduledProjects) {
      const result = resultByProjectId.get(project.id);
      const progress = modelingByProjectId.get(project.id);
      const riskLevel = projectDisplayRiskLevel(result);
      const projectAlerts = activeAlerts.filter((alert) => alert.projectId === project.id);
      const projectWorkTasks = workTasks.filter((task) => task.projectId === project.id);

      projectDetails[project.id] = {
        id: project.id,
        name: project.projectName,
        projectTeam: project.projectTeamId ?? "待补充项目组",
        owner: project.projectOwnerId ?? "待补充",
        artOwner: project.artOwnerId ?? "待补充",
        currentTask: isFinishedRiskLevel(riskLevel) ? "项目已完成" : (result?.currentTaskName ?? "待从测算结果同步"),
        plannedFinish: formatDate(project.plannedLaunchDate),
        forecastFinish: formatDate(result?.forecastLaunchDate),
        riskLevel,
        riskMessage: projectDisplayRiskMessage(project, result, riskLevel, projectAlerts[0]?.message),
        progressPercent: result?.projectProgressPercent ?? 0,
        modelingProgress: {
          approved: progress?.approvedStyles ?? 0,
          total: progress?.totalRequiredStyles ?? 0,
          inProgress: progress?.inProgressStyles ?? 0,
          submitted: progress?.submittedStyles ?? 0,
          outsourced: progress?.outsourcedStyles ?? 0,
          unassigned: progress?.unassignedStyles ?? 0,
        },
        weeklyTasks:
          projectWorkTasks.length > 0
            ? projectWorkTasks.slice(0, 5).map((task) => task.taskTitle)
            : ["等待生成周度任务"],
      };
      }
    }

    return {
      scheduleRunId: latestRun.id,
      sourceLabel: `${latestRun.runType} · ${latestRun.calculatedAt.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}`,
      months,
      initialMonth: initialMonth ?? "",
      milestones,
      metrics: [
        { label: "看板项目数", value: scheduledProjects.length, helper: "包含已完结项目" },
        {
          label: "有延期风险",
          value: projectResults.filter((result) => {
            const project = projectById.get(result.projectId);
            return project ? projectDisplayRiskLevel(result) === "risk" : false;
          }).length,
          helper: "仅统计未完成项目",
        },
        {
          label: "必然延期",
          value: projectResults.filter((result) => {
            const project = projectById.get(result.projectId);
            return project ? projectDisplayRiskLevel(result) === "delay" : false;
          }).length,
          helper: "仅统计未完成项目",
        },
        {
          label: "未处理提醒",
          value: activeAlerts.length,
          helper: "延期、阻塞或异常任务",
        },
      ],
      projectCards,
      calendarMonths,
      calendarProjects,
      scheduleTasks,
      projectDetails,
    };
  } catch (error) {
    console.error("Failed to build schedule workbench data", error);
    return isDemoDataAllowed() ? sampleScheduleData : emptyScheduleData("排期数据读取失败");
  }
}

export async function getProjectDetail(projectId: string): Promise<ProjectDetail | null> {
  const data = await getScheduleWorkbenchData({ includeTaskRows: false, includeProjectDetails: true });
  return data.projectDetails[projectId] ?? null;
}

export async function getScheduleTaskRows(): Promise<ScheduleTaskRow[]> {
  const data = await getScheduleWorkbenchData({ includeTaskRows: true, includeProjectDetails: false });
  return data.scheduleTasks;
}

export async function checkDatabaseConnection() {
  try {
    await prisma.$queryRaw`SELECT 1`;

    return {
      ok: true,
      message: "数据库连接正常",
    };
  } catch {
    return {
      ok: false,
      message: "数据库不可用，正式页面不会显示样例数据",
    };
  }
}

function emptyScheduleData(sourceLabel: string): ScheduleWorkbenchData {
  return {
    sourceLabel,
    months: [],
    initialMonth: "",
    milestones,
    metrics: [
      { label: "看板项目数", value: 0, helper: "暂无正式数据" },
      { label: "有延期风险", value: 0, helper: "暂无正式数据" },
      { label: "必然延期", value: 0, helper: "暂无正式数据" },
      { label: "未处理提醒", value: 0, helper: "暂无正式数据" },
    ],
    projectCards: [],
    calendarMonths: [],
    calendarProjects: [],
    scheduleTasks: [],
    projectDetails: {},
  };
}

function projectDisplayRiskLevel(result: ProjectResultRow | undefined): RiskLevel {
  return toRiskLevel(result?.riskLevel ?? "正常");
}

function projectDisplayRiskMessage(
  project: ProjectRow,
  result: ProjectResultRow | undefined,
  riskLevel: RiskLevel,
  alertMessage?: string,
) {
  const plannedDate = formatDate(result?.plannedLaunchDate ?? project.plannedLaunchDate);
  const finishDate = formatDate(result?.forecastLaunchDate);

  if (riskLevel === "doneLate") {
    return result?.riskMessage ?? `${project.projectName} 已完成，较计划上线 ${plannedDate} 存在延期。`;
  }

  if (riskLevel === "done") {
    return result?.forecastLaunchDate
      ? `${project.projectName} 已完成，计划上线 ${plannedDate}，实际完成 ${finishDate}。`
      : `${project.projectName} 已完成。`;
  }

  return result?.riskMessage ?? alertMessage ?? (riskLevel === "normal" ? "当前正常推进。" : "当前项目存在风险，请查看提醒。");
}

function buildCalendarProjects(
  projects: ProjectRow[],
  resultByProjectId: Map<string, ProjectResultRow>,
) {
  return projects
    .map((project): CalendarProject => {
      const result = resultByProjectId.get(project.id);
      const month = formatMonthLabel(dateToMonthPoint(project.plannedLaunchDate));
      const delayDays = result?.delayDays ?? 0;

      return {
        id: `calendar:${project.id}`,
        projectId: project.id,
        projectCode: project.projectCode ?? undefined,
        name: project.projectName,
        licensorName: project.licensorName ?? undefined,
        ipName: project.ipName ?? undefined,
        month,
        plannedLaunchDate: formatDate(project.plannedLaunchDate),
        forecastLaunchDate: result?.forecastLaunchDate ? formatDate(result.forecastLaunchDate) : undefined,
        delayDays: delayDays > 0 ? delayDays : undefined,
        routeType: project.routeType ?? "未填写路线",
        projectTeam: project.projectTeamId ?? "待补充项目组",
        owner: project.projectOwnerId ?? "待补充",
        artOwner: project.artOwnerId ?? "待补充",
        riskLevel: projectDisplayRiskLevel(result),
      };
    })
    .sort((a, b) => {
      const monthOrder = compareMonthLabel(a.month, b.month);
      if (monthOrder !== 0) return monthOrder;

      const dateOrder = a.plannedLaunchDate.localeCompare(b.plannedLaunchDate);
      if (dateOrder !== 0) return dateOrder;

      return a.name.localeCompare(b.name, "zh-CN");
    });
}

function buildScheduleTaskRows(
  taskResults: TaskResultRow[],
  projectById: Map<string, ProjectRow>,
  resultByProjectId: Map<string, ProjectResultRow>,
  factByKey: Map<string, ProjectTaskIdentityRow>,
): ScheduleTaskRow[] {
  return taskResults
    .map((row): ScheduleTaskRow => {
      const project = projectById.get(row.projectId);
      const projectResult = resultByProjectId.get(row.projectId);
      const raw = rawTaskResult(row.rawResult);
      const riskLevel = toRiskLevel(row.riskLevel);

      const fact = factByKey.get(projectTaskKey(row.projectId, row.taskNo));
      // Forecast inference cannot close an explicitly paused, blocked or pending review.
      const execution = fact && !fact.actualFinishDate
        ? fact.isBlocked ? "阻塞" : ["阻塞", "暂停", "送审中", "已送审", "取消"].includes(fact.status) ? fact.status : undefined
        : undefined;
      return {
        id: row.id,
        projectTaskId: fact?.id,
        projectId: row.projectId,
        projectCode: rawText(raw.projectId) || project?.projectCode || row.projectId,
        projectName: project?.projectName ?? rawText(raw.projectName) ?? row.projectId,
        projectStage: project?.currentStage ?? rawText(raw.projectStatus) ?? project?.status ?? "待补充",
        plannedLaunchDate:
          rawDateText(raw.plannedLaunchDate) ?? formatDate(projectResult?.plannedLaunchDate ?? project?.plannedLaunchDate),
        forecastLaunchDate:
          rawDateText(raw.projectedLaunchDate) ?? formatDate(projectResult?.forecastLaunchDate),
        launchDeltaDays: rawNumber(raw.launchDeltaDays) ?? projectResult?.delayDays ?? null,
        taskNo: row.taskNo,
        taskName: row.taskName,
        milestoneType: row.milestoneType || normalizeMilestone(row.milestoneType, row.taskNo) || "未分类",
        durationDays: rawNumber(raw.durationDays),
        taskStatus: execution ?? row.displayStatus ?? rawText(raw.taskStatus) ?? "未开始",
        shouldStartLabel: booleanLabel(rawBoolean(raw.autoStarted)),
        missingActualPredecessorIds:
          rawText(raw.missingActualPredecessorIds) ?? jsonText(row.blockingPredecessorNames) ?? "",
        actualStartDate: rawDateText(raw.actualStartDate) ?? "",
        actualFinishDate: execution ? "" : rawDateText(raw.actualFinishDate) ?? "",
        expectedFinishDate: rawDateText(raw.expectedFinishDate) ?? formatDate(row.expectedFinishDate, ""),
        inferredCompletedLabel: booleanLabel(rawBoolean(raw.inferredCompleted)),
        inferredCompletionDate: rawDateText(raw.inferredCompletionDate) ?? "",
        plannedStartDate: rawDateText(raw.plannedStartDate) ?? formatDate(row.plannedStartDate, ""),
        plannedFinishDate: rawDateText(raw.plannedFinishDate) ?? formatDate(row.plannedFinishDate, ""),
        progressForecastStartDate: rawDateText(raw.forecastStartDate) ?? formatDate(row.forecastStartDate, ""),
        progressForecastFinishDate: rawDateText(raw.forecastFinishDate) ?? formatDate(row.forecastFinishDate, ""),
        calculatedStartDate: rawDateText(raw.calculatedStartDate) ?? formatDate(row.forecastStartDate, ""),
        calculatedFinishDate: rawDateText(raw.calculatedFinishDate) ?? formatDate(row.forecastFinishDate, ""),
        currentDdlDate: rawDateText(raw.currentDdlDate) ?? formatDate(row.forecastFinishDate, ""),
        originalLatestStartDate: rawDateText(raw.originalLatestStartDate) ?? "",
        originalLatestFinishDate: rawDateText(raw.originalLatestFinishDate) ?? "",
        latestStartDate: rawDateText(raw.latestStartDate ?? raw.currentLatestStartDate) ?? "",
        latestFinishDate: rawDateText(raw.latestFinishDate ?? raw.currentLatestFinishDate) ?? "",
        currentLatestStartDate: rawDateText(raw.currentLatestStartDate) ?? "",
        currentLatestFinishDate: rawDateText(raw.currentLatestFinishDate) ?? "",
        floatDays: rawNumber(raw.floatDays),
        planDeltaDays: rawNumber(raw.planDeltaDays) ?? row.delayDays ?? null,
        deadlineRiskDays: rawNumber(raw.deadlineRiskDays),
        currentDeadlineRiskDays: rawNumber(raw.currentDeadlineRiskDays),
        warningWindowDays: rawNumber(raw.warningWindowDays) ?? row.remainingSafeDays ?? null,
        impactStatus: rawText(raw.impactStatus) ?? "",
        riskLevel,
        riskText: execution === "阻塞" && fact?.blockReason ? "阻塞原因：" + fact.blockReason : row.riskLevel,
        isBlockingLaunchLabel: booleanLabel(rawBoolean(raw.isBlockingLaunch)),
      };
    })
    .sort((a, b) => {
      const projectOrder = a.projectName.localeCompare(b.projectName, "zh-CN");
      if (projectOrder !== 0) return projectOrder;

      return a.taskNo - b.taskNo;
    });
}

function buildProjectTaskIdentityMap(projectTasks: ProjectTaskIdentityRow[]) {
  return new Map(projectTasks.map((task) => [projectTaskKey(task.projectId, task.taskNo), task]));
}

function projectTaskKey(projectId: string, taskNo: number) {
  return `${projectId}:${taskNo}`;
}

function buildPlanningCalendarMonths(today = new Date()) {
  const startMonth = planningCycleStart(today);
  return monthsBetween(startMonth, addMonths(startMonth, 11)).map(formatMonthLabel);
}

function planningCycleStart(today: Date) {
  const currentMonth = dateToMonthPoint(today);
  const thisYearStart = monthAfterChineseNewYear(currentMonth.year);
  const nextYearStart = monthAfterChineseNewYear(currentMonth.year + 1);

  if (compareMonthPoint(currentMonth, thisYearStart) >= 0 && compareMonthPoint(currentMonth, nextYearStart) < 0) {
    return thisYearStart;
  }

  if (compareMonthPoint(currentMonth, thisYearStart) < 0) {
    return monthAfterChineseNewYear(currentMonth.year - 1);
  }

  return nextYearStart;
}

function monthAfterChineseNewYear(year: number): MonthPoint {
  const springFestival = chineseNewYearByYear[year] ?? { year, month: 2, day: 1 };
  const month = springFestival.month + 1;

  if (month > 12) {
    return { year: springFestival.year + 1, month: 1 };
  }

  return { year: springFestival.year, month };
}

const chineseNewYearByYear: Record<number, { year: number; month: number; day: number }> = {
  2025: { year: 2025, month: 1, day: 29 },
  2026: { year: 2026, month: 2, day: 17 },
  2027: { year: 2027, month: 2, day: 6 },
  2028: { year: 2028, month: 1, day: 26 },
  2029: { year: 2029, month: 2, day: 13 },
  2030: { year: 2030, month: 2, day: 3 },
  2031: { year: 2031, month: 1, day: 23 },
};

function addMonths(monthPoint: MonthPoint, offset: number): MonthPoint {
  const zeroBasedMonthIndex = monthPoint.year * 12 + (monthPoint.month - 1) + offset;
  return {
    year: Math.floor(zeroBasedMonthIndex / 12),
    month: (zeroBasedMonthIndex % 12) + 1,
  };
}

function buildMilestoneCards(taskResults: TaskResultRow[], projectById: Map<string, ProjectRow>) {
  const grouped = new Map<string, { projectId: string; name: string; milestone: Milestone; rows: TaskResultRow[]; project: ProjectRow }>();
  const taskNamesByProject = new Map<string, Map<number, string>>();

  for (const row of taskResults) {
    const taskNames = taskNamesByProject.get(row.projectId) ?? new Map<number, string>();
    taskNames.set(row.taskNo, row.taskName);
    taskNamesByProject.set(row.projectId, taskNames);

    const project = projectById.get(row.projectId);
    const milestone = normalizeMilestone(row.milestoneType, row.taskNo);

    if (!project || !milestone) {
      continue;
    }

    const key = `${row.projectId}:${milestone}`;
    const existing = grouped.get(key);

    if (existing) {
      existing.rows.push(row);
    } else {
      grouped.set(key, {
        projectId: row.projectId,
        name: project.projectName,
        milestone,
        rows: [row],
        project,
      });
    }
  }

  return Array.from(grouped.values())
    .map((group): ProjectCard | null => {
      const milestoneRows = milestoneRowsForCard(group.rows, group.milestone);
      const planningRows = milestoneRows.map(planningMilestoneDateSource);
      const plannedDate = getPlanningMilestoneDueDate({
        rows: planningRows,
        fallbackDate: group.project.plannedLaunchDate,
      });
      const completedDate = completedMilestoneDateForPlanning(milestoneRows);
      const planningMonthDate = completedDate ?? plannedDate;
      const plannedMonth = planningMonthDate ? formatMonthLabel(dateToMonthPoint(planningMonthDate)) : null;
      const riskLevel = getPlanningMilestoneStatus({
        dueDate: plannedDate,
        completedDate,
        calculatedFinishDate: maxDate(planningRows.map((row) => row.calculatedFinishDate)),
        today: new Date(),
      });
      const completedMonth = completedDate ? formatMonthLabel(dateToMonthPoint(completedDate)) : null;
      const forecastMonth = completedMonth ?? maxDateMonth(milestoneRows.map(displayDateForForecastView));
      const month = plannedMonth ?? forecastMonth;

      if (!month) {
        return null;
      }

      return {
        id: `${group.projectId}:${group.milestone}`,
        projectId: group.projectId,
        name: group.name,
        month,
        plannedMonth: plannedMonth ?? month,
        forecastMonth: forecastMonth ?? month,
        milestone: group.milestone,
        riskLevel,
        delayReasons:
          riskLevel === "delay"
            ? buildMilestoneDelayReasons(milestoneRows, taskNamesByProject.get(group.projectId) ?? new Map())
            : [],
      };
    })
    .filter(isProjectCard)
    .sort((a, b) => {
      const monthOrder = compareMonthLabel(a.plannedMonth ?? a.month, b.plannedMonth ?? b.month);
      if (monthOrder !== 0) return monthOrder;

      const milestoneOrder = milestones.indexOf(a.milestone) - milestones.indexOf(b.milestone);
      if (milestoneOrder !== 0) return milestoneOrder;

      return a.name.localeCompare(b.name, "zh-CN");
    });
}

function buildMilestoneDelayReasons(
  rows: TaskResultRow[],
  taskNamesByNo: Map<number, string>,
): ProjectCardDelayReason[] {
  const candidates = rows
    .filter((row) => isActiveScheduleMilestoneTask(row) && !isCompletedScheduleMilestoneTask(row))
    .map((row) => {
      const raw = rawTaskResult(row.rawResult);
      const isBlockingLaunch = rawBoolean(raw.isBlockingLaunch) === true;
      const originalDeadlineRiskDays = rawNumber(raw.deadlineRiskDays);
      const currentDeadlineRiskDays = rawNumber(raw.currentDeadlineRiskDays);
      const deadlineBasis = Number(originalDeadlineRiskDays ?? 0) > 0 ? "original" : Number(currentDeadlineRiskDays ?? 0) > 0 ? "current" : null;
      const deadlineRiskDays = deadlineBasis === "original" ? originalDeadlineRiskDays : deadlineBasis === "current" ? currentDeadlineRiskDays : null;
      const planDeltaDays = rawNumber(raw.planDeltaDays) ?? row.delayDays;
      const structuredPredecessorTaskNos = parseTaskNos(raw.missingActualPredecessorIds, raw.missingPredecessorIds);
      const predecessorTaskNos = (
        structuredPredecessorTaskNos.length > 0 ? structuredPredecessorTaskNos : parseHashTaskNos(row.blockingPredecessorNames)
      ).filter((taskNo) => taskNo !== row.taskNo);
      const predecessors = predecessorTaskNos.map((taskNo) => ({
        taskNo,
        taskName: taskNamesByNo.get(taskNo) ?? `任务 #${taskNo}`,
      }));
      const calculatedFinishDate = rawDateText(raw.calculatedFinishDate) ?? formatDate(row.forecastFinishDate, "");
      const latestFinishDate =
        deadlineBasis === "current"
          ? rawDateText(raw.currentLatestFinishDate)
          : rawDateText(raw.latestFinishDate) ?? rawDateText(raw.originalLatestFinishDate);
      const impactStatus = rawText(raw.impactStatus) ?? undefined;

      return {
        row,
        isBlockingLaunch,
        deadlineRiskDays,
        deadlineBasis,
        blocksCurrentLaunch: Number(currentDeadlineRiskDays ?? 0) > 0,
        planDeltaDays,
        predecessors,
        calculatedFinishDate: calculatedFinishDate || undefined,
        latestFinishDate: latestFinishDate ?? undefined,
        impactStatus,
      };
    })
    .filter((candidate) => {
      return (
        candidate.isBlockingLaunch ||
        Number(candidate.deadlineRiskDays ?? 0) > 0 ||
        Number(candidate.planDeltaDays ?? 0) > 0 ||
        candidate.predecessors.length > 0 ||
        toRiskLevel(candidate.row.riskLevel) === "risk" ||
        toRiskLevel(candidate.row.riskLevel) === "delay"
      );
    })
    .sort((a, b) => {
      if (a.isBlockingLaunch !== b.isBlockingLaunch) return a.isBlockingLaunch ? -1 : 1;
      const deadlineDifference = Number(b.deadlineRiskDays ?? 0) - Number(a.deadlineRiskDays ?? 0);
      if (deadlineDifference !== 0) return deadlineDifference;
      const planDifference = Number(b.planDeltaDays ?? 0) - Number(a.planDeltaDays ?? 0);
      if (planDifference !== 0) return planDifference;
      return String(b.calculatedFinishDate ?? "").localeCompare(String(a.calculatedFinishDate ?? ""));
    });

  if (candidates.length === 0) {
    const fallbackRow = rows
      .filter((row) => isActiveScheduleMilestoneTask(row) && !isCompletedScheduleMilestoneTask(row))
      .map((row) => ({ row, raw: rawTaskResult(row.rawResult) }))
      .sort((a, b) => {
        return String(rawDateText(b.raw.calculatedFinishDate) ?? "").localeCompare(
          String(rawDateText(a.raw.calculatedFinishDate) ?? ""),
        );
      })[0];

    if (fallbackRow) {
      candidates.push({
        row: fallbackRow.row,
        isBlockingLaunch: false,
        deadlineRiskDays: null,
        deadlineBasis: null,
        blocksCurrentLaunch: false,
        planDeltaDays: fallbackRow.row.delayDays,
        predecessors: [],
        calculatedFinishDate: rawDateText(fallbackRow.raw.calculatedFinishDate) ?? undefined,
        latestFinishDate:
          rawDateText(fallbackRow.raw.latestFinishDate) ?? rawDateText(fallbackRow.raw.currentLatestFinishDate) ?? undefined,
        impactStatus: rawText(fallbackRow.raw.impactStatus) ?? undefined,
      });
    }
  }

  return candidates.slice(0, 3).map((candidate) => {
    const delayDays = positiveDelayDays(candidate.deadlineRiskDays, candidate.planDeltaDays);
    const messageParts: string[] = [];

    if (candidate.predecessors.length > 0) {
      messageParts.push(`等待 ${candidate.predecessors.map((item) => `#${item.taskNo} ${item.taskName}`).join("、")}`);
    }

    if (delayDays) {
      messageParts.push(
        candidate.deadlineRiskDays && candidate.deadlineRiskDays > 0
          ? candidate.deadlineBasis === "current"
            ? `预计超过当前最晚完成日 ${delayDays} 天`
            : `预计超过原计划最晚完成日 ${delayDays} 天`
          : `较原计划任务完成日晚 ${delayDays} 天`,
      );
    } else if (candidate.isBlockingLaunch) {
      messageParts.push("当前正在决定项目最终上线时间");
    } else {
      messageParts.push(candidate.row.riskMessage ?? "当前预测完成时间已晚于该里程碑目标");
    }

    return {
      taskNo: candidate.row.taskNo,
      taskName: candidate.row.taskName,
      message: messageParts.join("；"),
      calculatedFinishDate: candidate.calculatedFinishDate,
      latestFinishDate: candidate.latestFinishDate,
      latestFinishLabel: candidate.deadlineBasis === "current" ? "当前最晚完成" : "原计划最晚完成",
      delayDays,
      impactStatus: candidate.impactStatus,
      isBlockingLaunch: candidate.isBlockingLaunch,
      blocksCurrentLaunch: candidate.blocksCurrentLaunch,
      predecessors: candidate.predecessors,
    };
  });
}

function positiveDelayDays(...values: Array<number | null | undefined>): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && value > 0) {
      return value;
    }
  }

  return undefined;
}

function parseTaskNos(...values: unknown[]) {
  const taskNos = new Set<number>();

  for (const value of values) {
    const text = jsonText(value);
    if (!text) continue;

    for (const match of text.matchAll(/#?(\d{1,3})/g)) {
      const taskNo = Number(match[1]);
      if (Number.isInteger(taskNo) && taskNo > 0 && taskNo <= 31) {
        taskNos.add(taskNo);
      }
    }
  }

  return Array.from(taskNos);
}

function parseHashTaskNos(value: unknown) {
  const text = jsonText(value);
  if (!text) {
    return [];
  }

  const taskNos = new Set<number>();
  for (const match of text.matchAll(/#(\d{1,2})/g)) {
    const taskNo = Number(match[1]);
    if (taskNo > 0 && taskNo <= 31) {
      taskNos.add(taskNo);
    }
  }

  return Array.from(taskNos);
}

function normalizeMilestone(value: string, taskNo: number): Milestone | null {
  if (isKnownMilestone(value)) {
    return value;
  }

  return milestoneByTaskNo(taskNo);
}

function milestoneRowsForCard(rows: TaskResultRow[], milestone: Milestone) {
  if (rows.some((row) => row.taskNo >= 7 && row.taskNo <= 10)) {
    return rows.filter((row) => !isDisplayOnlySideTaskNo(row.taskNo));
  }

  if (milestone !== "红蜡里程碑") {
    return rows;
  }

  return rows.filter((row) => row.taskNo !== 18);
}

function planningMilestoneDateSource(row: TaskResultRow) {
  const raw = rawTaskResult(row.rawResult);

  return {
    taskNo: row.taskNo,
    latestFinishDate: dateFromRawValue(raw.latestFinishDate),
    actualFinishDate: dateFromRawValue(raw.actualFinishDate),
    inferredCompletionDate: dateFromRawValue(raw.inferredCompletionDate),
    calculatedFinishDate: dateFromRawValue(raw.calculatedFinishDate) ?? row.forecastFinishDate,
  };
}

function displayDateForForecastView(row: TaskResultRow) {
  if (isCompletedScheduleMilestoneTask(row)) {
    return completionDateForRow(row) ?? row.forecastFinishDate ?? row.expectedFinishDate ?? row.plannedFinishDate;
  }

  return row.forecastFinishDate ?? row.expectedFinishDate ?? row.plannedFinishDate;
}

function completedMilestoneDateForPlanning(rows: TaskResultRow[]) {
  if (rows.length === 0 || rows.some((row) => !isCompletedScheduleMilestoneTask(row))) {
    return null;
  }

  return maxDate(
    rows.map((row) => {
      const raw = rawTaskResult(row.rawResult);
      return dateFromRawValue(raw.actualFinishDate) ?? dateFromRawValue(raw.inferredCompletionDate);
    }),
  );
}

function completionDateForRow(row: TaskResultRow) {
  const raw = rawTaskResult(row.rawResult);
  return (
    dateFromRawValue(raw.actualFinishDate) ??
    dateFromRawValue(raw.inferredCompletionDate) ??
    row.forecastFinishDate ??
    row.expectedFinishDate ??
    row.plannedFinishDate
  );
}

function rawTaskResult(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function rawText(value: unknown) {
  if (typeof value === "string") {
    const text = value.trim();
    return text || null;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return null;
}

function rawNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function rawBoolean(value: unknown) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    if (value === "true" || value === "是") return true;
    if (value === "false" || value === "否") return false;
  }

  return null;
}

function booleanLabel(value: boolean | null) {
  return value ? "是" : "否";
}

function rawDateText(value: unknown) {
  const date = dateFromRawValue(value);
  return date ? formatDate(date, "") : null;
}

function jsonText(value: unknown) {
  if (!value) {
    return null;
  }

  if (Array.isArray(value)) {
    return value.map(String).join(",");
  }

  if (typeof value === "string") {
    return value;
  }

  return JSON.stringify(value);
}

function dateFromRawValue(value: unknown) {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
}

function toRiskLevel(value: string | null | undefined): RiskLevel {
  if (!value) {
    return "normal";
  }

  return riskMap[value] ?? "normal";
}

function isProjectCard(card: ProjectCard | null): card is ProjectCard {
  return card !== null;
}

function isFinishedRiskLevel(riskLevel: RiskLevel) {
  return riskLevel === "done" || riskLevel === "doneLate";
}

function maxDateMonth(values: Array<Date | null | undefined>) {
  const latest = maxDate(values);
  if (!latest) {
    return null;
  }

  return formatMonthLabel(dateToMonthPoint(latest));
}

function isDate(value: Date | null | undefined): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

function maxDate(values: Array<Date | null | undefined>) {
  const dates = values.filter(isDate);
  if (dates.length === 0) {
    return null;
  }

  return dates.reduce((max, date) => (date.getTime() > max.getTime() ? date : max));
}

function buildMonthTimeline(cards: ProjectCard[], today = new Date()) {
  const cardMonths = cards
    .flatMap((card) => [parseMonthLabel(card.plannedMonth ?? card.month), parseMonthLabel(card.forecastMonth ?? card.month)])
    .filter(isMonthPoint);

  if (cardMonths.length === 0) {
    return { months: [], initialMonth: undefined };
  }

  const earliestMonth = minMonth(cardMonths);
  const latestMonth = maxMonth(cardMonths);

  if (!earliestMonth || !latestMonth) {
    return { months: [], initialMonth: undefined };
  }

  const months = monthsBetween(earliestMonth, latestMonth).map(formatMonthLabel);
  const currentMonth = { year: today.getFullYear(), month: today.getMonth() + 1 };
  const unfinishedPlannedMonths = cards
    .filter((card) => !isFinishedRiskLevel(card.riskLevel))
    .map((card) => parseMonthLabel(card.plannedMonth ?? card.month))
    .filter(isMonthPoint);
  const earliestUnfinishedBeforeCurrent = minMonth(
    unfinishedPlannedMonths.filter((month) => compareMonthPoint(month, currentMonth) < 0),
  );
  const firstCurrentOrFuture = minMonth(cardMonths.filter((month) => compareMonthPoint(month, currentMonth) >= 0));
  const initialMonth = earliestUnfinishedBeforeCurrent ?? currentMonthInRange(currentMonth, earliestMonth, latestMonth) ?? firstCurrentOrFuture ?? earliestMonth;

  return {
    months,
    initialMonth: formatMonthLabel(initialMonth),
  };
}

function currentMonthInRange(currentMonth: MonthPoint, earliestMonth: MonthPoint, latestMonth: MonthPoint) {
  if (compareMonthPoint(currentMonth, earliestMonth) < 0 || compareMonthPoint(currentMonth, latestMonth) > 0) {
    return null;
  }

  return currentMonth;
}

function parseMonthLabel(label: string | undefined, shortLabelYear = new Date().getFullYear()): MonthPoint | null {
  if (!label) {
    return null;
  }

  const fullYearMonth = label.match(/^(\d{4})年(\d{1,2})月$/);
  if (fullYearMonth) {
    return { year: Number(fullYearMonth[1]), month: Number(fullYearMonth[2]) };
  }

  const shortYearMonth = label.match(/^(\d{2})年(\d{1,2})月$/);
  if (shortYearMonth) {
    return { year: 2000 + Number(shortYearMonth[1]), month: Number(shortYearMonth[2]) };
  }

  const currentYearMonth = label.match(/^(\d{1,2})月$/);
  if (currentYearMonth) {
    return { year: shortLabelYear, month: Number(currentYearMonth[1]) };
  }

  return null;
}

function isMonthPoint(month: MonthPoint | null): month is MonthPoint {
  return month !== null;
}

function formatMonthLabel(month: MonthPoint) {
  return `${String(month.year).slice(-2)}年${month.month}月`;
}

function dateToMonthPoint(date: Date): MonthPoint {
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
}

function compareMonthLabel(a: string, b: string) {
  return monthSortValue(a) - monthSortValue(b);
}

function monthSortValue(label: string) {
  const month = parseMonthLabel(label);
  return month ? toMonthIndex(month) : Number.MAX_SAFE_INTEGER;
}

function minMonth(months: MonthPoint[]) {
  if (months.length === 0) {
    return null;
  }

  return months.reduce((min, month) => (compareMonthPoint(month, min) < 0 ? month : min));
}

function maxMonth(months: MonthPoint[]) {
  if (months.length === 0) {
    return null;
  }

  return months.reduce((max, month) => (compareMonthPoint(month, max) > 0 ? month : max));
}

function compareMonthPoint(a: MonthPoint, b: MonthPoint) {
  return toMonthIndex(a) - toMonthIndex(b);
}

function toMonthIndex(month: MonthPoint) {
  return month.year * 12 + month.month;
}

function monthsBetween(start: MonthPoint, end: MonthPoint) {
  const months: MonthPoint[] = [];
  let year = start.year;
  let month = start.month;

  while (year < end.year || (year === end.year && month <= end.month)) {
    months.push({ year, month });
    month += 1;

    if (month > 12) {
      year += 1;
      month = 1;
    }
  }

  return months;
}

function formatDate(value: Date | string | null | undefined, fallback = "待测算") {
  if (!value) {
    return fallback;
  }

  const date = typeof value === "string" ? new Date(value) : value;

  if (Number.isNaN(date.getTime())) {
    return fallback;
  }

  return date.toISOString().slice(0, 10);
}

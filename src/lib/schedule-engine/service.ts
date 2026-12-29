import { prisma } from "@/lib/db/prisma";
import { officialScheduleRunWhere } from "@/lib/schedule-engine/official-runs";
import { persistScheduleAnalysis, persistScheduleAnalysisWithTx } from "@/lib/schedule-engine/adapters";
import type {
  ScheduleAnalyzeOptions,
  ScheduleEnginePayload,
  ScheduleEnginePort,
  ScheduleEngineResultStore,
} from "@/lib/schedule-engine/port";
import { loadProjectAnalysisV5InputFromDatabase } from "@/lib/schedule-engine/project-analysis-v5-input";
import { createProjectAnalysisV5ScheduleEnginePort } from "@/lib/schedule-engine/project-analysis-v5-port";

export const projectAnalysisV5ScheduleEnginePort: ScheduleEnginePort = createProjectAnalysisV5ScheduleEnginePort({
  loadInput: loadProjectAnalysisV5InputFromDatabase,
});

export const defaultScheduleEnginePort = projectAnalysisV5ScheduleEnginePort;

export const prismaScheduleEngineResultStore: ScheduleEngineResultStore = {
  persistAnalysis: persistScheduleAnalysis,
};

type ScheduleEngineServiceDeps = {
  engine?: ScheduleEnginePort;
  resultStore?: ScheduleEngineResultStore;
};

export async function runAndPersistScheduleAnalysis(
  scheduleRunId: string,
  options: ScheduleAnalyzeOptions = {},
  deps: ScheduleEngineServiceDeps = {},
) {
  const engine = deps.engine ?? defaultScheduleEnginePort;
  const resultStore = deps.resultStore ?? prismaScheduleEngineResultStore;
  const payload = await engine.runAnalysis(options);

  await resultStore.persistAnalysis(scheduleRunId, payload);

  return {
    engineName: engine.engineName,
    engineVersion: engine.engineVersion,
    payload,
  };
}

// Serialize publication across processes. Read inputs only after obtaining the lock,
// so a slower, older calculation cannot replace newer cards. Failure rolls back the batch.
export async function publishOfficialSchedule(scheduleRunId: string, today?: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(512760, 1)`;
    const engine = createProjectAnalysisV5ScheduleEnginePort({
      loadInput: (options) => loadProjectAnalysisV5InputFromDatabase(options, tx),
    });
    const payload = await engine.runAnalysis({ today });
    await persistScheduleAnalysisWithTx(tx, scheduleRunId, payload);
    const latest = await tx.scheduleRun.findFirst({
      where: officialScheduleRunWhere(),
      orderBy: { calculatedAt: "desc" },
      select: { calculatedAt: true },
    });
    await tx.scheduleRun.update({
      where: { id: scheduleRunId },
      data: {
        runStatus: "成功",
        calculatedAt: new Date(Math.max(Date.now(), (latest?.calculatedAt.getTime() ?? 0) + 1)),
        scriptName: engine.engineName,
        scriptVersion: engine.engineVersion,
      },
    });
    return payload;
  }, { maxWait: 10_000, timeout: 90_000 });
}

export async function persistScheduleEngineResult(
  scheduleRunId: string,
  payload: ScheduleEnginePayload,
  deps: Pick<ScheduleEngineServiceDeps, "resultStore"> = {},
) {
  const resultStore = deps.resultStore ?? prismaScheduleEngineResultStore;
  await resultStore.persistAnalysis(scheduleRunId, payload);
}

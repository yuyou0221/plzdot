import { ScheduleWorkbench } from "@/components/schedule/schedule-workbench";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { getScheduleWorkbenchData } from "@/lib/schedule-repository";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const currentUser = await requireCurrentUser("/");
  const data = await getScheduleWorkbenchData({ includeTaskRows: false, includeProjectDetails: false });

  return <ScheduleWorkbench currentUser={currentUser} data={data} initialImportOpen={(await searchParams).view === "project-entry"} />;
}

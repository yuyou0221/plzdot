import { ModelingScheduleBoard } from "@/components/modeling/modeling-schedule-board";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { getModelingScheduleData } from "@/lib/modeling-schedule-repository";

export const dynamic = "force-dynamic";

export default async function ModelingPage({ searchParams }: { searchParams: Promise<{ style?: string }> }) {
  const currentUser = await requireCurrentUser("/modeling");
  const data = await getModelingScheduleData();

  return <ModelingScheduleBoard initialStyle={(await searchParams).style} currentUser={currentUser} data={data} />;
}

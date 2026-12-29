import { PlatformRail } from "@/components/layout/platform-rail";
import { redirect } from "next/navigation";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { canEditOperations } from "@/lib/auth/permissions";
import { listMaintenanceProjects } from "@/lib/project-maintenance";
import { ProjectEditor } from "./project-editor";

export const dynamic = "force-dynamic";

export default async function Projects({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const user = await requireCurrentUser("/projects");
  if (!canEditOperations(user)) redirect("/");
  return <div className="platform projects"><PlatformRail path="/projects" user={user} /><ProjectEditor rows={await listMaintenanceProjects()} initialId={(await searchParams).id} /></div>;
}

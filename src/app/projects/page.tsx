import { redirect } from "next/navigation";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { canEditOperations } from "@/lib/auth/permissions";
import { listMaintenanceProjects } from "@/lib/project-maintenance";
import { ProjectEditor } from "./project-editor";

export const dynamic = "force-dynamic";

export default async function Projects({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const user = await requireCurrentUser("/projects");
  if (!canEditOperations(user)) redirect("/");
  return <ProjectEditor rows={await listMaintenanceProjects()} initialId={(await searchParams).id} />;
}

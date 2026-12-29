import { FollowProvider } from "@/components/product-guide/follow-ups";
import { followUpInfo } from "@/lib/guide-followups";
import { ProductGuidePrototype } from "@/components/product-guide/product-guide-prototype";
import { requireCurrentUser } from "@/lib/auth/current-user";
import { getProductGuidePrototypeData } from "@/lib/product-guide-prototype-data";

export const dynamic = "force-dynamic";

export default async function ProductGuidePage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const follow = (await searchParams).view === "follow";
  const [currentUser, scheduleData] = await Promise.all([
    requireCurrentUser(follow ? "/product-guide?view=follow" : "/product-guide"),
    getProductGuidePrototypeData(),
  ]);

  return (
    <FollowProvider info={await followUpInfo(currentUser)} user={currentUser}>
      <ProductGuidePrototype
        currentUser={currentUser}
        currentUserId={currentUser.id}
        currentUserName={currentUser.name}
        currentUserRole={currentUser.authRole}
        scheduleData={scheduleData}
        initialFollow={follow}
        formal
      />
    </FollowProvider>
  );
}

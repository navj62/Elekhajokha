import { Suspense } from "react";
import SubscriptionGuard from "@/components/SubscriptionGuard";
import { Skeleton } from "@/components/ui/Skeleton";
import ImportFlow from "@/components/import/ImportFlow";

export default async function ImportFlowPage({ params }: { params: Promise<{ importId: string }> }) {
  const { importId } = await params;
  return (
    <SubscriptionGuard>
      <Suspense fallback={<Skeleton className="mx-auto mt-4 h-56 w-full max-w-[900px] rounded-[24px]" />}>
        <ImportFlow importId={importId} />
      </Suspense>
    </SubscriptionGuard>
  );
}

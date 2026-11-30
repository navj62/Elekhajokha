import SubscriptionGuard from "@/components/SubscriptionGuard";
import ImportHome from "@/components/import/ImportHome";

export default function ImportPage() {
  return (
    <SubscriptionGuard>
      <ImportHome />
    </SubscriptionGuard>
  );
}

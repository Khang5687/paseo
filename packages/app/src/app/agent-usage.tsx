import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { UsageStoreScreen } from "@/usage-store/usage-store-screen";

export default function AgentUsageRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <UsageStoreScreen />
    </HostRouteBootstrapBoundary>
  );
}

import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { SpendScreen } from "@/spend/spend-screen";

export default function SpendRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <SpendScreen />
    </HostRouteBootstrapBoundary>
  );
}

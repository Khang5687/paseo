import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { BoardScreen } from "@/control-board/board-screen";

export default function BoardRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <BoardScreen />
    </HostRouteBootstrapBoundary>
  );
}

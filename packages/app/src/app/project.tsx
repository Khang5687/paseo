import { useLocalSearchParams } from "expo-router";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { ProjectPageScreen } from "@/project-page/screen";

export default function ProjectPageRoute() {
  const params = useLocalSearchParams<{ key?: string | string[] }>();
  const viewKey = Array.isArray(params.key) ? (params.key[0] ?? "") : (params.key ?? "");
  return (
    <HostRouteBootstrapBoundary>
      <ProjectPageScreen viewKey={viewKey} />
    </HostRouteBootstrapBoundary>
  );
}

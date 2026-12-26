import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { ProjectEditSheet, type ProjectEditTarget } from "@/components/project-edit-sheet";
import { useToast } from "@/contexts/toast-context";
import { useProjects } from "@/hooks/use-projects";
import type { ProjectEditFormSnapshot } from "@/projects/edit-form";
import { useProjectIcons } from "@/projects/icons";
import { createProjectIconTarget, type ProjectIconTarget } from "@/projects/icon-target";
import type { WorkspaceStructureHostPlacement } from "@/projects/workspace-structure";
import { selectHostFeature, useHostFeatureMap } from "@/runtime/host-features";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";

/** What a project menu knows about the project whose icon it changes. */
export interface ChangeIconProject {
  viewKey: string;
  projectName: string;
  hosts: readonly WorkspaceStructureHostPlacement[];
}

interface ChangeIconRequest {
  project: ChangeIconProject;
  /** The hosts the save writes to, in the project's host order. */
  serverIds: readonly string[];
  /** A new editor per open, seeded from the project as it stands then. */
  session: number;
}

interface ChangeProjectIconState {
  request: ChangeIconRequest | null;
  visible: boolean;
  open: (project: ChangeIconProject, serverIds: readonly string[]) => void;
  close: () => void;
}

/** The Change icon editor. Not stored: it opens from a project menu each time. */
const useChangeProjectIconStore = create<ChangeProjectIconState>()((set) => ({
  request: null,
  visible: false,
  open: (project, serverIds) =>
    set((state) => ({
      request: { project, serverIds, session: (state.request?.session ?? 0) + 1 },
      visible: true,
    })),
  close: () => set({ visible: false }),
}));

function isEditableHost(serverId: string): boolean {
  return (
    selectHostFeature(useSessionStore.getState(), serverId, "projectCustomIcon") &&
    isHostRuntimeConnected(getHostRuntimeStore().getSnapshot(serverId))
  );
}

/**
 * Whether a project menu shows Change icon: some host of the project can store a custom icon.
 * Whether that host is connected is checked when the row is chosen.
 */
export function useCanChangeProjectIcon(project: ChangeIconProject): boolean {
  const serverIds = useMemo(() => project.hosts.map((host) => host.serverId), [project.hosts]);
  const supportByServerId = useHostFeatureMap(serverIds, "projectCustomIcon");
  return serverIds.some((serverId) => supportByServerId.get(serverId));
}

/**
 * Opens the project editor for a project in the sidebar. A save writes to every connected host
 * of the project, because the sidebar shows the first icon it finds across the project's hosts.
 */
export function useOpenChangeProjectIcon(project: ChangeIconProject): () => void {
  const { t } = useTranslation();
  const toast = useToast();
  const open = useChangeProjectIconStore((state) => state.open);
  return useCallback(() => {
    const serverIds = project.hosts
      .map((host) => host.serverId)
      .filter((serverId) => isEditableHost(serverId));
    if (serverIds.length === 0) {
      toast.error(t("sidebar.project.actions.changeIconNoHost"));
      return;
    }
    open(project, serverIds);
  }, [open, project, t, toast]);
}

/** Mounted once beside the sidebar; renders the editor a project menu asked for. */
export function ProjectChangeIconSheetHost() {
  const request = useChangeProjectIconStore((state) => state.request);
  const visible = useChangeProjectIconStore((state) => state.visible);
  const close = useChangeProjectIconStore((state) => state.close);
  if (!request) return null;
  return (
    <ChangeIconSheet key={request.session} request={request} visible={visible} onClose={close} />
  );
}

function ChangeIconSheet({
  request,
  visible,
  onClose,
}: {
  request: ChangeIconRequest;
  visible: boolean;
  onClose: () => void;
}) {
  const { project, serverIds } = request;
  const { projects } = useProjects();
  const editHosts = useMemo(
    () => project.hosts.filter((host) => serverIds.includes(host.serverId)),
    [project.hosts, serverIds],
  );
  const targets = useMemo<ProjectEditTarget[]>(
    () =>
      editHosts.flatMap((host) => {
        const client = getHostRuntimeStore().getSnapshot(host.serverId)?.client;
        return client ? [{ projectId: host.projectId, client }] : [];
      }),
    [editHosts],
  );
  const iconTargets = useMemo(
    () =>
      project.hosts.flatMap((host): ProjectIconTarget[] => {
        const target = createProjectIconTarget({
          projectViewKey: project.viewKey,
          placement: host,
        });
        return target ? [target] : [];
      }),
    [project.hosts, project.viewKey],
  );
  const currentIconDataUri =
    useProjectIcons({ projects: iconTargets }).get(project.viewKey) ?? null;
  const primary = editHosts[0];
  const primaryEntry = useMemo(
    () =>
      projects
        .flatMap((summary) => summary.hosts)
        .find(
          (entry) => entry.serverId === primary?.serverId && entry.projectId === primary.projectId,
        ),
    [primary, projects],
  );
  const snapshot = useMemo<ProjectEditFormSnapshot>(
    () => ({
      projectName: project.projectName,
      projectCustomName: primaryEntry?.projectCustomName ?? null,
      hasCustomIcon: editHosts.some((host) => (host.customIconRevision ?? null) !== null),
      currentIconDataUri,
    }),
    [currentIconDataUri, editHosts, primaryEntry?.projectCustomName, project.projectName],
  );

  return (
    <ProjectEditSheet
      visible={visible}
      onClose={onClose}
      targets={targets}
      projectViewKey={project.viewKey}
      supportsCustomIcon
      snapshot={snapshot}
    />
  );
}

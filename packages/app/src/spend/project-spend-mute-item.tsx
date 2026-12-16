import { useCallback, useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { MenuCheckboxItem } from "@/components/ui/menu";
import { useToast } from "@/contexts/toast-context";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { selectHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { WorkspaceStructureHostPlacement } from "@/projects/workspace-structure";

export interface SpendMuteProject {
  viewKey: string;
  projectName: string;
  hosts: readonly WorkspaceStructureHostPlacement[];
}

/** The list with `projectId` in or out, without duplicates. */
export function toggleMutedProject(
  muted: readonly string[],
  projectId: string,
  mute: boolean,
): string[] {
  const rest = muted.filter((id) => id !== projectId);
  return mute ? [...rest, projectId] : rest;
}

/**
 * "Mute spend warning" in a project's menus (owner decision Q289): the host sends no spend
 * warning for this project's chats. Saved in each host's daemon config, beside the amount and
 * window. Hidden when no host of the project has `features.spend`.
 */
export function ProjectSpendMuteItem({
  project,
}: {
  project: SpendMuteProject;
}): ReactElement | null {
  const supported = useSessionStore((state) =>
    project.hosts.map((host) => selectHostFeature(state, host.serverId, "spend")).join(),
  );
  const hosts = useMemo(() => {
    const flags = supported.split(",");
    return project.hosts.filter((_, index) => flags[index] === "true");
  }, [project.hosts, supported]);
  if (hosts.length === 0) return null;
  return <ProjectSpendMuteCheckbox project={project} hosts={hosts} />;
}

function ProjectSpendMuteCheckbox({
  project,
  hosts,
}: {
  project: SpendMuteProject;
  hosts: readonly WorkspaceStructureHostPlacement[];
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  // The first host stands for the project; a toggle writes every host that has it.
  const first = hosts[0]!;
  const { config, patchConfig } = useDaemonConfig(first.serverId);
  const muted = config?.spendWarning?.mutedProjectIds?.includes(first.projectId) === true;

  const handleToggle = useCallback(() => {
    const mute = !muted;
    void Promise.all(
      hosts.map(async (host) => {
        if (host.serverId === first.serverId) {
          const current = config?.spendWarning?.mutedProjectIds ?? [];
          await patchConfig({
            spendWarning: { mutedProjectIds: toggleMutedProject(current, host.projectId, mute) },
          });
          return;
        }
        const client = getHostRuntimeStore().getClient(host.serverId);
        if (!client) throw new Error(t("sidebar.project.toasts.hostDisconnected"));
        const { config: hostConfig } = await client.getDaemonConfig();
        const current = hostConfig.spendWarning?.mutedProjectIds ?? [];
        await client.patchDaemonConfig({
          spendWarning: { mutedProjectIds: toggleMutedProject(current, host.projectId, mute) },
        });
      }),
    ).then(
      () =>
        toast.show(
          mute
            ? t("spend.mute.muted", { name: project.projectName })
            : t("spend.mute.unmuted", { name: project.projectName }),
        ),
      () => toast.error(t("spend.mute.failed", { name: project.projectName })),
    );
  }, [config, first.serverId, hosts, muted, patchConfig, project.projectName, t, toast]);

  return (
    <MenuCheckboxItem
      checked={muted}
      onToggle={handleToggle}
      testID={`sidebar-project-menu-spend-mute-${project.viewKey}`}
    >
      {t("spend.mute.label")}
    </MenuCheckboxItem>
  );
}

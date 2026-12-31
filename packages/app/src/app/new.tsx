import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import {
  ComposerEditingScope,
  WorkspaceComposerEditingSessionsProvider,
} from "@/composer/editing-session";
import { NewWorkspaceScreen } from "@/screens/new-workspace-screen";
import {
  encodePickedProject,
  moveDraftToProject,
  parsePickedProject,
  type PickedProject,
} from "@/screens/new-workspace/picked-project";
import { buildNewWorkspaceDraftKey } from "@/stores/draft-keys";

/** New workspace drafts share one editing-session home, keyed like a tab by draft. */
const NEW_WORKSPACE_SESSIONS_KEY = "new-workspace";

/** An address can name a value twice, which gives a list: that counts as no value. */
function textParam(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default function NewWorkspaceRoute() {
  const params = useLocalSearchParams<{
    serverId?: string;
    dir?: string;
    name?: string;
    projectId?: string;
    draftId?: string;
    draftKey?: string;
    noProject?: string;
    picked?: string;
    launch?: string;
  }>();
  const router = useRouter();
  const serverId = textParam(params.serverId) ?? "";
  const sourceDirectory = textParam(params.dir);
  const displayName = textParam(params.name);
  const projectId = textParam(params.projectId);
  const draftId = textParam(params.draftId);
  const routeDraftKey = textParam(params.draftKey);
  const noProject = params.noProject === "1";
  const launch = textParam(params.launch);
  // Picking a project writes it into this address, which keeps the form. A project's "+" opens an
  // address without a pick, for a form of that project again. "New workspace" names no project, so
  // the form on screen stays as it is.
  const namesProject = Boolean(
    sourceDirectory || projectId || draftId || routeDraftKey || noProject,
  );
  const pickedParam = textParam(params.picked);
  const [form, setForm] = useState({ picked: pickedParam, opened: 0 });
  const picked = pickedParam ?? (namesProject ? undefined : form.picked);
  if (form.picked !== picked) {
    setForm({ picked, opened: picked ? form.opened : form.opened + 1 });
  }
  const pickedProject = useMemo(() => parsePickedProject(picked), [picked]);
  const screenKey = JSON.stringify([
    serverId,
    sourceDirectory ?? null,
    displayName ?? null,
    projectId ?? null,
    draftId ?? null,
    routeDraftKey ?? null,
    noProject,
    form.opened,
    launch ?? null,
  ]);

  // The shell remounts this route when the viewport crosses the compact breakpoint;
  // the draft's editing session (fullscreen, retained caret) lives above the shell.
  const draftKey = pickedProject
    ? buildNewWorkspaceDraftKey(pickedProject)
    : (routeDraftKey ??
      buildNewWorkspaceDraftKey({ draftId, serverId, sourceDirectory, projectId }));
  const sessionTabIds = useMemo(() => [draftKey], [draftKey]);
  const handlePickProject = useCallback(
    (project: PickedProject) => {
      if (!moveDraftToProject({ from: draftKey, project })) return;
      router.setParams({ picked: encodePickedProject(project) });
    },
    [draftKey, router],
  );

  return (
    <HostRouteBootstrapBoundary>
      <WorkspaceComposerEditingSessionsProvider
        workspaceKey={NEW_WORKSPACE_SESSIONS_KEY}
        tabIds={sessionTabIds}
      >
        <ComposerEditingScope tabId={draftKey} targetKey={draftKey}>
          <NewWorkspaceScreen
            key={screenKey}
            serverId={serverId}
            sourceDirectory={sourceDirectory}
            displayName={displayName}
            projectId={projectId}
            draftId={draftId}
            routeDraftKey={routeDraftKey}
            noProject={noProject}
            pickedProject={pickedProject}
            draftKey={draftKey}
            onPickProject={handlePickProject}
            launch={launch}
          />
        </ComposerEditingScope>
      </WorkspaceComposerEditingSessionsProvider>
    </HostRouteBootstrapBoundary>
  );
}

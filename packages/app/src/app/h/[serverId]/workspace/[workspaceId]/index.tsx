import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { RetainedPanel } from "@/components/retained-panel";
import { ShellLayoutFreezeBoundary } from "@/shell-layout/provider";
import { useHasHydratedWorkspaces, useWorkspaceExists } from "@/stores/session-store-hooks";
import { useDirectoryDemand } from "@/hooks/use-directory-demand";
import { WorkspaceScreen } from "@/screens/workspace/workspace-screen";
import { useHostWorkspaceRoute } from "@/screens/workspace/use-host-workspace-route";
import {
  areWorkspaceSelectionsEqual,
  getNextWorkspaceDeckExpirationDelay,
  reconcileRetainedWorkspaceSelections,
  type RetainedWorkspaceSelection,
  resolveWorkspaceDeckEntries,
  shouldKeepWorkspaceDeckEntryMounted,
} from "@/screens/workspace/workspace-deck-retention";
import { setBuiltWorkspaces } from "@/screens/workspace/built-workspaces";
import { subscribeWorkspaceDeckMemory } from "@/screens/workspace/workspace-deck-memory";
import {
  resolveWorkspaceDeckSlots,
  type WorkspaceDeckSlots,
} from "@/screens/workspace/workspace-deck-slots";
import type { WorkspaceRef } from "@/workspace/ref";
import { useWorkspaceScreenModels, type WorkspaceScreenModel } from "@/workspace/screen-model";
import { RenderProfile } from "@/utils/render-profiler";

export default function HostWorkspaceIndexRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <HostWorkspaceRouteContent />
    </HostRouteBootstrapBoundary>
  );
}

function HostWorkspaceRouteContent() {
  const activeWorkspace = useHostWorkspaceRoute();
  // A restored workspace with no open chat has nothing else demanding its host's directory on a
  // phone, where the sidebar only demands while its panel is active. Without demand the deck
  // waits on workspace hydration that never starts.
  useDirectoryDemand(activeWorkspace?.serverId);
  const [deckSlots] = useState(resolveWorkspaceDeckSlots);

  return <WorkspaceDeck activeSelection={activeWorkspace} slots={deckSlots} />;
}

function WorkspaceDeck({
  activeSelection,
  slots,
}: {
  activeSelection: WorkspaceRef | null;
  slots: WorkspaceDeckSlots;
}) {
  // The compiler caches render-time Date.now() without this directive.
  "use no memo";

  const models = useWorkspaceScreenModels(activeSelection);
  const activeSelectionKey = activeSelection?.key ?? null;
  const [retentionState, setRetentionState] = useState(() => ({
    activeKey: activeSelectionKey,
    maxMountedWorkspaces: slots.maxMountedWorkspaces,
    entries: activeSelection
      ? ([{ selection: activeSelection, inactiveSince: null }] as RetainedWorkspaceSelection[])
      : ([] as RetainedWorkspaceSelection[]),
  }));

  const unmountInactiveWorkspaces = useCallback(() => {
    setRetentionState((current) => ({
      ...current,
      entries: current.entries.filter((entry) => entry.inactiveSince === null),
    }));
  }, []);
  useEffect(
    () => subscribeWorkspaceDeckMemory(unmountInactiveWorkspaces),
    [unmountInactiveWorkspaces],
  );

  const reconciliationNow = Date.now();
  let currentRetainedSelections = retentionState.entries;
  if (
    retentionState.activeKey !== activeSelectionKey ||
    retentionState.maxMountedWorkspaces !== slots.maxMountedWorkspaces
  ) {
    currentRetainedSelections = reconcileRetainedWorkspaceSelections({
      currentEntries: retentionState.entries,
      activeSelection,
      now: reconciliationNow,
      maxMountedWorkspaces: slots.maxMountedWorkspaces,
    });
    setRetentionState({
      activeKey: activeSelectionKey,
      maxMountedWorkspaces: slots.maxMountedWorkspaces,
      entries: currentRetainedSelections,
    });
  }

  const unmountWorkspaceSelection = useCallback((selection: WorkspaceRef) => {
    setRetentionState((current) => ({
      ...current,
      entries: current.entries.filter(
        (entry) => !areWorkspaceSelectionsEqual(entry.selection, selection),
      ),
    }));
  }, []);

  const slotsRef = useRef<ReadonlyMap<string, number>>(new Map());
  const renderedSelections = useMemo(() => {
    const selections = currentRetainedSelections.map((entry) => entry.selection);
    const before = slotsRef.current;
    const now = new Map<string, number>();
    for (const { key } of selections) {
      const slot = before.get(key);
      if (slot !== undefined) now.set(key, slot);
    }
    const taken = new Set(now.values());
    let next = 0;
    for (const { key } of selections) {
      if (now.has(key)) continue;
      while (taken.has(next)) next += 1;
      taken.add(next);
      now.set(key, next);
    }
    slotsRef.current = now;
    return selections.sort((a, b) => now.get(a.key)! - now.get(b.key)!);
  }, [currentRetainedSelections]);
  const renderedEntries = useMemo(
    () => resolveWorkspaceDeckEntries({ selections: renderedSelections, activeSelection }),
    [activeSelection, renderedSelections],
  );

  useLayoutEffect(() => {
    const keys = new Set(currentRetainedSelections.map((entry) => entry.selection.key));
    models.retain(keys);
    setBuiltWorkspaces(keys);
  }, [currentRetainedSelections, models]);
  useLayoutEffect(() => () => setBuiltWorkspaces(new Set()), []);

  useEffect(() => {
    const expirationDelay = getNextWorkspaceDeckExpirationDelay({
      entries: currentRetainedSelections,
      activeSelection,
      now: reconciliationNow,
    });
    if (expirationDelay === null) {
      return;
    }
    const timeout = setTimeout(() => {
      setRetentionState((current) => ({
        ...current,
        entries: reconcileRetainedWorkspaceSelections({
          currentEntries: current.entries,
          activeSelection,
          now: Date.now(),
          maxMountedWorkspaces: slots.maxMountedWorkspaces,
        }),
      }));
    }, expirationDelay + 1);
    return () => clearTimeout(timeout);
  }, [activeSelection, currentRetainedSelections, reconciliationNow, slots]);

  return (
    <RenderProfile id="WorkspaceDeck">
      <View style={styles.deck}>
        {renderedEntries.map(({ selection: workspace, active }) => {
          const slotKey = `workspace-deck-slot-${slotsRef.current.get(workspace.key)}`;
          return (
            <WorkspaceDeckEntry
              key={slotKey}
              slotKey={slotKey}
              workspace={workspace}
              model={models.get(workspace)}
              active={active}
              onUnmountInactive={unmountWorkspaceSelection}
            />
          );
        })}
      </View>
    </RenderProfile>
  );
}

function WorkspaceDeckEntry({
  slotKey,
  workspace,
  model,
  active,
  onUnmountInactive,
}: {
  slotKey: string;
  workspace: WorkspaceRef;
  model: WorkspaceScreenModel;
  active: boolean;
  onUnmountInactive: (selection: WorkspaceRef) => void;
}) {
  const hasHydratedWorkspaces = useHasHydratedWorkspaces(workspace.serverId);
  const workspaceExists = useWorkspaceExists(workspace.serverId, workspace.workspaceId);
  const shouldKeepMounted = shouldKeepWorkspaceDeckEntryMounted({
    isActive: active,
    hasHydratedWorkspaces,
    workspaceExists,
  });

  useEffect(() => {
    if (!shouldKeepMounted) {
      onUnmountInactive(workspace);
    }
  }, [onUnmountInactive, workspace, shouldKeepMounted]);

  const workspaceScreen = useMemo(
    () => (
      <WorkspaceScreen slotKey={slotKey} workspace={workspace} model={model} isFocused={active} />
    ),
    [active, model, slotKey, workspace],
  );

  if (!shouldKeepMounted) {
    return null;
  }

  return (
    <RetainedPanel
      active={active}
      testID={`workspace-deck-entry-${workspace.serverId}:${workspace.workspaceId}`}
    >
      <ShellLayoutFreezeBoundary frozen={!active}>{workspaceScreen}</ShellLayoutFreezeBoundary>
    </RetainedPanel>
  );
}

const styles = StyleSheet.create({
  deck: {
    flex: 1,
  },
});

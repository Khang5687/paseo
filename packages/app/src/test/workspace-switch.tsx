import React, { act, type ReactNode } from "react";
import {
  useWaitForWorkspaceSwitch,
  useWorkspaceSwitchControllerForTest,
  WorkspaceSwitchProvider,
} from "@/mobile-panels/switch-cover";
import type { WorkspaceSwitchController } from "@/mobile-panels/workspace-switch";
import type { WorkspaceRef } from "@/workspace/ref";

// For component tests of what a mounting workspace does while a switch into it is in flight.

const noop = () => {};
const OVERRIDES = { prepare: () => noop, navigate: noop };

/** Switches into `workspace` the way navigation does. Render the subject under `Provider`. */
export function createSwitchDriver(workspace: WorkspaceRef) {
  let destination = workspace;
  let controller: WorkspaceSwitchController | null = null;
  let waitForSwitch: (() => Promise<void>) | null = null;
  function Probe() {
    controller = useWorkspaceSwitchControllerForTest();
    waitForSwitch = useWaitForWorkspaceSwitch();
    return null;
  }
  function mounted(): WorkspaceSwitchController {
    if (!controller) throw new Error("render the driver's Provider first");
    return controller;
  }
  return {
    Provider({ children }: { children?: ReactNode }) {
      return (
        <WorkspaceSwitchProvider overrides={OVERRIDES} bindNavigation={false}>
          <Probe />
          {children}
        </WorkspaceSwitchProvider>
      );
    },
    /** Goes to the driver's workspace, or to `to`. */
    begin: (to = workspace) =>
      act(async () => {
        destination = to;
        mounted().begin(to, noop);
      }),
    /** The destination lays out and shows its chat, which ends the switch. */
    reveal: () =>
      act(async () => {
        const opening = mounted().getOpeningDestination(
          destination.serverId,
          destination.workspaceId,
        );
        if (!opening) throw new Error("no switch is in flight");
        opening.laidOut();
        opening.present({ kind: "fallthrough", view: "chat" });
        // The switch ends some time after the reveal, once that frame has painted.
        await waitForSwitch?.();
      }),
    cancel: () => act(async () => mounted().cancel()),
  };
}

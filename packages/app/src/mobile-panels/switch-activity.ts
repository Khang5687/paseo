import type { WorkspaceSwitchController } from "./workspace-switch";

type SwitchActivity = Pick<WorkspaceSwitchController, "isActive" | "subscribeActivity">;

let current: SwitchActivity | null = null;

/** Makes this window's switch known to code that is not under its provider. */
export function publishSwitchActivity(activity: SwitchActivity): () => void {
  current = activity;
  return () => {
    if (current === activity) current = null;
  };
}

/**
 * Runs `work` at once outside a switch, otherwise when the switch ends: its destination is on screen
 * or it was abandoned. Calling what it returns drops work that has not run.
 */
export function runAfterActiveSwitch(
  work: () => void,
  activity: SwitchActivity | null = current,
): () => void {
  if (!activity?.isActive()) {
    work();
    return () => {};
  }
  const stop = activity.subscribeActivity(() => {
    if (activity.isActive()) return;
    stop();
    work();
  });
  return stop;
}

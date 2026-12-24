import type { TFunction } from "i18next";
import type { TodoRunMessage } from "@getpaseo/protocol/owner-todo-commands";

/** How a run ended: `exit 0`, or `stopped` for one that never reported a code. */
export function runEnding(run: Pick<TodoRunMessage, "exitCode">, t: TFunction): string {
  return run.exitCode === null ? t("codeRun.todoRunStopped") : `exit ${run.exitCode}`;
}

/** `C7 · exit 0`, wherever a finished run shows in a chat. */
export function runTitle(run: Pick<TodoRunMessage, "label" | "exitCode">, t: TFunction): string {
  return `${run.label} · ${runEnding(run, t)}`;
}

/** Red is for a run that reported a failure; a stopped one is neither good nor bad. */
export function runFailed(run: Pick<TodoRunMessage, "exitCode">): boolean {
  return run.exitCode !== null && run.exitCode !== 0;
}

import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

// Binds the branch switcher's git operations to a single workspace directory, so a
// workspace id can never be passed where a cwd is expected. `cwd` is set once here;
// callers choose the operation, never the directory.
export function createBranchSwitcherOperations(client: DaemonClient, cwd: string) {
  return {
    getBranchSuggestions: (limit: number) => client.getBranchSuggestions({ cwd, limit }),
    listPaseoStashes: () => client.stashList(cwd, { paseoOnly: true }),
    saveStash: (branch: string | undefined) => client.stashSave(cwd, { branch }),
    popStash: (stashIndex: number) => client.stashPop(cwd, stashIndex),
    switchBranch: (branch: string) => client.checkoutSwitchBranch(cwd, branch),
  };
}

export type BranchSwitcherOperations = ReturnType<typeof createBranchSwitcherOperations>;

interface SavedWork {
  index: number;
}

/** What the reader is asked and told while a branch changes. */
export interface BranchSwitchPrompts {
  confirmStash(): Promise<boolean>;
  confirmRestore(): Promise<boolean>;
  showRestored(): void;
  showError(message: string): void;
  /** Git moved: read the branch, the diff and the saved work again. */
  refresh(): Promise<void>;
}

type BranchGit = Pick<
  BranchSwitcherOperations,
  "listPaseoStashes" | "saveStash" | "popStash" | "switchBranch"
>;

/** The newest work Paseo saved on this branch when the reader left it. */
export async function findSavedWork(
  git: Pick<BranchGit, "listPaseoStashes">,
  branch: string,
): Promise<SavedWork | null> {
  const { entries } = await git.listPaseoStashes();
  return entries.find((entry) => entry.branch === branch) ?? null;
}

export async function restoreSavedWork(
  git: Pick<BranchGit, "listPaseoStashes" | "popStash">,
  branch: string,
  prompts: Pick<BranchSwitchPrompts, "showRestored" | "showError" | "refresh">,
): Promise<void> {
  // Saved work has only its place in the list, and an agent may have added to the list since.
  const saved = await findSavedWork(git, branch);
  if (!saved) {
    await prompts.refresh();
    return;
  }
  const { error } = await git.popStash(saved.index);
  if (error) prompts.showError(error.message);
  else prompts.showRestored();
  await prompts.refresh();
}

/** Whichever way the reader arrives on a branch, the work he saved there is offered back. */
export async function switchBranchKeepingWork(
  git: BranchGit,
  { from, to }: { from: string | null; to: string },
  prompts: BranchSwitchPrompts,
): Promise<void> {
  const direct = await git.switchBranch(to);
  if (!direct.error) {
    await prompts.refresh();
    await offerSavedWork(git, to, prompts);
    return;
  }
  if (!direct.error.message.toLowerCase().includes("uncommitted")) {
    prompts.showError(direct.error.message);
    return;
  }
  if (!(await prompts.confirmStash())) return;
  const stashed = await git.saveStash(from ?? undefined);
  if (stashed.error) {
    prompts.showError(stashed.error.message);
    return;
  }
  const { error } = await git.switchBranch(to);
  if (error) prompts.showError(error.message);
  await prompts.refresh();
  const here = error ? from : to;
  if (here) await offerSavedWork(git, here, prompts);
}

async function offerSavedWork(
  git: BranchGit,
  branch: string,
  prompts: BranchSwitchPrompts,
): Promise<void> {
  // The switch itself worked. Work that could not be listed stays in the branch menu.
  const saved = await findSavedWork(git, branch).catch(() => null);
  if (!saved || !(await prompts.confirmRestore())) return;
  await restoreSavedWork(git, branch, prompts);
}

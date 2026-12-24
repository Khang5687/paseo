import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  oneof,
  record,
} from "fast-check";
import { describe, expect, it } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  createBranchSwitcherOperations,
  restoreSavedWork,
  switchBranchKeepingWork,
  type BranchSwitchPrompts,
} from "./branch-switcher-operations";

const BRANCHES = ["main", "feature", "gone"] as const;

/** A repository as far as switching sees it: one checkout, one stash list, newest work first. */
function createRepo() {
  const stashes: { branch: string | null; work: string }[] = [];
  const repo = {
    branch: "main",
    work: null as string | null,
    stashes,
    /** Another program, such as an agent, stashes its own work. */
    stashAsAgent: () => void stashes.unshift({ branch: null, work: "agent" }),
    git: {
      listPaseoStashes: async () => ({
        entries: stashes.flatMap(({ branch }, index) =>
          branch === null ? [] : [{ index, message: "", branch, isPaseo: true }],
        ),
      }),
      saveStash: async (branch: string | undefined) => {
        if (repo.work !== null) stashes.unshift({ branch: branch ?? null, work: repo.work });
        repo.work = null;
        return { error: null };
      },
      popStash: async (index: number) => {
        repo.work = stashes.splice(index, 1)[0]!.work;
        return { error: null };
      },
      switchBranch: async (branch: string) => {
        if (repo.work !== null) return { error: { message: "You have uncommitted changes" } };
        if (branch === "gone") return { error: { message: "No such branch" } };
        repo.branch = branch;
        return { error: null };
      },
    } as unknown as Parameters<typeof switchBranchKeepingWork>[0],
  };
  return repo;
}

function createPrompts(answers: { stash: boolean; restore: boolean }, onAsked?: () => void) {
  const seen = { offers: 0, errors: [] as string[] };
  const prompts: BranchSwitchPrompts = {
    confirmStash: async () => answers.stash,
    confirmRestore: async () => {
      seen.offers += 1;
      onAsked?.();
      return answers.restore;
    },
    showRestored() {},
    showError: (message) => void seen.errors.push(message),
    refresh: async () => {},
  };
  return { prompts, seen };
}

it("rule: whichever way he arrives on a branch, the work he saved there is offered back, and it is his own", async () => {
  await assertProperty(
    asyncProperty(
      array(
        oneof(
          record({ kind: constant("edit" as const) }),
          record({
            kind: constant("switch" as const),
            to: constantFrom(...BRANCHES),
            restore: boolean(),
            agentStashes: boolean(),
          }),
        ),
        { maxLength: 12 },
      ),
      async (steps) => {
        const repo = createRepo();
        for (const [index, step] of steps.entries()) {
          if (step.kind === "edit") {
            repo.work = `${repo.branch} ${index}`;
            continue;
          }
          if (step.to === repo.branch) continue;
          const { prompts, seen } = createPrompts({ stash: true, restore: step.restore }, () => {
            if (step.agentStashes) repo.stashAsAgent();
          });
          const hadWork = repo.work !== null;
          await switchBranchKeepingWork(repo.git, { from: repo.branch, to: step.to }, prompts);
          // A branch he could not reach, asked for with nothing to save, changed nothing.
          if (repo.branch !== step.to && !hadWork) continue;
          const left = repo.stashes.filter((stash) => stash.branch === repo.branch);
          const restored = repo.work !== null;
          expect(seen.offers).toBe(restored || left.length > 0 ? 1 : 0);
          if (restored) expect(repo.work?.startsWith(repo.branch)).toBe(true);
          expect(restored).toBe(seen.offers === 1 && step.restore);
        }
      },
    ),
  );
});

describe("switchBranchKeepingWork", () => {
  it("offers the saved work when the branch he leaves has changes too", async () => {
    const repo = createRepo();
    const { prompts, seen } = createPrompts({ stash: true, restore: true });
    repo.work = "main work";
    await switchBranchKeepingWork(repo.git, { from: "main", to: "feature" }, prompts);
    repo.work = "feature work";

    await switchBranchKeepingWork(repo.git, { from: "feature", to: "main" }, prompts);

    expect(seen.offers).toBe(1);
    expect(repo.work).toBe("main work");
    expect(repo.stashes).toEqual([{ branch: "feature", work: "feature work" }]);
  });

  it("offers his changes back at once when they were saved but the switch failed", async () => {
    const repo = createRepo();
    const { prompts, seen } = createPrompts({ stash: true, restore: true });
    repo.work = "main work";

    await switchBranchKeepingWork(repo.git, { from: "main", to: "gone" }, prompts);

    expect(seen.errors).toEqual(["No such branch"]);
    expect(repo).toMatchObject({ branch: "main", work: "main work" });
  });

  it("leaves everything alone when he does not want to stash", async () => {
    const repo = createRepo();
    const { prompts } = createPrompts({ stash: false, restore: true });
    repo.work = "main work";

    await switchBranchKeepingWork(repo.git, { from: "main", to: "feature" }, prompts);

    expect(repo).toMatchObject({ branch: "main", work: "main work", stashes: [] });
  });
});

it("restores the work from the menu after he said Later", async () => {
  const repo = createRepo();
  const { prompts } = createPrompts({ stash: true, restore: false });
  repo.work = "main work";
  await switchBranchKeepingWork(repo.git, { from: "main", to: "feature" }, prompts);
  await switchBranchKeepingWork(repo.git, { from: "feature", to: "main" }, prompts);
  expect(repo.work).toBeNull();

  await restoreSavedWork(repo.git, "main", prompts);

  expect(repo.work).toBe("main work");
});

function createRecordingClient() {
  const cwds: string[] = [];
  const client = {
    getBranchSuggestions: async (options: { cwd: string; limit?: number }) => {
      cwds.push(options.cwd);
      return { branches: [], error: null };
    },
    stashList: async (cwd: string) => {
      cwds.push(cwd);
      return { entries: [] };
    },
    stashSave: async (cwd: string) => {
      cwds.push(cwd);
      return { error: null };
    },
    stashPop: async (cwd: string) => {
      cwds.push(cwd);
      return { error: null };
    },
    checkoutSwitchBranch: async (cwd: string) => {
      cwds.push(cwd);
      return { error: null };
    },
  } as unknown as DaemonClient;
  return { client, cwds };
}

describe("createBranchSwitcherOperations", () => {
  it("sends the workspace directory as cwd to every git operation, never the workspace id", async () => {
    const workspaceDirectory = "/Users/dev/project";
    const workspaceId = "wks_3f9a2b1c";
    const { client, cwds } = createRecordingClient();

    const operations = createBranchSwitcherOperations(client, workspaceDirectory);
    await operations.getBranchSuggestions(200);
    await operations.listPaseoStashes();
    await operations.saveStash("main");
    await operations.popStash(0);
    await operations.switchBranch("feature");

    expect(cwds).toEqual([
      workspaceDirectory,
      workspaceDirectory,
      workspaceDirectory,
      workspaceDirectory,
      workspaceDirectory,
    ]);
    expect(cwds).not.toContain(workspaceId);
  });
});

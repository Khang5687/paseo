import {
  array,
  assert as assertProperty,
  constantFrom,
  oneof,
  option,
  property,
  record,
} from "fast-check";
import { describe, expect, it, test } from "vitest";
import {
  buildWorktreeSetupCalloutPolicy,
  selectActiveGitWorkspaceProject,
  shouldShowWorktreeSetupCallout,
} from "./worktree-setup-callout-policy";

const setupCommands = constantFrom("", "  ", "npm ci", "make setup");

test("rule: the tip about setup shows only in a worktree of a project without a setup command", () => {
  assertProperty(
    property(
      record({
        projectId: option(constantFrom("prj_local")),
        projectKind: option(constantFrom("git", "git", "directory")),
        projectRootPath: option(constantFrom("/repo/project", "/repo/project", "")),
        workspaceKind: constantFrom("worktree", "local_checkout", "checkout", "directory"),
      }),
      option(oneof(setupCommands, array(setupCommands, { maxLength: 3 })), { nil: undefined }),
      (workspace, setup) => {
        const isShown =
          selectActiveGitWorkspaceProject("server-1", workspace) !== null &&
          shouldShowWorktreeSetupCallout({
            ok: true,
            config: setup ? { worktree: { setup } } : {},
          });
        const isWorktree = workspace.workspaceKind === "worktree";
        const belongs = workspace.projectId && workspace.projectKind === "git";
        const hasSetup = [setup ?? []].flat().some((command) => command.trim());
        expect(isShown).toBe(
          Boolean(isWorktree && belongs && workspace.projectRootPath) && !hasSetup,
        );
      },
    ),
  );
});

describe("selectActiveGitWorkspaceProject", () => {
  it("selects the host-local project id for a worktree workspace", () => {
    expect(
      selectActiveGitWorkspaceProject("server-1", {
        projectId: "prj_local",
        projectKind: "git",
        projectRootPath: "/repo/project",
        workspaceKind: "worktree",
      }),
    ).toEqual({
      serverId: "server-1",
      projectId: "prj_local",
      repoRoot: "/repo/project",
    });
  });

  it("skips the main checkout and plain folders, where worktree setup does not apply", () => {
    for (const workspaceKind of ["local_checkout", "checkout", "directory"]) {
      expect(
        selectActiveGitWorkspaceProject("server-1", {
          projectId: "prj_local",
          projectKind: "git",
          projectRootPath: "/repo/project",
          workspaceKind,
        }),
      ).toBeNull();
    }
    expect(
      selectActiveGitWorkspaceProject("server-1", {
        projectId: "project",
        projectKind: "directory",
        projectRootPath: "/repo",
        workspaceKind: "directory",
      }),
    ).toBeNull();
  });

  it("ignores a workspace that belongs to no project", () => {
    expect(
      selectActiveGitWorkspaceProject("server-1", {
        projectId: null,
        projectKind: null,
        projectRootPath: null,
        workspaceKind: "directory",
      }),
    ).toBeNull();
  });
});

describe("shouldShowWorktreeSetupCallout", () => {
  it("shows only after a successful config read with no setup command", () => {
    expect(shouldShowWorktreeSetupCallout({ ok: true, config: {} })).toBe(true);
    expect(
      shouldShowWorktreeSetupCallout({ ok: true, config: { worktree: { setup: "npm i" } } }),
    ).toBe(false);
    expect(shouldShowWorktreeSetupCallout({ ok: false })).toBe(false);
  });
});

describe("buildWorktreeSetupCalloutPolicy", () => {
  it("routes by server id and project id", () => {
    expect(
      buildWorktreeSetupCalloutPolicy({
        serverId: "server-1",
        projectId: "prj_local",
        repoRoot: "/repo/project",
      }),
    ).toMatchObject({
      id: "worktree-setup-missing:server-1:prj_local",
      projectSettingsRoute: "/settings/hosts/server-1/projects/prj_local",
      testID: "worktree-setup-callout-prj_local",
    });
  });
});

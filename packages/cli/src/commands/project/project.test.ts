import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ProjectAddError,
  ProjectRemoveBlockedError,
} from "@getpaseo/client/internal/daemon-client-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveProjectPath, runCreateCommand } from "./create.js";
import { formatProjectRemoveBlockedMessage, runDeleteCommand } from "./delete.js";
import { resolveProjectForDirectory, runIconCommand } from "./icon.js";
import { createProjectCommand } from "./index.js";
import { runLsCommand } from "./ls.js";
import { resolveProjectName, runRenameCommand } from "./rename.js";

const project = {
  projectId: "project-1",
  projectDisplayName: "Paseo",
  projectCustomName: null,
  projectRootPath: "/tmp/paseo",
  projectKind: "git" as const,
};
const addProject = vi.fn(async () => ({ project, error: null }));
const listProjects = vi.fn(async () => ({ projects: [project] }));
const renameProject = vi.fn(async (_projectId: string, name: string | null) => ({
  customName: name,
}));
const removeProject = vi.fn(async () => ({ removedWorkspaceIds: ["workspace-1"] }));
const setProjectIcon = vi.fn(async () => undefined);
const fetchWorkspaces = vi.fn(async () => ({
  entries: [] as Array<{ projectId: string | null; workspaceDirectory?: string }>,
  pageInfo: { nextCursor: null },
}));
const close = vi.fn(async () => undefined);

vi.mock("../../utils/client.js", () => ({
  buildDaemonConnectionCommandError: vi.fn(({ error }: { error: unknown }) => error),
  connectToDaemon: vi.fn(async () => ({
    addProject,
    listProjects,
    renameProject,
    removeProject,
    setProjectIcon,
    fetchWorkspaces,
    close,
  })),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("project commands", () => {
  it("exposes the complete project lifecycle", () => {
    expect(createProjectCommand().commands.map((command) => command.name())).toEqual([
      "create",
      "ls",
      "rename",
      "icon",
      "delete",
    ]);
  });

  it("finds a directory's project by the deepest project root or workspace that holds it", () => {
    const directories = [
      { directory: "/repo", projectId: "outer" },
      { directory: "/repo/.worktrees/feature", projectId: "worktree" },
      { directory: "/repository", projectId: "lookalike" },
    ];
    expect(resolveProjectForDirectory("/repo/src", directories)).toBe("outer");
    expect(resolveProjectForDirectory("/repo/.worktrees/feature/src", directories)).toBe(
      "worktree",
    );
    expect(resolveProjectForDirectory("/repo", directories)).toBe("outer");
    expect(resolveProjectForDirectory("/elsewhere", directories)).toBeNull();
  });

  it("uploads a picture to the project of the given directory", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "paseo-project-icon-"));
    try {
      const picture = path.join(dir, "icon.png");
      await writeFile(picture, Buffer.from([1, 2, 3]));
      fetchWorkspaces.mockResolvedValueOnce({
        entries: [{ projectId: "project-2", workspaceDirectory: path.join(dir, "wt") }],
        pageInfo: { nextCursor: null },
      });

      const result = await runIconCommand(
        picture,
        {
          daemonTarget: { kind: "instance", home: "/tmp/project-test" },
          cwd: path.join(dir, "wt", "src"),
        },
        {} as never,
      );

      expect(setProjectIcon).toHaveBeenCalledWith("project-2", {
        type: "upload",
        data: Buffer.from([1, 2, 3]).toString("base64"),
      });
      expect(result.data).toEqual({ projectId: "project-2", icon: "custom" });
      expect(close).toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("goes back to the automatic icon for an explicit project", async () => {
    const result = await runIconCommand(
      undefined,
      {
        daemonTarget: { kind: "instance", home: "/tmp/project-test" },
        automatic: true,
        project: "project-1",
      },
      {} as never,
    );
    expect(setProjectIcon).toHaveBeenCalledWith("project-1", { type: "automatic" });
    expect(result.data).toEqual({ projectId: "project-1", icon: "automatic" });
  });

  it("rejects a picture with --automatic, and no picture without it", async () => {
    const options = { daemonTarget: { kind: "instance" as const, home: "/tmp/project-test" } };
    await expect(
      runIconCommand("icon.png", { ...options, automatic: true }, {} as never),
    ).rejects.toMatchObject({ code: "INVALID_OPTIONS" });
    await expect(runIconCommand(undefined, options, {} as never)).rejects.toMatchObject({
      code: "MISSING_PICTURE",
    });
    expect(setProjectIcon).not.toHaveBeenCalled();
  });

  it("needs --cwd or --project when targeting another daemon", async () => {
    await expect(
      runIconCommand(
        undefined,
        { daemonTarget: { kind: "endpoint", host: "omen:6767" } as never, automatic: true },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: "MISSING_PROJECT" });
    expect(setProjectIcon).not.toHaveBeenCalled();
  });

  it("says when no project holds the directory", async () => {
    await expect(
      runIconCommand(
        undefined,
        {
          daemonTarget: { kind: "instance", home: "/tmp/project-test" },
          automatic: true,
          cwd: "/nowhere/at/all",
        },
        {} as never,
      ),
    ).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });

  it("creates a project from an absolute directory path", async () => {
    const result = await runCreateCommand(
      "relative/project",
      { daemonTarget: { kind: "instance", home: "/tmp/project-test" } },
      {} as never,
    );

    expect(addProject).toHaveBeenCalledWith(path.resolve("relative/project"));
    expect(result.data).toEqual({
      projectId: "project-1",
      name: "Paseo",
      kind: "git",
      path: "/tmp/paseo",
    });
    expect(close).toHaveBeenCalled();
  });

  it("reports why the host refused to create a project", async () => {
    addProject.mockRejectedValueOnce(
      new ProjectAddError({
        reason: "Directory not found: /tmp/gone",
        errorCode: "directory_not_found",
      }),
    );

    await expect(
      runCreateCommand(
        "/tmp/gone",
        { daemonTarget: { kind: "instance", home: "/tmp/project-test" } },
        {} as never,
      ),
    ).rejects.toEqual({
      code: "PROJECT_CREATE_FAILED",
      message: "Directory not found: /tmp/gone",
    });
    expect(close).toHaveBeenCalled();
  });

  it("resolves paths locally and leaves daemon-owned paths unchanged", () => {
    expect(resolveProjectPath({ cwd: "/home/user", pathArg: "repo" })).toBe(
      path.resolve("/home/user/repo"),
    );
    expect(resolveProjectPath({ cwd: "/home/user" })).toBe(path.resolve("/home/user"));
    expect(
      resolveProjectPath({ cwd: "/home/user", pathArg: "/srv/repo", daemonTarget: "host:6767" }),
    ).toBe("/srv/repo");
    expect(
      resolveProjectPath({ cwd: "/home/user", pathArg: "~/repo", daemonTarget: "host:6767" }),
    ).toBe("~/repo");
  });

  it("requires a daemon-owned path for an explicit target", () => {
    expect(() => resolveProjectPath({ cwd: "/home/user", daemonTarget: "host:6767" })).toThrow();
  });

  it("lists projects", async () => {
    const result = await runLsCommand(
      { daemonTarget: { kind: "instance", home: "/tmp/project-test" } },
      {} as never,
    );

    expect(listProjects).toHaveBeenCalled();
    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.projectId).toBe("project-1");
  });

  it("renames and resets a project", async () => {
    expect(resolveProjectName({ name: "  New name  " })).toBe("New name");
    expect(resolveProjectName({ reset: true })).toBeNull();

    const result = await runRenameCommand(
      "project-1",
      "  New name  ",
      { daemonTarget: { kind: "instance", home: "/tmp/project-test" } },
      {} as never,
    );
    expect(renameProject).toHaveBeenCalledWith("project-1", "New name");
    expect(result.data).toEqual({ projectId: "project-1", name: "New name" });
  });

  it("rejects an empty project name", () => {
    expect(() => resolveProjectName({ name: "  " })).toThrow();
  });

  it("deletes a project", async () => {
    const result = await runDeleteCommand(
      "project-1",
      { daemonTarget: { kind: "instance", home: "/tmp/project-test" } },
      {} as never,
    );

    expect(removeProject).toHaveBeenCalledWith("project-1");
    expect(result.data).toEqual({
      projectId: "project-1",
      removedWorkspaceIds: ["workspace-1"],
    });
  });

  it("exposes --force on project delete and forwards it to removeProject", async () => {
    const deleteCommand = createProjectCommand().commands.find(
      (command) => command.name() === "delete",
    );
    expect(deleteCommand?.options.some((option) => option.long === "--force")).toBe(true);

    const result = await runDeleteCommand(
      "project-1",
      { daemonTarget: { kind: "instance", home: "/tmp/project-test" }, force: true },
      {} as never,
    );

    expect(removeProject).toHaveBeenCalledWith("project-1", { force: true });
    expect(result.data).toEqual({
      projectId: "project-1",
      removedWorkspaceIds: ["workspace-1"],
    });
  });

  it("surfaces PROJECT_REMOVE_BLOCKED with warnings and --force guidance when blocked", async () => {
    const blocked = [
      {
        workspaceId: "ws-dirty",
        warnings: [
          {
            code: "worktree.uncommitted_changes",
            params: { files: 2, additions: 5, deletions: 1 },
            message: "2 files have uncommitted changes that will be deleted.",
          },
          {
            message: "Preview is still running.",
            plugin: { id: "preview-guard", name: "Preview Guard" },
          },
        ],
      },
    ];
    removeProject.mockRejectedValueOnce(
      new ProjectRemoveBlockedError("2 files have uncommitted changes that will be deleted.", {
        projectId: "project-1",
        blocked,
        removedWorkspaceIds: [],
      }),
    );

    await expect(
      runDeleteCommand(
        "project-1",
        { daemonTarget: { kind: "instance", home: "/tmp/project-test" } },
        {} as never,
      ),
    ).rejects.toEqual({
      code: "PROJECT_REMOVE_BLOCKED",
      message: formatProjectRemoveBlockedMessage(blocked),
      details: {
        projectId: "project-1",
        blocked,
      },
    });

    const formatted = formatProjectRemoveBlockedMessage(blocked);
    expect(formatted).toContain("ws-dirty: 2 files have uncommitted changes that will be deleted.");
    expect(formatted).toContain("ws-dirty: Preview Guard: Preview is still running.");
    expect(formatted).toContain("Nothing was changed. Re-run with --force to remove anyway.");
  });

  it("reports already-archived workspaces when project delete is blocked partway", async () => {
    const blocked = [
      {
        workspaceId: "ws-second",
        warnings: [
          {
            code: "agents.running",
            params: { count: 1 },
            message: "1 agent is still running and will be stopped.",
          },
        ],
      },
    ];
    removeProject.mockRejectedValueOnce(
      new ProjectRemoveBlockedError("1 agent is still running and will be stopped.", {
        projectId: "project-1",
        blocked,
        removedWorkspaceIds: ["ws-first"],
      }),
    );

    await expect(
      runDeleteCommand(
        "project-1",
        { daemonTarget: { kind: "instance", home: "/tmp/project-test" } },
        {} as never,
      ),
    ).rejects.toEqual({
      code: "PROJECT_REMOVE_BLOCKED",
      message: formatProjectRemoveBlockedMessage(blocked, ["ws-first"]),
      details: {
        projectId: "project-1",
        blocked,
        removedWorkspaceIds: ["ws-first"],
      },
    });

    const formatted = formatProjectRemoveBlockedMessage(blocked, ["ws-first"]);
    expect(formatted).not.toContain("Nothing was changed.");
    expect(formatted).toContain(
      "Archived 1 workspace before removal stopped (ws-first); the project was kept.",
    );
  });
});

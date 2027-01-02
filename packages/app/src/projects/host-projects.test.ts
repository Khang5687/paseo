import { assert as assertProperty, boolean, constantFrom, property, uniqueArray } from "fast-check";
import { describe, expect, test } from "vitest";
import type { HostProjectListItem } from "./host-project-model";
import {
  canCreateWorkspaceForHostProject,
  getHostProjectId,
  getHostProjectSourceDirectory,
  getWorktreeSupportForHostProject,
  hostProjectFromRoute,
  hostProjectFromWorkspace,
  resolveEquivalentHostProjectCandidate,
  resolveInitialWorkspaceProject,
  resolveRouteProject,
} from "./host-project-model";
import { normalizeWorkspaceDescriptor } from "@/stores/session-store";

function project(): HostProjectListItem {
  return {
    viewKey: "view:acme/app",
    projectKey: "remote:github.com/acme/app",
    projectName: "acme/app",
    projectKind: "git",
    iconWorkingDir: "/repo/a",
    hosts: [
      {
        serverId: "host-a",
        projectId: "prj_a",
        iconWorkingDir: "/repo/a",
        worktreeSupport: "supported" as const,
      },
      {
        serverId: "host-b",
        projectId: "prj_b",
        iconWorkingDir: "/repo/b",
        worktreeSupport: "supported" as const,
      },
    ],
    workspaceKeys: [],
  };
}

function folderProject(name: string, serverId = "host-a"): HostProjectListItem {
  const directory = `/repo/${name}`;
  return {
    viewKey: `view:${serverId}:${name}`,
    projectKey: null,
    projectName: name,
    projectKind: "git",
    iconWorkingDir: directory,
    hosts: [
      {
        serverId,
        projectId: `prj_${name}`,
        iconWorkingDir: directory,
        worktreeSupport: "supported",
      },
    ],
    workspaceKeys: [],
  };
}

/** What Project says on the New chat page a link opens. */
function filledInProject(
  route: { projectId?: string; sourceDirectory?: string },
  projects: readonly HostProjectListItem[],
  lastActiveProject: HostProjectListItem | null,
): HostProjectListItem | null {
  const { project: routeProject, missing } = resolveRouteProject({
    route: { serverId: "host-a", ...route },
    projects,
  });
  return resolveInitialWorkspaceProject({
    routeProject,
    routeProjectMissing: missing,
    lastActiveProject,
    projects,
    serverId: "host-a",
    allowAllProjects: true,
  });
}

const folderNames = uniqueArray(constantFrom("shop", "site", "app", "blog", "api"), {
  minLength: 1,
});

test("rule: a New chat link to a folder that is not here fills in no other project", () => {
  assertProperty(
    property(
      folderNames,
      folderNames,
      constantFrom("nope", "shop", "site"),
      boolean(),
      (names, namesOnTheMac, asked, byId) => {
        const here = names.map((name) => folderProject(name));
        const projects = [...namesOnTheMac.map((name) => folderProject(name, "mac")), ...here];
        const route = byId ? { projectId: `prj_${asked}` } : { sourceDirectory: `/repo/${asked}` };
        // The same folder on the Mac is another project: the link names this computer.
        const expected = here.find(({ projectName }) => projectName === asked) ?? null;
        expect(filledInProject(route, projects, here[0]!)).toBe(expected);
      },
    ),
  );
});

test("leaves Project empty for /nope/nope and keeps the usual pick without a folder", () => {
  const projects = [folderProject("shop"), folderProject("site")];
  expect(filledInProject({ sourceDirectory: "/nope/nope" }, projects, null)).toBeNull();
  expect(filledInProject({ projectId: "nope" }, projects, projects[1]!)).toBeNull();
  expect(filledInProject({}, projects, projects[1]!)?.projectName).toBe("site");
  expect(filledInProject({}, projects, null)?.projectName).toBe("shop");
});

describe("host project lookups", () => {
  test("resolves equivalent projects without Array.prototype.toSorted", () => {
    const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
    Reflect.deleteProperty(Array.prototype, "toSorted");
    const first = project();
    first.viewKey = "view:first";
    first.projectName = "First";
    const second = project();
    second.viewKey = "view:second";
    second.projectName = "Second";
    const projects = [second, first];

    try {
      expect(
        resolveEquivalentHostProjectCandidate({
          candidate: first,
          projects,
          serverId: "host-a",
        }),
      ).toBe(first);
      expect(projects).toEqual([second, first]);
    } finally {
      if (descriptor) Reflect.defineProperty(Array.prototype, "toSorted", descriptor);
    }
  });

  test("returns host-local ids and roots without falling back to the grouping key", () => {
    expect(getHostProjectId(project(), "host-b")).toBe("prj_b");
    expect(getHostProjectSourceDirectory(project(), "host-b")).toBe("/repo/b");
    expect(getHostProjectId(project(), "missing")).toBeNull();
  });

  test("checks workspace creation against the selected host placement", () => {
    expect(
      canCreateWorkspaceForHostProject({
        project: project(),
        serverId: "host-b",
        allowAllProjects: false,
      }),
    ).toBe(true);
  });

  test("checks worktree capability against the selected host placement", () => {
    const groupedProject = project();
    groupedProject.hosts[1] = {
      ...groupedProject.hosts[1]!,
      worktreeSupport: "unsupported" as const,
    };

    expect(getWorktreeSupportForHostProject({ project: groupedProject, serverId: "host-a" })).toBe(
      "supported",
    );
    expect(getWorktreeSupportForHostProject({ project: groupedProject, serverId: "host-b" })).toBe(
      "unsupported",
    );
    expect(getWorktreeSupportForHostProject({ project: groupedProject, serverId: "missing" })).toBe(
      "unknown",
    );
  });

  test("marks route placeholder worktree support as unknown", () => {
    const routeProject = hostProjectFromRoute({
      serverId: "host-a",
      projectId: "prj_a",
      displayName: "App",
      sourceDirectory: "/repo/a",
    });
    expect(routeProject).not.toBeNull();
    expect(routeProject!.projectKind).toBe("unknown");
    expect(getWorktreeSupportForHostProject({ project: routeProject!, serverId: "host-a" })).toBe(
      "unknown",
    );
  });

  test("builds an unhydrated route project around the routed project id", () => {
    expect(
      hostProjectFromRoute({
        serverId: "host-a",
        projectId: "prj_a",
        displayName: "App",
        sourceDirectory: "/repo/a",
      }),
    ).toMatchObject({
      projectKey: null,
      hosts: [{ serverId: "host-a", projectId: "prj_a" }],
    });
  });

  test("keeps canonical equivalence identity separate from host placement identity", () => {
    const workspace = normalizeWorkspaceDescriptor({
      id: "workspace-a",
      projectId: "project-a",
      projectDisplayName: "App",
      projectRootPath: "/repo/app",
      workspaceDirectory: "/repo/app",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
      project: {
        projectKey: "remote:github.com/acme/app",
        projectName: "App",
        checkout: {
          cwd: "/repo/app",
          isGit: true,
          currentBranch: "main",
          remoteUrl: "https://github.com/acme/app.git",
          worktreeRoot: "/repo/app",
          isPaseoOwnedWorktree: false,
          mainRepoRoot: null,
        },
      },
    });

    expect(hostProjectFromWorkspace({ serverId: "host-a", workspace })).toMatchObject({
      viewKey: JSON.stringify(["host-a", "project-a"]),
      projectKey: "remote:github.com/acme/app",
      hosts: [{ serverId: "host-a", projectId: "project-a" }],
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  resolveProjectIconLookup,
  resolveProjectIconsByView,
  stabilizeProjectIconMap,
} from "./icons";

describe("project icon lookup", () => {
  const target = {
    projectId: "prj_host_local",
    iconWorkingDir: "/projects/paseo",
  };

  it("uses the host-local project ID with custom-icon-capable daemons", () => {
    expect(resolveProjectIconLookup(target, true)).toEqual({
      kind: "project",
      projectId: "prj_host_local",
    });
  });

  it("uses the project directory with legacy daemons", () => {
    expect(resolveProjectIconLookup(target, false)).toEqual({
      kind: "legacy",
      cwd: "/projects/paseo",
    });
  });

  it("waits while custom-icon capability is unknown", () => {
    expect(resolveProjectIconLookup(target, null)).toBeNull();
  });
});

describe("resolveProjectIconsByView", () => {
  function target(projectViewKey: string, serverId: string) {
    return { projectViewKey, serverId, projectId: `prj_${serverId}`, iconWorkingDir: "/repo" };
  }
  const icon = "data:image/png;base64,AAA";

  it("shows the icon from whichever host has it", () => {
    const targets = [target("school", "mac"), target("school", "omen")];
    const iconByTarget = new Map<string, string | null>([
      ["mac:prj_mac", null],
      ["omen:prj_omen", icon],
    ]);

    expect(resolveProjectIconsByView(targets, iconByTarget).get("school")).toBe(icon);
  });

  it("keeps an earlier host's icon when a later host has none", () => {
    const targets = [target("school", "omen"), target("school", "mac")];
    const iconByTarget = new Map<string, string | null>([
      ["omen:prj_omen", icon],
      ["mac:prj_mac", null],
    ]);

    expect(resolveProjectIconsByView(targets, iconByTarget).get("school")).toBe(icon);
  });

  it("prefers the first host when several have an icon", () => {
    const other = "data:image/png;base64,BBB";
    const targets = [target("school", "mac"), target("school", "omen")];
    const iconByTarget = new Map<string, string | null>([
      ["mac:prj_mac", other],
      ["omen:prj_omen", icon],
    ]);

    expect(resolveProjectIconsByView(targets, iconByTarget).get("school")).toBe(other);
  });

  it("maps a project with no icon on any host, or an unfetched one, to null", () => {
    const targets = [target("school", "mac"), target("school", "omen")];

    expect(resolveProjectIconsByView(targets, new Map()).get("school")).toBeNull();
  });
});

describe("stabilizeProjectIconMap", () => {
  it("reuses the previous Map reference when keys and icon values match", () => {
    const first = new Map<string, string | null>([
      ["view-a", "data:image/png;base64,AAA"],
      ["view-b", null],
    ]);
    const sameEntries = new Map<string, string | null>([
      ["view-a", "data:image/png;base64,AAA"],
      ["view-b", null],
    ]);
    const changedValue = new Map<string, string | null>([
      ["view-a", "data:image/png;base64,BBB"],
      ["view-b", null],
    ]);
    const addedKey = new Map<string, string | null>([
      ["view-a", "data:image/png;base64,AAA"],
      ["view-b", null],
      ["view-c", null],
    ]);

    expect(stabilizeProjectIconMap(null, first)).toBe(first);
    expect(stabilizeProjectIconMap(first, sameEntries)).toBe(first);
    expect(stabilizeProjectIconMap(first, changedValue)).toBe(changedValue);
    expect(stabilizeProjectIconMap(first, addedKey)).toBe(addedKey);
  });
});

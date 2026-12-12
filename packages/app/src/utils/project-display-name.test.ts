import { describe, expect, it } from "vitest";
import {
  buildProjectNameHints,
  formatProjectNameWithHint,
  projectDisplayNameFromProjectId,
  projectIconPlaceholderLabelFromDisplayName,
} from "./project-display-name";

describe("projectDisplayNameFromProjectId", () => {
  it("shows owner and repo for GitHub remote ids", () => {
    expect(projectDisplayNameFromProjectId("remote:github.com/getpaseo/paseo")).toBe(
      "getpaseo/paseo",
    );
  });

  it("shows the trailing directory name for local projects", () => {
    expect(projectDisplayNameFromProjectId("/Users/me/dev/paseo")).toBe("paseo");
  });
});

describe("projectIconPlaceholderLabelFromDisplayName", () => {
  it("uses repo name instead of owner for GitHub-style display names", () => {
    expect(projectIconPlaceholderLabelFromDisplayName("getpaseo/paseo")).toBe("paseo");
  });

  it("returns the original display name when it has no path separator", () => {
    expect(projectIconPlaceholderLabelFromDisplayName("paseo")).toBe("paseo");
  });
});

describe("buildProjectNameHints", () => {
  it("gives no hint to a project whose name is its own", () => {
    const hints = buildProjectNameHints([
      { key: "a", name: "paseo", path: "/home/me/paseo" },
      { key: "b", name: "fitness", path: "/home/me/fitness" },
    ]);
    expect(hints.size).toBe(0);
  });

  it("names the folder above the clashing name", () => {
    const hints = buildProjectNameHints([
      { key: "a", name: "repo1", path: "/tmp/a/repo1" },
      { key: "b", name: "repo1", path: "/tmp/b/repo1" },
      { key: "c", name: "repo2", path: "/tmp/a/repo2" },
    ]);
    expect(Object.fromEntries(hints)).toEqual({ a: "a", b: "b" });
  });

  it("takes as many folders as it needs to tell them apart", () => {
    const hints = buildProjectNameHints([
      { key: "a", name: "repo1", path: "/x/work/repo1" },
      { key: "b", name: "repo1", path: "/y/work/repo1" },
    ]);
    expect(Object.fromEntries(hints)).toEqual({ a: "x/work", b: "y/work" });
  });

  it("uses the host when the folders match", () => {
    const hints = buildProjectNameHints([
      { key: "a", name: "repo1", path: "/srv/repo1", hostLabel: "Omen" },
      { key: "b", name: "repo1", path: "/srv/repo1", hostLabel: "Mac" },
    ]);
    expect(Object.fromEntries(hints)).toEqual({ a: "Omen", b: "Mac" });
  });

  it("still tells apart a folder that is the tail of another", () => {
    const hints = buildProjectNameHints([
      { key: "a", name: "repo1", path: "/a/repo1" },
      { key: "b", name: "repo1", path: "/x/a/repo1" },
    ]);
    expect(Object.fromEntries(hints)).toEqual({ a: "a", b: "x/a" });
  });

  it("formats the label only when there is a hint", () => {
    expect(formatProjectNameWithHint("repo1", "a")).toBe("repo1 · a");
    expect(formatProjectNameWithHint("repo1", undefined)).toBe("repo1");
  });
});

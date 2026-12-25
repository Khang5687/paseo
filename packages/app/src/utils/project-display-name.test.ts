import {
  array,
  assert as assertProperty,
  constant,
  constantFrom,
  property,
  record,
  shuffledSubarray,
  tuple,
  uniqueArray,
} from "fast-check";
import { describe, expect, it, test } from "vitest";
import {
  buildProjectNameHints,
  formatProjectNameWithHint,
  projectDisplayNameFromProjectId,
  projectIconPlaceholderLabelFromDisplayName,
} from "./project-display-name";

// Few names, so folders inside each other and folders that end the same come up often.
const folderName = constantFrom("a", "repo1", "Ảnh cưới");
const anyProjects = uniqueArray(
  record({
    host: constantFrom("Omen", "Mac"),
    folders: array(folderName, { minLength: 1, maxLength: 4 }),
    name: constantFrom("repo1", "Repo1 ", "paseo"),
  }).map(({ host, folders, name }) => {
    const path = `/${folders.join("/")}`;
    return { key: `${host}:${path}`, name, path, hostLabel: host };
  }),
  { selector: ({ key }) => key, minLength: 1, maxLength: 6 },
);
const inTwoOrders = anyProjects.chain((projects) =>
  tuple(constant(projects), shuffledSubarray(projects, { minLength: projects.length })),
);

test("rule: no two projects look the same, and a name of its own stays as it is", () => {
  assertProperty(
    property(inTwoOrders, ([projects, reordered]) => {
      const hints = buildProjectNameHints(projects);
      // The sidebar and the search have an order of their own.
      expect(new Map(buildProjectNameHints(reordered))).toEqual(hints);
      const bare = projects.map(({ name }) => name.trim().toLowerCase());
      const shown = projects.map(({ key, name }) =>
        formatProjectNameWithHint(name.trim().toLowerCase(), hints.get(key)),
      );
      expect(new Set(shown).size).toBe(projects.length);
      bare.forEach((name, index) => {
        if (bare.indexOf(name) === bare.lastIndexOf(name)) expect(shown[index]).toBe(name);
      });
      // A computer's name says which one only when it has no other project of that name.
      const places = projects.map(({ hostLabel }, index) => `${bare[index]} on ${hostLabel}`);
      projects.forEach(({ key, hostLabel }, index) => {
        if (hints.get(key) !== hostLabel) return;
        expect(places.indexOf(places[index]!)).toBe(places.lastIndexOf(places[index]!));
      });
    }),
  );
});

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

  it("does not give a folder and the folder inside it the same hint", () => {
    const hints = buildProjectNameHints([
      { key: "outer", name: "repo1", path: "/z/a" },
      { key: "inner", name: "repo1", path: "/a/repo1" },
      { key: "third", name: "repo1", path: "/b/repo1" },
    ]);
    expect(Object.fromEntries(hints)).toEqual({ outer: "z/a", inner: "a", third: "b" });
  });

  it("names the whole path before a computer that has both", () => {
    const hints = buildProjectNameHints([
      { key: "home", name: "x", path: "/home/k/x", hostLabel: "Omen" },
      { key: "disk", name: "x", path: "/mnt/home/k/x", hostLabel: "Omen" },
    ]);
    expect(Object.fromEntries(hints)).toEqual({ home: "home/k", disk: "mnt/home/k" });
  });

  it("formats the label only when there is a hint", () => {
    expect(formatProjectNameWithHint("repo1", "a")).toBe("repo1 · a");
    expect(formatProjectNameWithHint("repo1", undefined)).toBe("repo1");
  });
});

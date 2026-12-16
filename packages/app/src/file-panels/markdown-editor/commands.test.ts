import { EditorState, type TransactionSpec } from "@codemirror/state";
import { markdown } from "@codemirror/lang-markdown";
import { describe, expect, it } from "vitest";
import { insertSlash, toggleCheckboxItem, toggleListItem, wrapSelection } from "./format-commands";
import { linkHrefAt, resolveLinkTarget } from "./link-target";
import {
  SLASH_COMMANDS,
  applySlashCommand,
  matchingSlashCommands,
  slashQueryAt,
  type SlashCommandId,
} from "./slash-commands";

const LABELS: Record<SlashCommandId, string> = {
  heading: "Heading",
  list: "List",
  checkbox: "Checkbox list",
  table: "Table",
  code: "Code block",
  link: "Link",
  quote: "Quote",
};

/** A state from text where `‸` marks the cursor, or `«` and `»` the selection. */
function state(marked: string): EditorState {
  const doc = marked.replace(/[‸«»]/g, "");
  const cursor = marked.indexOf("‸");
  const anchor = cursor >= 0 ? cursor : marked.indexOf("«");
  const head = cursor >= 0 ? cursor : marked.indexOf("»") - 1;
  return EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown()] });
}

/** Runs the command made from `marked` and returns the text, marked the same way. */
function run(marked: string, command: (state: EditorState) => TransactionSpec): string {
  const before = state(marked);
  const after = before.update(command(before)).state;
  const { from, to } = after.selection.main;
  const text = after.doc.toString();
  if (from === to) return `${text.slice(0, from)}‸${text.slice(from)}`;
  return `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;
}

function slash(id: SlashCommandId) {
  const command = SLASH_COMMANDS.find((candidate) => candidate.id === id)!;
  return (current: EditorState) => applySlashCommand(slashQueryAt(current)!, command);
}

describe("slash commands", () => {
  it("opens only for a slash alone at the start of a line", () => {
    expect(slashQueryAt(state("/‸"))).toEqual({ from: 0, to: 1, query: "" });
    expect(slashQueryAt(state("text\n  /Ta‸"))).toEqual({ from: 7, to: 10, query: "ta" });
    expect(slashQueryAt(state("a/‸"))).toBeNull();
    expect(slashQueryAt(state("/ta b‸"))).toBeNull();
    expect(slashQueryAt(state("https://x/‸"))).toBeNull();
  });

  it("filters by the label the reader sees", () => {
    expect(matchingSlashCommands("", LABELS)).toHaveLength(SLASH_COMMANDS.length);
    expect(matchingSlashCommands("li", LABELS).map((command) => command.id)).toEqual([
      "list",
      "checkbox",
      "link",
    ]);
    expect(matchingSlashCommands("zz", LABELS)).toEqual([]);
  });

  it("replaces the slash and query with the command and places the cursor", () => {
    expect(run("Intro\n/che‸", slash("checkbox"))).toBe("Intro\n- [ ] ‸");
  });

  it("selects the placeholder of a link and the first header of a table", () => {
    expect(run("/‸", slash("link"))).toBe("[«text»](https://)");
    expect(run("/‸", slash("table"))).toBe("| «Column 1» | Column 2 |\n| --- | --- |\n|  |  |");
  });
});

describe("keyboard bar commands", () => {
  it("wraps the selection, or leaves the cursor inside an empty pair", () => {
    expect(run("a «word» b", (current) => wrapSelection(current, "**"))).toBe("a **«word»** b");
    expect(run("a ‸", (current) => wrapSelection(current, "*"))).toBe("a *‸*");
  });

  it("toggles a list marker, keeping indentation", () => {
    expect(run("  ite‸m", toggleListItem)).toBe("  - ite‸m");
    expect(run("  - ite‸m", toggleListItem)).toBe("  ite‸m");
    expect(run("- [x] ite‸m", toggleListItem)).toBe("ite‸m");
  });

  it("toggles a box: plain line, list item, box item", () => {
    expect(run("ta‸sk", toggleCheckboxItem)).toBe("- [ ] ta‸sk");
    expect(run("- ta‸sk", toggleCheckboxItem)).toBe("- [ ] ta‸sk");
    expect(run("- [x] ta‸sk", toggleCheckboxItem)).toBe("ta‸sk");
  });

  it("inserts a slash on a blank line, or on a new line below text, and the menu opens", () => {
    expect(run("‸", insertSlash)).toBe("/‸");
    expect(run("so‸me text", insertSlash)).toBe("some text\n/‸");
    const before = state("so‸me text");
    expect(slashQueryAt(before.update(insertSlash(before)).state)).toEqual({
      from: 10,
      to: 11,
      query: "",
    });
  });
});

describe("links", () => {
  it("reads the target of the link under the cursor", () => {
    expect(linkHrefAt(state("see [do‸cs](guide/a.md#setup) now"))).toBe("guide/a.md#setup");
    expect(linkHrefAt(state("see <https://ex.com/‸x>"))).toBe("https://ex.com/x");
    expect(linkHrefAt(state("plain te‸xt"))).toBeNull();
  });

  it("resolves targets against the document's folder", () => {
    expect(resolveLinkTarget("guide/a%20b.md#Set%20up", "/repo/docs/index.md")).toEqual({
      kind: "file",
      path: "/repo/docs/guide/a b.md",
      fragment: "Set up",
    });
    expect(resolveLinkTarget("../README.md", "/repo/docs/index.md")).toEqual({
      kind: "file",
      path: "/repo/README.md",
      fragment: null,
    });
    expect(resolveLinkTarget("notes.md", "C:/repo/docs/index.md")).toEqual({
      kind: "file",
      path: "C:/repo/docs/notes.md",
      fragment: null,
    });
    expect(resolveLinkTarget("https://ex.com", null)).toEqual({
      kind: "external",
      url: "https://ex.com",
    });
  });

  it("refuses script links, same-page anchors and relative links without a path", () => {
    expect(resolveLinkTarget("javascript:alert(1)", "/a.md")).toBeNull();
    expect(resolveLinkTarget("#top", "/a.md")).toBeNull();
    expect(resolveLinkTarget("b.md", null)).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { createRecordingCoreRegistries } from "@/core-actions/testing";
import { buildShortcutSections, type ShortcutRow } from "@/core-actions";
import { UNASSIGNED_COMBO } from "@/keyboard/shortcut-override-store";
import { menuNamesByRow } from "./shortcut-row-name";

const LINUX = { isMac: false, usesDesktopBindings: true };

/** The rows of an action with two keys, as the user set them. */
function rowsOfOneAction(
  overrides?: Parameters<typeof createRecordingCoreRegistries>[0],
): ShortcutRow[] {
  const core = createRecordingCoreRegistries(overrides);
  core.actions.registerAction({ id: "plugin-x/open", title: "Open" });
  for (const [id, combo] of [
    ["plugin-x/open", "Ctrl+E"],
    ["plugin-x/open.second", "Ctrl+J"],
  ] as const) {
    core.keybindings.registerBinding({ id, actionId: "plugin-x/open", combo });
  }
  return buildShortcutSections({
    bindings: core.keybindings.getBindings(),
    platform: LINUX,
    translate: (key) => key,
    sections: [
      { id: "plugin:x", title: "X", rows: [{ actionId: "plugin-x/open", label: "Open" }] },
    ],
  })
    .flatMap((section) => section.rows)
    .filter((row) => row.binding.actionId === "plugin-x/open");
}

describe("a Settings → Shortcuts row's menu name", () => {
  it("numbers an action's rows and adds the keys each has", () => {
    const names = menuNamesByRow(rowsOfOneAction(), "non-mac");

    expect([...names.values()]).toEqual(["Open (1/2, Ctrl+E)", "Open (2/2, Ctrl+J)"]);
  });

  it.each([
    [
      "a key moves from one row to the other",
      { "plugin-x/open": "Ctrl+J", "plugin-x/open.second": "Ctrl+E" },
      ["Open (1/2, Ctrl+J)", "Open (2/2, Ctrl+E)"],
    ],
    [
      "both rows are unassigned",
      { "plugin-x/open": UNASSIGNED_COMBO, "plugin-x/open.second": UNASSIGNED_COMBO },
      ["Open (1/2)", "Open (2/2)"],
    ],
  ])("stays distinct when %s", (_case, overrides, expected) => {
    const names = menuNamesByRow(rowsOfOneAction(overrides), "non-mac");

    expect([...names.values()]).toEqual(expected);
  });

  it("is just the label when the action has one row", () => {
    const bindings = createRecordingCoreRegistries().keybindings.getBindings();
    const rows = buildShortcutSections({ bindings, platform: LINUX, translate: (key) => key })
      .flatMap((section) => section.rows)
      .filter((row) => row.binding.actionId === "paseo/theme.cycle");

    expect(menuNamesByRow(rows, "non-mac").get(rows[0].id)).toBe(rows[0].label);
  });
});

describe("shortcut row ids", () => {
  it("never repeat when a plugin names a binding after another action", () => {
    const core = createRecordingCoreRegistries();
    core.actions.registerAction({ id: "plugin-x/open", title: "Open" });
    core.actions.registerAction({ id: "plugin-x/refresh", title: "Refresh" });
    for (const [id, actionId, combo] of [
      ["plugin-x/open", "plugin-x/open", "Mod+Shift+O"],
      ["plugin-x/refresh", "plugin-x/open", "Mod+Shift+P"],
      ["plugin-x/refresh.primary", "plugin-x/refresh", "Mod+Shift+R"],
    ] as const) {
      core.keybindings.registerBinding({ id, actionId, combo });
    }
    const sections = buildShortcutSections({
      bindings: core.keybindings.getBindings(),
      platform: LINUX,
      translate: (key) => key,
      sections: [
        {
          id: "plugin:x",
          title: "X",
          rows: [
            { actionId: "plugin-x/open", label: "Open" },
            { actionId: "plugin-x/refresh", label: "Refresh" },
          ],
        },
      ],
    });

    const ids = sections.flatMap((section) => section.rows).map((row) => row.id);

    expect(new Set(ids).size).toBe(ids.length);
  });
});

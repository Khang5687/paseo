import { describe, expect, expectTypeOf, it } from "vitest";
import type { PluginFooterSidebarGroup, PluginSidebarGroup } from "@/plugins/sidebar-groups";
import {
  arrangeSidebarItems,
  moveSidebarItem,
  setSidebarItemVisible,
  shownSidebarItems,
  sidebarPlaces,
  type SidebarItemSources,
  type SidebarLayout,
  type ForkHeaderBuiltinItem,
  type SidebarPlace,
} from "./arrangement";
import {
  pluginSidebarNavKey,
  type PluginSidebarNavItem,
  type SidebarNavItem,
  type SidebarNavPreference,
} from "./model";
import { testFooterSidebarGroup, testHeaderSidebarGroup } from "./testing";

const inbox = testHeaderSidebarGroup("inbox", "inbox");
const deploys = testHeaderSidebarGroup("deploys", "deploys");
const linear = testFooterSidebarGroup("linear", "linear");
const inboxIcon = testFooterSidebarGroup("inbox", "inbox-icon", "icon");
const toolsIcon = testFooterSidebarGroup("tools", "tools-icon", "icon");
const inboxKey = pluginSidebarNavKey(inbox);
const deploysKey = pluginSidebarNavKey(deploys);
const linearKey = pluginSidebarNavKey(linear);
const inboxIconKey = pluginSidebarNavKey(inboxIcon);
const toolsIconKey = pluginSidebarNavKey(toolsIcon);

function sources(input: {
  header?: SidebarNavPreference[];
  footer?: SidebarNavPreference[];
  headerPlugins?: PluginSidebarGroup[];
  footerPlugins?: PluginFooterSidebarGroup[];
}): SidebarItemSources {
  return {
    preferences: { header: input.header ?? [], footer: input.footer ?? [] },
    pluginGroups: { header: input.headerPlugins ?? [], footer: input.footerPlugins ?? [] },
  };
}

/** What Settings › Sidebar lists: each place with its rows and their arrows. */
function listed(layout: SidebarLayout, from: SidebarItemSources) {
  return sidebarPlaces(arrangeSidebarItems(layout, from)).map((place) => ({
    place: place.id,
    rows: place.entries.map((entry) => ({
      key: entry.item.key,
      move: entry.move && [entry.move.up, entry.move.down],
    })),
  }));
}

function shownKeys(place: SidebarPlace): string[] {
  return shownSidebarItems(place).map((item) => item.key);
}

/** Applies a command's change to the sources, the way the settings store does. */
function apply(
  from: SidebarItemSources,
  change: Partial<SidebarItemSources["preferences"]>,
): SidebarItemSources {
  return { ...from, preferences: { ...from.preferences, ...change } };
}

/** Fork: More's built-in rows, Notes (hidden until ticked on compact), Spend, Agent usage and Saved. */
const MORE_BUILTIN_ROWS = [
  { key: "notes", move: null },
  { key: "spend", move: null },
  { key: "agent-usage", move: null },
  { key: "saved", move: null },
];

describe("arrangeSidebarItems on compact", () => {
  it("lists only the fork's More rows on a stock phone", () => {
    const stock = sources({});
    const arrangement = arrangeSidebarItems("compact", stock);

    expect(listed("compact", stock)).toEqual([{ place: "more", rows: MORE_BUILTIN_ROWS }]);
    expect(shownKeys(arrangement.plugins)).toEqual([]);
    expect(shownKeys(arrangement.more)).toEqual(["spend", "agent-usage", "saved"]);
  });

  it("shows Notes in More once the user ticks it, and keeps it hidden on compact only by default", () => {
    const ticked = sources({ header: [{ key: "notes", visible: true }] });

    expect(shownKeys(arrangeSidebarItems("compact", ticked).more)).toEqual([
      "notes",
      "spend",
      "agent-usage",
      "saved",
    ]);
    expect(shownKeys(arrangeSidebarItems("wide", sources({})).header)).toContain("notes");
  });

  it("lists header plugins under Plugins and footer plugins under More, ordered among themselves", () => {
    const from = sources({
      headerPlugins: [inbox, deploys],
      footerPlugins: [linear],
      header: [
        { key: inboxKey, visible: true },
        { key: "new-workspace", visible: true },
        { key: deploysKey, visible: false },
      ],
    });
    const arrangement = arrangeSidebarItems("compact", from);

    expect(listed("compact", from)).toEqual([
      {
        place: "plugins",
        rows: [
          { key: inboxKey, move: [false, true] },
          { key: deploysKey, move: [true, false] },
        ],
      },
      { place: "more", rows: [...MORE_BUILTIN_ROWS, { key: linearKey, move: null }] },
    ]);
    expect(shownKeys(arrangement.plugins)).toEqual([inboxKey]);
    expect(shownKeys(arrangement.more)).toEqual(["spend", "agent-usage", "saved", linearKey]);
  });

  it("gives no arrows to a place with nothing to reorder", () => {
    const from = sources({ headerPlugins: [inbox], footerPlugins: [linear] });

    expect(listed("compact", from)).toEqual([
      { place: "plugins", rows: [{ key: inboxKey, move: null }] },
      { place: "more", rows: [...MORE_BUILTIN_ROWS, { key: linearKey, move: null }] },
    ]);
    expect(listed("wide", sources({}))).toEqual([
      {
        place: "header",
        rows: [
          { key: "notes", move: [false, true] },
          { key: "spend", move: [true, true] },
          { key: "agent-usage", move: [true, false] },
        ],
      },
      {
        place: "footer",
        rows: [
          { key: "saved", move: [false, true] },
          { key: "usage", move: [true, false] },
        ],
      },
    ]);
  });

  it("types each place by what it holds", () => {
    const arrangement = arrangeSidebarItems("compact", sources({}));

    expectTypeOf(shownSidebarItems(arrangement.plugins)).toEqualTypeOf<
      PluginSidebarNavItem<"header">[]
    >();
  });
});

describe("moveSidebarItem", () => {
  it("swaps two plugin pills even when a built-in item sits between them in storage", () => {
    const from = sources({
      headerPlugins: [inbox, deploys],
      header: [
        { key: inboxKey, visible: true },
        { key: "search", visible: true },
        { key: deploysKey, visible: true },
      ],
    });

    const change = moveSidebarItem({
      layout: "compact",
      sources: from,
      placeId: "plugins",
      key: deploysKey,
      direction: "up",
    });
    const moved = arrangeSidebarItems("compact", apply(from, change));

    expect(shownKeys(moved.plugins)).toEqual([deploysKey, inboxKey]);
    expect(change.header?.slice(0, 3).map((preference) => preference.key)).toEqual([
      deploysKey,
      "search",
      inboxKey,
    ]);
  });

  it("leaves a place's last item where it is", () => {
    // Fork: the wide footer holds Saved above Usage, so Usage is reorderable but already last.
    const change = moveSidebarItem({
      layout: "wide",
      sources: sources({}),
      placeId: "footer",
      key: "usage",
      direction: "down",
    });

    expect(change.footer?.map((preference) => preference.key)).toEqual(["saved", "usage"]);
  });

  it("leaves an item alone when its place has nothing to reorder", () => {
    expect(
      moveSidebarItem({
        layout: "compact",
        sources: sources({ footerPlugins: [linear] }),
        placeId: "more",
        key: linearKey,
        direction: "up",
      }),
    ).toEqual({});
  });

  it("moves through header plugin items on wide", () => {
    const from = sources({ headerPlugins: [inbox, deploys] });

    const change = moveSidebarItem({
      layout: "wide",
      sources: from,
      placeId: "header",
      key: deploysKey,
      direction: "up",
    });

    expect(shownKeys(arrangeSidebarItems("wide", apply(from, change)).header)).toEqual([
      "notes",
      "spend",
      "agent-usage",
      deploysKey,
      inboxKey,
    ]);
  });
});

describe("setSidebarItemVisible", () => {
  it("writes the stored list the place reads", () => {
    const from = sources({ footerPlugins: [linear] });

    const change = setSidebarItemVisible({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: "usage",
      visible: false,
    });

    expect(change.header).toBeUndefined();
    expect(shownKeys(arrangeSidebarItems("wide", apply(from, change)).footer)).toEqual([
      "saved",
      linearKey,
    ]);
  });
});

describe("arrangeSidebarItems on wide", () => {
  it("lists only header plugins under header and footer items under footer", () => {
    expect(
      listed("wide", sources({ headerPlugins: [inbox, deploys], footerPlugins: [linear] })),
    ).toEqual([
      {
        place: "header",
        rows: [
          { key: "notes", move: [false, true] },
          { key: "spend", move: [true, true] },
          { key: "agent-usage", move: [true, true] },
          { key: inboxKey, move: [true, true] },
          { key: deploysKey, move: [true, false] },
        ],
      },
      {
        place: "footer",
        rows: [
          { key: "saved", move: [false, true] },
          { key: "usage", move: [true, true] },
          { key: linearKey, move: [true, false] },
        ],
      },
    ]);
  });

  it("hides what the user switches off", () => {
    const arrangement = arrangeSidebarItems(
      "wide",
      sources({
        headerPlugins: [inbox, deploys],
        header: [{ key: deploysKey, visible: false }],
      }),
    );

    expect(shownKeys(arrangement.header)).toEqual(["notes", "spend", "agent-usage", inboxKey]);
  });

  it("types each place by its section", () => {
    const arrangement = arrangeSidebarItems("wide", sources({}));

    expectTypeOf(shownSidebarItems(arrangement.header)).toEqualTypeOf<
      (PluginSidebarNavItem<"header"> | ForkHeaderBuiltinItem)[]
    >();
    expectTypeOf(shownSidebarItems(arrangement.footer)).toEqualTypeOf<SidebarNavItem<"footer">[]>();
  });

  it("splits footerRows and footerIcons into separate ordered holdings on wide and merges on compact", () => {
    const from = sources({ footerPlugins: [linear, inboxIcon, toolsIcon] });

    expect(listed("wide", from)).toEqual([
      {
        place: "header",
        rows: [
          { key: "notes", move: [false, true] },
          { key: "spend", move: [true, true] },
          { key: "agent-usage", move: [true, false] },
        ],
      },
      {
        place: "footer",
        rows: [
          { key: "saved", move: [false, true] },
          { key: "usage", move: [true, true] },
          { key: linearKey, move: [true, false] },
          { key: inboxIconKey, move: [false, true] },
          { key: toolsIconKey, move: [true, false] },
        ],
      },
    ]);

    // Reordering a footer icon only moves within footerIcons, never into footerRows.
    const movedIcon = moveSidebarItem({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: toolsIconKey,
      direction: "up",
    });
    expect(shownKeys(arrangeSidebarItems("wide", apply(from, movedIcon)).footer)).toEqual([
      "saved",
      "usage",
      linearKey,
      toolsIconKey,
      inboxIconKey,
    ]);

    // Attempting to move the first footer icon up does not cross into footerRows.
    const topIconUp = moveSidebarItem({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: inboxIconKey,
      direction: "up",
    });
    expect(shownKeys(arrangeSidebarItems("wide", apply(from, topIconUp)).footer)).toEqual([
      "saved",
      "usage",
      linearKey,
      inboxIconKey,
      toolsIconKey,
    ]);

    // Toggling visibility hides only the targeted footer icon.
    const hiddenIcon = setSidebarItemVisible({
      layout: "wide",
      sources: from,
      placeId: "footer",
      key: inboxIconKey,
      visible: false,
    });
    expect(shownKeys(arrangeSidebarItems("wide", apply(from, hiddenIcon)).footer)).toEqual([
      "saved",
      "usage",
      linearKey,
      toolsIconKey,
    ]);

    // Compact More sheet lists both footer rows and footer icons in one ordered place.
    expect(listed("compact", from)).toEqual([
      {
        place: "more",
        rows: [
          ...MORE_BUILTIN_ROWS,
          { key: linearKey, move: [false, true] },
          { key: inboxIconKey, move: [true, true] },
          { key: toolsIconKey, move: [true, false] },
        ],
      },
    ]);
  });
});

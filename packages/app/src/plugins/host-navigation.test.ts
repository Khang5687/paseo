import { describe, expect, it } from "vitest";
import { buildHostAgentDetailRoute, buildHostWorkspaceRoute } from "@/utils/host-routes";
import { createPluginHostNavigation } from "./host-navigation-model";
import { useSidebarViewStore } from "../stores/sidebar-view-store";

describe("plugin host navigation", () => {
  function setup(electron = true, onNavigate?: () => void) {
    const destinations: unknown[] = [];
    const browsers: string[] = [];
    const drafts: { serverId: string; text: string }[] = [];
    const focusedHosts: string[] = [];
    const workspaces = new Set(["selected:one", "remote:two"]);
    const navigation = createPluginHostNavigation("selected", {
      browserAvailable: electron,
      isHostRegistered: (serverId: string) => serverId === "selected" || serverId === "remote",
      resolveWorkspace: ({ serverId, workspaceId }) =>
        workspaces.has(`${serverId}:${workspaceId}`) ? workspaceId : null,
      openAgent: (input) => {
        destinations.push(input);
        return buildHostAgentDetailRoute(input.serverId, input.agentId);
      },
      openWorkspace: (input) => {
        destinations.push(input);
        return buildHostWorkspaceRoute(input.serverId, input.workspaceId);
      },
      focusHost: (serverId) => {
        focusedHosts.push(serverId);
        useSidebarViewStore.getState().focusHost(serverId);
      },
      createBrowser: ({ initialUrl }) => {
        browsers.push(initialUrl);
        return { browserId: `browser-${browsers.length}` };
      },
      createDraft: (input) => {
        drafts.push(input);
        return `draft-${drafts.length}`;
      },
      onNavigate,
    });
    return { navigation, destinations, browsers, drafts, workspaces, focusedHosts };
  }

  it("focuses the destination host and clears filters that could hide its workspace", () => {
    useSidebarViewStore.setState({
      groupMode: "status",
      hostFilters: ["selected", "other"],
      projectFilters: ["old-project"],
      labelFilter: { labels: ["urgent"] },
    });
    const { navigation, destinations, focusedHosts } = setup(false);
    navigation.openAgent({ serverId: "remote", agentId: "agent-2", focusHost: true });
    expect(focusedHosts).toEqual(["remote"]);
    expect(destinations).toEqual([{ serverId: "remote", agentId: "agent-2" }]);
    expect(useSidebarViewStore.getState()).toMatchObject({
      groupMode: "status",
      hostFilters: ["remote"],
      projectFilters: [],
      labelFilter: { labels: [] },
    });
  });

  it("creates and focuses a local browser in the selected or explicit host workspace", () => {
    const { navigation, destinations, browsers } = setup();
    navigation.openBrowser!({ url: "https://example.com/one", workspaceId: "one" });
    navigation.openBrowser!({
      url: "https://example.com/two",
      workspaceId: "two",
      serverId: "remote",
    });
    expect(browsers).toEqual(["https://example.com/one", "https://example.com/two"]);
    expect(destinations).toEqual([
      {
        serverId: "selected",
        workspaceId: "one",
        target: { kind: "browser", browserId: "browser-1" },
      },
      {
        serverId: "remote",
        workspaceId: "two",
        target: { kind: "browser", browserId: "browser-2" },
      },
    ]);
  });

  it("can return from a remote workspace to the installation host without toggling it off", () => {
    const { navigation, destinations, focusedHosts } = setup();
    navigation.openWorkspace({ serverId: "remote", workspaceId: "two", focusHost: true });
    navigation.openWorkspace({ workspaceId: "one", focusHost: true });
    navigation.openWorkspace({ workspaceId: "one", focusHost: true });
    expect(focusedHosts).toEqual(["remote", "selected", "selected"]);
    expect(destinations).toEqual([
      { serverId: "remote", workspaceId: "two" },
      { serverId: "selected", workspaceId: "one" },
      { serverId: "selected", workspaceId: "one" },
    ]);
    expect(useSidebarViewStore.getState().hostFilters).toEqual(["selected"]);
  });

  it("focuses the host in the returned route for padded host IDs", () => {
    const { navigation, destinations, focusedHosts } = setup();
    navigation.openAgent({ serverId: " remote ", agentId: "agent-2", focusHost: true });
    navigation.openWorkspace({ serverId: " selected ", workspaceId: "one", focusHost: true });

    expect(destinations).toEqual([
      { serverId: " remote ", agentId: "agent-2" },
      { serverId: " selected ", workspaceId: "one" },
    ]);
    expect(focusedHosts).toEqual(["remote", "selected"]);
    expect(useSidebarViewStore.getState().hostFilters).toEqual(["selected"]);
  });

  it("leaves existing sidebar filters alone unless explicitly requested", () => {
    useSidebarViewStore.setState({
      hostFilters: ["remote"],
      projectFilters: ["pinned-project"],
      labelFilter: { labels: ["urgent"] },
    });
    const { navigation, destinations, focusedHosts } = setup();
    navigation.openAgent({ agentId: "agent-1", serverId: " remote " });
    navigation.openWorkspace({ workspaceId: "one", serverId: " selected ", focusHost: false });
    expect(destinations).toEqual([
      { serverId: " remote ", agentId: "agent-1" },
      { serverId: " selected ", workspaceId: "one" },
    ]);
    expect(focusedHosts).toEqual([]);
    expect(useSidebarViewStore.getState()).toMatchObject({
      hostFilters: ["remote"],
      projectFilters: ["pinned-project"],
      labelFilter: { labels: ["urgent"] },
    });
    expect(navigation.supportsFocusHost).toBe(true);
  });

  it("preserves sidebar filters when the navigation route has no destination", () => {
    const filters = {
      hostFilters: ["selected"],
      projectFilters: ["pinned-project"],
      labelFilter: { labels: ["urgent"] },
    };
    useSidebarViewStore.setState(filters);
    const { navigation } = setup();
    navigation.openAgent({ serverId: "remote", agentId: " ", focusHost: true });
    navigation.openWorkspace({ serverId: "remote", workspaceId: "", focusHost: true });

    expect(useSidebarViewStore.getState()).toMatchObject(filters);
  });

  it("preserves sidebar filters when the destination host has been removed", () => {
    const filters = {
      hostFilters: ["selected"],
      projectFilters: ["pinned-project"],
      labelFilter: { labels: ["urgent"] },
    };
    useSidebarViewStore.setState(filters);
    const { navigation, destinations } = setup();
    navigation.openAgent({ serverId: "removed", agentId: "agent-2", focusHost: true });
    navigation.openWorkspace({ serverId: "removed", workspaceId: "two", focusHost: true });

    expect(useSidebarViewStore.getState()).toMatchObject(filters);
    expect(destinations).toEqual([
      { serverId: "removed", agentId: "agent-2" },
      { serverId: "removed", workspaceId: "two" },
    ]);
  });

  it("does not change the filter when navigation rejects the target", () => {
    const focusedHosts: string[] = [];
    const unavailable = () => {
      throw new Error("Target unavailable");
    };
    const navigation = createPluginHostNavigation("selected", {
      browserAvailable: false,
      isHostRegistered: () => true,
      resolveWorkspace: () => null,
      openAgent: unavailable,
      openWorkspace: unavailable,
      createBrowser: unavailable,
      createDraft: unavailable,
      focusHost: (serverId) => focusedHosts.push(serverId),
    });
    expect(() => navigation.openAgent({ agentId: "missing", focusHost: true })).toThrow(
      "Target unavailable",
    );
    expect(() => navigation.openWorkspace({ workspaceId: "missing", focusHost: true })).toThrow(
      "Target unavailable",
    );
    expect(focusedHosts).toEqual([]);
  });

  it("refuses unknown or removed workspaces before creating browser records", () => {
    const { navigation, destinations, browsers, workspaces } = setup();
    expect(() =>
      navigation.openBrowser!({ url: "https://example.com", workspaceId: "missing" }),
    ).toThrow("Workspace is unavailable");
    expect(() =>
      navigation.openBrowser!({
        url: "https://example.com",
        workspaceId: "one",
        serverId: "unknown",
      }),
    ).toThrow("Workspace is unavailable");
    workspaces.delete("selected:one");
    expect(() =>
      navigation.openBrowser!({ url: "https://example.com", workspaceId: "one" }),
    ).toThrow("Workspace is unavailable");
    expect(destinations).toEqual([]);
    expect(browsers).toEqual([]);
  });

  it("exposes no browser capability outside Electron and creates no tabs", () => {
    const { navigation, destinations, browsers } = setup(false);
    expect(navigation.openBrowser).toBeUndefined();
    expect(destinations).toEqual([]);
    expect(browsers).toEqual([]);
  });

  it.each(["javascript:alert(1)", "file:///tmp/file", "/relative", "invalid"])(
    "rejects %s before creating a browser",
    (url) => {
      const { navigation, browsers, destinations } = setup();
      expect(() => navigation.openBrowser!({ url, workspaceId: "one" })).toThrow("HTTP(S)");
      expect(browsers).toEqual([]);
      expect(destinations).toEqual([]);
    },
  );

  it("rejects an empty workspace before creating a browser", () => {
    const { navigation, browsers } = setup();
    expect(() => navigation.openBrowser!({ url: "https://example.com", workspaceId: "" })).toThrow(
      "workspaceId",
    );
    expect(browsers).toEqual([]);
  });

  it("opens a labelled draft with its text on the selected or explicit host", () => {
    const { navigation, destinations, drafts } = setup(false);
    navigation.openAgentDraft!({
      workspaceId: "one",
      text: "Fix the login page",
      labels: { project: "home", task: "HOME-7" },
    });
    navigation.openAgentDraft!({ workspaceId: "two", serverId: "remote" });
    expect(drafts).toEqual([
      { serverId: "selected", text: "Fix the login page" },
      { serverId: "remote", text: "" },
    ]);
    expect(destinations).toEqual([
      {
        serverId: "selected",
        workspaceId: "one",
        target: { kind: "draft", draftId: "draft-1", labels: { project: "home", task: "HOME-7" } },
      },
      { serverId: "remote", workspaceId: "two", target: { kind: "draft", draftId: "draft-2" } },
    ]);
  });

  it("refuses a draft for an unknown workspace or bad labels before writing any text", () => {
    const { navigation, destinations, drafts } = setup();
    expect(() => navigation.openAgentDraft!({ workspaceId: "missing", text: "x" })).toThrow(
      "Workspace is unavailable",
    );
    expect(() => navigation.openAgentDraft!({ workspaceId: " ", text: "x" })).toThrow(
      "workspaceId",
    );
    expect(() =>
      navigation.openAgentDraft!({ workspaceId: "one", text: "x", labels: { " ": "home" } }),
    ).toThrow("Labels");
    expect(() =>
      navigation.openAgentDraft!({
        workspaceId: "one",
        text: "x",
        labels: { task: 7 as unknown as string },
      }),
    ).toThrow("Labels");
    expect(drafts).toEqual([]);
    expect(destinations).toEqual([]);
  });

  it("reports each navigation that succeeds, after it happened", () => {
    const destinationsAtReport: number[] = [];
    const { navigation, destinations } = setup(true, () =>
      destinationsAtReport.push(destinations.length),
    );

    navigation.openAgent({ agentId: "agent-1" });
    navigation.openWorkspace({ workspaceId: "one" });
    navigation.openBrowser!({ url: "https://example.com", workspaceId: "one" });
    navigation.openAgentDraft!({ workspaceId: "one" });

    expect(destinationsAtReport).toEqual([1, 2, 3, 4]);
  });

  it("reports nothing when navigation rejects the target", () => {
    let reported = 0;
    const { navigation } = setup(true, () => {
      reported += 1;
    });

    expect(() =>
      navigation.openBrowser!({ url: "ftp://example.com", workspaceId: "one" }),
    ).toThrow();
    expect(() =>
      navigation.openBrowser!({ url: "https://example.com", workspaceId: "missing" }),
    ).toThrow();
    expect(reported).toBe(0);
  });
});

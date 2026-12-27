import { array, assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import { createRef, useMemo } from "react";
import { View } from "react-native";
import { afterEach, beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { CHAT_LAUNCH_TARGET } from "@/new-workspace-launch/target";
import type { HostProjectListItem } from "@/projects/host-projects";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { makeHost } from "@/test/seed-hosts";
import { useNewWorkspaceForm, type NewWorkspaceFormProps } from "./index";

const WORDS = ["paseo", "omni-inventory", "bible", "scroll", "app", "website", "2026"];
const HOSTS = ["Omen", "MacBook", "HP laptop", "mac-mini", "Local", "work-server"];

beforeEach(() => page.viewport(1180, 820));
afterEach(unmountFromApp);

function nothing() {}
const picker = () => ({
  anchorRef: createRef<View>(),
  open: nothing,
  openState: false,
  onOpenChange: nothing,
});

function formProps(projectName: string, hostLabel: string): NewWorkspaceFormProps {
  const project = {
    viewKey: "prj",
    projectId: "prj",
    projectName,
  } as unknown as HostProjectListItem;
  return {
    isCompact: false,
    isPending: false,
    pluginItems: null,
    hiddenFromAgents: { value: false, onValueChange: nothing },
    project: {
      ...picker(),
      options: [],
      projectByOptionId: new Map(),
      iconDataByProjectViewKey: new Map(),
      choice: { kind: "project", project },
      selectedOptionId: "prj",
      selectedServerId: "srv",
      supportsWorkspaceMultiplicity: true,
      onSelect: nothing,
      onAddProject: nothing,
    },
    host: {
      ...picker(),
      allHosts: [makeHost("srv", hostLabel)],
      selectedServerId: "srv",
      onSelect: nothing,
      onAddHost: nothing,
    },
    isolation: {
      ...picker(),
      choice: "local",
      canCreateWorktree: true,
      onSelect: nothing,
      existingWorktrees: [],
      existingWorktreePath: null,
      onChooseExistingWorktree: nothing,
    },
    base: {
      ...picker(),
      selectedSourceDirectory: "/repo",
      selectedItem: null,
      triggerLabel: "main",
      options: [],
      itemById: new Map(),
      selectedOptionId: "",
      onSelect: nothing,
      setSearchQuery: nothing,
      isBranchesLoading: false,
      isBranchesFetching: false,
      isPrsFetching: false,
      showRefPicker: true,
      worktrees: [],
      actionFor: { branches: "base", "github-pr": "checkout" } as never,
      onActionChange: nothing,
      canChooseAction: false,
      changeRequestContext: undefined,
    },
    launch: {
      serverId: "srv",
      target: CHAT_LAUNCH_TARGET,
      onChange: nothing,
      profiles: [],
      disabled: false,
    },
  };
}

function Form({ project, host, width }: { project: string; host: string; width: number }) {
  const props = useMemo(() => formProps(project, host), [host, project]);
  const style = useMemo(() => ({ width }), [width]);
  return <View style={style}>{useNewWorkspaceForm(props)}</View>;
}

/** The words on the row that end in "…" or run past its end. */
async function readCutWords(project: string, host: string, width: number): Promise<string[]> {
  await mountInApp(<Form project={project} host={host} width={width} />);
  await expect.poll(() => find("new-workspace-ref-picker-row")).not.toBeNull();
  const row = find("new-workspace-ref-picker-row");
  if (!row) throw new Error("The row is not on screen");
  const end = row.getBoundingClientRect().right;
  const texts = [...row.querySelectorAll<HTMLElement>("*")].filter(
    (element) => element.children.length === 0 && element.textContent,
  );
  expect(texts.map((text) => text.textContent)).toContain(host);
  return texts
    .filter(
      (text) => text.scrollWidth > text.clientWidth || text.getBoundingClientRect().right > end + 1,
    )
    .map((text) => text.textContent ?? "");
}

it("rule: a long project name on the New workspace row cuts no other field", async () => {
  await assertProperty(
    asyncProperty(
      array(constantFrom(...WORDS), { minLength: 1, maxLength: 8 }),
      constantFrom(...HOSTS),
      integer({ min: 420, max: 900 }),
      async (words, host, width) => {
        const project = words.join("-");
        const cut = await readCutWords(project, host, width);
        expect(cut.filter((text) => text !== project)).toEqual([]);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("shows the host and Hidden from agents whole beside a long name on an iPad", async () => {
  const project = "omni-inventory-website-with-a-long-name";
  expect(await readCutWords(project, "Omen", 500)).not.toContain("Omen");
  expect(await readCutWords(project, "Omen", 500)).not.toContain("Hidden from agents");
});

import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  nat,
  record,
} from "fast-check";
import { act, useEffect, useState } from "react";
import { View } from "react-native";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { useChangedFileBeside, useChangedFileReaderStore } from "@/changed-file-reader/store";
import type { DiffFileHeader } from "@/git/diff-snapshot";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { ChangedFilesTree } from "./changed-files-tree";

const WORKSPACE = "srv:ws-tree";
const PATHS = ["README.md", "src/app.ts", "src/ui/button.tsx", "src/ui/card.tsx", "docs/a.md"];
const FILES: DiffFileHeader[] = PATHS.map((path) => ({
  path,
  isNew: false,
  isDeleted: false,
  additions: 1,
  deletions: 0,
}));
const MODE = { kind: "working" } as const;
const FRAME = { width: 320, height: 700 };

let reopenList = () => {};

/** The place of the list, which he can close and open again beside the file he reads. */
function ListPlace() {
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    reopenList = () => act(() => setOpened((times) => times + 1));
  }, []);
  return <ListWithReader key={opened} />;
}

/** The list beside the chat, with the reader as the workspace wires it. */
function ListWithReader() {
  const shownPath = useChangedFileBeside(WORKSPACE);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  return (
    <View style={FRAME}>
      <ChangedFilesTree
        files={FILES}
        mode={MODE}
        shownPath={shownPath}
        onSelectFile={openFile}
        collapsedFolderPaths={collapsed}
        onCollapsedFolderPathsChange={setCollapsed}
      />
    </View>
  );
}

function openFile(path: string) {
  useChangedFileReaderStore.getState().open(WORKSPACE, path);
}

const row = (index: number) => find(`diff-tree-file-${index}-toggle`);

function markedFiles(): string[] {
  return PATHS.filter((_, index) => row(index)?.getAttribute("aria-selected") === "true");
}

afterEach(() => {
  unmountFromApp();
  act(() => useChangedFileReaderStore.setState({ available: false, pathByWorkspace: {} }));
});

const anyStep = record({
  does: constantFrom(
    "tap in the list",
    "next or previous in the file",
    "close the file",
    "close the list and open it again",
  ),
  file: nat(PATHS.length - 1),
});

it("rule: the list marks the file he read last, however he came to it", async () => {
  await page.viewport(1180, 820);
  await assertProperty(
    asyncProperty(array(anyStep, { minLength: 1, maxLength: 8 }), async (steps) => {
      unmountFromApp();
      act(() => useChangedFileReaderStore.setState({ available: true, pathByWorkspace: {} }));
      await mountInApp(<ListPlace />);
      let lastRead: string[] = [];
      let open: string[] = [];
      for (const { does, file } of steps) {
        const path = PATHS[file]!;
        if (does === "tap in the list" || does === "next or previous in the file") {
          lastRead = [path];
          open = [path];
        }
        if (does === "close the file") open = [];
        if (does === "close the list and open it again") {
          reopenList();
          // A new list knows the file that is open now, not the ones before.
          lastRead = open;
        } else if (does === "tap in the list") {
          await page.getByTestId(`diff-tree-file-${file}-toggle`).click();
        } else if (does === "close the file") {
          act(() => useChangedFileReaderStore.getState().close(WORKSPACE));
        } else act(() => openFile(path));
        await expect.poll(markedFiles).toEqual(lastRead);
      }
    }),
    { numRuns: 25 },
  );
}, 60_000);

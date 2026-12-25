import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  property,
  record,
  tuple,
} from "fast-check";
import { act, cleanup, render } from "@testing-library/react";
import { View } from "react-native";
import { afterEach, expect, it } from "vitest";
import { fileMentionOption } from "@/composer/file-mention-option";
import { Autocomplete } from "./autocomplete";

afterEach(cleanup);

const WIDTHS = [358, 520, 900];
const LIST_STYLES = new Map(WIDTHS.map((width) => [width, { width, height: 400 }]));
function ignore() {}

/** The @ list over a message box `width` wide, listing `paths`. */
function showFiles(paths: readonly string[], width: number) {
  const options = paths.map((path) => fileMentionOption({ path, kind: "file" }));
  const { container } = render(
    <div style={LIST_STYLES.get(width)}>
      <View>
        <Autocomplete options={options} selectedIndex={0} onSelect={ignore} maxHeight={400} />
      </View>
    </div>,
  );
  return container;
}

/** The names he can read to their end, in the order they are listed. */
function wholeNames(list: HTMLElement, names: ReadonlySet<string>): string[] {
  const texts = Array.from(list.querySelectorAll<HTMLElement>("[dir=auto]"));
  const shown = texts.filter((text) => names.has(text.textContent ?? ""));
  return shown
    .filter((text) => text.scrollWidth <= text.clientWidth)
    .map((text) => text.textContent ?? "");
}

const folderNames = constantFrom("packages", "app", "src", "composer", "screens", "new-workspace");
const files = record({
  folders: array(folderNames, { maxLength: 9 }),
  name: tuple(
    constantFrom("index", "message-input", "single-pane-host"),
    integer({ min: 0, max: 9 }),
  ).map(([stem, number]) => `${stem}-${number}.test.ts`),
});

it("rule: the @ list shows every file's whole name, however deep its folder is", () => {
  assertProperty(
    property(
      array(files, { minLength: 1, maxLength: 5 }),
      constantFrom(...WIDTHS),
      (picked, width) => {
        const paths = [...new Set(picked.map(({ folders, name }) => [...folders, name].join("/")))];
        const names = paths.map((path) => path.slice(path.lastIndexOf("/") + 1));
        let list!: HTMLElement;
        act(() => {
          list = showFiles(paths, width);
        });
        expect(wholeNames(list, new Set(names)).toSorted()).toEqual(names.toSorted());
        for (const path of paths) {
          const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
          if (folder) expect(list.textContent).toContain(folder);
        }
        cleanup();
      },
    ),
    { numRuns: 25 },
  );
});

it("shows message-input.tsx on a phone, with the folder it is in below", () => {
  const list = showFiles(["packages/app/src/composer/input/message-input.tsx"], 358);
  expect(wholeNames(list, new Set(["message-input.tsx"]))).toEqual(["message-input.tsx"]);
  expect(list.textContent).toContain("packages/app/src/composer/input");
});

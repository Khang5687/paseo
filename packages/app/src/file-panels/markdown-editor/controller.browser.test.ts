import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import {
  createLiveMarkdownEditor,
  type LiveMarkdownEditor,
  type LiveMarkdownLabels,
  type LiveMarkdownLayout,
} from "./controller";

const LABELS: LiveMarkdownLabels = {
  addRow: "Row",
  addColumn: "Column",
  newColumn: "New",
  checkbox: "Checkbox",
  openLink: "Open link",
  slash: {
    heading: "Heading",
    list: "List",
    checkbox: "Checkbox list",
    table: "Table",
    code: "Code block",
    link: "Link",
    quote: "Quote",
  },
  bar: {
    bold: "Bold",
    italic: "Italic",
    list: "List",
    checkbox: "Checkbox",
    slash: "Insert",
    undo: "Undo",
    hide: "Hide keyboard",
  },
};

const DESKTOP: LiveMarkdownLayout = { compact: false, keyboardBar: false, linkButton: false };

const mounted: { editor: LiveMarkdownEditor; host: HTMLElement }[] = [];

afterEach(() => {
  for (const { editor, host } of mounted.splice(0)) {
    editor.destroy();
    host.remove();
  }
});

function mount(content: string, layout: LiveMarkdownLayout = DESKTOP) {
  const host = document.createElement("div");
  host.style.cssText = "width:700px;height:500px;display:flex;flex-direction:column;";
  document.body.append(host);
  const changes: string[] = [];
  const editor = createLiveMarkdownEditor(host, {
    content,
    docPath: "/repo/docs/plan.md",
    appearance: { colorScheme: "light", tokens: { "--ome-bg": "#ffffff" } },
    layout,
    labels: LABELS,
    onChange: (next) => changes.push(next),
  });
  mounted.push({ editor, host });
  return { editor, host, changes, last: () => changes[changes.length - 1] };
}

async function find<T extends Element>(host: HTMLElement, selector: string): Promise<T> {
  await expect.poll(() => host.querySelector(selector)).not.toBeNull();
  return host.querySelector<T>(selector)!;
}

const TABLE = [
  "# Plan",
  "",
  "| Task | Done |",
  "| --- | --- |",
  "| Ship | [ ] |",
  "| Test | [x] |",
  "",
].join("\n");

describe("live Markdown editor", () => {
  it("saves byte for byte: BOM, CRLF and untouched lines stay as they were", () => {
    const source = "\uFEFF# Title\r\n\r\nSome  *text*  here.\r\n- [ ] item\r\n";
    const { editor, last } = mount(source);
    const view = editor.view;
    const end = view.state.doc.line(1).to;
    view.dispatch({ changes: { from: end, insert: "!" }, userEvent: "input.type" });
    expect(last()).toBe("\uFEFF# Title!\r\n\r\nSome  *text*  here.\r\n- [ ] item\r\n");
    expect(editor.getContent()).toBe(last());
  });

  it("follows outside changes without reporting them as edits", () => {
    const { editor, changes } = mount("one\n");
    editor.setContent("one\ntwo\n");
    expect(editor.view.state.doc.toString()).toBe("one\ntwo\n");
    expect(changes).toEqual([]);
    editor.setContent("one\ntwo\n");
    expect(changes).toEqual([]);
  });

  it("ticks a box in a table cell by changing only that character", async () => {
    const { host, last } = mount(TABLE);
    const box = await find<HTMLElement>(host, 'td .pmd-cell-box[data-state="unchecked"]');
    await userEvent.click(box);
    expect(last()).toBe(TABLE.replace("| Ship | [ ] |", "| Ship | [x] |"));
    await find(host, 'td[data-om-row="1"] .pmd-cell-box[data-state="checked"]');
  });

  it("types into a drawn cell and changes only that cell", async () => {
    const { host, last } = mount(TABLE);
    const cell = await find<HTMLElement>(host, 'td[data-om-row="1"][data-om-col="0"]');
    await userEvent.click(cell);
    await find(host, ".om-table-cell-editing");
    await userEvent.keyboard("{End}ped");
    await expect.poll(last).toContain("Shipped");
    expect(last()).toBe(TABLE.replace("| Ship |", "| Shipped |"));
  });

  it("adds a row and a column with the table's buttons", async () => {
    const { host, last } = mount(TABLE);
    const addRow = await find<HTMLButtonElement>(host, '[data-pmd-table-action="row"]');
    await userEvent.click(addRow);
    expect(last()).toBe(TABLE.replace("| Test | [x] |", "| Test | [x] |\n|  |  |"));
    const addColumn = await find<HTMLButtonElement>(host, '[data-pmd-table-action="column"]');
    await userEvent.click(addColumn);
    expect(last()).toBe(
      [
        "# Plan",
        "",
        "| Task | Done | New |",
        "| --- | --- | --- |",
        "| Ship | [ ] |  |",
        "| Test | [x] |  |",
        "|  |  |  |",
        "",
      ].join("\n"),
    );
  });

  it("opens the insert menu on a typed slash and inserts the picked block", async () => {
    const { editor, host, last } = mount("Intro\n");
    editor.view.dispatch({ selection: { anchor: editor.view.state.doc.length } });
    editor.focus();
    await userEvent.keyboard("/");
    const menu = await find<HTMLElement>(document.body, ".pmd-slash-menu");
    expect(menu.querySelectorAll(".pmd-slash-item")).toHaveLength(7);
    await userEvent.keyboard("tab");
    await expect.poll(() => menu.querySelectorAll(".pmd-slash-item").length).toBe(1);
    await userEvent.keyboard("{Enter}");
    expect(last()).toBe("Intro\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |");
    expect(host.ownerDocument.querySelector(".pmd-slash-menu")).toBeNull();
  });

  it("does not open the menu when the cursor lands on an old slash", () => {
    const { editor } = mount("/existing\n");
    editor.view.dispatch({ selection: { anchor: 1 } });
    expect(document.querySelector(".pmd-slash-menu")).toBeNull();
  });

  it("shows the keyboard bar while focused and formats from it", async () => {
    const { editor, host, last } = mount("word\n", {
      compact: true,
      keyboardBar: true,
      linkButton: true,
    });
    const bar = await find<HTMLElement>(host, ".pmd-keyboard-bar");
    expect(bar.style.display).toBe("none");
    editor.view.dispatch({ selection: { anchor: 0, head: 4 } });
    editor.focus();
    await expect.poll(() => bar.style.display).toBe("flex");
    await userEvent.click(bar.querySelector<HTMLElement>('[data-command="bold"]')!);
    expect(last()).toBe("**word**\n");
    await userEvent.click(bar.querySelector<HTMLElement>('[data-command="checkbox"]')!);
    expect(last()).toBe("- [ ] **word**\n");
    await userEvent.click(bar.querySelector<HTMLElement>('[data-command="undo"]')!);
    expect(last()).toBe("**word**\n");
  });
});

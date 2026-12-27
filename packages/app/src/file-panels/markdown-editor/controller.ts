import {
  Compartment,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from "@codemirror/state";
import {
  EditorView,
  ViewPlugin,
  keymap,
  showTooltip,
  type Tooltip,
  type TooltipView,
} from "@codemirror/view";
import {
  configureEditorEnvironment,
  createEditorState,
  mountEditor,
  openMarkdownText,
  saveMarkdownText,
  type MarkdownEditor,
  type MarkdownText,
} from "@openmarkdown-dev/editor/no-diagrams";
import {
  KEYBOARD_BAR_COMMANDS,
  insertSlash,
  toggleCheckboxItem,
  toggleListItem,
  wrapSelection,
  type KeyboardBarCommand,
} from "./format-commands";
import { linkHrefAt, resolveLinkTarget } from "./link-target";
import {
  applySlashCommand,
  matchingSlashCommands,
  slashQueryAt,
  type SlashCommandId,
  type SlashQuery,
} from "./slash-commands";
import { addTableColumn, addTableRow, tableCellBoxState, toggleTableCellBox } from "./table-edits";
import { ADDON_THEME, COMPACT_THEME, KEYBOARD_BAR_STYLE, KEYBOARD_BUTTON_STYLE } from "./styles";

/** The words the add-ons draw. The editor's own words follow `language`. */
export interface LiveMarkdownLabels {
  addRow: string;
  addColumn: string;
  /** The header of a column added with the add-column button. */
  newColumn: string;
  checkbox: string;
  openLink: string;
  slash: Record<SlashCommandId, string>;
  bar: Record<KeyboardBarCommand, string>;
}

export interface LiveMarkdownAppearance {
  colorScheme: "light" | "dark";
  /** `--ome-*` theme variables, set on the editor root. */
  tokens: Record<string, string>;
}

export interface LiveMarkdownLayout {
  /** Phone width: table cells wrap instead of the table scrolling sideways. */
  compact: boolean;
  /** Show the bar above the keyboard while the editor has focus. */
  keyboardBar: boolean;
  /** Tapping a link has no modifier key to follow it: show an open button beside the cursor. */
  linkButton: boolean;
}

export type LiveMarkdownLanguage = "en" | "zh" | "ja" | "ko";

export interface LiveMarkdownEditorOptions {
  content: string;
  /** Absolute path of the file, for relative links and images. */
  docPath: string | null;
  appearance: LiveMarkdownAppearance;
  layout: LiveMarkdownLayout;
  labels: LiveMarkdownLabels;
  language?: LiveMarkdownLanguage;
  /** The new file content after a user edit, byte for byte except what the user changed. */
  onChange(content: string): void;
  onSave?(): void;
  /** A URL the page may load for an image written as `src`, or null for none. */
  loadImage?(src: string): Promise<string | null>;
  openFile?(path: string, fragment: string | null): void;
  openExternal?(url: string): void;
}

export interface LiveMarkdownEditor {
  readonly view: EditorView;
  getContent(): string;
  /** Shows content that changed outside the editor. Equal content does nothing. */
  setContent(content: string): void;
  setAppearance(appearance: LiveMarkdownAppearance): void;
  setLayout(layout: LiveMarkdownLayout): void;
  runCommand(command: KeyboardBarCommand): void;
  focus(): void;
  destroy(): void;
}

const DIRECT_IMAGE = /^(https:|data:image\/|blob:)/i;

/** Image URLs by `src`; a miss starts a load and draws the images again when it lands. */
class ImageUrls {
  private readonly urls = new Map<string, string | null>();

  constructor(
    private readonly load: ((src: string) => Promise<string | null>) | undefined,
    private readonly onLoaded: () => void,
  ) {}

  resolve(src: string): string | null {
    if (DIRECT_IMAGE.test(src)) return src;
    if (!this.load) return null;
    if (this.urls.has(src)) return this.urls.get(src) ?? null;
    this.urls.set(src, null);
    void this.fetch(this.load, src);
    return null;
  }

  /** A failed load stays a miss: the image shows as its alt text, as in the read-only preview. */
  private async fetch(load: (src: string) => Promise<string | null>, src: string): Promise<void> {
    const url = await load(src).catch(() => null);
    if (!url) return;
    this.urls.set(src, url);
    this.onLoaded();
  }
}

interface SlashMenuState {
  query: SlashQuery;
  index: number;
}

const moveSlashMenu = StateEffect.define<number>();
const closeSlashMenu = StateEffect.define<null>();

function slashMenu(labels: () => LiveMarkdownLabels): Extension {
  const items = (query: string) => matchingSlashCommands(query, labels().slash);
  const field = StateField.define<SlashMenuState | null>({
    create: () => null,
    update(value, tr) {
      if (tr.effects.some((effect) => effect.is(closeSlashMenu))) return null;
      const step = tr.effects.reduce(
        (sum, effect) => (effect.is(moveSlashMenu) ? sum + effect.value : sum),
        0,
      );
      let next = value;
      if (next && step !== 0) {
        const count = items(next.query.query).length;
        next = { ...next, index: (((next.index + step) % count) + count) % count };
      }
      if (!tr.docChanged && !tr.selection) return next;
      const query = slashQueryAt(tr.state);
      // The menu opens only on typing, so moving the cursor onto an old "/" leaves it shut.
      if (!query || (!next && !tr.isUserEvent("input"))) return null;
      if (next && next.query.from !== query.from) return null;
      const count = items(query.query).length;
      if (count === 0) return null;
      const index = next && next.query.query === query.query ? Math.min(next.index, count - 1) : 0;
      return { query, index };
    },
  });

  const apply = (view: EditorView, state: SlashMenuState, index: number) => {
    const command = items(state.query.query)[index];
    if (command) view.dispatch(applySlashCommand(state.query, command));
  };

  const createMenu = (view: EditorView): TooltipView => {
    const dom = document.createElement("div");
    dom.className = "pmd-slash-menu";
    dom.setAttribute("role", "listbox");
    dom.dataset.testid = "markdown-editor-slash-menu";
    dom.addEventListener("pointerdown", (event) => event.preventDefault());
    dom.addEventListener("mousedown", (event) => event.preventDefault());
    const render = (state: EditorState) => {
      const value = state.field(field);
      if (!value) return;
      dom.replaceChildren(
        ...items(value.query.query).map((command, index) => {
          const item = document.createElement("div");
          item.className = "pmd-slash-item";
          item.setAttribute("role", "option");
          item.setAttribute("aria-selected", String(index === value.index));
          item.dataset.command = command.id;
          const icon = document.createElement("span");
          icon.className = "pmd-slash-icon";
          icon.textContent = command.icon;
          const label = document.createElement("span");
          label.className = "pmd-slash-label";
          label.textContent = labels().slash[command.id];
          const hint = document.createElement("span");
          hint.className = "pmd-slash-hint";
          hint.textContent = command.hint;
          item.append(icon, label, hint);
          item.addEventListener("click", () => {
            const current = view.state.field(field);
            if (current) apply(view, current, index);
          });
          return item;
        }),
      );
    };
    render(view.state);
    return { dom, update: (update) => render(update.state) };
  };

  const tooltip = showTooltip.compute([field], (state): Tooltip | null => {
    const value = state.field(field);
    return value ? { pos: value.query.from, above: false, create: createMenu } : null;
  });

  const whenOpen =
    (run: (view: EditorView, value: SlashMenuState) => void) => (view: EditorView) => {
      const value = view.state.field(field);
      if (!value) return false;
      run(view, value);
      return true;
    };

  return [
    field,
    tooltip,
    Prec.highest(
      keymap.of([
        {
          key: "ArrowDown",
          run: whenOpen((view) => view.dispatch({ effects: moveSlashMenu.of(1) })),
        },
        {
          key: "ArrowUp",
          run: whenOpen((view) => view.dispatch({ effects: moveSlashMenu.of(-1) })),
        },
        { key: "Enter", run: whenOpen((view, value) => apply(view, value, value.index)) },
        { key: "Tab", run: whenOpen((view, value) => apply(view, value, value.index)) },
        {
          key: "Escape",
          run: whenOpen((view) => view.dispatch({ effects: closeSlashMenu.of(null) })),
        },
      ]),
    ),
  ];
}

/** An open button beside the cursor when it sits in a link, for screens with no modifier keys. */
function linkButton(options: {
  docPath: () => string | null;
  label: () => string;
  open: (href: string) => void;
}): Extension {
  return showTooltip.compute(["selection", "doc"], (state): Tooltip | null => {
    const href = linkHrefAt(state);
    if (!href || !resolveLinkTarget(href, options.docPath())) return null;
    return {
      pos: state.selection.main.head,
      above: true,
      create: () => {
        const dom = document.createElement("button");
        dom.type = "button";
        dom.className = "pmd-link-button";
        dom.textContent = `${options.label()} ↗`;
        dom.dataset.testid = "markdown-editor-open-link";
        dom.addEventListener("pointerdown", (event) => event.preventDefault());
        dom.addEventListener("mousedown", (event) => event.preventDefault());
        dom.addEventListener("click", () => options.open(href));
        return { dom };
      },
    };
  });
}

function tableAddons(labels: () => LiveMarkdownLabels): Extension {
  return ViewPlugin.define((view) => {
    const tablePos = (element: Element): number | null => {
      const wrap = element.closest(".om-table-wrap");
      if (!wrap) return null;
      try {
        return view.posAtDOM(wrap);
      } catch {
        return null;
      }
    };

    const act = (target: Element) => {
      const pos = tablePos(target);
      if (pos === null) return;
      const doc = view.state.doc;
      const box = target.closest<HTMLElement>(".pmd-cell-box");
      const action = target.closest<HTMLElement>("[data-pmd-table-action]")?.dataset.pmdTableAction;
      let changes = null;
      if (box) {
        const cell = box.closest<HTMLElement>("[data-om-row]");
        if (!cell) return;
        changes = toggleTableCellBox(
          doc,
          pos,
          Number(cell.dataset.omRow),
          Number(cell.dataset.omCol),
        );
      } else if (action === "row") {
        changes = addTableRow(doc, pos);
      } else if (action === "column") {
        changes = addTableColumn(doc, pos, labels().newColumn);
      }
      if (changes) view.dispatch({ changes, userEvent: "input" });
    };

    // Capture on the content element runs before the table's own handlers, which would start
    // editing the cell under the press.
    const onPress = (event: Event) => {
      const target = event.target as Element | null;
      if (!target?.closest?.(".pmd-cell-box, [data-pmd-table-action]")) return;
      event.stopPropagation();
      if (event.type !== "touchstart" && event.cancelable) event.preventDefault();
      if (event.type === "click") act(target);
    };
    const pressEvents = ["pointerdown", "mousedown", "touchstart", "click"] as const;
    for (const type of pressEvents) view.contentDOM.addEventListener(type, onPress, true);

    const draw = () => {
      for (const wrap of view.contentDOM.querySelectorAll<HTMLElement>(".om-table-wrap")) {
        const pos = tablePos(wrap);
        if (pos === null) continue;
        const doc = view.state.doc;
        for (const cell of wrap.querySelectorAll<HTMLElement>("th[data-om-row], td[data-om-row]")) {
          if (cell.classList.contains("om-table-cell-editing")) continue;
          const state = tableCellBoxState(
            doc,
            pos,
            Number(cell.dataset.omRow),
            Number(cell.dataset.omCol),
          );
          const drawn = cell.querySelector<HTMLElement>(":scope > .pmd-cell-box");
          if (!state || drawn?.dataset.state === state) continue;
          const box = document.createElement("span");
          box.className = "pmd-cell-box";
          box.dataset.state = state;
          box.setAttribute("role", "checkbox");
          box.setAttribute("aria-checked", String(state === "checked"));
          box.setAttribute("aria-label", labels().checkbox);
          cell.replaceChildren(box);
        }
        if (!wrap.querySelector(":scope > .pmd-table-actions")) {
          const actions = document.createElement("div");
          actions.className = "pmd-table-actions";
          for (const [kind, label] of [
            ["row", labels().addRow],
            ["column", labels().addColumn],
          ] as const) {
            const button = document.createElement("button");
            button.type = "button";
            button.dataset.pmdTableAction = kind;
            button.dataset.testid = `markdown-editor-add-${kind}`;
            button.textContent = `+ ${label}`;
            actions.append(button);
          }
          wrap.append(actions);
        }
        wrap.toggleAttribute(
          "data-pmd-active",
          wrap.querySelector(".om-table-cell-editing") !== null,
        );
      }
    };
    const measure = { key: draw, read: () => null, write: draw };
    view.requestMeasure(measure);

    return {
      update: () => view.requestMeasure(measure),
      destroy: () => {
        for (const type of pressEvents) view.contentDOM.removeEventListener(type, onPress, true);
      },
    };
  });
}

class Controller implements LiveMarkdownEditor {
  readonly view: EditorView;
  private readonly editor: MarkdownEditor;
  private readonly root: HTMLDivElement;
  private readonly bar: HTMLDivElement;
  private readonly appearanceSlot = new Compartment();
  private readonly layoutSlot = new Compartment();
  private readonly images: ImageUrls;
  private file: MarkdownText;
  private content: string;
  private layout: LiveMarkdownLayout;
  private focused = false;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    parent: HTMLElement,
    private readonly options: LiveMarkdownEditorOptions,
  ) {
    this.content = options.content;
    this.file = openMarkdownText(options.content);
    this.layout = options.layout;
    this.images = new ImageUrls(options.loadImage, () => this.editor.refreshImages());
    if (options.language) configureEditorEnvironment({ language: options.language });

    this.root = document.createElement("div");
    this.root.className = "pmd-root";
    this.root.style.cssText = "display:flex;flex-direction:column;flex:1;height:100%;min-height:0;";
    this.setRootTokens(options.appearance);
    const host = document.createElement("div");
    host.style.cssText = "flex:1;min-height:0;position:relative;";
    this.bar = this.createBar();
    this.root.append(host, this.bar);
    parent.append(this.root);

    const labels = () => this.options.labels;
    const state = createEditorState({
      doc: this.file.text,
      docPath: options.docPath,
      tables: { widenColumns: false },
      diagrams: false,
      environment: this.environment(options.appearance),
      host: {
        onChange: (doc) => this.onDocChange(doc),
        resolveImage: (src) => this.images.resolve(src),
        openLink: options.openFile
          ? (path, fragment) => options.openFile?.(path, fragment)
          : undefined,
      },
      extensions: [
        this.appearanceSlot.of(this.appearanceExtension(options.appearance)),
        this.layoutSlot.of(this.layoutExtension(options.layout)),
        ADDON_THEME,
        tableAddons(labels),
        slashMenu(labels),
        Prec.high(
          keymap.of([
            {
              key: "Mod-s",
              run: () => {
                this.options.onSave?.();
                return true;
              },
            },
          ]),
        ),
      ],
    });
    this.editor = mountEditor(host, state);
    this.view = this.editor.view;
    this.watchFocus();
    this.followVisualViewport();
  }

  getContent(): string {
    return this.content;
  }

  setContent(content: string): void {
    if (content === this.content) return;
    this.content = content;
    this.file = openMarkdownText(content);
    this.editor.setDoc(this.file.text);
  }

  setAppearance(appearance: LiveMarkdownAppearance): void {
    this.editor.setEnvironment(this.environment(appearance));
    this.view.dispatch({
      effects: this.appearanceSlot.reconfigure(this.appearanceExtension(appearance)),
    });
    this.setRootTokens(appearance);
  }

  /** The keyboard bar sits outside the editor root, so it reads the tokens from here. */
  private setRootTokens(appearance: LiveMarkdownAppearance): void {
    for (const [name, value] of Object.entries(appearance.tokens)) {
      this.root.style.setProperty(name, value);
    }
  }

  setLayout(layout: LiveMarkdownLayout): void {
    this.layout = layout;
    this.view.dispatch({ effects: this.layoutSlot.reconfigure(this.layoutExtension(layout)) });
    this.showBar();
  }

  runCommand(command: KeyboardBarCommand): void {
    const target = this.focusedView();
    const inCell = target !== this.view;
    switch (command) {
      case "bold":
        target.dispatch(wrapSelection(target.state, "**"));
        break;
      case "italic":
        target.dispatch(wrapSelection(target.state, "*"));
        break;
      case "list":
        if (!inCell) target.dispatch(toggleListItem(target.state));
        break;
      case "checkbox":
        if (!inCell) target.dispatch(toggleCheckboxItem(target.state));
        break;
      case "slash":
        if (!inCell) target.dispatch(insertSlash(target.state));
        break;
      case "undo":
        this.editor.undo();
        break;
      case "hide":
        (document.activeElement as HTMLElement | null)?.blur();
        return;
    }
    target.focus();
  }

  focus(): void {
    this.editor.focus();
  }

  destroy(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.editor.destroy();
    this.root.remove();
  }

  private onDocChange(doc: string): void {
    // Any change the editor made that `setContent` did not ask for is the user's, whatever the
    // transaction was tagged with: the file must follow the document.
    const content = saveMarkdownText(doc, this.file);
    if (content === this.content) return;
    this.content = content;
    this.options.onChange(content);
  }

  private environment(appearance: LiveMarkdownAppearance) {
    return {
      colorScheme: appearance.colorScheme,
      openExternal: this.options.openExternal,
      copyText: (text: string) => navigator.clipboard?.writeText(text),
    };
  }

  private appearanceExtension(appearance: LiveMarkdownAppearance): Extension {
    const style = Object.entries(appearance.tokens)
      .map(([name, value]) => `${name}: ${value}`)
      .join("; ");
    return EditorView.editorAttributes.of({ style });
  }

  private layoutExtension(layout: LiveMarkdownLayout): Extension {
    const extensions: Extension[] = [];
    if (layout.compact) extensions.push(COMPACT_THEME);
    if (layout.linkButton) {
      extensions.push(
        linkButton({
          docPath: () => this.editor.docPath(),
          label: () => this.options.labels.openLink,
          open: (href) => this.openHref(href),
        }),
      );
    }
    return extensions;
  }

  private openHref(href: string): void {
    const target = resolveLinkTarget(href, this.editor.docPath());
    if (target?.kind === "external") this.options.openExternal?.(target.url);
    else if (target?.kind === "file") this.options.openFile?.(target.path, target.fragment);
  }

  /** The editor the keyboard is in: a table cell has its own. */
  private focusedView(): EditorView {
    const active = document.activeElement;
    const editor = active?.closest(".cm-editor");
    const nested =
      editor && editor !== this.view.dom ? EditorView.findFromDOM(editor as HTMLElement) : null;
    return nested ?? this.view;
  }

  private createBar(): HTMLDivElement {
    const bar = document.createElement("div");
    bar.className = "pmd-keyboard-bar";
    bar.dataset.testid = "markdown-editor-keyboard-bar";
    bar.setAttribute("role", "toolbar");
    bar.style.cssText = KEYBOARD_BAR_STYLE;
    bar.style.display = "none";
    bar.addEventListener("pointerdown", (event) => event.preventDefault());
    bar.addEventListener("mousedown", (event) => event.preventDefault());
    for (const command of KEYBOARD_BAR_COMMANDS) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.command = command;
      button.dataset.testid = `markdown-editor-bar-${command}`;
      button.setAttribute("aria-label", this.options.labels.bar[command]);
      button.title = this.options.labels.bar[command];
      button.textContent = BAR_GLYPHS[command];
      button.style.cssText = KEYBOARD_BUTTON_STYLE;
      if (command === "bold") button.style.fontWeight = "700";
      if (command === "italic") button.style.fontStyle = "italic";
      button.addEventListener("click", () => this.runCommand(command));
      bar.append(button);
    }
    return bar;
  }

  private showBar(): void {
    this.bar.style.display = this.layout.keyboardBar && this.focused ? "flex" : "none";
  }

  private watchFocus(): void {
    const sync = () => {
      this.focused = this.root.contains(document.activeElement);
      this.showBar();
    };
    // Focus moving between the text and a table cell passes through the body; wait for it to land.
    const onFocusOut = () => setTimeout(sync, 0);
    this.root.addEventListener("focusin", sync);
    this.root.addEventListener("focusout", onFocusOut);
    this.cleanups.push(() => {
      this.root.removeEventListener("focusin", sync);
      this.root.removeEventListener("focusout", onFocusOut);
    });
  }

  /** Keeps the bar above a keyboard that covers the page instead of shrinking it (iOS). */
  private followVisualViewport(): void {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const place = () => {
      const covered =
        this.root.getBoundingClientRect().bottom - (viewport.offsetTop + viewport.height);
      this.bar.style.transform = covered > 1 ? `translateY(${-covered}px)` : "";
    };
    viewport.addEventListener("resize", place);
    viewport.addEventListener("scroll", place);
    this.cleanups.push(() => {
      viewport.removeEventListener("resize", place);
      viewport.removeEventListener("scroll", place);
    });
  }
}

const BAR_GLYPHS: Record<KeyboardBarCommand, string> = {
  bold: "B",
  italic: "I",
  list: "•",
  checkbox: "☐",
  slash: "/",
  undo: "↶",
  hide: "⌄",
};

export function createLiveMarkdownEditor(
  parent: HTMLElement,
  options: LiveMarkdownEditorOptions,
): LiveMarkdownEditor {
  return new Controller(parent, options);
}

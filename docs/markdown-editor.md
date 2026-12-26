# Markdown editor

A Markdown file's Preview in the file panel is editable in place: you type into the drawn document, and the panel saves the file like Source does. Source still shows the raw text. The editor is [OpenMarkdown](https://github.com/openmarkdown-dev/openmarkdown) (`@openmarkdown-dev/editor`, a CodeMirror 6 live preview) plus Paseo's add-ons in `packages/app/src/file-panels/markdown-editor/`. The read-only renderer for chat and everything else is [docs/markdown-renderer.md](markdown-renderer.md).

## Where it runs

| Target           | Preview                  | Source                     |
| ---------------- | ------------------------ | -------------------------- |
| Web and Electron | Live editor in the page  | CodeMirror source editor   |
| iOS and Android  | Live editor in a WebView | Read-only highlighted text |
| GPUI             | Read-only Preview        | Read-only text             |

Files over 1 MiB (`MAX_EDITABLE_BYTES` in `source/panel.tsx`) keep the read-only Preview on every target. Both views edit one `FileEditorModel`, so switching between them neither re-reads the file nor loses edits, and autosave, conflicts and Reload work as they do for Source.

The editor is framework-free (`controller.ts`). Web mounts it directly (`view.web.tsx`). Native loads it as one self-contained HTML page (`view.native.tsx`), the same way the Mermaid fence host does. It is a WebView page, not an Expo DOM component, so it needs no bundler support and the page can start with nothing but its own script. The page's policy allows no network except images (`build-runtime.mjs`).

## Rules

- **Byte for byte.** Saving changes only the characters you edited. A BOM, CRLF line endings, odd spacing and table padding all stay. The editor gets the text through `openMarkdownText` and gives it back through `saveMarkdownText`; keep every edit inside that pair.
- **A tick changes one character.** Ticking a `[ ]` in a table cell rewrites only the space or `x` (`table-edits.ts`). Add row and Add column change only the lines they add to and keep the table's pipe style. Never reformat the table to make an edit easier.
- **No echo.** Outside changes (a Reload, Source edits) reach the editor without being reported back as edits. On native each edit the page sends carries a revision; the app sends content back with the newest revision it has seen, and the page drops content from an older revision. Without this, a save landing while you type would put back the text from before your last keys.
- **The page can start over.** iOS replaces the WebView of a hidden panel. Each `bridgeReady` gets the buffer as it is now, so the page never shows stale text after a switch.
- **One CodeMirror.** CodeMirror and Lezer ship ESM and CJS builds. Metro picked one per importer, so the app carried two copies, and Lezer's `instanceof` checks failed between them: the editor crashed on its first parse. `metro.config.cjs` sends every `@codemirror/*` and `@lezer/*` import to the ESM build; keep it that way when you touch the resolver. Vite tests have the same rule in `vitest.config.ts`: list the editor's CodeMirror modules under `optimizeDeps.include`, or a mid-run re-optimize loads a second `@codemirror/state`.
- **Rebuild the page.** Native runs the built copy, `runtime/html.gen.ts`, not the source files. After any change under `markdown-editor/` that the page uses, run `npm run build:markdown-editor-runtime --workspace=@getpaseo/app` and commit the result, or phones keep the old editor.

## Touch

On a touch screen (`useRevealsWithoutHover`) the editor shows a bar above the keyboard with Bold, Italic, List, Checkbox, Insert, Undo and Hide, and an Open button when the cursor is in a link, since there is no Cmd+click. Typing `/` at the start of a line opens the insert menu on every target; the menu opens only on typed input, never when the cursor lands on an old slash. Inserted templates (table headers, link text) stay English in the file; the menu and buttons follow the app's language.

## Limits

- Mermaid fences show as code. The editor loads OpenMarkdown's `no-diagrams` entry, which keeps Mermaid out of the page.
- OpenMarkdown's own words (its link menu, search) come in English, Chinese, Japanese and Korean only; other app languages get English there.
- Native Source is read-only. Edit raw text on web or desktop.

## Check route

1. Run the dev daemon and web app (see [docs/development.md](development.md)). Open a workspace with a Markdown file that has a heading, a list, an image and a table with `[ ]` cells.
2. Open the file. Preview shows the drawn document. Type at the end of the heading; the status shows unsaved, then saved. `git diff` shows only the typed characters.
3. Tick a `[ ]` in a table cell: `git diff` shows one character. Click a cell and type: only that cell changes. Use the table's Row and Column buttons.
4. Type `/` on an empty line, pick Table.
5. Switch to Source and back: both show the same text, and the edits are still there.
6. At phone width (390×844, touch emulation), tap into the text: the keyboard bar shows; tap B with a word selected.
7. Unit tests: `npx vitest run src/file-panels/markdown-editor --bail=1` in `packages/app`. Browser tests: `npx vitest run --project browser src/file-panels/markdown-editor`. End to end: `e2e/browser/markdown-live-edit.spec.ts`.

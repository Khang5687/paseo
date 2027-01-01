# Markdown rendering

All Markdown surfaces use one engine, `MarkdownRenderer`. Callers supply Markdown and, when needed, its file location. Source adaptation and renderer configuration stay in `components/markdown`.

## Invariants

- A completed message is one text view, so selection crosses blocks. Keep it in one row.
- Blocks are separated by one gap, `density.blockGap`. Change the gap. Do not give a block type its own margins.
- Both engines reparse the whole `markdown` prop on each update. A streaming reply must seal closed blocks and grow only a tail, or it gets quadratic.
- On web, a row must have content in its first commit, or list measurement breaks. Preload the WASM parser or gate on `useMarkdownParserReady()`.
- Workspace images are read over session RPC. Relay, SSH and local sockets expose no HTTP endpoint.
- Keep native link variants color-only. Other styles stop paths from wrapping.

## Native selection limits

- Selection stops at a Mermaid diagram and, in an agent's chat, at a runnable shell fence. Either one in a list or quote renders outside it until the library has a native block renderer.
- iOS table cells are not selectable. Android selects within one cell.
- A raster image at the start of a paragraph becomes a block on native, even with text after it. Only a native library change and a new app build can fix it.

## The fork

`packages/react-native-enriched-markdown` is our unpublished fork of [enriched-markdown](https://github.com/software-mansion/enriched-markdown). Keep the package name, because autolinking, Gradle and CocoaPods use it.

- Metro, Vitest and TypeScript load `lib/`, not `src/`. A JavaScript change edits both.
- Codegen output (`android/generated`, `ios/generated`) is checked in. Regenerate both after a spec change.
- The web WASM parser is checked in, under `src/web/wasm` and `lib/module/web/wasm`. After a parser change, rebuild it with `cpp/wasm/build.sh`, `OUT_DIR` set to `src/web/wasm`, in `emscripten/emsdk:4.0.10`, with `-s GROWABLE_ARRAYBUFFERS=0` removed. Then regenerate the `lib/module` copy.
- Do not add `packages/core` or a root `vendor/`. Upstream build scripts detect them and assume upstream's monorepo.
- CI does not build native code or run the fork's Robolectric suites. Run `npm run test:android --workspace=@getpaseo/app` for Android changes.
- Some changes are backports ([#924](https://github.com/software-mansion/enriched-markdown/pull/924), [#1012](https://github.com/software-mansion/enriched-markdown/pull/1012), [#1015](https://github.com/software-mansion/enriched-markdown/pull/1015), [#1023](https://github.com/software-mansion/enriched-markdown/pull/1023)). An upstream sync that includes one takes upstream's code.

## GPUI bridge

- Do not hash re-serialized props. `serde_json` and `folly::toJson` write floats differently, so measure and render would never share a layout.
- Do not lower the cache count limit below the number of views a chat can mount. A resize measures them all in turn.
- After touching the bridge or shadow node, run `desktop/cpp/tests/run-sanitized.sh <address|thread> <rn-gpui cmake build dir>`.

## Verification

Follow [QA](qa.md) and [mobile testing](mobile-testing.md). Check chat, file preview, plan and pull request content on iOS, Android and web.

## In the fork

The file panel's Preview of an editable Markdown file is a separate editor: see [markdown-editor.md](markdown-editor.md).

### Long words on web

The chat list does not scroll sideways, so it sets `overflow-wrap: anywhere` for everything in it. Tables do scroll, and turn that back to `break-word`, or every column could shrink to a letter. A link in a table still breaks anywhere. Every cell asks for room for its text on one line, up to 120px, so no column shrinks to a word or a few letters a line (`TableRenderers.tsx` in the library).

On every platform a table fades at the edge that has more columns past it. The fade masks the table's own pixels, unlike the app's `EdgeFade`, which paints one background color: a table has a different color in its header and in every other row. Android uses the scroll view's fading edge, iOS a mask on `TableContainerView`, web `mask-image`.

### File names in chat

A bare file name or relative path in chat is looked up through a ladder in `packages/app/src/assistant-file-links/ladder.ts`. The first step with a hit answers; later steps never run.

1. The agent's own tool calls in the loaded timeline (`tool-call-paths.ts`): files it read, wrote, edited or searched, matched by whole path segments. No daemon call, and it finds output in git-ignored or outside-cwd folders because the agent just touched it.
2. A suffix search in the agent's cwd, then the same search with `includeIgnored`. The ignored pass skips dependency folders (`node_modules`, `venv`, `.git`) but walks `out`, `dist` and `build`, and stops at a fixed entry cap. It runs only on hosts with `server_info.features.directorySuggestionsIncludeIgnored`; older hosts skip it.
3. The same two passes from the workspace folder, then the project root, when they differ from the cwd.

More than one match at the winning step opens a "which file?" sheet (`file-link-chooser.tsx`, an `AdaptiveModalSheet`, so it is a bottom sheet on a phone). One match opens directly. Dismissing the sheet opens nothing and shows no toast; "No file found" shows only when the whole ladder misses. The context menu and offline save use the same ladder through `resolveFileLinkLookup`. Absolute and `~` paths on another host keep their separate probe (`host-pick.ts`). Only the daemon steps are cached; the tool-call step is read fresh so a growing timeline is seen.

Code spans and fences keep their literal source, with one exception: a closed fence whose every line is a file path (at most 20) becomes inline code, one path per line. Agents often put a lone path in a fence, and the library never recognizes links inside a code block, so the path would not open. Lines that are quoted, backticked or carry anything besides the path keep the fence. `packages/app/src/components/markdown/file-mentions.test.ts` lists every way an agent names a file and what each opens.

### Pictures

A picture Paseo asked for and could not show reads `Picture not found: <alt text>`. The host answers a missing file with `ENOENT`, which ends the retries at once; other errors get three more tries while the box stays gray. A picture Paseo never asks for (Markdown with no host, `destinations="https"`, a UNC path) stays its alt text.

A picture alone on its line stands in a box 320 px high (`IMAGE_BOX_HEIGHT`) until its file is there. When the file's header gives a size, the box takes the height the picture has at the chat's width, up to 320. The height changes once, together with the picture. A chat opened again in the same session takes the picture from the acquisition cache in the first render, so its box is right from the start. An SVG or a web URL has no header Paseo reads and keeps the fixed box, so it never moves the text. Web does this for each picture in the `image` renderer (`renderers.web.tsx`), before the browser has decoded it. Native has one image style for a whole text, so `measuredPictures` turns on the library's `maxHeight` only when every picture in it has a size; the library then reads each size from the file.

### Mermaid and runnable fences

Native has no block-renderer hook, so `splitCodeFences` (`components/markdown/fence/split.ts`) cuts Mermaid fences out of the text and draws each one between two text views. In a runnable message it cuts runnable shell fences out the same way. On web the zoom, source and fullscreen buttons have a row of their own above the diagram (`canvasHeight` on `ZoomableViewport`).

Shell fences (`bash`, `sh`, `shell`, `zsh`, `console`) in an agent's chat get a Run control: an icon beside Copy on hover layouts, a labeled 44pt button under the block on touch layouts. Untagged fences get one too when every line starts like a command (`code-run/detect.ts`); agents often leave the tag off one-liners. Keep that detector strict: a Run button on output, code or prose is worse than a missing one, so it also rejects lone paths, brace-heavy blocks, sentences and anything over 20 lines. Other languages never run. The chat marks a message as runnable with `CodeRunScopeProvider` (`code-run/scope.tsx`); file previews and read-only transcripts don't, so their fences stay plain code and stay inside the native text view.

Run opens an inline card under the fence that names the host and folder and needs a second tap to start; commands with `sudo`/`doas` or `rm -rf` carry a warning label but no extra tap. The card runs the command in a new terminal in the agent's workspace, the way a person would type it into a shell; in the chat's own workspace that terminal sits in the chat's terminal drawer, not a workspace tab ([terminal-drawer.md](terminal-drawer.md#run-cards)). It wraps the block in a `{ }` group so a command reading stdin cannot swallow the rest, and prints start and exit lines stamped with the host's clock, so a card that reattaches later reads the status and duration from the captured screen. That wrapper assumes a POSIX shell; fish and Windows shells are not supported. Re-run types the command again into the same terminal under a new nonce. The card subscribes to the terminal only while it is mounted, its panel is active, and the app is visible, stops once the status line appears, and runs no animation loops. Typed answers go straight to the terminal and are never stored or shown. The answer box takes several lines, grows to six and then scrolls. Send types each line with its own Enter, the last one too, the way a terminal pastes lines, so a prompt that reads a list until an empty line gets its empty line; `\r\n` in a paste is one break, and an empty box sends one bare Enter (`answerCodeRun` in `code-run/runner.ts`). Enter follows the chat composer's rule: on a wide layout with a hardware keyboard it sends and Shift+Enter starts a new line; on a phone Enter starts a new line and the Send button sends. While the command reads with echo off the box becomes one masked line, since masking needs a single-line input; a change of prompt kind remounts the box, so no typed text carries over. The host's pty decides that ([Hidden input](terminal.md#hidden-input)): each capture says whether the line is hidden, and the field keeps the "Password" or "sudo password" label only when the printed line says so. When the pty cannot tell (a password asked inside ssh or tmux, or a host without `terminalSecretInput`), the card falls back to the printed line: one that asks for a password masks the box. `[y/N]`-style prompts get Yes/No/Enter chips. On native the focused answer field rides the keyboard with the chat (`keyboard/shift`); on web it scrolls itself into view. The device remembers which terminal each fence ran in (`code-run/store.ts`), never the output or the hidden state. "Send output to agent" on a finished card sends nothing: the run waits as a chip in the chat's composer ([What the chat gets](owner-todos.md#what-the-chat-gets)).

A fence can name where it runs after its language: ` ```bash host=macbookpro cwd=~/src `. `host=` is one of your hosts by label (case and spaces ignored) or serverId, and `cwd=` defaults to that host's home. A terminal must belong to a workspace, so the run joins the deepest open workspace on that host that holds the folder, hidden ones included; when none does, Run first opens a hidden (background) workspace there, which gets no sidebar row and is reused by later runs (`code-run/target.ts`, `code-run/workspace.ts`). An unknown or offline host gets a message and no Run, and a workspace the host refuses to open shows its reason on the card; the card never falls back to the chat's host. The web engine passes code blocks only the first info word, so web splits tagged fences out of the engine the way native does.

`tell=agent` beside them (` ```bash tell=agent `) starts the box's "Tell the agent when it ends" switch on; any other value, or none, starts it off ([run-tells.md](run-tells.md)). It never decides where the command runs, so a fence with only `tell=` runs in the chat's own workspace. All three platforms read it with `parseFenceInfo`: iOS and Android from the fence `splitCodeFences` cuts out, web from the fence it splits out itself, because the web engine keeps only `bash`. A new option also goes into `KNOWN_OPTION` in `code-run/target.ts`, or web never splits the message. An app without the switch ignores the word and still shows Run.

### Long lists, code and tables while streaming

- **A list longer than 1,000 characters is cut between its items.** Its finished items move to the head, and the part that goes on with the list sits one item space below (`continuesList`). It is cut only where that looks the same as the whole list: after an item that ends with text, with no blank line between items, and not when every number is written `1.`. On Android the column of the numbers is as wide as the widest number of its own part, so a list that passes item 100 still moves a few pixels sideways when the reply ends.

On iOS and Android a code block lays out and draws only what changed: its lines sit in views of 40, one under the other (`CodeLinesView`, `ENRMCodeBlockPartView`).

On Android a growing table keeps the text and views of the rows that did not change, as long as its columns keep their width (`TableContainerView`). Cell sizes are kept per text style for up to 1,024 cells and shared by the measuring on the JS thread and the view, so a larger table is measured whole each time.

### Checking Run cards

Run card answers: `e2e/browser/code-run.spec.ts` runs a fence that asks a website, a password and notes ended by an empty line. On desktop width, type two notes with Shift+Enter between them and a trailing empty line: the box grows, Enter sends, and the output ends `notes=2`. At 390×844, tap Send on the empty box (the website comes back empty), then type the notes with Enter: Enter adds lines, Send sends them. Neither run leaves the typed text in `localStorage`. The spec saves `code-run-multiline-desktop.png` and `code-run-multiline-390.png` in its test output.

Long lines: the card asks the host for the lines the command printed (`joinWrapped` on `capture_terminal_request`), not for the 80-column rows of its terminal, so a copied address has no breaks in it. A host without `joinWrapped` still sends the rows. Web addresses in the output open on a tap. The same spec prints a 430-character address at 390×844, copies it, opens it, and saves `code-run-link-390.png`.

Taking a piece of the output: the same spec prints a code, an address and a plain line at 360×792 (`-g "taking a piece"`), copies only the code and only the address from the row under the output, then opens Select text, taps the last line and copies that line alone. Output with neither a code nor an address gets only Select text. `code-run/output-copies.test.ts` lists the lines that must and must not give a chip; add the real line there when a chip is wrong or missing.

Selecting in the card: Android ends a selection when its text is set again, and a line that arrives during a long press keeps it from selecting. So the card shows what was there from the moment a finger lands on it (`use-held-output.native.ts`), and offers Show new output when the command printed more. No browser test reaches Android's own selection. On an Android build, run `echo 'Your code: ABCD-1234'; echo https://example.com; for i in $(seq 60); do echo "waiting $i"; sleep 1; done`. Hold the code, ten times over: each time the grips and Copy appear and stay while the command prints, and Show new output appears under the box. Hold the address: it is selected and no browser opens. Tap the address: it opens. The output's `<Text>` must not get a changed `accessible` prop after it is mounted: that makes Android refuse the long press until the row is mounted again.

Hidden answers: the same spec runs a fence whose visible read says `Reset password:` and whose `stty -echo` read says `2FA key:`. At 390×844 the first box stays plain and the second turns masked with no "Password" label; the key never shows in the card or `localStorage`. It saves `code-run-echo-off-390.png`. By hand: run `sudo -k; sudo true` from a Run card at 390×844 on a host with `terminalSecretInput`; the box turns masked with the "sudo password" label.

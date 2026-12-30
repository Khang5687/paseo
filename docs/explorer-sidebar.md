# Explorer Sidebar and Side Pane

Explorer is a dedicated dock/overlay for workspace tools; the side pane is an ordinary workspace pane created on demand.

## Compatibility & Ownership

- Persisted layouts keep the literal `"explorer"` pane id and `explorerPaneIdByWorkspace`.
- Explorer can never replace the main workspace canvas, even when visible or restoring a saved layout.
- `PresentedWorkspaceProvider` (not the route) owns which workspace renders so the deck and Explorer width switch in one commit. It uses React state from its own task because `useSyncExternalStore` renders urgently ahead of the first frame.
- Do not wrap the Explorer host or gesture roots in appearance keys.

## Compact Sheets

- Compact sheets render on the app overlay host above both sidebars (`useSheetPaneBridge` stays at the workspace boundary; both hosts forward the same Gorhom queue. See [floating-panels.md Gotcha 7](floating-panels.md#gotcha-7--a-sheet-cannot-read-context-from-its-call-site)).
- `sheetsByWorkspace` stays in opening order and is never reordered (moving a sheet remounts its panel).
- A sheet opened for an unseen workspace waits until that workspace arrives on screen.
- **Unsaved-work limit:** widening the layout still moves a compact sheet's tab into a pane and drops edits autosave has not started writing.

## Space Budget & Layout

- Docked Explorer reserves at least `240pt` (or the active panel's `minWidth`) plus `360pt` for the workspace. App navigation yields synchronously in `solveShellLayout` without changing its saved open state.
- Compact overlay selection and saved dock visibility are independent. Folding changes geometry, not either mode's intent.
- Compact tabs show no inline close buttons and scroll at natural width; pointer tabs shrink toward their minimum first.

## Commit in Changes

Several agents can share one folder, so Commit never takes a file Git does not know yet without a tick from the user. Every commit started in the app goes through `commit` in `packages/app/src/git/actions-store.ts`, which asks (`git/commit-new-files`) when there are new files. The app always sends `newFiles` to a host that knows the field, even empty: a file that appears after the question then stays out. A request without `newFiles` still commits everything, for older clients and agents. A new file somebody staged already counts as chosen.

## Placement Intent

| Mode      | New target               | Existing target            |
| --------- | ------------------------ | -------------------------- |
| `pane`    | opens in requested pane  | moves to requested pane    |
| `prefer`  | opens in requested pane  | stays where user placed it |
| `focused` | opens in focused pane    | focuses where it lives     |
| `ambient` | opens in compatible pane | focuses where it lives     |

Implicit opens use `prefer` so they never yank an existing tab out of a user-chosen pane. Closing an auto-opened PR tab opts that workspace out of future automatic PR opens.

## In the fork

### The Watch column

On a big window the [Watch column](needs-you.md#watch-column) sits right of the Explorer sidebar.
It gives way first: the column hides when the Explorer needs the room.

### A changed file beside the chat

On a wide touch screen a file tapped in Changes opens beside the chat instead of as a tab over it
(`packages/app/src/changed-file-reader/`). An iPad has no split panes, and one file next to the chat
does not need them: the file takes the trailing region the Explorer docks in, and `ExplorerFrame`
hosts it as `reader` with the Explorer kept mounted behind it. It is not a workspace tab, so it is
not in the layout store, takes no tab slot and is not saved. `WorkspacePanelHost` and the pane host
contract above do not apply to it; it renders `ChangesSurface` with the `file` presentation.

- **When.** Touch screen, no mouse, no fold in the window, and at least 900 px wide
  (`canReadChangedFileBeside`). A touch laptop driven by its trackpad keeps tabs; an iPad does not
  lose the reader when one is attached.
- **Turning.** The file on screen stays on screen, once (`turn.ts`). Upright, or in a Split View with
  no room, it is the Diff tab in front of the chat. With the room back it stands beside the chat
  again: that tab closes and the tab it covered comes to the front. A Diff tab he already had stays.
  Another file tapped meanwhile is the one that moves; a Diff tab closed meanwhile stays closed.
- **Which taps.** Only a file row in Changes (`openPreferredWorkspacePreview`, source `diffs`). Open
  file, the file tree, chat links and Open to the side go where they went before. Here the reader
  wins over the "open in side pane" setting. With the full Diff tab already showing in the chat's
  pane, the tap scrolls that tab, so no diff shows twice.
- **Room.** The chat list folds to the project rail
  ([sidebar-project-strip.md](sidebar-project-strip.md#the-rail-alone)) and the file gets 57% of the
  rest: 640 of 1180, with 488 for the chat. The solver does not know the rail, so the trailing region
  it solves includes the rail's 52 px and `ExplorerFrame` takes them off again. The width is fixed.
- **Closing.** The strip and the chat list come back because nothing was changed to hide them: the
  store holds one path per workspace and the rest is derived. The list comes back only if opening the
  file folded it (`agentListFolded` in the panel store), and a list you open or close meanwhile stays
  the way you put it. Asking for the Explorer (its button or Cmd+E) closes the file.

To check it: `npx playwright test --project=browser e2e/browser/changed-file-beside-chat.spec.ts`
from `packages/app`. It taps a file at 1180x820 with touch, steps to the next one, turns the iPad
upright and back, closes the file, and checks that an upright iPad still opens a tab.

### How many stay ready

Phones keep the panels of the open workspace and of the last one built, the iPad one more, and web up to ten, all with the same inactive TTL. Low memory drops the ones not open.

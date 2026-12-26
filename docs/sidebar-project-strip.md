# Sidebar project strip

The project strip switches the sidebar between projects. Desktop shows it as an icon rail on the sidebar's left edge; compact layouts show it as a chip row near the top of the phone's sidebar list: two lines of chips in one sideways scroll view, so both lines move together. The first entry, All, shows every project. Code: `packages/app/src/components/sidebar/project-strip.tsx`, rules in `project-strip-model.ts`.

## It reuses sidebar state

The strip owns no store.

- **Selection is the project filter.** Picking a project calls `showOnlyProject`, which sets `projectFilters` to that one key; All clears it. The display menu's Project filter and the strip are two views of one value, so a filter picked in either shows in both. A multi-project filter from the menu marks each of its projects selected in the strip.
- **Order is the sidebar's project order.** `useSidebarOrderStore.projectOrder` orders the strip and the project groups in the list. Moving a project in one moves it in the other. Saves go through `mergeWithRemainder`, so projects a host filter hides keep their place.
- **Projects are the ones the list can show.** The strip skips a project whose every workspace the display filters hide (background workspaces while Show background is off, a label filter), so a chip never opens an empty list. The project filter does not narrow the strip: it is the strip's own selection.
- **Numbers are strip positions.** The first nine projects get Cmd/Ctrl+1-9 (Alt+1-9 on web), published through `sidebarShortcutProjects` by `WorkspaceShortcutTargetsSubscriber`. See [keyboard-shortcuts.md](keyboard-shortcuts.md#digit-groups) for how the three digit groups split the modifiers.

## Layout rules

- The strip shows only with two or more projects. With one there is nothing to switch, and the digit keys publish no project targets.
- The desktop rail sits inside the sidebar's width (52 px), below the window chrome row, so the titlebar drag region and the resize handle keep their places.
- The chip row deals its chips over its two lines a column at a time (`dealIntoTwoRows`): Needs you top, All bottom, then the first project top, the second bottom, and so on (owner decision Q446). The first projects of both lines then fit on the first screen. The DOM and screen-reader order is the top line, then the bottom line; a test that wants strip order interleaves the two lines (`stripOrder` in `e2e/browser/sidebar-project-strip.spec.ts`). Keep the two lines even: a chip added at the head of one line only makes it a chip longer than the other, which pushes "More" and the first chip it opens (they sit on different lines) too far apart to show together, and `e2e/browser/sidebar-quiet-fold.spec.ts` fails. Board lives in the bottom pill for that reason, not in the chip row ([control-board.md](control-board.md#ways-in)).
- Desktop reorders by dragging an icon (`DraggableList` with a drag handle). Compact reorders from each chip's menu (long-press on a phone, right-click on web): Move to top, Move earlier, Move later, Move to bottom, and Reorder projects…. On a touch screen the project header in the list does not drag either: holding it opens the project's menu, with Move to top, Move to bottom, Reorder projects… and Change icon (owner Q497; a hold cannot both open a menu and start a drag without one of them firing by accident). A mouse still drags the header and right-clicks it for the menu. The chip menu also has Change icon, which opens the project editor (see [data-model.md](data-model.md) for which hosts it writes). A sideways drag on the chip row scrolls it and never moves the sidebar, for the whole drag: also when the finger slides off the row, the row hits its end, or the list starts scrolling under the finger. The row gets this from `ScrollView` in `components/ui/scroll-view`; do not give it a gesture of its own (see [mobile-panels.md](mobile-panels.md#integration-rules) for the two ways the old one broke).

## Reordering

Every way of moving a project writes the one order the strip and the list share (`saveProjectStripOrder` in `components/sidebar/project-order.ts`), so a move anywhere shows everywhere.

- **The ⋯ menu.** A project row's ⋯ menu (and its right-click menu) carries Move to top, Move to bottom and Reorder projects… on every platform (`useProjectOrderMenuActions`). With one project it carries none of them.
- **Reorder projects…** opens the rail wide on the desktop, where you drag (see below). A phone has no rail, so there it opens the Reorder projects sheet (`ReorderProjectsSheet`): every project in one list, held and dragged into place. The whole row is the handle; a quick swipe still scrolls the sheet ([drag-reorder.md](drag-reorder.md)). The sheet mounts with the chip row, which shows whenever there is anything to order.

## The open rail

The rail's first button (» at the top) opens it wide over the sidebar: each project gets its icon, name and a grip. « Collapse, now the first row, closes it. The open state is per device and survives a restart (`useSidebarRailOpenStore`); nothing else closes it, so it stays open while you drag and after you pick a project.

- **It lies over the sidebar, it does not push it.** The rail becomes `position: absolute` inside `SidebarProjectRailLayout`, and a 52 px spacer takes its place, so the workspace list keeps its width and does not reflow on every toggle.
- **Same list, same drag.** Open and closed render the one `DraggableList`; only the row shape changes. Tooltips show only while closed, since the open rail writes the names out.
- **The rail's menu.** Right-click on a rail icon opens Move to top, Move to bottom (`listProjectEndMoves`) and, while closed, Reorder projects…, which opens the rail to drag there. The desktop has drag for fine moves, so the menu carries only the two long jumps. `ContextMenuTrigger contextOnly` keeps the left click for selecting and dnd-kit's mouse sensor ignores the right button, so the menu and the drag never fight.
- A toggle that changes size under a still pointer gets no `pointerleave`, so `RailOpenToggle` remounts its button per state to drop the old hover.

## The rail alone

While a changed file is open beside the chat on an iPad, the chat list folds and the rail stands alone at the workspace's left edge ([explorer-sidebar.md](explorer-sidebar.md#a-changed-file-beside-the-chat)). It is the same `SidebarProjectRail`, rendered by `FoldedProjectRail` in the workspace row instead of the sidebar, so its projects come from the `SidebarModelProvider` that wraps both. Folded, its first button, All and a project each bring the chat list back first, because their result shows in the list. The rail does not open wide there. With fewer than two projects it still shows the first button and Needs you.

## The phone's sidebar

The phone sidebar is upstream's one scrolling list with floating Search, Settings, More and New workspace buttons (`components/sidebar/phone/`; upstream #12668). Where each sidebar item goes is the arrangement table in `sidebar-nav/arrangement.ts`. The fork adds to it:

- **The icon row.** Under the Paseo line, Usage and every header plugin item are one line of round icon buttons (`phone/internal/icon-row.tsx`, owner decisions Q443 and Q445), in place of upstream's Usage strip and Plugins group. A row inside `SidebarIconRowContext` draws as an icon button (`SidebarHeaderRow` in `sidebar-header-row.tsx`), so kit `SidebarRow`s and legacy plugin rows become buttons with no change on their side; the row's label becomes the button's name and trailing content is dropped. A badge sits on the glyph's corner inside the button's 44pt frame (`SidebarBadge` placement `glyph`): the row is a sideways scroll view, which clips at its edges, so a badge hanging past the frame was cut off. Usage is a plain icon that opens the Usage sheet: it shows no numbers and polls no reports. When the icons do not fit, the row scrolls sideways with the chip row's drag guard.
- **Fork rows in the list top.** `PhoneSidebarChrome` takes an `extras` slot, drawn after the icon row and before the rule: the project chip row (with the Needs you chip), the next-waiting button and the fork update card. They scroll with the list (`MobileSidebar` in `components/left-sidebar.tsx`).
- **Notes, Spend and Saved live in the More sheet.** They are header (Notes, Spend) and footer (Saved) items, so the compact `more` place holds them as built-in rows ahead of the footer plugins (`MoreBuiltinRow` in `phone/internal/more-sheet.tsx`). Saved shows only while this device has saved files. Desktop keeps them as header and footer rows.
- **Buttons to show.** The More sheet's last row, and a long press on any icon row button, open one sheet that ticks each Plugins and More item on or off (`components/sidebar/nav-buttons-sheet.tsx`, shared with the wide sidebar's Choose shortcuts). The ticks write the same per-device `sidebarNavItems` / `sidebarFooterItems` preferences as Settings > Sidebar, so Settings stays the way back. The long press reaches the row through `SidebarRowLongPressContext` in `sidebar-header-row.tsx`, so kit `SidebarRow`s and legacy plugin rows get it with no change on their side. On web the sheet mounts under the finger; `swallowTouchRelease` (`components/sidebar/swallow-touch-release.web.ts`) cancels that touch's `touchend` so the browser's compatibility click does not close it at once. Reuse it for any other web long press that opens an overlay.
- Defaults differ by layout: `COMPACT_HIDDEN_BY_DEFAULT` in `sidebar-nav/model.ts` lists the keys that start hidden on compact (Notes). A stored choice always wins, and any edit stores the whole list, so a phone edit keeps Notes hidden on that device until it is ticked on.
- To check it again: `npx playwright test --project=browser e2e/browser/sidebar-phone-icon-row.spec.ts e2e/browser/plugin-sidebar-items.spec.ts e2e/browser/phone-sidebar*.spec.ts` from `packages/app`. The icon row spec seeds 8 projects and a plugin with a dot and a count badge, checks the icons share one line with whole badges and the chips fill two lines, long-presses a button for Buttons to show, and keeps `phone-sidebar-icon-row-chips.png` and a zoomed crop in its output folder. Then open the web app at 390×844 and tap through the list, the icon row, More, Buttons to show and both chip lines.
- To check the chip row drag: `npx vitest run --project browser src/components/sidebar/project-chip-row-gesture.browser.test.tsx` from `packages/app` runs the real close pan, list and chip row at 390×844 with touch input. Android delivers touches to the scrollers its own way, so after a change to the row or the sidebar's gestures also check on an Android emulator: build the x86_64 dev client (`APP_VARIANT=development npx expo prebuild --platform android --no-install`, then `heavy ./gradlew assembleDebug -PreactNativeArchitectures=x86_64` in `packages/app/android`, with `APP_VARIANT=development` still set), run `npm run dev:app` against a dev daemon with a dozen projects (`adb reverse` the Metro and daemon ports), open the sidebar and drag sideways along the chips with a downward drift: `adb shell input motionevent DOWN 900 317`, fourteen `MOVE` steps of 50 px left and 10 px down, then `UP` (1080×2400 screen; `adb shell settings put system pointer_location 1` draws the finger). The chips scroll and the sidebar stays open. A sideways swipe from a list row still closes it. Before this fix the sidebar followed the finger and closed. Start Metro with `NODE_OPTIONS=--max-old-space-size=6144`: with the default heap the first Android bundle crashes with "Jest worker ran out of memory".

## The wide sidebar's shortcuts

On a wide screen (iPad, Mac, web) the shortcuts above the list (Notes, Spend, Agent usage and the header plugin items) start as one row of icon buttons that wraps to a second line when it does not fit (owner Q588, Q589). Settings > Appearance > Sidebar shortcuts switches between Icons and List; the choice is per device (`sidebarShortcutsStyle` in app settings), and the phone ignores it.

- **Same buttons as the phone.** `SidebarNavRows` (`components/sidebar/sidebar-nav-rows.tsx`) sets `SidebarIconRowContext`, so every row, built-in or plugin, draws as the phone's round button with its badge on the glyph and its name as tooltip and accessible name. The row wraps instead of scrolling sideways, so badges are never clipped.
- **The menu.** A right click on the shortcuts, or a long press on a touch screen, opens Show as icons, Show as list and Choose shortcuts. The right click comes from a `ContextMenuTrigger contextOnly` around the group; the long press reaches each row through `SidebarRowLongPressContext`, set only without a fine pointer, since a held mouse click must stay a click.
- **Choose shortcuts** opens the phone's Buttons to show sheet with the wide `header` place. `SidebarShortcutsSheet` mounts beside the group, not inside it, so unticking the last shortcut does not close the sheet.
- To check it again: `npx vitest run --project browser src/components/sidebar/sidebar-shortcuts.browser.test.tsx` from `packages/app`. Then open the web app at desktop width, right-click the icons, switch to the list and back, and open Choose shortcuts; at 1180×820 with touch, long-press an icon for the same menu.

## Last chat

The remembered workspace never folds behind "Show more": its row stays in its own place even past the group's limit, so the way back does not vanish when you open a chat of another project (`lastOpenWorkspaceKeys`). That holds when the list is grouped by project, or when the strip shows one project. While a chat of the project is open, a folded group leads with the open row instead.

The open chat's row scrolls into view when the list opens, and when you open a chat from somewhere else (a link, a search, a jump key). It scrolls once per chat, so you can scroll away and close and open the list without losing your place; for 15 seconds it follows the row while rows above it still land. `OpenRowAnchor` sits in each row, `useRevealInScroll` does the scroll, and a phone's closed list waits until it opens. The chosen project's chip scrolls into view the same way.

Each project remembers the workspace you last had open in it (`useSidebarLastChatStore`, per device). `WorkspaceShortcutTargetsSubscriber` records it: whenever the open workspace or the project list changes, it finds the open workspace's project and stores the pair. It reads the project list on every change because a workspace opened before its host's directory loaded has no project yet.

- **Desktop:** the project jump and a rail click show the project and reopen that workspace. On the desktop layout the chat sits beside the list, so going back to where you were is one step.
- **Compact:** the jump and a chip tap only change the list. The remembered workspace gets a "last open" tag, one tap away. The tag shows only while the strip shows that one project, and not on the row that is already open.
- A remembered workspace the project no longer lists (archived, moved) is ignored at jump time (`resolveProjectLastChat`), not deleted: a host that has not loaded yet lists nothing, and deleting then would forget every chat on it.
- No remembered workspace: the jump only changes the list. It does not guess one.

## Status dots

Each project shows one small dot per chat that has something going on: the signature color (purple by default) asks you, teal waits on commands you run, red failed, green finished and not opened yet, blue blinks while working, a small blue dashed ring while it waits on background jobs or subagents, the list row's waiting ring at dot size, so "waits" looks the same everywhere (`ProjectStatusDots` in `components/sidebar/project-status-dots.tsx`). Done chats you already opened get none. The rail stacks the dots down the icon's right edge; a chip lines them up after its name. The counts come from `countProjectWorkspaceStatuses`, across every workspace in the project, including collapsed and hidden ones, because the strip is how you find work in a project you are not looking at.

- **Four places, urgent first.** `listProjectStatusDots` orders asking, commands, failed, done, working, waiting. Past four, the last place becomes a "+", so waiting chats lose their dot first, then working ones, and the ones that want you stay visible.
- **Waiting is its own count.** A chat counts as waiting when its status is `waiting` (its turn ended and only its jobs or subagents run) or when its turn is blocked on a job (the hourglass) (see [Workspace activity](agent-lifecycle.md#workspace-activity)). It never counts as working too.
- **No numbers on the icon.** Exact counts are in the closed rail's tooltip and accessibility label ("Needs you: 1, Working: 2, Waiting: 1", `useProjectStatusLabel`) and beside the name on the open rail (`ProjectStatusCountList`). A chip has no hover, so its counts are in its accessibility label; holding it shows the chats behind them.
- **Who is behind the dots.** Hovering a rail icon, right-clicking it, or holding a chip lists one row per chat with a dot, in dot order: the dot, the chat's name, a short state ("Needs you", "Working · 3 of 7 steps", "Waiting: Fork build", "Waiting"), and a "hidden" tag when its row is not on screen. Hidden means folded under its thread's row (a subagent workspace, `parentWorkspaceId` in the same project) or inside a collapsed project. A row opens its chat; on a phone the sidebar closes too. In the menus the rows sit above the other entries; on the rail they replace the name tooltip with a hover card (`ProjectStatusChatsCard`), with the waiting question under them when one waits. The list comes from `listProjectStatusChats`, built from the same entries as `countProjectWorkspaceStatuses`, so its length per color always equals the dots. Rows mount only while the card or menu is open (`useSidebarProjectStatusChats`).
- **One color for asking.** Everything that means "needs you" is `theme.colors.signature` (purple by default, any of eight colors in Dot colors; see [design.md](design.md)): these dots, the workspace row's `needs_input` dot and alert icon, the collapsed project badge, the chat footer's open questions pill and Needs you. A chat that waits only on commands is the one exception: it still counts as asking, but gets its own `command` count and the command colour (teal by default). `getStatusDotColor` is the one place that maps a bucket to its colour. The other dots reuse the row dot colors.
- The blink is one of the [running indicators](running-indicators.md) (`components/sidebar/status-blink`): it moves on the status ring's frames, holds still under reduced motion and stops when hidden. The waiting ring never moves. It has four dashes, not the row ring's eight: at 7 px eight dashes blur into a plain circle.

Check route for the list: `e2e/browser/sidebar-project-dot-chats.spec.ts` seeds a thread with a running subagent in its own workspace (folded, so no row of its own) and a second project so the strip shows. At desktop width, hovering the project's rail icon shows "Working" and "hidden" for the subagent workspace and a click opens it. At 390×844, right-clicking the chip (a long press on a phone) shows the same row at the top of the sheet and a tap opens the chat and closes the sidebar. Screenshots land in the test's output folder (`dot-chats-desktop.png`, `dot-chats-phone.png`).

A collapsed project row in the list has its own aggregate: the most urgent status as a corner badge (`deriveProjectStatus`). When it is working only on chats whose turn is blocked on a job, the badge is the hourglass, not the ring, the same as those chats' own rows.

## Jump keys

One key moves to a workspace waiting on you across projects, whatever the strip shows. Its combo is in [the binding table](keyboard-shortcuts.md#jump-keys), next to upstream's recent-workspace switcher.

- **Next for you.** `resolveWaitingWorkspaces` lists every `needs_input` workspace from the unfiltered entries (`allWorkspaceEntriesByKey`), the longest wait first, so a filter never hides one. The key opens the one after the open workspace and wraps, with the keyboard in the box you answer in; a waiting chat's own box comes first, then the others in its workspace. A touch screen may have no keyboard, so the phone's sidebar and an iPad's docked one show a Next for you button with the count at the top of the list, only while some other workspace is waiting. With a mouse the sidebar leaves it out.

## Quiet projects

A project with no chat activity for 3 days folds into "More": on the rail, on the chip row, and at the end of the project list. Any new activity brings it back.

- **Activity** is the newest of a workspace's creation, last prompt, status change, and its root agent's last status change, across the project (`deriveProjectActivity`). A project with nothing known stays out: unknown is not quiet.
- **Never folds by age:** a project with a workspace waiting on you, the project of the open workspace, a project with a pinned workspace, and a project the filter picked. When every awake project would fold, none does.
- **Time** is read hourly (`useQuietProjectKeys`), so a project folds within an hour of crossing 3 days. A snooze's end adds one exact tick, so a snoozed project comes back on the minute.
- **One toggle.** "More" opens on the rail, the chips and the list together (`useSidebarQuietFoldStore`, not persisted, so quiet projects start folded each launch). Opened projects list after the ones that show and don't drag on the rail. Opening it on the chip row scrolls the row so "More" and the first opened chip, which sit on different lines, both show; when both do not fit, the opened chip shows whole and "More" only in part. Without the scroll the opened chips land past the right edge.
- **One count.** The strip and the list fold from the same projects (`displayProjects` in `sidebar/workspaces/internal/model-provider.tsx`), so the chip and the list's "More" row show the same number.
- **Digits** count the projects that show first, then the quiet ones, matching the rail.
- The list folds only in project grouping with no project filter. Status grouping has no project rows to fold.

## Snooze

Every project menu (rail and chip right-click or long press, the project row's ⋯ and right-click) has Snooze: until tomorrow, until Monday, or a day in the next two weeks, each at 08:00 local time. A snoozed project folds into "More" whatever the never-fold rules say, since you put it away on purpose. Its chats send no push and no in-app alert, but they still count in Needs you and on the status dots. Wake now, in the same menu, brings it back; so does the time passing.

- **The host owns it.** The snooze is `snoozedUntil` on the project record, set through `project.snooze.set` (gated on `features.projectSnooze`), and rides on the project and workspace descriptors as `projectSnoozedUntil`. Every device sees the same snooze. A project shown once for several hosts is snoozed on each of them and counts as snoozed while any still is.
- **Nothing clears it.** The value stays after the time passes; every reader compares it with now (`isSnoozed` on the daemon, `projectSnoozedUntilMs` in the app). A project never snoozed sends no field; one snoozed before sends `null` once woken, so a client that merges descriptors still sees the wake.
- **Silencing lives on the daemon** (`broadcastAgentAttention`): it skips the push and sends the attention event with `shouldNotify: false`, so unread and status still update.
- "Until a date" lists days instead of a date picker: the app has none, and a list is one tap on a phone.
- To check it again: `npx playwright test --project=browser e2e/browser/sidebar-project-snooze.spec.ts` from `packages/app` snoozes from the rail, checks a second page folds it too, wakes it, then at 390×844 snoozes a chip to a picked day.

## Adding to the strip

Later sidebar features plug in here rather than adding a second switcher:

- Per-project actions go in both menus: `ProjectChip`'s `ContextMenuContent` and `RailProjectButton`'s. Moves share `ProjectMoveItem`.
- Anything that changes what selecting a project does belongs in the callers of `showOnlyProject`: the rail and chip press handlers and the `show-sidebar-project` keyboard route in `use-shortcuts.ts`.
- New per-project marks go beside `ProjectStatusDots`, fed by a hook like `useSidebarProjectStatusCounts` that reads the session store with a value-compared selector.
- Needs you sits between the open toggle and All on the rail, and before All in the chip row ([needs-you.md](needs-you.md)). It opens a page rather than filtering the list, so All stays selected under it.
- Plugin buttons come through `addProjectRailItem` and render under the projects, pinned at the rail's foot by `PluginProjectRailItems` (`plugins/project-rail-items/`). The plugin module owns hosts, routing, the badge hook and its error boundary; the rail passes in `RailIconButton`, so the look stays here. The rail hides with fewer than two projects, and its plugin buttons with it; plugins that need a way in on every layout add a sidebar item too.

# Design

Tokens live in `packages/app/src/styles/theme.ts`.

## 1. Character

Keep the interface quiet, spacious, and plain. Every visual element serves either acting on the work or understanding it. Reuse an existing component before creating a new one; two surfaces doing the same thing in different ways means one is wrong.

## 2. Component reuse

A semantic element used in three or more places belongs in `packages/app/src/components/ui/` or `packages/app/src/components/headers/`. Lint enforces the hard ones (`paseo/no-raw-pressable`, `paseo/no-raw-text-input`, `paseo/no-raw-settings-row`, `paseo/sf-symbol-boundary`).

| Need                               | Primitive                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Button / icon action / edit pencil | `<Button>` / `<ToolbarButton>` / `<TitleEditButton>`                                                               |
| Chrome icon / open tab count       | `<Icon name="…" />` / `<TabCountIcon count={n} />` (SF Symbols on iOS, Lucide elsewhere; menus/rows stay Lucide)   |
| Form input / search input          | `<Field>` + `<FormTextInput>` / `<SearchField>`                                                                    |
| Menu row / track row               | `<MenuItem>` / `<ComposerTrackRow>`                                                                                |
| Pressable row / nested-control row | `<PressHighlight>` (owns pressed fill) / `<PressRow>` (Android text swallows presses)                              |
| Settings section heading           | `<SettingsSection>` (`link` prop for docs links)                                                                   |
| Confirmation / menus               | `confirmDialog` / `<DropdownMenu>` / `<ContextMenu>`                                                               |
| Status pill / dot / pill / FAB     | `<StatusBadge>` / `<StatusDot>` / `<Pill>` / `<FloatingActionButton>` (reserve `FLOATING_ACTION_BUTTON_CLEARANCE`) |

## 3. Hierarchy

Convey hierarchy through weight and color, not size. Most UI text is `fontSize.base` (14px web/desktop, 15px native default); metadata uses `fontSize.sm`. Readable prose (messages, composer, Markdown, PR prose) uses `fontSize.content` (15px web/desktop, 16px native). Code size stays independent.

- **Screen titles:** `<ScreenTitle>` (`400` compact, `300` desktop). Only New workspace and Welcome heroes are larger.
- **`fontWeight.medium`:** surfaces and groups (section labels, modal/sheet titles, dense metadata emphasis, tight callout actions).
- **`fontWeight.normal`:** items inside a surface (row titles, badges, callout titles, `<Field>` labels, `<SidebarSectionHeader>`).

Use `foreground` for primary content, `foregroundMuted` for context, and `foregroundExtraMuted` for passive chrome and the composer empty placeholder. Use the solid token instead of lowering SVG opacity (overlapping paths render unevenly).

Use `<Button variant="default">` (`accent`) at most once per page. Use `destructive` only inside `confirmDialog`; the triggering button on the page is `outline`.

## 4. Buttons and sizing

`<Button>` variants: `default` (single primary CTA), `secondary` (default paired action), `outline` (row action), `ghost` (chrome), `destructive` (inside confirms only).

`resolveControlSizing` chooses touch or pointer sizing from compact layout or `(pointer: coarse)` (`hasTouchPrimaryPointer`). It reads the pointer capability once at startup so attaching a trackpad to an iPad does not shrink controls, and a 2-in-1 keeps its launch sizing until reload. Use `bySizing({ touch, pointer })`, never `{ xs, md }` literals for hit targets or glyphs.

Omit `size` on ordinary pages, dialogs, and forms (`32px` pointer, `44px` touch). Reserve `size="sm"` (`28px` pointer, `32px` touch) for tight chrome and nested settings rows; never pick a size from `useIsCompactFormFactor()`. Dense touch toolbars use `36pt` discs in a `44pt` row (`toolbarDiscSize`; `44pt` discs with the [Comfort switch](comfort.md)'s bigger buttons), and the composer corner radius is concentric with the trailing disc. Controls in a row share one size contract (`controlHeightForLayout`), and disabled controls lower `opacity` only.

For `<Icon>` in headers, toolbars, sidebars, and overlays, omit `size` and `color` (24pt `foreground` in touch pills/capsules, 16px `foregroundMuted` bare on pointer layouts; `bareTone` for quieter chrome, `size`/`tone` only on its own fill). Pair SF Symbols and Lucide glyphs in `packages/app/src/components/ui/icon/internal/registry.ts` with measured extents in `internal/symbol-optics.ts`. Never import `expo-symbols` outside `packages/app/src/components/ui/icon/`.

## 5. Borders

Built-in themes derive three translucent border rungs in `deriveBorderLadder`:

- `border`: flat seams, cards, dividers, resting composer frame, internal modal dividers.
- `borderAccent`: interactive edges (buttons, pills, triggers, hovered inputs, menu separators) and floating overlays.
- `borderFocus`: focused inputs and composer.

Filled form controls reserve a 1px transparent border at rest and step to `borderAccent` / `borderFocus` so state changes never shift geometry. Do not borrow surface fills or text tokens for borders. Use `settingsStyles.card` with `settingsStyles.rowBorder` between rows (never on the first row).

## 6. Pickers and menus

| Need                                         | Primitive                                                     |
| -------------------------------------------- | ------------------------------------------------------------- |
| Trigger menu (< ~10 items) / searchable list | `<DropdownMenu>` / `<Combobox>`                               |
| Right-click / long-press actions             | `<ContextMenu>` (disable mobile long-press on draggable rows) |
| Multi-field task or form / confirmation      | `<AdaptiveModalSheet>` (never raw `Modal`) / `confirmDialog`  |

Menus share one engine in `packages/app/src/components/ui/menu/`. Do not add a third implementation:

- `compactMode="sheet"` is opt-in per menu (`ContextMenu` defaults to sheet).
- Put a decision behind a submenu when the current value matters more than listing every option.
- Keep `selected` (check only, no fill) separate from `active` (submenu open fill, no check). Put icons on options, not root rows.
- When items differ by form factor, write one component per surface sharing item components instead of branching on `isMobile`.

`<AdaptiveModalSheet>` owns content insets, safe-area padding, and its `SheetHeaderView` title row (`SheetHeaderIconButton` for actions). Bottom dialog owns the dim when dialogs stack.

## 7. Density and rhythm

Settings detail, projects detail, and list+detail content center in a max-width `720` column (beside a fixed `360px` list column). Workspace and chat surfaces span full width, with `MAX_CONTENT_WIDTH` on the composer.

`<SettingsSection>` owns its own bottom margin; explain a section or group with its `info` tooltip, never a muted paragraph between header and card. Row explanations belong in `settingsStyles.rowHint`. Nested rows under `<SettingsCollapsibleRow>` shrink through `row-density.tsx` rather than manual padding. Never compress rows below established density.

## 8. Alignment

Align elements to their glyphs, not their boxes. Hit areas grow outward from aligned content. When a glyph looks off center because of optical weight, adjust it optically and leave a comment stating the offset is optical.

## 9. Responsiveness

`md: 600` is the compact/wide layout boundary. Do not add a separate density breakpoint; touch sizing follows `resolveControlSizing` (§4). Measured content width constraints (like composer `COMPACT_CONTENT_WIDTH`) remain independent.

List+detail sections use `<SettingsListAndItem>`, gated on window width (`SETTINGS_LIST_AND_ITEM_MIN_WIDTH`) so the open item sits beside the `360` list without losing scroll or drafts on resize. Local space budgets shrink app navigation synchronously when needed; widening restores saved widths.

Each window edge has one safe-area owner via `WindowLayoutProvider` / `WindowLayoutSurface`. Surfaces apply insets once and never stack extra padding underneath; overlays drawing against the window follow [floating-panels.md Gotcha 8](floating-panels.md#gotcha-8--read-safe-area-insets-where-the-overlay-draws). Electron window controls are top-corner obstructions declared by each surface, not a compact condition.

## 10. Copy and voice

Use sentence case (proper nouns retain casing), imperative button verbs, and direct error copy. Omit trailing periods on labels, buttons, titles, and single-clause hints.

- Hide fields whose capability does not apply instead of disabling them with an explanation.
- Helper copy and subtext are opt-in and rare (validation errors are the exception). State a fact once.
- Canonical terms: `workspace` (not "checkout"), `host` (except "Restart daemon"), `project` (not "repo"), `provider` (not "model provider"), `agent` (not "session").

## 11. States

Load inline with `<LoadingSpinner>` leading the line (`hintStatus="busy"` / `"pending"`). Use `statusDanger` for inline errors (never `palette.red`), `<Alert>` for page-level notices (one per region), and `useSidebarCallouts()` for cross-cutting sidebar callouts. Changing state must never shift layout; reserve loaded dimensions.

## 12. List rows

Trailing `ChevronRight` means navigation (`<SettingsDetailRow>`); rotating chevron means expansion (`<SettingsCollapsibleRow>`). Row actions use a `<DropdownMenu>` kebab before any chevron, revealed with `useShowsRowControlsWithoutHover()` (`@/hooks/hover-reveal`).

## 13. Status pills and badges

Use one token per status signal (`statusSuccess`, `statusDanger`, `statusWarning`, `statusMerged`) everywhere, rendered through `<StatusBadge>`. Status dots use their separate band (`statusDot*` via `getStatusDotColor`) at 90% gamut chroma, `L=0.62` light / `L=0.72` dark, because small solid dots disappear at status-band chroma and cluster into dark blobs at lower lightness.

Identity badges use the fixed ten-color table (`identityColor` for fills, `identityTint` for tinted grounds, `identityForeground` matching the status family lightness/chroma so badges beside CI checks do not shout). Regenerate token sets together; never nudge one hue.

## 14. Forbidden

- `fontWeight.medium` on row titles, body text, badges, or callout titles; color changes for disabled state.
- Raw `Pressable`/`Touchable*` (`paseo/no-raw-pressable`), raw `EditingTextInput` outside the allowlist (`paseo/no-raw-text-input`), or `withUnistyles` around text inputs.
- Raw `ActivityIndicator` (use `<LoadingSpinner>`; not currently lint-enforced) or raw `Modal` for focused tasks.
- `onHoverIn`/`onHoverOut` to drive hover-revealed state across nested pressables. Follow [hover.md](hover.md).
- Raw DOM APIs without `isWeb`, spacing outside the scale, or hardcoded colors outside the palette/identity table.
- Muted paragraphs between a section header and its card (§7), "checkout" in UI copy, destructive actions without `confirmDialog`, or bespoke status pills.
- Icons drawn from `<View>`s, or importing `expo-symbols` outside `packages/app/src/components/ui/icon/` (`paseo/sf-symbol-boundary`).

## In the fork

### Controls

The buttons at the foot of a sheet are `<SheetActions>` (`packages/app/src/components/sheet-actions.tsx`), Cancel first: side by side across the width on a phone, small and at the end on a wide layout. A `<SegmentedControl>` that heads a page is as wide as its segments; give it `alignSelf: "flex-start"` when it sits in a column.

A control too small to tap where the layout has no room to draw it bigger, such as a tab's close button or the icons under a message, grows its hit area with `useTouchSlop` (`packages/app/src/components/ui/touch-slop.tsx`). React Native's `hitSlop` alone does nothing on the web, iPad Safari included. Leave a gap between neighbours of twice the slop, or the later one takes the other's presses. A slop under a 44pt target gets `bigger` edges for the [Comfort switch](comfort.md).

A continuous value is a `<Slider>` (`packages/app/src/components/ui/slider.tsx`), not a segmented control of presets. It does not fit the trailing slot: the row stacks the title with the current value right-aligned in `foregroundMuted`, the hint, then the full-width slider (`packages/app/src/screens/settings/appearance/background/background-controls.tsx`).

### Rows that wrap

A row whose buttons go under its text when there is no room beside it wraps by the text's `flexBasis`, and the text needs the same number as its `minWidth`: `{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 200 }`. On a phone Yoga sets the basis of a row's one child that both grows and shrinks to 0, so with `minWidth: 0` the row never wraps and the text gets what the buttons leave. A browser wraps either way, at any width, so only the app on a phone or an emulator shows the fault. `packages/app/src/styles/flex-basis-wrap.test.ts` fails on such a style. It reads one style at a time: a basis that a second style adds is yours to check. When the buttons sit in a view that wraps too, give that view `flexGrow: 1` and the text `flexGrow: 9999`: at exactly the buttons' width a rounding error in Yoga now and then puts the last button on a line of its own.

### Rows above the message box

A row above the message box moves the end of the chat. One that only the host knows (the queue, the draft history, heartbeats) stands as it did on the last visit until the host answers: `packages/app/src/composer/last-seen/`. One that turns up late in an open chat stands over the margin under the last message and takes its room at the next visit, as the draft history does. A new row there needs the same.

### Workspace rows

Workspace rows put a copy-agent-ID button and a one-press Archive (`Archive` icon, same trigger box) directly before the kebab, shown on desktop hover only (`SidebarWorkspaceArchiveButton` in `packages/app/src/components/sidebar/sidebar-workspace-menu.tsx`). On touch both are in the row's menu, so the name gets the row and wraps to a second line.

### Status and dot colors

Error and warning words use `statusDanger` and `statusWarning`, never `destructive` (a button fill, too dark for words on a dark theme) or a fixed palette color (too pale on Light).

The asking (`needs_input`) dot is not from the status dot band: it is `theme.colors.signature`, so everything that asks you is one color (see [sidebar-project-strip.md](sidebar-project-strip.md#status-dots)).

Settings → Appearance → Dot colors picks the color of each kind of dot, per device, like the theme. Each of its seven rows paints one token, and `applyAppearance` writes them into every registered theme, so they also survive a plugin theme:

| Row                  | Token              | Default |
| -------------------- | ------------------ | ------- |
| Needs you            | `signature`        | purple  |
| Command to run       | `statusDotCommand` | teal    |
| Working              | `statusDotRunning` | blue    |
| Waiting on subagents | `statusDotWaiting` | blue    |
| Done, not opened     | `statusDotSuccess` | green   |
| Failed               | `statusDotDanger`  | red     |
| New main chat        | `statusDotNewChat` | purple  |

The choices are eight swatches, each with a light and a dark value (`DOT_COLOR_SWATCHES` in `styles/theme.ts`); `resolveDotColorTokens` turns the saved names into tokens. Every dot, ring, glyph and count of a kind reads its token, never `palette`, or it stops following the setting. Host connection dots reuse `statusDotSuccess` and `statusDotDanger`, so they follow Done and Failed. `statusDotWarning` has no row.

`signature` is the needs-you color, and it is more than a dot: the asking dots and alert icons, the Needs you count, the footer's open-questions pill dot, the control board lamps and the composer's feature highlight all read it. A chat that waits only on C-number commands (no question, no permission) still counts as asking you everywhere, but its dot takes `statusDotCommand`: the daemon marks such a workspace `commandsOnly`, and the app draws it as the `needs_command` dot bucket (`getStatusDotColor`). The old Highlight color setting (purple or orange) moved into the Asks you row. Terminal ANSI magenta is a terminal color, not a dot, and does not follow any of this.

### Dragging rows

A list the user can reorder is a `SortableList` from `@/dnd`, with a `DragHandle` in each row where its grip is drawn. The grip hangs in the row's left padding, takes no column, and shows on hover, focus and during a drag; on touch it always shows.

The sidebar's project and workspace rows are the exception: a pointer drags them from anywhere on the row, and a phone drags workspace rows after a long press, so phone rows draw no grip. On desktop they still carry one (`packages/app/src/components/sidebar/sidebar-row-grip.tsx`, inside the row's `<DragHandle variant="container">`), because it is the only sign that the row moves and the keyboard's way in: Tab to the grip, Space to lift, arrows to move, Space to drop. Space on the focused row itself lifts it too; Enter opens it. A project header does not drag on a touch screen: the hold opens its menu, whose Move to top, Move to bottom and Reorder projects… rows move it ([sidebar-project-strip.md](sidebar-project-strip.md)). Under status grouping nothing reorders but the pinned rows; the list says so in one line under the Workspaces header.

### A drag under a sort

A list with a sort choice keeps its drag under every sort. The sidebar's workspaces are the case: under Created, Last prompt or Urgent, a drop switches the sort to Manual, saves every project's order as it shows at that moment, applies the drop, and shows "Sorted by hand now" (`saveWorkspaceReorder` in `packages/app/src/components/sidebar/workspace-reorder.ts`). Only the dragged row moves. A drag that lands where it started changes nothing. Desktop and phone share the rule. The sort and the orders are shared by every device ([data-model.md](data-model.md#shared-sidebar-state)).

Check it: in the web app at 390×844, with the sort on Created, drag a workspace below the next one. The toast shows, Display preferences reads Sort: Manual, and a second browser on the same host shows the new order. `packages/app/e2e/browser/sidebar-workspace-order-sync.spec.ts` covers it end to end.

### The chat menu

A chat's menu is one list wherever it opens: the sidebar row's kebab, right click and long press,
a Paseo subagent row's kebab, and the workspace top bar ⋯. Every surface renders `ChatMenuItems`
(`packages/app/src/chat-menu/chat-menu-items.tsx`), which draws two labelled groups, This chat and
Workspace, in the order `CHAT_MENU_GROUPS` fixes (`chat-menu/layout.ts`). A surface passes only the
rows it can offer; a row left out keeps its neighbours in order, and an empty group draws nothing.

- Add a chat or workspace row to `CHAT_MENU_GROUPS` and `ChatMenuItems`, never to one surface.
  The sidebar and top bar menus were separate lists once and drifted into different rows and
  orders.
- Each surface keeps its own testIDs through the `testID(slug)` it passes.
- Rows that are not about the chat or its workspace stay out of the list. The phone ⋯ puts its
  tab, pane, script and plugin rows on one Tabs and tools page under the two groups; the ⋯ and
  that row carry the dot while a script is unhealthy.

Check route: at phone width (390×844) on the web app, tap a sidebar row's kebab and the top bar ⋯.
Both show This chat then Workspace with the same rows in the same order, and the ⋯ ends with Tabs
and tools ›, whose page holds Scripts, Reopen closed tab and the terminal profiles.

### Text that waits for Save

Text that waits for Save goes through `packages/app/src/settings-edits`: `SettingsTextSheet` for one long text, `useSettingsEdit` for a page of fields. Typed text goes away only when it is saved or the question "Throw away your changes?" is answered yes, on every way out: X, backdrop, Escape, Back, another settings page. A lost host or a newer file unmounts the editor without asking, so the changes are kept by key and the next editor opened under that key shows them again. The schedule form asks the same question (`askToDiscard`) once a name, prompt, number of runs or time differs from what it opened with; the project and the model do not count, since they follow from defaults that load later. A sheet whose closing can be refused passes `preventAutoDismiss` to `AdaptiveModalSheet`; a phone sheet that has started to slide away cannot be brought back.

on blur, on Enter and when its page closes, and it shows the saved text whenever he is not typing. Pass
`accept` for the limits, so a number that was cut shows as the number that is kept.

Page-wide controls such as Save go in `PageFooter` (`components/page-layout/footer.tsx`), which stays
on screen under the scrolling page.

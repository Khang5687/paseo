# Plugins

The author contract lives in the [plugin API reference](../public-docs/reference/plugins.md). This page holds the rules for changing the plugin host.

Plugins are trusted, unsandboxed code. Server code runs with the daemon user's access, and client code runs inside the app. Never enable plugins for a user without their explicit permission.

## Ownership

The host owns the workflow. The plugin owns its contribution.

- Layout and router mechanics never enter SDK types. Expose behavior through a facade over the module that owns it.
- To add a composer or New workspace capability, extend the owning model. Never branch on the kind of composer in the host.
- Built-in and plugin file panels share one path for reading, watching and writing. Fix it there. Do not add a host-side loading gate for one panel.

## SDK import boundaries

Classify every SDK export as shared, server or client before you add it.

- The package root is shared: plain data, Zod schemas and functions that run in both runtimes.
- Server entry points live under `server/`. Client entry points live under `client/`. Neither side imports the other.
- A type-only import is still a dependency. Shared types cannot refer to React, hooks, Node APIs or server contexts.
- Re-exports follow the same rules. Tree shaking does not create a boundary.
- React and client hooks are never reachable from the root or a server entry. Node and platform code is never reachable from the root.
- A forbidden import fails compilation. Never replace it with an empty stub.

When an author-facing import changes, update the public reference, migration guide, scaffold and examples. Keep the package export map and the host-provided module maps consistent.

## Lifecycle

- Emit hooks from the module that owns the operation, never from a client subscription.
- History replay must not fire live hooks.
- Never await a notification inside an agent mutation. The handler can prompt that agent or answer its permission, which deadlocks.
- The same applies inside an agent's lifecycle lane. An `agent.open.before` hook that awaits a write to the agent being opened waits on itself.

## Built-in plugins

A built-in can import only host modules and Node built-ins. It ships outside the desktop app archive, where no npm dependency resolves. The dist build test cannot catch this, because it resolves through the repository's `node_modules`.

## Provider protocol

Both sides ignore fields and event kinds they do not know. An input the provider must act on therefore needs a connection capability.

## In the fork

The fork's plugins can also add background skins, Needs you items, project rail buttons, composer cards and chat drafts.

### Sidebar items

- `SidebarRow.badge` goes through `readPluginBadge` (`plugins/badge.ts`), so a malformed value
  draws nothing instead of throwing. It is drawn by `SidebarHeaderRow`, after the label, so desktop
  and phone rows draw it the same way; see
  [the phone's sidebar](sidebar-project-strip.md#the-phones-sidebar).
- `active` comes from `usePluginActiveRefs` (`plugins/active-refs.ts`), the same value sidebar views
  get. It is the app's open chat on any host, not only the item's host, so a plugin that keys data
  by host checks `active.workspace.hostId` itself.

### Contribute Needs you items

The [public reference](../public-docs/reference/plugins.md#needs-you-items) owns the author API. The host lives in `packages/app/src/plugins/needs-you-items/`; [needs-you.md](needs-you.md) owns the page.

- `PluginNeedsYouCounters` mounts at the app root and runs every item's `useCount` inside its own error boundary, so the rail number is right before the page ever opens. A throwing hook drops that item's count to nothing; the rest still count.
- Items coalesce by `<pluginId>/<itemId>` across hosts, first host wins. One board installed on two hosts would otherwise count every task twice. An item with `everyHost` adds the host to its key, so each copy counts and draws what only its machine knows.
- `needsYouItems` is optional on `EvaluatedPlugin`, so placeholder installations and test fixtures need no new field.
- `addNeedsYouLink` rows live in `packages/app/src/plugins/needs-you-links/`, apart from the items: they never touch the count store, so the number and the empty notice stay as they are. The app draws them itself; only the note comes from the plugin, and one that throws leaves the row bare.

### Contribute project rail items

The [public reference](../public-docs/reference/plugins.md#project-rail-items) owns the author API.
The host lives in `packages/app/src/plugins/project-rail-items/`; the rail in
`components/sidebar/project-strip.tsx` mounts `PluginProjectRailItems` under its project list and
passes its own `RailIconButton` in, so the rail keeps its look and the plugin module never imports
the rail.

- Buttons coalesce across hosts by `<pluginId>/<itemId>` and pick their host like new-API sidebar
  items: the current route's host, else `pluginScreensHostKey(pluginId)`, else the first.
- A button whose `screen` the plugin never added is dropped at render, not at registration, since
  `addScreen` may come after `addProjectRailItem` in the entry.
- `useBadge` is a hook from the plugin bundle, so it runs inside `PluginEnvironmentProvider` and a
  `SurfaceErrorBoundary` whose fallback is the same button with no badge. A throwing hook costs the
  badge, never the button.
- No Settings toggle: the rail has no hide preference of its own yet. Uninstalling or disabling the
  plugin is the off switch.

### Video, audio and PDF panels

Video, Audio and PDF read the whole file through `file.url()` (the WebSocket binary channel, so it
works over the relay) before they show it. There is no HTTP range route to stream from: the
download route takes single-use tokens and only works on a direct connection. So a candidate can
set `maxBytes` (100 MB for these panels, `MEDIA_PREVIEW_MAX_BYTES` in
`packages/app/src/file-panels/catalog.ts`); a bigger file gets no panel from it and the tab shows
Download with "too large". Web and desktop play with `<video>`/`<audio>`, native with `expo-video`
for both. Android's WebView cannot show PDFs, so the app draws them itself there
([downloads.md](downloads.md#pdfs-on-android)).

### Contribute composer cards

The [public reference](../public-docs/reference/plugins.md#composer-cards) owns the author API. The
host lives in `packages/app/src/plugins/composer-cards/`; `PaneAgentComposer` passes it to the
composer as `pinnedCards`, so an `<AgentChat />` embed never draws one and a card that embeds a
chat cannot nest itself.

`place.ts` holds which card is open, by chat and outside React, so a tab he comes back to shows the
card he left open. The place is an offer: a plugin that does not read `isOpen` draws as it always
did. Folding leaves the place empty, so his tap to see the chat never brings up another card; a card that is done gives the place on. On a phone a card also waits while he types in the message box, so it never takes the chat from under his thumbs. Only a card whose plugin has an `asksUser` pill waits: without the pill nothing would say that it is there. Nothing but `open()`, his own tap, takes the place from an open card, because he may be typing
in it.

`ComposerCardCap` (`packages/app/src/composer/dock/`) bounds the height. On native it follows the
live keyboard, not the reserve a closed keyboard leaves in `ComposerCapacity.capacity`. With the cursor in
the card on a phone, the keyboard covers the message box and the card gets that room too ([Gotcha
3](floating-panels.md#gotcha-3--keyboard-layout-and-portal-anchors)). A card has
to grow back when the keyboard closes. The slot around the card and the message box drops that
reserve too while a card draws something (`resolveComposerSlotCapacity`). The cap also leaves room
for a floating header, so a card never shows its buttons while its name is covered. The view whose
height says that a card draws something never shrinks: squeezed to nothing by a tall message box, it
would read as no card, and the slot would stay too low for one. When both want more room than there
is, the card scrolls and the box keeps its size. No spacing comes from the host, because a card that
returns `null` still leaves the wrapper behind.

### Open a chat draft

`navigation.openAgentDraft` (`plugins/host-navigation-model.ts`) opens the same draft tab as New
agent. The public contract is the [chat drafts reference](../public-docs/reference/plugins.md#chat-drafts).
It writes the text into the draft store under the new draft's key before it opens the tab, so the
composer's first render shows it. The labels ride on the draft tab target
(`{ kind: "draft", draftId, labels }`), not on draft metadata: the tab target is saved with the
workspace layout and draft metadata is not, so a reload between open and Send keeps the labels.
`WorkspaceDraftComposer` sends them on `createAgent`.

### Contribute a skin

`addSkin` and `applySkin` are client registrations evaluated in the app (`plugins/evaluate.ts`);
the daemon has no capability flag for them. A plugin that calls `addSkin` on an older app fails with
`addSkin is not a function`, so authors feature-detect (`typeof client.addSkin === "function"`).
Contributions are validated in `plugins/skins.ts` and handed to `@/skins`, which owns caching,
selection, and the contrast gate; plugin code never touches pixels or tokens.

Skin ids are `<pluginId>/skin/<skinId>`, the same shape as themes. `applySkin(id)` only resolves
skins the calling plugin registered, and attributes them to the host the plugin was installed from
(`PluginClientRuntime.serverId`). See [skins.md](skins.md) for the rendering and storage design.

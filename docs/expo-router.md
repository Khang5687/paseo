# Expo Router

Expo Router and React Navigation fail silently on native when a route is mounted under the wrong layout: white or blank screen, no JS crash.

## Ownership and Startup

- Each layout registers only its direct children. Registering grandchildren logs `[Layout children]: No route named ...` and leaves nested routes without local params.
- Root `/` must redirect to `/h/[serverId]`, never directly to a host leaf. The host layout must mount first so native local params exist.
- Restore chooses the last navigated workspace regardless of connection status; offline hosts stay on the workspace screen.
- Keep non-route files out of `src/app`.

## Error Recovery

Keep `RootErrorBoundary` above `ExpoRoot` in `src/root-app.tsx` and reload to `/new`. Placing it inside the root layout unmounts the navigator; reloading to `/` loops the crash.

## Navigation Traps

- Never use `getId` or `dangerouslySingular` (breaks Android native-stack/Fabric reordering).
- Keep Settings detail routes as separate siblings so `router.dismissTo()` matches distinct route names.
- Keep host routes outside the store-ready protected group so cold deep links survive daemon startup.
- Keep Add host in-place via `useAddHost()`, never an `addHost` query param (retained routes replay it when appearance changes remount content).
- `+native-intent` must intercept pairing links before the router handles them.
- Repeated global hops must `POP_TO` the mounted host route or Expo Router appends hidden workspace decks. See [retained panel measurement rules](coding-standards.md#retained-panel-measurements).
- Direct `window.history.replaceState` calls must pass `window.history.state` (Expo Router stores the entry id there).
- Hidden host routes retain local params while app-wide routes are foregrounded; active-workspace observers must prefer the pathname except during cold mount (`/`).
- Read required params locally via `useLocalSearchParams()` or host route context, never global search params (retained screens would observe other workspaces' requests).

## Native Stack & Appearance

Use `ThemedStack` for every stack so Android does not flash the light default background across nested-to-parent hops. Navigators must stay outside appearance keys (remounting a stack during an Android `FragmentManager` transaction crashes); pass screens mounting nested navigators in `nestedNavigatorScreens`.

## Cold-Start Regression Check

1. Seed `paseo:last-workspace-route-selection` with `{ serverId, workspaceId }`.
2. Cold-launch native.
3. Confirm a real screen renders and zero `[Layout children]` warnings appear.

## In the fork

### The page a start goes back to

A start goes back to Needs you or the board when the app went out of sight on it
less than 30 minutes ago (`src/navigation/reopen-page/`). The last chat does not
know about these pages, so they are saved apart, when the app goes to the
background. Only the `/` start reads it: a link opens its own route, and a
tapped notification opens its chat on top. That read uses it up, and so does
opening any place, so a page that crashes the app opens once. "Start in board
mode" comes first.

### Dead links

A link that leads nowhere says so on its own page (`src/navigation/dead-link-view.tsx`), with a
Back button. It never opens New chat instead: you would type into the wrong chat. Four cases use it: a host this device does not have (the host layout, `unknownHost` in
`host-runtime-bootstrap.ts`), a chat that is not on its host (`agent/[agentId].tsx`), a workspace id
that does not decode (`readWorkspaceLink`), and any other address (`app/+not-found.tsx`).

Removing a host while its page shows is not a dead link. The host layout remembers the host it
showed and goes to `/new`.

A `/new` link with a folder or project this host does not know leaves Project empty
(`resolveRouteProject`). Filling in another project would start the chat in the wrong place.

### Links after Android shut the app

When Android shut the app behind your back, a tapped link reaches the new process as a second intent,
and React Native's `getInitialURL` names the first one. `+native-intent` asks `expo-linking` for the
latest link at the first start of a process (`src/navigation/start-link.ts`), and so does
`onLinkOpened`.

### The project in a `/new` address

A project picked in the New workspace form goes into `/new`'s address as `picked` (`screens/new-workspace/picked-project.ts`), so a reload or a layout change shows the same project and words. `picked` is not part of the screen's key: the form stays mounted when it changes.

### Agent targets

When a workspace target cannot open yet, `navigateToWorkspace()` records a pending open in the layout
model under that host and workspace key.

The owning workspace screen opens it once, as soon as the workspace exists and the layout is hydrated. A workspace restored from the replica cache counts: its tabs are already clickable, and waiting for the host's list would let the pending open override a tab the user picked in the meantime. The record stays until the host confirms the workspace, because archived-workspace recovery reads the same target when the cached workspace turns out to be archived, and [shows the chat it names](agent-lifecycle.md#reading-an-archived-chat). Startup redirects cannot discard it, and a retained screen cannot consume another workspace's request.

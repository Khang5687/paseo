# Skins

A skin is background art drawn behind the app shell. Users pick one in **Settings → Appearance →
Background**, import their own image, or install one from a plugin (`client.addSkin`, see
[plugins.md](plugins.md#contribute-a-skin)). Code lives in `packages/app/src/skins/`; the gallery
lives in `packages/app/src/screens/settings/appearance/background/`.

## Layers

`SkinBackdrop` is the first child of `AppContainer`'s surface in `app/_layout.tsx`. Everything the
user reads sits above it. Bottom to top:

1. The root fill: opaque `surface0`.
2. The art, at one opacity: `min(skin intensity for the route, contrast limit × Art visibility)`.
   Art at opacity `o` over `surface0` is the same picture as a `surface0` scrim at `1 - o` over
   the art, so there is no separate scrim layer and the dimming is applied once. Catalog skins
   ship route intensities (home, workspace, utility) that were designed as the only dimming;
   multiplying them by a scrim hid workspace art almost completely.
3. The app. Page backgrounds use **canvas tokens** (`canvas`, `canvasSidebar`, `canvasWorkspace`).
   They equal `surface0`, `surfaceSidebar`, and `surfaceWorkspace` until a skin is drawn, then
   turn `transparent` for every area the user shows art behind.

Page backgrounds nest: stack screen, screen root, pane, panel. Translucent page tokens would
compound into an opaque stack, so nested pages are clear and the art's own opacity carries the
contrast. `ThemedStack` also gives React Navigation a transparent `colors.background`, because the
navigator paints its own container under every screen.

- Use a canvas token only for a page background: a screen, pane, sidebar, or header root that art
  may show through. The page while it loads and a bar at its end count too: solid, they make the
  art blink on every open. A plugin panel paints what the plugin draws.
- A cover drawn in a canvas token hides nothing over art. Make what is under it invisible as well
  (`WorkspaceSwitchDeck`, the history covers in `panels/agent-panel.tsx`).
- Keep `surface0` and the other surface tokens on everything that must stay opaque: menus,
  popovers, sheets, toasts, the composer box, cards, terminals, editors, diff canvases, and
  overlays that cover other content. Several call sites append alpha hex to
  surface tokens or use them as text colors, so those tokens never carry alpha.
- Never dissolve content into a page by painting the page's color over it. Over art that paint is
  a patch with a hard edge. Let the content itself turn transparent: `ContentFade`
  (`components/ui/content-fade/`) wraps a small horizontal scroller and fades its ends, with a
  mask on web and iOS and the scroll view's own `fadingEdgeLength` on Android. A mask is redrawn
  with the content, so do not put one over the chat or another long list; there, a fade painted
  in the canvas token draws nothing over art (the desktop sidebar's top scroll edge).
- The phone's header and the find bar over a chat cut the chat off at their edge while art is
  behind it (`useArtBehindContent()`), instead of covering it. The chat keeps its size and insets,
  so nothing jumps when the art loads after the chat. The box that cuts is a native view from the
  start (`collapsable={false}`): one that becomes a view takes its children out of the window and
  back, and a text box in it loses its focus. On Android the chat's own scroll view also
  fades its top edge below the header: `fadingEdgeLength` on the list, placed by
  `isPaddingOffsetRequired` in `modules/paseo-scroll`.
- A ring or badge that cuts itself out of an icon names the surface it stands on
  (`styles/surface-backdrop.ts`). Straight on a page or the sidebar that is `canvas` or
  `canvasSidebar`, so the cut-out is empty over art. A dot's ring comes from `knockoutRing`: a
  transparent border alone would show the dot's fill and make the dot bigger. Do not compare a
  theme color with `"transparent"` to find out whether art is on: on the web it is a CSS variable.
  In the sidebar, take the surface at rest from `useSidebarSurface()`: the phone's sheet stays
  solid, and marks on it keep their gap.
- `EdgeFade` paints, so it belongs only on a box that stays solid with art on, in that box's own
  color: a message bubble, a fullscreen sheet.

Skin parameters such as the image, blur, and visibility live in the skins store, not in the
Unistyles theme. `AppearanceStyleBoundary` remounts screens when its key tokens change, so a value
that changes while previewing or dragging a control must not be in that key. The canvas tokens
change only when a skin starts or stops being drawn, through `skins/apply-surfaces.ts`, which
patches every registered theme the way `appearance/apply.ts` does.

The skins store is persisted, and zustand's `persist` writes storage on every change. While the
Art visibility or Blur slider is dragged, its value goes to a second, unpersisted store
(`previewSkinVisibility`, `previewSkinBlur`), which the backdrop reads first; the slider writes the
persisted store once, on release. Route new live controls the same way.

## Contrast limit

Paseo caps the art's opacity, so a skin cannot make text unreadable. `computeArtLimit` in
`skins/contrast.ts` finds the largest opacity at which `foreground` keeps 4.5:1 and
`foregroundMuted` keeps 3:1 against `surface0` blended with the worst pixel of the art (7:1 and
4.5:1 when the OS asks for more contrast). The worst pixel is the brightest 1% on dark themes and
the darkest 1% on light themes; pure white or pure black is assumed when the image was not
measured. Blending is gamma-encoded sRGB, which is how Chromium composites; a linear-light model
would let too much art through.

Words that stand straight on the art and that he has to read take `foreground`, which has 4.5:1
in every theme. The pills in the phone's status line do (`useComposerPillLook`); their icons and
state dots stay at 3:1. Status colors have no floor, so a number in green or red drops its color
there (`DiffStat` `isPlain`).

Muted text sits at the 3:1 tier on purpose. Paseo's light muted grey is only 4.83:1 on plain
white, so holding it at 4.5:1 over art left 3–5% of any image visible in light themes. Users who
need more get it from the OS More Contrast setting.

The user's **Art visibility** control scales the limit down, never past it. Measured luminance
matters: web clients and plugins that ship `luminance` let much more art show than the unmeasured
worst case.

## Cache and offline

Plugin skins exist only while their host is connected, but the selected skin must render at
startup and while the host is offline. The first time a skin is selected, its image is copied into
a device cache as two variants: `display` (long side ≤ 2560 px) and `small` (≤ 640 px, used for blur
and thumbnails). The cache is IndexedDB with `blob:` URLs on web and Electron, and files under the
document directory on native. When a connected plugin contributes a new `version` of a selected
skin, the backdrop re-fetches it. The selection is per device and per color scheme.

On Electron the open dialog returns a filesystem path, and the renderer cannot `fetch` it: the
packaged app serves pages from the `paseo://` scheme, so the path resolves inside the app bundle.
Import desktop files through the desktop bridge, as
`screens/settings/appearance/background/picked-image.ts` does.

`skins/plugin-cache.ts` implements `client.applySkin` and must not import the plugin registry:
`plugins/evaluate.ts` imports it, and the registry imports `evaluate.ts`.

Blur is a radius from 0 to 32 px; 0 draws the `display` variant sharp, anything above renders the
`small` variant with `blurRadius`. It does not use `backdrop-filter`: live backdrop blur behind
scrolling content costs GPU readback on every frame and lags with hardware acceleration off.

## Accessibility

| Signal                                | Effect                      |
| ------------------------------------- | --------------------------- |
| Reduce transparency                   | Art hidden, canvases opaque |
| Forced colors (Windows high contrast) | Art hidden, canvases opaque |
| More contrast                         | Gate target 7:1             |
| Reduce motion                         | No crossfades               |

Android has no reduce-transparency signal in React Native. The [Comfort switch](comfort.md) counts as
Reduce motion, and its softer dark colours change the theme the art limit is worked out from.

## Screenshots with a plain background

On the Mac desktop app, **Screenshot with plain background** (Cmd+Shift+2, rebindable, also in
the Command Center) hides the art and opens CleanShot X's area picker through its URL API
(`cleanshot://capture-area`). Code: `packages/app/src/plain-capture/`, and
`packages/desktop/src/features/cleanshot-capture.ts` for the open.

- Only `SkinBackdrop` is hidden (`setSkinArtHidden`, opacity 0, no fade). The canvases stay
  transparent, so the root `surface0` fill shows: the theme's own background, dark or light, never
  black. The URL opens two animation frames later, once a frame without art is painted.
- CleanShot has no callback. The end signal is the OS window losing focus to CleanShot's overlay
  and getting it back, from the main process's `BrowserWindow` `blur` and `focus`
  (`paseo:window:focus-changed`). The renderer's own `window` blur also fires when focus moves into
  a browser pane `<webview>`, so it is not used.
- The art also comes back after 60 s, on a second press, and at once when CleanShot is missing
  (`app.getApplicationNameForProtocol` is empty; toast "CleanShot not found"). If the window is not
  blurred within 2 s, CleanShot did not take focus; then any later focus ends it, and otherwise the
  60 s timeout does.
- The desktop opens only the fixed CleanShot URL on this channel, so the renderer cannot use it to
  open anything else, and it skips the external-protocol prompt that `opener.openUrl` shows.

Check route, on the Mac with CleanShot X installed and a skin selected: press Cmd+Shift+2 in
Paseo. CleanShot's area picker opens over a plain background in the theme's color. Take the
capture or press Escape: the art comes back. Without CleanShot, the toast shows and the art is back
at once.

## QA

`skins/over-picture.browser.test.tsx` draws parts of the app over a flat color and measures the
pixels: a fade must show the content, the color behind it, or a mix of the two. Add a case there
for each new fade or cut-out.

Check home, a workspace, settings, sessions, and schedules under a light and a dark theme, at
desktop and 390 px widths, with a bright skin and with Reduce transparency on. Cold start with the
plugin host offline must still draw the selected skin.

# Floating Panels

Non-obvious cross-platform traps for anchored popovers, menus, tooltips, hover cards, and sheets.

## Gotcha 1 — Android touch hit-test by parent bounds

`ViewGroup.dispatchTouchEvent` drops touches outside a parent's bounds even with `overflow: visible`. Choose the escape hatch by whether the underlying input can lose its keyboard:

- **`@/components/ui/modal`** opens a new Android window (starts fresh hit-testing, wrap gesture children in `GestureHandlerRootView`, sizes edge-to-edge on frame 1 so it does not snap down). Use when the underlying input can lose its keyboard.
- **`@gorhom/portal`** hoists into a full-screen host in the same window so the IME stays attached.

On web, mount dropdowns and comboboxes in `overlay-root`, not RNW `<Modal>`/`<dialog>`: browser top-layer dialogs ignore `z-index` and paint over toasts and tooltips.

Global/root overlay hosts must carry the opener's `OverlayLayerProvider` (or capture `useGlobalWebOverlayLayer` on open). Never add component-local global Escape listeners, or stacked overlays both close on one press.

## Gotcha 2 — Portal breaks lifecycle and coordinate inheritance

- Portals stay mounted when a retained screen hides; gate `visible` on focus (`isPaneFocused`).
- `@gorhom/portal` is not a React portal: context resolves at the _host_, not the call site.
- Position relative to the host (`anchorRect - hostRect`), never raw window coordinates.
- `patches/@gorhom+portal+1.0.14.patch` moves portal state to a per-host store (prevents full-app fiber scans) and adds PR #62 keys (closing one overlay will not remount siblings). Do not put per-overlay state in a root context.

## Gotcha 3 — Keyboard layout and portal anchors

`@/keyboard/shift` owns keyboard motion. Android uses Reanimated; iOS uses native-driver `Animated` because updating a Reanimated value per frame interrupts UIKit's hide animation.

On iOS, `KeyboardTranslateView` commits its resting lift as a React prop because Fabric paints the committed transform before the native driver catches up. Keep `enabled` tied to a resize (and use two translate views in `composer/dock` so fullscreen toggles resize only the composer slot).

Do not animate layout props during keyboard moves on Android Fabric (~10 ms/frame Yoga clones). Stream lists take no keyboard inset; see [chat-timeline.md](chat-timeline.md).

Never measure an anchor with `measureInWindow` and subtract keyboard shift on iOS: native-driver transforms diverge from the shadow tree. Use `useKeyboardAnchor().measureAtRest` (`measureLayout`) and spread its `translation` onto a `KeyboardTranslateView` inside the portal. Keep `defaultValue` current on `text-input.native.tsx` because Fabric re-measures Android inputs from JS text on frame changes.

## Gotcha 4 — Host-relative positioning before platform offsets

Compute `anchorRect - hostRect` first. Under Android edge-to-edge, `measureInWindow`, `pageY`, and full-screen `Modal` share one coordinate space from the screen top; do not add `StatusBar.currentHeight`.

## Gotcha 5 — The two-measurement flash

When positioning needs both `anchorRect` and `contentSize`, return `null` until `anchorRect` arrives. Once `anchorRect` is set, render at final width with `opacity: 0` until `contentSize` lands. Never use `top: -9999`.

## Gotcha 6 — Bottom sheet refs are not lifecycle truth

- Track an explicit phase (`closed` / `presenting` / `presented` / `dismissing`), not `ref != null`.
- Close React state from `onDismiss`, never `onChange(-1)` (in a stack, `-1` also means covered).
- Guarded sheets pass `enableDismissOnClose={false}`, run guards from `onClosed` (an interrupted mount leaves Gorhom's index at `-1`, hiding `onChange`), and call `close()` rather than `dismiss()`.
- Pass Gorhom an object ref; callback refs silently break provider dismissal, replacement, and restoration.
- Request `backdropOpacity` instead of a caller-owned backdrop so the shared web backdrop handles stacking.

All sheets use `IsolatedBottomSheetModal` so one modal queue governs the app.

## Gotcha 7 — A sheet cannot read context from its call site

Because `@gorhom/portal` resolves context at the host (Gotcha 2), providers wrapped around the modal are invisible inside it. `IsolatedBottomSheetModal` requires `contextBridge` (pass `null` when nothing local is needed) to re-provide near-side contexts on the far side. `SheetHostScope` avoids manual bridging by hosting the sheet locally while forwarding the same modal queue.

## Gotcha 8 — Read safe-area insets where the overlay draws

Three containers zero safe-area edges for descendants: `SheetBottomInset` (bottom), `useContentAreaFrameInsets` (left/right), and wide-web `WindowLayoutSurface` (top). Read insets where the overlay draws:

- Gorhom sheets read inside their children.
- RN `Modal` passes the call site's context straight through; wrap content in `WindowSafeArea`, never a nested `SafeAreaProvider` (on Android its bottom inset flickers `24 -> 0 -> 24`).
- Panels in `FloatingPanelPortalHost` read inside the portal.
- Full-surface overlays read `useWindowSafeAreaInsets()`.

## In the fork

### The keyboard over a chat's dock

On a phone the chat's dock lifts the box with the cursor onto the keyboard, not always the message
box (`coversForContent`, `internal/keyboard-cover.ts`). With the cursor in a card, the keyboard covers
the message box and its rows. Two boxes and a keyboard would leave the card a slit. Nothing unmounts or
hides, so a draft, an upload and the queue go on, and there is one movement each way. While dictation or
voice shows in the message box, it stays above the keyboard. A new part of the message box that must stay
in view without the cursor calls `useKeepMessageBoxInView`.

### Fullscreen composer

Fullscreen toggles keep the editor mounted, so they need no focus restoration. On native that holds only while the editor's native parent chain stays the same: a view that gains or drops a background, border or opacity between the two modes changes whether Fabric flattens it, which re-parents the native editor, blurs it and closes the Android keyboard. Every such view on the editor's path (the dock's composer surface, the presentation root, the input wrapper) sets `collapsable={false}`. To check it, on an Android emulator debug build type a few lines, tap the expand glyph, then ↙: `adb shell dumpsys input_method | grep mInputShown` stays `true` and the caret stays where it was. Web cannot show it.

In fullscreen the composer's own bar (attach, agent controls, mic, Send) lands on the keyboard without a gap and without animating the editor's height. The bar moves between the inline wrapper and the fullscreen footer on the toggle, so it remounts; the title row, attachment tray and editor keep their tree positions, which is what keeps focus and selection. Dictation stays in fullscreen: its overlay covers only the footer, so the draft stays readable above it. Realtime voice and Send still leave fullscreen.

### Menu pages

On a popover an `opensPage` row opens its page as a flyout beside the row, so the row has to tell the surface where it is: `ComposerTrackRow` registers itself as the page's anchor, the way a `MenuSubTrigger` does. A row that names a page without an anchor opens nothing on a wide screen (the flyout has nothing to sit beside), while the same row works on a phone, where pages replace the list.

A long page that takes input goes up as far as the sheet can, so its surface passes the status bar's
height as `topInset`.

The popover treats the settled keyboard (`useSettledKeyboardHeight`) as the end of the window: it
gets shorter, and it moves up with its anchor. An iPad opens popovers, so the keyboard is over them
there too.

### A button that has to stay on the screen

A `scrollable` surface scrolls everything in it, so a button after a long list scrolls away, or is
cut in half where the surface ends. Set `scrollable={false}` with a `maxHeight`, and give the list
its own `ScrollView` from `@/components/ui/scroll-view`: what stands beside it stays put, in the
popover and in the sheet, over the keyboard too. A track pill does this with `ownScroll` and
`ComposerTrackScroll` (`packages/app/src/composer/track-scroll.tsx`), which also keeps the field
you type in on the screen.

On a phone each `flex: 1` box between the surface and that `ScrollView` also needs `flexShrink: 1`.
Yoga sizes such a box by its content while the sheet has no height yet, keeps that size when the
sheet gets one, and does not shrink it unless told to, so what stands under the list ends below the
screen. A browser shrinks it by itself. `packages/app/src/test/phone-sheet.tsx`, the sheet the
browser tests draw, sizes its boxes the way a phone does.

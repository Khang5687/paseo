# Comfort

One switch in Settings > Appearance for long hours at the screen. It is off by default and saved per
device, like the theme. Turned on, it shows a switch for each of its five parts, all on at first.
Turning Comfort off keeps which parts were off.

`appearance/comfort/settings.ts` owns the saved shape and `resolveComfortParts()`, which says what is
at work now. `AppearanceProvider` writes the result to a small store before the first screen mounts.
Read a part with `useComfortPart("lessMotion")`, or from the theme where a stylesheet needs it.
Never read `settings.comfort` for this: a part can be on while Comfort is off.

| Part           | What it does                                               | Where                         |
| -------------- | ---------------------------------------------------------- | ----------------------------- |
| Bigger buttons | Touch targets that are under 44pt grow to 44pt             | `theme.biggerButtons`         |
| Line space     | Chat text goes from 1.4 to 1.6 times the font size         | `theme.contentLineRatio`      |
| Softer dark    | A dark theme is painted with the Nikus colours             | `appearance/provider.tsx`     |
| Warm tint      | A see-through warm layer from 19:00 to 07:00, device clock | `appearance/warm-tint/`       |
| Less motion    | The app behaves as if the system asked for reduced motion  | `hooks/use-reduced-motion.ts` |

## Bigger buttons

Touch only. A mouse layout keeps its sizes.

- The composer's toolbar row is 44pt tall already, so its controls fill it: 44pt instead of 36pt.
- The icons under a message, a tab's close button and `sm` buttons keep their drawn size and take
  presses further out, through `useTouchSlop`. A slop's `bigger` edges apply while the part is on.
- A tab's close button takes at most half its tab, so it stays under 44pt on a tab narrower than 88.

Still under 44pt on the web: icon buttons in pane toolbars, which only the apps enlarge. Everywhere:
the pills above the composer, which their scroll row would clip, and the project rail.

## Softer dark

The chosen theme stays saved and comes back when the part goes off. A light theme is left alone. A
selected background skin keeps its art, blur and visibility, but the limit on how strong the art may
be is worked out from the painted theme (see [skins.md](skins.md)), so art can look a little dimmer.

## Warm tint

The tint is weak on purpose: at 8% amber, grey text on the softer dark's page and cards keeps 4.5:1,
and at 12% it does not. The layer never takes a touch.

On the web and desktop one layer covers the page. On iOS and Android a modal is its own window above
the app, so `components/ui/modal.tsx` draws the tint there too, and only the topmost window draws it:
two layers would double the colour. A new surface that opens a React Native `Modal` directly has no
tint. Use the wrapper.

It does not cover what the system draws: the keyboard, share sheets, the photo picker, alerts. A
screenshot taken with the device includes it. A marked-up picture does not, because the photo editor
saves from its own canvas.

## Less motion

`useReducedMotion` is the one rule. Do not import the hook of the same name from Reanimated: it never
changes after launch and knows nothing of Comfort. Animations that take `ReduceMotion.System` follow
through `ReducedMotionConfig` in `AppearanceProvider`; it logs a warning in development builds.
Running indicators draw their resting frame, so they still show that something runs.

## Check route

1. Settings > Appearance > Comfort: turn it on. Five switches show, all on.
2. With a dark theme, the colours change at once. Turn Softer dark off: your theme is back.
3. Open a chat. Lines are further apart; code is not. The composer's buttons are bigger on touch.
4. Between 19:00 and 07:00 (or with the device clock set there), the screen is warmer. Open a menu
   and a sheet: they are warm too, and not twice as warm. Buttons under the layer still work.
5. Start an agent: the working dots show and do not move.
6. Turn one part off, then Comfort off and on: that part is still off.

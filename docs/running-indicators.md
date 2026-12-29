# Running Indicators

Perpetual animations (loader, status ring, tool-call shimmer) run for entire agent turns, so they must never run through React state, `requestAnimationFrame`, or Reanimated shared values.

## Motion Policy

- Hand animations to the platform engine once, animating `transform` and `opacity` only (`useIndicatorMotion()` returns `moving`, `held`, or `resting`).
- Every moving element forces the platform to recompose the whole window. Step animations on one shared 30 fps grid (`INDICATOR_STEP_MS` in `indicator-motion/steps.ts`): the ring (27/900 ms) turns over on every step and the shimmer on every second one (15 fps); loader steps at 6 fps (`step-ticker.ts`).
- **Held-indicator asymmetry:** on native, a held indicator stays bound to its stopped clock so a ring does not jump when a phone drawer settles. On web, a held indicator cancels its loop and draws its resting frame.

## Engine Constraints

- **Web (`loop.web.ts`):** use the Web Animations API (`element.animate`), not CSS `@keyframes` (React's root `animationiteration` listener wakes the main thread every cycle). Offset the step-grid origin by 2.5 µs so boundaries never round onto whole-microsecond frame stamps.
- **Native (`clock.ts`):** use RN `Animated` with `useNativeDriver: true` in 10-minute linear spans, never a decay (equal-millisecond frames end decays and freeze all indicators). Android replays timings at 60 fps regardless of 120 Hz display, which 30 fps stepping hides. Never apply Unistyles dynamic styles to these `Animated.View`s; see [unistyles.md](unistyles.md#reanimated-animatedview--dynamic-styles-crashes).

## Measuring

- Web budgets: run `e2e/browser/running-indicators.spec.ts` (set `PASEO_RUNNING_INDICATORS_FRAMES=1` to save reference frames).
- Mock load-test prompt to hold a turn open without streaming: `Hold a running shell tool call for <N>ms`.
- Android: compare `adb shell dumpsys gfxinfo <package>` frame counts/percentiles, `framestats` vsync spacing, and per-thread CPU from `/proc/<pid>/task/*/stat` (`sh.paseo.debug` UI thread vs `RenderThread`).

## In the fork

A fourth indicator runs for as long as an agent works: the blue dot of a working project on the project strip (`components/sidebar/status-blink`, see [sidebar-project-strip.md](sidebar-project-strip.md)). It takes 42 steps per 1400 ms (`BLINK_STEPS`) on the same 30 fps grid as the ring and the shimmer, so the three share frames.

`resting` also covers the [Comfort switch](comfort.md): it asks for reduced motion as the system setting does.

A spinner or a skeleton is a perpetual animation too, for as long as it is mounted. Out of sight is not enough to stop it: at opacity 0 or in a closed drawer an Android `ProgressBar` keeps `RenderThread` awake, and an `Animated.loop` keeps the main thread drawing, 60 frames a second in an idle app. Android then counts no rendered frames (`dumpsys gfxinfo` says 0), so look at the threads' CPU time or at an `atrace`. `useSkeletonPulse` runs only while `useIndicatorMotion()` says `moving`; a spinner that stays mounted while it is not needed leaves the layout (`display: "none"`).

On web all loops pause while none of them is on screen: Chromium ticks such a loop 60 times a second and draws nothing, at 80% of the processor time of one that shows. Do not leave an `IntersectionObserver` in the page, or use `content-visibility: auto`, while a `transform` loop runs: either makes Chromium run a main-thread frame for each of its steps. `loop.web.ts` looks once every three seconds and disconnects, and keeps watching only while the loops rest.

The words of a reply being written move on the same grid, for the same reason; see [chat-timeline.md](chat-timeline.md#in-the-fork). While words arrive, `leadLoops` (`loop.web.ts`) moves every web loop from the script in the same change as the words, so that the window is drawn once for a step and not twice: a Mac puts the script's frame and the compositor's in two different draws. The loops go back to the browser's clock half a second after the last words. The price: while words arrive, a loop stands still for as long as the script is busy, with a big table for example, and then jumps to where it should be.

A loop that the script moves must not `rotate`. Inside a box that clips, which every list that scrolls is, each new rotation makes Chromium work out the layers of the whole page again (`Layerize` in a trace, 0.3 ms to 1.5 ms); a `translate` or an `opacity` does not. So the web ring (`status-ring/index.web.tsx`) slides a strip with its 27 positions drawn on it.

Behind another Mac app every web loop stands still and stays drawn, because Chromium slows only hidden windows, never one that is merely not in front. The main process says which app is in front (`window/app-in-front.ts`); a page cannot tell, since its `blur` also comes from another window of ours. The app keeps the answer in `desktop/app-behind/state.ts`, which is false on every other platform. A loop started through `useIndicatorLoop` follows it by itself; one that would look wrong at some of its places gives `standsAtMs`: a blink stops at full strength, a shimmer beside its label. A spinner turns by CSS and is held by the `data-app-behind` attribute on the root element. Do not hold every CSS animation that way: a dialog that opens would stay at the start of its fade.

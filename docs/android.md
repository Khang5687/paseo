# Android

## App variants and EAS profiles

`APP_VARIANT` and `PASEO_ANDROID_NIGHTLY` drive variants in `packages/app/app.config.js`:

| Variant       | App name      | Package ID         | Firebase config secret         |
| ------------- | ------------- | ------------------ | ------------------------------ |
| `production`  | Paseo         | `sh.paseo`         | `GOOGLE_SERVICES_FILE_PROD`    |
| `development` | Paseo Debug   | `sh.paseo.debug`   | `GOOGLE_SERVICES_FILE_DEBUG`   |
| `nightly`     | Paseo Nightly | `sh.paseo.nightly` | `GOOGLE_SERVICES_FILE_NIGHTLY` |

EAS profiles in `packages/app/eas.json`: `development`, `production`, `production-apk`, `nightly-apk`, and `nightly-ios`.

## Version codes

`packages/app/native-release-version.js` is the single source of truth for native and F-Droid version-code math. Do not re-derive these numbers elsewhere.

- Base formula: `major * 1_000_000 + minor * 1_000 + patch` (ignores prerelease metadata on Android).
- iOS reserves 1,000 slots per version (`versionCode * 1_000 + slot`): beta `N` uses `N`, stable uses `999`. Minor `999` is reserved for iOS Nightly (`0.999.0`).
- Nightly builds (`X.Y.Z-nightly.YYYYMMDD.N`, `1 <= N <= 99`) use `YYYYMMDDNN` on both platforms.
- Do not re-enable EAS remote version counters or Android `autoIncrement`; F-Droid needs build numbers in the repo.

## Local toolchain and emulator loopback

Pin `android-sdk 21.0` in `.tool-versions`, not `latest`. The mise plugin's `latest` resolved to an ancient `1.0` bundle whose `sdkmanager` predates `emulator`.

The Android emulator does not share host loopback (`localhost` is the emulator itself). Point both Metro and the daemon at `10.0.2.2`, or use `adb reverse`:

```bash
REACT_NATIVE_PACKAGER_HOSTNAME=10.0.2.2 \
  EXPO_PUBLIC_LOCAL_DAEMON=10.0.2.2:$PASEO_SERVICE_DAEMON_PORT \
  npm run android
```

Alternative: run `adb reverse tcp:8081 tcp:8081` and `adb reverse tcp:$PASEO_SERVICE_DAEMON_PORT tcp:$PASEO_SERVICE_DAEMON_PORT`, then pass `localhost`. Remember `EXPO_PUBLIC_LOCAL_DAEMON` is inlined at Metro bundle time (`npx expo start -c` on change).

## Dogfood APKs and diagnostics

`npm run build:apk` writes `artifacts/paseo-dogfood-universal.apk`; `npm run build:apk:arm64` writes `artifacts/paseo-dogfood-arm64.apk`. Both enable `PASEO_WATCHDOG_BUILD=1` and the React profiling renderer while keeping package ID `sh.paseo`.

- Collect logs from Files → Downloads → **Paseo diagnostics** (eight rotating `.jsonl` files, ~5 MiB each). Reinstall can orphan older files.
- `android.frame.metrics` uses native `monoMs`; JS events use `jsMonoMs`. Convert using `workspace.switch.press` (`monoMs = jsMonoMs - clockJsMonoMs + clockMonoMs`).
- A heartbeat overdue by more than 500 ms (250 ms interval) logs a stall gap; it bounds unresponsive time rather than naming a blocked stack. `recorder.dropped` means the queue overflowed, so missing events do not prove inactivity.
- Set `PASEO_REACT_PROFILING=0` to disable React commit timings. System trace markers (`perfetto`) require `PASEO_PROFILE_BUILD=1` and do not write Downloads files.

## Native runtime traps

- **Scroll view (`modules/paseo-scroll`):** See [chat-timeline.md](chat-timeline.md) for the timeline corrections. Register the module before React Native core through its Expo config plugin because prebuilt `react-android` ignores Java patches inside `node_modules`.
- **View preallocation (`src/view-preallocation`):** Prevents [react-native#60018](https://github.com/facebook/react-native/issues/60018) by keeping plain `View`s out of the queue. Three things bypass it: view transitions (flag off), `useTraitHiddenOnAndroid`/`enableViewCulling` (both off), and toggling `display: "contents"` on a non-plain component. On React Native upgrades, break on `PreAllocateViewMountItem.execute` and verify `fabricComponentName` is never `RCTView`. Delete once upgraded past [react-native#60019](https://github.com/facebook/react-native/pull/60019).
- **React version lockstep:** Keep `react` and `react-dom` pinned to the exact React version embedded by `react-native-renderer` in the installed `react-native` release. A newer patch can build cleanly and crash on Android startup with `Incompatible React versions`. We patch React's context walk: after a version change run `node scripts/compare-react-dom.mjs`.

## Idle frames

React Native's Android code asks for the next frame from inside every frame, in four places (timers, native animations, events, mounting), and react-native-worklets does the same. An app that shows a still screen wakes its main thread 60 times a second for it, and one loop left costs nearly as much as all five. The switches React Native has for this are off and cover three of the four (react/react-native#58367).

- **Worklets and Reanimated** are JavaScript: plain patches in `patches/`, for Android and the iPhone.
- **React Native** arrives compiled, so a patch of its sources changes nothing in the app. `patches/react-native+<version>.patch` holds the source change, `packages/app/android-idle-frames/classes.jar` the classes compiled from it, and `react-android.gradle` puts them into the published package when Gradle first builds a release. It takes a few seconds and needs no compiler. Debug builds keep the loops, and F-Droid builds too, because F-Droid takes no compiled classes from a repository.
- **A frame must be asked for.** Code that queues work for the next frame without asking waits until something else moves. The patch asks for the known ones: timers that are not due yet, native animation operations with no view change, layout events from C++, view commands.
- **Only the main thread asks `ReactChoreographer`.** It holds its lock for a whole frame, and that frame may wait for the UI runtime. A thread that holds the runtime (`runOnUISync`) and asks directly waits for the frame while the frame waits for it, and the app stands still for ever. Hand the request over with `UiThreadUtil.runOnUiThread`.

The build stops with "the compiled idle-frame classes are for React Native …" when the version or the patched sources differ from what was compiled, and `with-android-idle-frames.test.ts` fails for the same reason. After an upgrade of React Native:

1. Look whether the new version stops all four by itself. If so, delete `packages/app/android-idle-frames/`, its plugin, workflow and test, and the `ReactAndroid` hunks.
2. Otherwise carry the `ReactAndroid` hunks over to the new patch file. Look for new code that waits for a frame: `ReactChoreographer` in Java and Kotlin, `drain` and `tick` in `ReactAndroid/src/main/jni/react/fabric`.
3. Push the branch. The `Android idle frames` workflow compiles the classes and fails until you commit the two files of its artifact into `packages/app/android-idle-frames/`. It also fails when a method that other classes call is gone.
4. Check on an emulator: timers, a native and a Reanimated animation, a drag, the keyboard, a sheet, and coming back after a minute away, each after a few seconds without a touch. An idle app draws fewer than 10 `Choreographer#doFrame` in `atrace -t 10 view`.

## F-Droid source-only builds

`expo prebuild` edits `packages/app/package.json` in place under F-Droid mode, and `--clean` does not undo it. Always build in a disposable clone (`git clone --local --no-hardlinks`), and pass `PASEO_FDROID_BUILD=1` to **install, prebuild, and Gradle**:

```bash
BUILD_DIR="$(mktemp -d)" && git clone --local --no-hardlinks . "$BUILD_DIR" && cd "$BUILD_DIR"
PASEO_FDROID_BUILD=1 npm ci
npm run build:app-deps
cd packages/app
PASEO_FDROID_BUILD=1 APP_VARIANT=production npx expo prebuild --platform android --clean --non-interactive
cd android
PASEO_FDROID_BUILD=1 ./gradlew assembleRelease --no-daemon --max-workers=1 -Dorg.gradle.parallel=false
```

- Keep the Gradle run serial and daemon-free; parallel workers exhaust memory when compiling all Expo modules from source.
- Pass `-PreactNativeArchitectures=<abi>` (`armeabi-v7a`, `arm64-v8a`, `x86`, `x86_64`) for single-ABI builds. The version code becomes `baseVersionCode * 10 + abiSuffix` (`1..4`); F-Droid metadata uses four `VercodeOperation` blocks (`10 * %c + 1` through `4`).
- Keep excluded npm packages (camera, Firebase, dev-client) installed; the F-Droid profile strips only their Android native modules and config plugins.
- Keep `resourceClass: "large"` on EAS `production-apk`; default workers OOM-kill Hermes with exit code 137.

### F-Droid store metadata

F-Droid reads `fastlane/metadata/android/<locale>/` at the repo root (`en` becomes `en-US`). Google Play shares those screenshot symlinks; see [Store screenshots](release.md#store-screenshots).

`npm run fdroid:changelogs` (wired into the npm `version` lifecycle) writes four ABI-coded entries per stable release and aborts if `CHANGELOG.md` lacks the version heading. It must run before tagging because fdroidserver reads metadata from the tag commit. Beta releases are a no-op.

See [release.md](release.md) for EAS store submissions and [release.md#nightly](release.md#nightly) for Android Nightly.

## In the fork

### The fork's own APK

The fork's own APK ("Paseo Debug" from fork `main`) comes from `node scripts/fork-android-apk.mjs`, which
skips Gradle when only JavaScript changed. See
[JavaScript-only builds](fork-updates.md#javascript-only-builds).

### Terminal input and start links

While a program reads with echo off, the terminal input asks for a password keyboard (`TYPE_TEXT_VARIATION_PASSWORD`, see [Hidden input](terminal.md#hidden-input)); the `:paseo-terminal:connectedDebugAndroidTest` tests check it turns on and off.

`plugins/with-android-start-link.js` keeps `getInitialURL` true after Android shut the app. Android
starts the activity again with the intent it was first opened with, so without the plugin the icon
opens an old link again, and a link tapped now is lost.

### Finding a launch freeze

A JS thread that hangs at launch looks like a network fault: the app shows "Connecting", ignores
taps, and the daemon logs `relay_data_connected` followed 15 s later by
`relay_e2ee_handshake_timeout_terminating`, because the app never sends its hello. Check the app
before the relay.

1. Reproduce on an x86_64 emulator with an x86_64 build. An arm64 APK does not start there
   (`couldn't find DSO to load: libreactnative.so`). From `packages/app/android`:
   `APP_VARIANT=development ./gradlew assembleRelease -PreactNativeArchitectures=x86_64`.
2. Freezes often need the phone's saved state: several hosts, two or more projects (the sidebar
   chip row shows), one host offline. Set that up through the app, then snapshot the data on a
   `google_apis` image: `adb root`, then
   `adb shell "cd /data/data && tar czf /data/local/tmp/app.tgz sh.paseo.debug"`. Restoring that
   file (`chown` to the app user, `restorecon -R`) replays the launch in seconds, and deleting rows
   from `databases/RKStorage` or `files/SQLite/paseo-replica-row-store.db` bisects the trigger.
3. `adb logcat -d | grep -E "lowmemorykiller|Abort message"` tells a memory runaway from a plain
   hang. A tombstone stack in `mqt_v_js` names the native call but not the JS caller.
4. For the JS caller, start Hermes' sampling profiler from `MainApplication.onCreate` in a
   throwaway build: on a background thread, call
   `HermesSamplingProfiler.enable()` and then `dumpSampledTraceToFile("$filesDir/trace-N.cpuprofile")`
   every few seconds. The newest file's samples hold function names. Do not commit it.

The chip row freeze found this way is under Integration rules in
[mobile-panels.md](mobile-panels.md#integration-rules).

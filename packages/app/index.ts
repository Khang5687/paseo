// Install runtime polyfills before any other module evaluates. Keep this the first import.
// oxlint-disable-next-line import/no-unassigned-import -- Polyfills install on import.
import "./src/polyfills/install-early";
import { keepNativeSplash, whenLaunchDone } from "./src/native-splash";
keepNativeSplash();

// Configure Unistyles before Expo Router pulls in any components using StyleSheet.
import "./src/styles/unistyles";
// oxlint-disable-next-line import/no-unassigned-import -- Preserve Expo's entry side effects.
import "@expo/metro-runtime";
// oxlint-disable-next-line import/no-unassigned-import -- Preserve Expo's entry side effects.
import "expo-router/build/fast-refresh";
import { renderRootComponent } from "expo-router/build/renderRootComponent";
import { startWatchdog } from "./src/watchdog";
import { RootApp } from "./src/root-app";

import { startAppRuntime } from "./src/bootstrap-app-runtime";
import { resumeOutbox, whenOutboxIdle } from "./src/composer/outbox";
import { registerSendKeepAliveTask } from "./src/composer/outbox/keep-alive";
import { startAnswerSync } from "./src/questions/answer-store";

startWatchdog();
// Sends photos left unsent when the app last closed; registers the Android sending service's task.
registerSendKeepAliveTask(() => whenOutboxIdle());
// Answers to open questions given while a host was away reach it when it is back.
void whenLaunchDone().then(() => {
  void resumeOutbox();
  startAnswerSync();
  return undefined;
});
startAppRuntime();
renderRootComponent(RootApp);

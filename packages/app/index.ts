// Install runtime polyfills before any other module evaluates. Keep this the first import.
// oxlint-disable-next-line import/no-unassigned-import -- Polyfills install on import.
import "./src/polyfills/install-early";
import { keepNativeSplash } from "./src/native-splash";
keepNativeSplash();

// Configure Unistyles before Expo Router pulls in any components using StyleSheet.
import "./src/styles/unistyles";
// oxlint-disable-next-line import/no-unassigned-import -- Preserve Expo's entry side effects.
import "@expo/metro-runtime";
// oxlint-disable-next-line import/no-unassigned-import -- Preserve Expo's entry side effects.
import "expo-router/build/fast-refresh";
import { renderRootComponent } from "expo-router/build/renderRootComponent";
import { AppRegistry } from "react-native";
import { startWatchdog } from "./src/watchdog";
import { RootApp } from "./src/root-app";

import { startAppRuntime } from "./src/bootstrap-app-runtime";
import { startSendOutbox } from "./src/composer/outbox";
import { startAnswerSync } from "./src/questions/answer-store";

startWatchdog();
// Without a window Android stops our timers, except while a task runs.
AppRegistry.registerHeadlessTask(
  "LabWake",
  () => () => new Promise((resolve) => setTimeout(resolve, 12_000)),
);
// Sends photos left unsent when the app last closed; registers the Android sending service's task.
startSendOutbox();
// Answers to open questions given while a host was away reach it when it is back.
startAnswerSync();
startAppRuntime();
renderRootComponent(RootApp);

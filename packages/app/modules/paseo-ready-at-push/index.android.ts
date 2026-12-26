import { requireOptionalNativeModule } from "expo-modules-core";
import type { NativeReadyAtPush } from "./types";

export { READY_AT_PUSH_TASK } from "./types";

/** Null in a native app built before the module. */
export const nativeReadyAtPush = requireOptionalNativeModule<NativeReadyAtPush>("PaseoReadyAtPush");

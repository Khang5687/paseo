import { AppRegistry, Platform } from "react-native";
import { SEND_KEEP_ALIVE_TASK, sendKeepAlive } from "../../../modules/paseo-send-keep-alive";

export interface SendKeepAliveNotice {
  title: string;
  channelName: string;
}

let active = false;

/** The Android service runs this task until the to-send list is empty; it keeps JS timers on. */
export function registerSendKeepAliveTask(whenIdle: () => Promise<void>): void {
  if (Platform.OS !== "android") return;
  AppRegistry.registerHeadlessTask(SEND_KEEP_ALIVE_TASK, () => whenIdle);
}

/** Android: starts the service or updates its notice. iOS: asks for the background grace. */
export function startSendKeepAlive(notice: SendKeepAliveNotice): void {
  if (!sendKeepAlive) return;
  active = sendKeepAlive.start(notice.title, notice.channelName) || active;
}

export function stopSendKeepAlive(): void {
  if (!sendKeepAlive || !active) return;
  active = false;
  sendKeepAlive.stop();
}

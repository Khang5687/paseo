import AsyncStorage from "@react-native-async-storage/async-storage";
import { expect, it, vi } from "vitest";
import type { OutboxEntry } from "./model";
import { readSavedList, saveEntry } from "./saved-list";

vi.mock("@/constants/platform", async (load) => ({
  ...(await load<typeof import("@/constants/platform")>()),
  isNative: true,
}));

const entry = (id: string): OutboxEntry => ({
  id,
  serverId: "host",
  agentId: "agent",
  text: id,
  spoken: false,
  attachments: [],
  attachmentSubmitFormat: "forge",
  activeTurnBehavior: null,
  uploads: [],
  sendStarted: false,
  since: null,
  createdAt: 1,
  failure: null,
});

it("a phone writes a message to the device without reading the list first", async () => {
  await readSavedList();
  await saveEntry(entry("one"));
  // A phone that is slow to read: the app could be closed by the time it answers.
  const read = vi.spyOn(AsyncStorage, "getItem").mockReturnValue(new Promise(() => {}));
  await saveEntry(entry("two"));
  read.mockRestore();
  const stored = JSON.parse((await AsyncStorage.getItem("paseo-send-outbox")) ?? "null");
  expect(Object.keys(stored.state.entries)).toEqual(["one", "two"]);
});

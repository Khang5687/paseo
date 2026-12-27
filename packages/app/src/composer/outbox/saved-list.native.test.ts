import AsyncStorage from "@react-native-async-storage/async-storage";
import { expect, it, vi } from "vitest";
import { useDraftStore } from "@/stores/draft-store";
import { sendThroughOutbox } from "./index";
import type { OutboxEntry } from "./model";
import { readSavedList, saveEntry } from "./saved-list";

vi.mock("@/constants/platform", async (load) => ({
  ...(await load<typeof import("@/constants/platform")>()),
  isNative: true,
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ getClient: () => null, subscribe: () => () => {} }),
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

it("a phone writes a message to the device within the tap on Send", async () => {
  await readSavedList();
  const write = vi.spyOn(AsyncStorage, "setItem");
  const saving = [saveEntry(entry("one")), saveEntry(entry("two"))];
  expect(write).toHaveBeenCalledTimes(2);
  await Promise.all(saving);
  const stored = JSON.parse((await AsyncStorage.getItem("paseo-send-outbox")) ?? "null");
  expect(Object.keys(stored.state.entries)).toEqual(["one", "two"]);
});

it("an app closed right after Send has the message on its list and not in its box", async () => {
  await readSavedList();
  const { editDraftText } = useDraftStore.getState();
  editDraftText({ draftKey: "chat", text: "Eigh" });
  editDraftText({ draftKey: "chat", text: "Eight" });
  const write = vi.spyOn(AsyncStorage, "setItem");
  editDraftText({ draftKey: "chat", text: "" });
  void sendThroughOutbox(entry("Eight"), { onListed: () => {}, onReturned: () => {} });
  const written = new Map(write.mock.calls.map(([name, value]) => [name, JSON.parse(value).state]));
  expect(written.get("paseo-send-outbox").entries).toHaveProperty("Eight");
  expect(written.get("paseo-drafts").drafts.chat.input.text).toBe("");
});

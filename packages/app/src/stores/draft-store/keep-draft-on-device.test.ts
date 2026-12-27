import AsyncStorage from "@react-native-async-storage/async-storage";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { keepDraftOnDevice, useDraftStore } from "./index";
import { mergeDraftStoreStates, type DraftStoreState } from "./state";

const draftKey = buildDraftStoreKey({ serverId: "host", agentId: "tab", draftId: "draft" });
const store = () => useDraftStore.getState();
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** What was saved, write by write. */
let saved: DraftStoreState[];
const textOf = (state: DraftStoreState | undefined) => {
  const record = state?.drafts[draftKey];
  return record?.lifecycle === "active" ? record.input.text : "";
};
/** A second window takes what is newer than its own after each write. */
const otherWindow = () =>
  saved.reduce((own, incoming) => mergeDraftStoreStates(own, incoming), {
    drafts: {},
    createModalDraft: null,
  });

beforeEach(() => {
  vi.useFakeTimers();
  saved = [];
  useDraftStore.setState({ drafts: {} });
  vi.spyOn(AsyncStorage, "setItem").mockImplementation(async (_name, value) => {
    saved.push(JSON.parse(value).state);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function sendFirstMessage(): () => void {
  store().editDraftText({ draftKey, text: "Hello wor" });
  store().editDraftText({ draftKey, text: "Hello world" });
  const endKeeping = keepDraftOnDevice(draftKey);
  store().editDraftText({ draftKey, text: "" });
  return endKeeping;
}

it("an app closed right after Send has every letter on the device, and an empty box until then", () => {
  sendFirstMessage()();
  expect(textOf(saved.at(-1))).toBe("Hello world");
  expect(textOf(store())).toBe("");
});

it.each([
  {
    outcome: "the host has the chat",
    left: "",
    finish: (endKeeping: () => void) => {
      store().clearDraftInput({ draftKey, lifecycle: "sent" });
      endKeeping();
    },
  },
  {
    outcome: "the host refuses it",
    left: "Hello world",
    finish: (endKeeping: () => void) => {
      endKeeping();
      store().saveDraftInput({ draftKey, draft: { text: "Hello world", attachments: [] } });
    },
  },
  {
    outcome: "he closes the tab before the host answers",
    left: "",
    finish: (endKeeping: () => void) => {
      store().clearDraftInput({ draftKey, lifecycle: "abandoned" });
      setTimeout(endKeeping, 500);
    },
  },
])("when $outcome, both windows and the device hold '$left'", async ({ left, finish }) => {
  const endKeeping = sendFirstMessage();
  await wait(1000);
  expect(textOf(saved.at(-1))).toBe("Hello world");
  finish(endKeeping);
  await wait(1000);
  expect(textOf(saved.at(-1))).toBe(left);
  expect(textOf(otherWindow())).toBe(left);
});

it("a chat that takes more than five minutes to make leaves no words in the other window", async () => {
  const endKeeping = sendFirstMessage();
  await wait(6 * 60_000);
  // A change of any draft starts a clean-up.
  store().saveCreateModalDraft(null);
  await wait(1000);
  expect(textOf(saved.at(-1))).toBe("Hello world");
  store().clearDraftInput({ draftKey, lifecycle: "sent" });
  endKeeping();
  await wait(1000);
  expect(textOf(otherWindow())).toBe("");
});

import { expect, it, onTestFinished, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { openDaemonDatabase } from "../../../database/index.js";
import { nextTestDatabasePath } from "../../../test-utils/test-database-path.js";
import { ChatText } from "./chat-text.js";
import { MessageSearchStore, messageSearchSchema, type IndexedScope } from "./store.js";

it("lets go of a chat a minute after its last search", () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const database = openDaemonDatabase({
    path: nextTestDatabasePath(),
    modules: [messageSearchSchema],
    logger: createTestLogger(),
  });
  onTestFinished(() => database.close());
  const store = new MessageSearchStore(database);
  const scope: IndexedScope = {
    agentId: "a1",
    epoch: "e1",
    retirementCount: 0,
    syncedSeq: 2,
    targetSeq: 2,
    cursor: -1,
  };
  store.saveBatch({
    scope,
    reset: true,
    messages: [
      { seqStart: 1, seqEnd: 1, role: "user", at: "2026-12-01T10:00:00.000Z", text: "target" },
    ],
  });

  const chatText = new ChatText(store);
  const first = chatText.read(scope);
  expect([...first.messages.values()].map((message) => message.text)).toEqual(["target"]);
  vi.advanceTimersByTime(59_999);
  expect(chatText.read(scope)).toBe(first);
  vi.advanceTimersByTime(59_999);
  expect(chatText.read(scope)).toBe(first);
  vi.advanceTimersByTime(60_000);
  // Read from the index again: the text of the first read is not held any more.
  const second = chatText.read(scope);
  expect(second).not.toBe(first);
  expect(second).toEqual(first);
  chatText.release();
  expect(vi.getTimerCount()).toBe(0);
});

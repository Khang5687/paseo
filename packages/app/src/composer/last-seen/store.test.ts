import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  integer,
  record,
  string,
} from "fast-check";
import { expect, it } from "vitest";
import { useLastSeenStore } from "./store";

const queued = (id: string, seq: number, text: string, held = false) => ({
  id,
  seq,
  enqueuedAt: "2026-12-01T00:00:00.000Z",
  text,
  sender: { kind: "user" as const },
  held,
  state: "queued" as const,
});

const seenChats = array(
  record({
    drafts: array(
      record({
        id: string(),
        createdAt: integer(),
        preview: string(),
        attachmentCount: integer({ min: 0, max: 9 }),
      }),
      { maxLength: 3 },
    ),
    held: boolean(),
    texts: array(string(), { maxLength: 3 }),
    line: boolean(),
  }),
  { maxLength: 4 },
);

interface SeenChat {
  drafts: { id: string; createdAt: number; preview: string; attachmentCount: number }[];
  held: boolean;
  texts: string[];
  line: boolean;
}

function remember({ drafts, held, texts, line }: SeenChat, index: number) {
  const items = texts.map((text, at) => queued(`${index}-${at}`, at + 1, text, held));
  const chat = { drafts, queue: { held, items }, line: line || undefined };
  useLastSeenStore.getState().save(`host:${index}`, chat);
}

it("rule: after a start each chat still knows what stood above its message box", async () => {
  await assertProperty(
    asyncProperty(seenChats, async (chats) => {
      useLastSeenStore.setState({ chats: {} });
      chats.forEach(remember);
      const before = useLastSeenStore.getState().chats;
      const saved = await AsyncStorage.getItem("composer-last-seen");
      useLastSeenStore.setState({ chats: {} });
      await AsyncStorage.setItem("composer-last-seen", saved!);
      await useLastSeenStore.persist.rehydrate();
      expect(useLastSeenStore.getState().chats).toEqual(before);
      chats.forEach(({ drafts, texts, line }, index) => {
        const chat = before[`host:${index}`];
        expect([chat?.drafts ?? [], chat?.queue?.items.length ?? 0, chat?.line ?? false]).toEqual([
          drafts,
          texts.length,
          line,
        ]);
      });
    }),
  );
});

it("keeps the hundred chats changed last, and no queue too long to be worth it", () => {
  useLastSeenStore.setState({ chats: {} });
  const { save } = useLastSeenStore.getState();
  for (let index = 0; index <= 100; index += 1) save(`host:${index}`, { line: true });
  const kept = Object.keys(useLastSeenStore.getState().chats);
  expect([kept.length, kept[0]]).toEqual([100, "host:1"]);
  const item = queued("long", 1, "x".repeat(30_000));
  save("host:long", { queue: { held: false, items: [item] } });
  expect(useLastSeenStore.getState().chats["host:long"]).toBeUndefined();
});

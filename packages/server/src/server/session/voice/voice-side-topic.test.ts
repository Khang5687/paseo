import { describe, expect, test } from "vitest";
import type { VoiceChat, VoiceChatProject } from "@getpaseo/protocol/voice/chat-directory";
import type { SideTopic } from "@getpaseo/protocol/side-topics/schemas";
import {
  SIDE_TOPIC_MORE_SPEECH,
  SIDE_TOPIC_SPEECH_CHARS,
  askVoiceSideTopic,
  parseAskChat,
  parseSideTopicFollowUp,
  resolveAskChat,
  sideTopicSpeech,
} from "./voice-side-topic.js";

const main: VoiceChat = {
  agentId: "a-main",
  workspaceId: "w1",
  title: "Main chat",
  lastActiveAt: 1,
};
const scan: VoiceChat = {
  agentId: "a-scan",
  workspaceId: "w1",
  title: "Food scan",
  lastActiveAt: 5,
};
const docs: VoiceChat = {
  agentId: "a-docs",
  workspaceId: "w2",
  title: "Docs sync",
  lastActiveAt: 3,
};
const directory: VoiceChatProject[] = [
  { projectId: "fitup", name: "FitUp", chats: [main, scan] },
  { projectId: "paseo", name: "Paseo", chats: [docs] },
];
const here = { projectId: "fitup", chat: main };

describe("parseAskChat", () => {
  test("takes the words after 'ask'", () => {
    expect(parseAskChat("ask food scan why is it slow?")).toBe("food scan why is it slow?");
    expect(parseAskChat("Ask fitup, what is left?")).toBe("fitup, what is left?");
  });

  test("other questions are not asks", () => {
    expect(parseAskChat("which chats are waiting on me?")).toBeNull();
    expect(parseAskChat("ask")).toBeNull();
  });
});

describe("resolveAskChat", () => {
  test("a chat name in this project, then the question", () => {
    expect(resolveAskChat("food scan why is it slow?", directory, here)).toEqual({
      chat: scan,
      question: "why is it slow?",
    });
  });

  test("a project named alone means its newest chat", () => {
    expect(resolveAskChat("fitup what is left?", directory, here)).toEqual({
      chat: scan,
      question: "what is left?",
    });
  });

  test("a project and a chat in it", () => {
    expect(resolveAskChat("paseo docs sync is it done?", directory, here)).toEqual({
      chat: docs,
      question: "is it done?",
    });
  });

  test("a comma ends the name", () => {
    expect(resolveAskChat("food scan, scan what?", directory, here)).toEqual({
      chat: scan,
      question: "scan what?",
    });
  });

  test("'this chat' is the chat voice is on", () => {
    expect(resolveAskChat("this chat why did the build fail?", directory, here)).toEqual({
      chat: main,
      question: "why did the build fail?",
    });
  });

  test("no chat of that name, or no question left over", () => {
    expect(resolveAskChat("zebra about the weather", directory, here)).toBeNull();
    expect(resolveAskChat("food scan", directory, here)).toBeNull();
  });
});

describe("parseSideTopicFollowUp", () => {
  test("'and…' and 'what about…', with or without 'Paseo,'", () => {
    expect(parseSideTopicFollowUp("And the cache?")).toEqual({
      kind: "follow",
      question: "And the cache?",
    });
    expect(parseSideTopicFollowUp("Paseo, what about the tests?")).toEqual({
      kind: "follow",
      question: "what about the tests?",
    });
  });

  test("'new question' with or without the question", () => {
    expect(parseSideTopicFollowUp("New question.")).toEqual({ kind: "new", question: null });
    expect(parseSideTopicFollowUp("New question, is it fixed?")).toEqual({
      kind: "new",
      question: "is it fixed?",
    });
  });

  test("other talk is not a follow-up", () => {
    expect(parseSideTopicFollowUp("Android crashes on start.")).toBeNull();
    expect(parseSideTopicFollowUp("Sandy said hi.")).toBeNull();
  });
});

describe("sideTopicSpeech", () => {
  test("a short answer is said whole", () => {
    expect(sideTopicSpeech(" The scan waits on the network. ")).toBe(
      "The scan waits on the network.",
    );
  });

  test("a long answer stops at a sentence and points to the panel", () => {
    const sentence = "The scan waits on the network for a long time each run.";
    const spoken = sideTopicSpeech(Array.from({ length: 30 }, () => sentence).join(" "));
    expect(spoken.endsWith(` ${SIDE_TOPIC_MORE_SPEECH}`)).toBe(true);
    const body = spoken.slice(0, -SIDE_TOPIC_MORE_SPEECH.length - 1);
    expect(body.endsWith(".")).toBe(true);
    expect(body.length).toBeLessThanOrEqual(SIDE_TOPIC_SPEECH_CHARS);
  });
});

describe("askVoiceSideTopic", () => {
  function topic(entries: SideTopic["entries"]): SideTopic {
    return {
      id: "t1",
      agentId: "a-scan",
      title: "Why slow",
      status: "open",
      copy: "live",
      answering: false,
      copyMadeAt: null,
      sourceTurnsSince: 0,
      unread: true,
      movedToAgentId: null,
      entries,
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
    };
  }
  const at = "2026-12-12T00:00:00.000Z";

  test("waits for the answer", async () => {
    const asked: unknown[] = [];
    const result = await askVoiceSideTopic(
      {
        ask: async (input) => {
          asked.push(input);
          const done = topic([
            { id: "e1", kind: "question", text: "why?", at },
            { id: "e2", kind: "answer", text: "The network.", at },
          ]);
          return { topic: done, answered: Promise.resolve(done) };
        },
      },
      { agentId: "a-scan", topicId: null, question: "why?", signal: new AbortController().signal },
    );
    expect(asked).toEqual([{ agentId: "a-scan", question: "why?" }]);
    expect(result).toEqual({ topicId: "t1", answer: "The network." });
  });

  test("a failed answer is null", async () => {
    const failed = topic([{ id: "e1", kind: "error", text: "The copy failed.", at }]);
    const result = await askVoiceSideTopic(
      { ask: async () => ({ topic: failed, answered: Promise.resolve(failed) }) },
      { agentId: "a-scan", topicId: "t1", question: "and?", signal: new AbortController().signal },
    );
    expect(result).toEqual({ topicId: "t1", answer: null });
  });

  test("an abort stops the wait", async () => {
    const run = new AbortController();
    const waiting = askVoiceSideTopic(
      {
        ask: async () => ({
          topic: topic([]),
          answered: new Promise<SideTopic | null>(() => {}),
        }),
      },
      { agentId: "a-scan", topicId: null, question: "why?", signal: run.signal },
    );
    run.abort(new Error("voice off"));
    await expect(waiting).rejects.toThrow("voice off");
  });
});

import {
  type Command,
  commands,
  constant,
  assert as assertProperty,
  modelRun,
  property,
} from "fast-check";
import { expect, it } from "vitest";
import { createStreamPresentation } from "@/agent-stream/presentation";
import type { StreamItem } from "@/types/stream";
import {
  createTurnDisclosure,
  getUnfoldedCallIds,
  returnToEnd,
  syncLiveTurn,
  type TurnDisclosure,
} from "./disclosure";

const at = new Date("2026-01-01T00:00:00.000Z");

function prompt(id: string): StreamItem {
  return { kind: "user_message", id, text: id, timestamp: at };
}

function reply(id: string): StreamItem {
  return { kind: "assistant_message", id, text: id, timestamp: at };
}

function shell(id: string): StreamItem {
  return {
    kind: "tool_call",
    id,
    timestamp: at,
    payload: {
      source: "agent",
      data: {
        provider: "claude",
        callId: id,
        name: "Bash",
        status: "completed",
        error: null,
        detail: { type: "shell", command: "ls" },
      },
    },
  };
}

/** One chat as the view drives it: the presentation, and the turn disclosure it feeds. */
class Chat {
  private readonly items: StreamItem[] = [prompt("m0")];
  private readonly present = createStreamPresentation();
  private disclosure: TurnDisclosure = createTurnDisclosure("agent");
  private isTurnActive = true;
  private isFollowingEnd = true;

  constructor() {
    this.render();
  }

  write(kind: "reply" | "call") {
    const id = `m${this.items.length}`;
    this.items.push(kind === "reply" ? reply(id) : shell(id));
    this.render();
  }

  endTurn() {
    this.isTurnActive = false;
    this.render();
  }

  startTurn() {
    this.items.push(prompt(`m${this.items.length}`));
    this.isTurnActive = true;
    this.render();
  }

  scrollUp() {
    this.isFollowingEnd = false;
  }

  scrollToEnd() {
    this.isFollowingEnd = true;
    this.disclosure = returnToEnd(this.disclosure, () => false);
    this.render();
  }

  messagesOnScreen(): string[] {
    return this.project()
      .tail.filter((item) => item.kind === "assistant_message" || item.kind === "user_message")
      .map((item) => item.id);
  }

  /** The calls on screen that came before the last reply of a finished turn. */
  unfoldedWorkOfFinishedTurns(): string[] {
    const shown = new Set(this.project().tail.map((item) => item.id));
    const unfolded: string[] = [];
    let sinceReply: string[] = [];
    const liveStart = this.isTurnActive
      ? this.items.findLastIndex((item) => item.kind === "user_message")
      : this.items.length;
    for (const item of this.items.slice(0, liveStart)) {
      if (item.kind === "user_message") sinceReply = [];
      else if (item.kind === "tool_call") sinceReply.push(item.id);
      else {
        unfolded.push(...sinceReply.filter((id) => shown.has(id)));
        sinceReply = [];
      }
    }
    return unfolded;
  }

  private render() {
    this.disclosure = syncLiveTurn(this.disclosure, {
      agentId: "agent",
      liveTurn: this.project().turns.liveTurn,
      hasOpenDisclosure: () => false,
      isFollowingEnd: this.isFollowingEnd,
    });
  }

  private project() {
    return this.present({
      tail: [...this.items],
      head: [],
      transform: undefined,
      display: "collapseTurns",
      expandedTurnHostIds: this.disclosure.expandedHostIds,
      unfoldedCallIds: getUnfoldedCallIds(this.disclosure),
      isTurnActive: this.isTurnActive,
    });
  }
}

interface Reader {
  isTurnActive: boolean;
  /** The messages the reader could scroll to when they left the end, and those added since. */
  reading: string[] | null;
}

function step(
  name: string,
  options: {
    check?: (reader: Readonly<Reader>) => boolean;
    run: (reader: Reader, chat: Chat) => void;
  },
): Command<Reader, Chat> {
  return {
    check: options.check ?? (() => true),
    run: (reader, chat) => {
      options.run(reader, chat);
      const shown = chat.messagesOnScreen();
      if (reader.reading) {
        expect(shown).toEqual(expect.arrayContaining(reader.reading));
        reader.reading = shown;
      } else {
        expect(chat.unfoldedWorkOfFinishedTurns()).toEqual([]);
      }
    },
    toString: () => name,
  };
}

const running = (reader: Readonly<Reader>) => reader.isTurnActive;
const steps = [
  step("agent writes", { check: running, run: (_, chat) => chat.write("reply") }),
  step("agent runs a command", { check: running, run: (_, chat) => chat.write("call") }),
  step("turn ends", {
    check: running,
    run: (reader, chat) => {
      reader.isTurnActive = false;
      chat.endTurn();
    },
  }),
  step("next turn starts", {
    run: (reader, chat) => {
      reader.isTurnActive = true;
      chat.startTurn();
    },
  }),
  step("scroll up", {
    run: (reader, chat) => {
      reader.reading ??= chat.messagesOnScreen();
      chat.scrollUp();
    },
  }),
  step("back to the end", {
    run: (reader, chat) => {
      reader.reading = null;
      chat.scrollToEnd();
    },
  }),
];

it("rule: no message leaves the chat while he reads above the end, and finished turns fold once he is back", () => {
  assertProperty(
    property(
      commands(
        steps.map((command) => constant(command)),
        // The default size stops at about ten steps, too few to write, scroll up and end a turn often.
        { maxCommands: 30, size: "max" },
      ),
      (run) => {
        modelRun(() => ({ model: { isTurnActive: true, reading: null }, real: new Chat() }), run);
      },
    ),
  );
});

it("keeps the text he is reading when the turn ends, then folds it at the end", () => {
  const chat = new Chat();
  chat.write("reply");
  chat.write("call");
  chat.write("reply");
  chat.scrollUp();
  chat.endTurn();
  expect(chat.messagesOnScreen()).toEqual(["m0", "m1", "m3"]);
  chat.scrollToEnd();
  expect(chat.messagesOnScreen()).toEqual(["m0", "m3"]);
});

it("leaves a turn open at the end when a call inside it was opened while reading", () => {
  const liveTurn = { segmentKey: "m0", callIds: ["c1"] };
  const live = syncLiveTurn(createTurnDisclosure("agent"), {
    agentId: "agent",
    liveTurn,
    hasOpenDisclosure: () => false,
    isFollowingEnd: true,
  });
  const ended = syncLiveTurn(live, {
    agentId: "agent",
    liveTurn: null,
    hasOpenDisclosure: () => false,
    isFollowingEnd: false,
  });
  expect(getUnfoldedCallIds(returnToEnd(ended, (ids) => ids.includes("c1")))).toEqual(
    new Set(["m0", "c1"]),
  );
  expect(getUnfoldedCallIds(returnToEnd(ended, () => false))).toEqual(new Set());
});

it("keeps following the running turn when an older page brings its prompt", () => {
  const live = syncLiveTurn(createTurnDisclosure("agent"), {
    agentId: "agent",
    liveTurn: { segmentKey: "turn:t1", callIds: ["c1"] },
    hasOpenDisclosure: () => false,
    isFollowingEnd: false,
  });
  const withPrompt = syncLiveTurn(live, {
    agentId: "agent",
    liveTurn: { segmentKey: "u1", callIds: ["c0", "c1"] },
    hasOpenDisclosure: () => false,
    isFollowingEnd: false,
  });
  expect(getUnfoldedCallIds(withPrompt)).toEqual(new Set());
  expect(withPrompt.liveTurn?.segmentKey).toBe("u1");
});

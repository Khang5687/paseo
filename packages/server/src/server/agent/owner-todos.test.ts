import { describe, expect, it } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import {
  applyReplyTodos,
  markTodoDone,
  parseOwnerTodoTexts,
  parseReplyCommands,
  recordTodoRun,
} from "./owner-todos.js";

const REPLY = [
  "Built the parser and the list.",
  "",
  "C19: deletes the leftover folder",
  "```bash host=srv_mac",
  "rm -rf ~/tmp/old",
  "```",
  "",
  "Goal: your to-dos from every chat.",
  "",
  "Left to do:",
  "- **You:** answer Q277 to Q286 from the demo page;",
  "- **You, from before:**",
  "  - install the phone app by hand once;",
  "  - run C19 (deletes the leftover folder) and C20 (restarts the bridge);",
  "    - C19 first",
  "- **Me:** start the build. That waits on the review.",
  "- **Builder:** finish the screenshots.",
  "",
  "Parked: the sidebar item.",
].join("\n");

const NOW = "2026-12-01T00:00:00.000Z";
const LATER = "2026-12-01T01:00:00.000Z";

function apply(
  reply: string,
  options: {
    previous?: Parameters<typeof applyReplyTodos>[0]["previous"];
    done?: string[];
    earlier?: string[];
    now?: string;
  } = {},
) {
  return applyReplyTodos({
    previous: options.previous,
    done: options.done,
    reply,
    scanEarlierReplies: async (visit) => {
      for (const earlier of options.earlier ?? []) {
        if (visit(earlier)) return;
      }
    },
    now: options.now ?? NOW,
  });
}

describe("parseOwnerTodoTexts", () => {
  it("takes every item under a You label, one per sub-bullet, and ignores other labels", () => {
    expect(parseOwnerTodoTexts(REPLY)).toEqual([
      "answer Q277 to Q286 from the demo page",
      "install the phone app by hand once",
      "run C19 (deletes the leftover folder) and C20 (restarts the bridge); C19 first",
    ]);
  });

  it("reads plain labels, an inline section and a wrapped line", () => {
    const reply = [
      "Left to do:",
      "* You: pay the Maddisons invoice",
      "  in the bank app.",
      "* Me: nothing.",
    ].join("\n");
    expect(parseOwnerTodoTexts(reply)).toEqual(["pay the Maddisons invoice in the bank app."]);
    expect(parseOwnerTodoTexts("**Left to do:** **You:** tap Pair on the OnePlus.")).toEqual([
      "tap Pair on the OnePlus.",
    ]);
  });

  it("is null without a section and empty when nothing is left for the owner", () => {
    expect(parseOwnerTodoTexts("Noted for the full report.")).toBeNull();
    expect(parseOwnerTodoTexts("Left to do is small.\nMore prose.")).toBeNull();
    expect(parseOwnerTodoTexts("Goal: x\n\nLeft to do: Nothing left.")).toEqual([]);
    expect(parseOwnerTodoTexts("Left to do:\n- **You:** none.\n- **Me:** build it")).toEqual([]);
  });

  it("reads only the last section of a reply", () => {
    const reply =
      "Left to do:\n- **You:** old item\n\nMore work.\n\nLeft to do:\n- **You:** new item";
    expect(parseOwnerTodoTexts(reply)).toEqual(["new item"]);
  });
});

describe("parseReplyCommands", () => {
  it("reads fenced and inline commands with the fence's info", () => {
    const commands = parseReplyCommands(
      [REPLY, "", "**C20:** `systemctl --user restart bridge`"].join("\n"),
    );
    expect(commands.get("C19")).toEqual({
      label: "C19",
      code: "rm -rf ~/tmp/old",
      info: "bash host=srv_mac",
    });
    expect(commands.get("C20")).toEqual({
      label: "C20",
      code: "systemctl --user restart bridge",
      info: "",
    });
  });
});

function commandLabels(todo: AgentOwnerTodo): string[] | undefined {
  return todo.commands?.map((command) => command.label);
}

describe("applyReplyTodos", () => {
  it("links Cn to this reply's command, else an earlier reply's", async () => {
    const earlier = "C20: restarts the bridge\n\n```bash\nsystemctl --user restart bridge\n```";
    const todos = await apply(REPLY, { earlier: [earlier] });
    expect(todos?.map(commandLabels)).toEqual([undefined, undefined, ["C19", "C20"]]);
    expect(todos?.[2].commands?.[1].code).toBe("systemctl --user restart bridge");
  });

  it("lets the newest reply replace the list and keeps when an item was first listed", async () => {
    const first = (await apply(REPLY)) ?? [];
    const next = await apply("Left to do:\n- **You:** install the phone app by hand once.", {
      previous: first,
      now: LATER,
    });
    expect(next).toEqual([
      { id: first[1].id, text: "install the phone app by hand once.", listedAt: NOW },
    ]);
  });

  it("leaves the list alone when the reply has no section", async () => {
    const previous = (await apply(REPLY)) ?? [];
    expect(await apply("Noted for the full report.", { previous })).toBeNull();
  });

  it("keeps a command once given, when a later reply only names it", async () => {
    const first = (await apply(REPLY)) ?? [];
    const next = await apply("Left to do:\n- **You:** run C19 (deletes the leftover folder)", {
      previous: first,
    });
    expect(next?.[0].commands?.[0].code).toBe("rm -rf ~/tmp/old");
  });

  it("keeps a done item away when a later reply still lists it", async () => {
    const first = (await apply(REPLY)) ?? [];
    const marked = markTodoDone(first, [], first[1].id);
    expect(marked?.todos.map((todo) => todo.id)).not.toContain(first[1].id);
    const next = await apply(
      "Left to do:\n- **You:**\n  - Install the phone app by hand, once!\n  - pay the invoice",
      { previous: marked?.todos, done: marked?.done },
    );
    expect(next?.map((todo) => todo.text)).toEqual(["pay the invoice"]);
  });

  it("refuses to tick off an item that is not listed", async () => {
    expect(markTodoDone((await apply(REPLY)) ?? [], [], "t000000000000")).toBeNull();
  });
});

describe("recordTodoRun", () => {
  const RUN_REPLY = [
    "C35: deletes the leftover folder",
    "```bash",
    "rm -rf ~/tmp/old",
    "```",
    "",
    "Left to do:",
    "- **You:**",
    "  - run C35",
    "  - pay the invoice",
  ].join("\n");

  it("ticks the to-do off on exit 0, like Done, so a later reply does not bring it back", async () => {
    const todos = (await apply(RUN_REPLY)) ?? [];
    const result = recordTodoRun(todos, [], {
      todoId: todos[0].id,
      label: "C35",
      exitCode: 0,
      runId: "run-1",
      at: LATER,
    });
    expect(result?.kind).toBe("ticked");
    expect(result?.todos.map((todo) => todo.text)).toEqual(["pay the invoice"]);
    const done = result?.kind === "ticked" ? result.done : [];
    const next = await apply(RUN_REPLY, { previous: result?.todos, done });
    expect(next?.map((todo) => todo.text)).toEqual(["pay the invoice"]);
  });

  it("keeps the to-do with its exit code on a failed run, through the next reply", async () => {
    const todos = (await apply(RUN_REPLY)) ?? [];
    const run = { todoId: todos[0].id, label: "c35", exitCode: 2, runId: "run-1", at: LATER };
    const result = recordTodoRun(todos, [], run);
    expect(result?.kind).toBe("failed");
    expect(result?.todos.map((todo) => todo.text)).toEqual(["run C35", "pay the invoice"]);
    expect(result?.todos[0].lastRun).toEqual({
      label: "C35",
      exitCode: 2,
      runId: "run-1",
      at: LATER,
    });
    // A second device reporting the same run changes nothing.
    expect(recordTodoRun(result?.todos ?? [], [], run)).toBeNull();
    const next = await apply(RUN_REPLY, { previous: result?.todos });
    expect(next?.[0].lastRun?.exitCode).toBe(2);
    // A rerun that succeeds still ticks it off.
    const rerun = recordTodoRun(next ?? [], [], { ...run, exitCode: 0, runId: "run-2" });
    expect(rerun?.kind).toBe("ticked");
  });

  it("ignores a run of a command the to-do does not name, or a to-do no longer listed", async () => {
    const todos = (await apply(RUN_REPLY)) ?? [];
    const run = { todoId: todos[1].id, label: "C35", exitCode: 0, runId: "run-1", at: LATER };
    expect(recordTodoRun(todos, [], run)).toBeNull();
    expect(recordTodoRun(todos, [], { ...run, todoId: "t000000000000" })).toBeNull();
  });
});

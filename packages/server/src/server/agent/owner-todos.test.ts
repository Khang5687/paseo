import { describe, expect, it } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { waitingCommandTodos } from "@getpaseo/protocol/owner-todo-commands";
import {
  applyReplyTodos,
  findCommandLabel,
  foldOldTodos,
  formatTodoSkip,
  isTodoSkipMessage,
  markTodoDone,
  parseOwnerTodoTexts,
  parseReplyCommands,
  recordTodoRun,
  skipTodo,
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
      title: "deletes the leftover folder",
    });
    expect(commands.get("C20")).toEqual({
      label: "C20",
      code: "systemctl --user restart bridge",
      info: "",
      title: "",
    });
  });
});

describe("findCommandLabel", () => {
  const replies = ["Use C21 now.\n\nC21: again\n```bash\nls -la\n```", REPLY, "C2: `ls -la`"];
  const find = (command: string) =>
    findCommandLabel(command, async (visit) => {
      for (const reply of replies) if (visit(reply)) return;
    });

  it("finds the newest C-number a chat gave the command that ran", async () => {
    expect(await find("rm -rf ~/tmp/old\n")).toBe("C19");
    expect(await find("ls -la")).toBe("C21");
  });

  it("gives an edited or unnumbered command none", async () => {
    expect(await find("rm -rf ~/tmp/old --verbose")).toBeNull();
    expect(await find("whoami")).toBeNull();
  });
});

describe("a command's title", () => {
  // The theLink chat's own reply (2026-12-14): the board showed him only "run C4, C5, C6".
  const THE_LINK_REPLY = [
    "C4: install the updated broker (needs sudo)",
    "```bash",
    "sudo ./install-broker.sh",
    "```",
    "C5: create the `thelink` stack",
    "```bash",
    "agent-broker stacks add thelink",
    "```",
    "C6: store the Cloudflare token in that stack (it will ask you to paste it)",
    "```bash",
    "agent-broker token set cloudflare --stack thelink",
    "```",
    "",
    "Left to do:",
    "- **You:** make the token, then run C4, C5, C6",
  ].join("\n");

  const titleOf = (...lines: string[]) => parseReplyCommands(lines.join("\n")).get("C4")?.title;
  const fenced = (head: string) => titleOf(head, "```bash", "true", "```");

  it("says what each command of an item does", async () => {
    const todos = await apply(THE_LINK_REPLY);
    expect(todos?.map((todo) => todo.text)).toEqual(["make the token, then run C4, C5, C6"]);
    expect(todos?.[0].commands?.map((command) => [command.label, command.title])).toEqual([
      ["C4", "install the updated broker (needs sudo)"],
      ["C5", "create the thelink stack"],
      ["C6", "store the Cloudflare token in that stack (it will ask you to paste it)"],
    ]);
  });

  it("reads bold, quoted and linked words, and the words after an inline command", () => {
    expect(fenced("**C4: install the broker.**")).toBe("install the broker");
    expect(fenced("> **C4:** install the broker:")).toBe("install the broker");
    expect(fenced('C4: "install the broker"')).toBe("install the broker");
    expect(fenced("C4: install [the broker](https://example.com/b)")).toBe("install the broker");
    expect(titleOf("C4: `./install.sh` installs the broker")).toBe("installs the broker");
    expect(titleOf("- C4: `./install.sh` (installs the broker), C5: `true` checks it")).toBe(
      "installs the broker",
    );
  });

  it("is empty when the agent did not say", () => {
    expect(fenced("C4:")).toBe("");
    expect(titleOf("C4: `./install.sh`.")).toBe("");
  });

  it("ends a very long one at a word", () => {
    const title = fenced(`C4: ${"broker ".repeat(60)}`);
    expect(title).toMatch(/ broker…$/);
    expect(title!.length).toBeLessThanOrEqual(201);
  });
});

describe("the Skip line under a command", () => {
  const block = ["C3: puts the code back", "```bash", "git restore x.py", "```"];
  const reasonsOf = (...after: string[]) =>
    parseReplyCommands([...block, ...after].join("\n")).get("C3")?.skipReasons;

  it("gives the command its reasons, in order", () => {
    expect(reasonsOf("Skip C3 if: you pick option 1")).toEqual(["you pick option 1"]);
    expect(reasonsOf("", "Skip C3 if: you pick option 1; Khánh has already sent the form")).toEqual(
      ["you pick option 1", "Khánh has already sent the form"],
    );
    expect(reasonsOf("**skip c3 IF:** you pick `option 1`; ; you pick option 1;")).toEqual([
      "you pick option 1",
    ]);
  });

  it("gives none without the line, for another command, or lower in the reply", () => {
    expect(reasonsOf()).toBeUndefined();
    expect(reasonsOf("Skip C4 if: you pick option 1")).toBeUndefined();
    expect(reasonsOf("Skip C3 if:")).toBeUndefined();
    expect(reasonsOf("Then tell me.", "Skip C3 if: you pick option 1")).toBeUndefined();
  });

  it("keeps the first four and leaves out one too long for a button", () => {
    expect(reasonsOf("Skip C3 if: a; b; c; d; e")).toEqual(["a", "b", "c", "d"]);
    expect(reasonsOf(`Skip C3 if: ${"x".repeat(81)}; ${"y".repeat(80)}`)).toEqual(["y".repeat(80)]);
  });

  it("reads it under an inline command, and never into the command or the to-do", async () => {
    const reply = [
      "C20: `systemctl --user restart bridge`",
      "Skip C20 if: the bridge is up",
      "",
      "Left to do:",
      "- **You:** run C20",
    ].join("\n");
    const todos = await apply(reply);
    expect(todos?.map((todo) => todo.text)).toEqual(["run C20"]);
    expect(todos?.[0].commands).toEqual([
      {
        label: "C20",
        code: "systemctl --user restart bridge",
        info: "",
        title: "",
        skipReasons: ["the bridge is up"],
      },
    ]);
    // A later reply that only names the command keeps them.
    const next = await apply("Left to do:\n- **You:** run C20 now", { previous: todos ?? [] });
    expect(next?.[0].commands?.[0].skipReasons).toEqual(["the bridge is up"]);
  });
});

describe("formatTodoSkip", () => {
  const todo = (...labels: string[]): AgentOwnerTodo => ({
    id: "t1",
    text: "run them",
    listedAt: NOW,
    commands: labels.map((label) => ({ label, code: "true", info: "" })),
  });

  it("names every command and the reason, on one line", () => {
    expect(formatTodoSkip(todo("C3"), "  I pick\noption 1 ")).toBe("skipped C3: I pick option 1");
    expect(formatTodoSkip(todo("C19", "C20"), "later")).toBe("skipped C19, C20: later");
    expect(formatTodoSkip(todo("C3"), undefined)).toBe("skipped C3, no reason given");
    expect(formatTodoSkip(todo("C3"), "  ")).toBe("skipped C3, no reason given");
  });

  it("leaves out a command that ran, and quotes the job that is left", () => {
    const { commands, ...rest } = todo("C4", "C5");
    const half = { ...rest, commands: [{ ...commands![0], ranAt: NOW }, commands![1]] };
    expect(formatTodoSkip(half, "later")).toBe("skipped C5: later");
    const left = { ...rest, text: "send the email, and run C21", skipped: ["C21"] };
    expect(formatTodoSkip(left, undefined)).toBe('skipped "send the email", no reason given');
    expect(isTodoSkipMessage(formatTodoSkip(left, "Q12 yes"))).toBe(true);
  });

  it("is told apart from the owner's own messages", () => {
    expect(isTodoSkipMessage(formatTodoSkip(todo("C19", "C20"), "Q12 yes"))).toBe(true);
    expect(isTodoSkipMessage(formatTodoSkip(todo("C3"), undefined))).toBe(true);
    expect(isTodoSkipMessage("skipped C3 because it failed. Q12 yes")).toBe(false);
    expect(isTodoSkipMessage("done: run C3")).toBe(false);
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
      {
        id: first[1].id,
        text: "install the phone app by hand once.",
        listedAt: NOW,
        lastListedAt: LATER,
      },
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

  it("ticks an item's steps one by one, and the item with the last", async () => {
    const reply = [
      "C5: `echo one` stops it",
      "C6: `echo two` starts it",
      "Left to do:",
      "- **You:** run C5 and C6",
    ].join("\n");
    const todos = (await apply(reply)) ?? [];
    const run = { todoId: todos[0].id, exitCode: 0, at: LATER };
    const ranOf = (list: AgentOwnerTodo[] | null | undefined) =>
      list?.[0].commands?.map((command) => command.ranAt);

    const failed = recordTodoRun(todos, [], { ...run, label: "C5", runId: "a", exitCode: 1 });
    const step = recordTodoRun(failed?.todos ?? [], [], { ...run, label: "C5", runId: "b" });
    expect(step?.kind).toBe("step");
    expect(ranOf(step?.todos)).toEqual([LATER, undefined]);
    expect(step?.todos[0].lastRun).toBeUndefined();

    // The same list again keeps the tick; other words with the same command start over.
    const again = await apply(reply, { previous: step?.todos });
    expect(ranOf(again)).toEqual([LATER, undefined]);
    const reworded = await apply("Left to do:\n- **You:** run C5 again, then C6", {
      previous: step?.todos,
    });
    expect(ranOf(reworded)).toEqual([undefined, undefined]);

    // A step that fails on a second run is not done any more.
    const undone = recordTodoRun(again ?? [], [], { ...run, label: "C5", runId: "c", exitCode: 2 });
    expect(ranOf(undone?.todos)).toEqual([undefined, undefined]);

    const last = recordTodoRun(again ?? [], [], { ...run, label: "C6", runId: "d" });
    expect(last?.kind).toBe("ticked");
    expect(last?.todos).toEqual([]);
  });

  it("ticks only the command of an item with another job, which stays until Done", async () => {
    // The owner's own item (2026-12-24).
    const reply = [
      "C21: `echo deleted` deletes the spare copy of your school sign-in",
      "Left to do:",
      "- **You:** send the code-link email to Dr. Dwight from Outlook Drafts, and run C21 (earlier message) to delete the spare copy of your school sign-in.",
    ].join("\n");
    const todos = (await apply(reply)) ?? [];
    expect(waitingCommandTodos(todos)).toHaveLength(1);
    const run = { todoId: todos[0].id, label: "C21", exitCode: 0, runId: "a", at: LATER };
    const result = recordTodoRun(todos, [], run);
    expect(result?.kind).toBe("step");
    expect(result?.todos[0].commands?.[0].ranAt).toBe(LATER);
    // The chat waits on no command any more, also after a reply that lists the item again.
    expect(waitingCommandTodos(result?.todos)).toEqual([]);
    expect(waitingCommandTodos(await apply(reply, { previous: result?.todos }))).toEqual([]);
  });

  it("skips only the command of an item with another job, then the job", async () => {
    const reply = [
      "C21: `echo deleted` deletes the spare copy",
      "Left to do:",
      "- **You:** send the email, and run C21 to delete the spare copy.",
    ].join("\n");
    const todos = (await apply(reply)) ?? [];
    const first = skipTodo(todos, [], todos[0].id);
    expect(first?.todos).toMatchObject([{ id: todos[0].id, skipped: ["C21"] }]);
    expect(first?.todos[0].commands).toBeUndefined();
    expect(first?.done).toBeUndefined();

    // A reply that lists the item again does not bring the command back.
    const again = (await apply(reply, { previous: first?.todos })) ?? [];
    expect(again).toMatchObject([{ skipped: ["C21"] }]);
    expect(again[0].commands).toBeUndefined();

    const second = skipTodo(again, [], todos[0].id);
    expect(second?.todos).toEqual([]);
    expect(await apply(reply, { previous: [], done: second?.done })).toEqual([]);
  });

  it("skips an item without another job whole, also when one of its commands ran", async () => {
    const reply = [
      "C5: `echo one` stops it",
      "C6: `echo two` starts it",
      "Left to do:",
      "- **You:** run C5 and C6",
    ].join("\n");
    const [todo] = (await apply(reply)) ?? [];
    const run = { todoId: todo.id, label: "C5", exitCode: 0, runId: "a", at: LATER };
    const ran = recordTodoRun([todo], [], run)?.todos ?? [];
    expect(ran).toHaveLength(1);
    expect(skipTodo(ran, [], todo.id)?.todos).toEqual([]);
  });

  it("turns old 7 days after the last reply that listed it, and comes back when listed", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const first = (await apply(RUN_REPLY)) ?? [];
    // Listed again a day later: the 7 days count from then.
    const later = new Date(Date.parse(NOW) + DAY).toISOString();
    const todos = (await apply(RUN_REPLY, { previous: first, now: later })) ?? [];
    expect(todos[0]).toMatchObject({ listedAt: NOW, lastListedAt: later });

    const due = Date.parse(later) + 7 * DAY;
    expect(foldOldTodos(todos, due - 1)).toBeNull();
    const folded = foldOldTodos(todos, due)?.todos ?? [];
    expect(folded.map((todo) => todo.old)).toEqual([true, true]);
    expect(waitingCommandTodos(todos)).toHaveLength(1);
    expect(waitingCommandTodos(folded)).toEqual([]);
    // Already folded: nothing to send to the devices again.
    expect(foldOldTodos(folded, due + DAY)).toBeNull();

    const again = await apply(RUN_REPLY, { previous: folded, now: new Date(due).toISOString() });
    expect(again?.map((todo) => todo.old)).toEqual([undefined, undefined]);
    // A record from before lastListedAt counts from the first time.
    const { lastListedAt: _, ...before } = todos[0];
    expect(foldOldTodos([before], Date.parse(NOW) + 7 * DAY)?.todos[0].old).toBe(true);
  });

  it("ignores a run of a command the to-do does not name, or a to-do no longer listed", async () => {
    const todos = (await apply(RUN_REPLY)) ?? [];
    const run = { todoId: todos[1].id, label: "C35", exitCode: 0, runId: "run-1", at: LATER };
    expect(recordTodoRun(todos, [], run)).toBeNull();
    expect(recordTodoRun(todos, [], { ...run, todoId: "t000000000000" })).toBeNull();
  });
});

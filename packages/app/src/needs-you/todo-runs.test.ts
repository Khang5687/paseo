import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { shellFenceCommand } from "@/code-run/command";
import { useSessionStore } from "@/stores/session-store";
import { answersTodo, findTodoForRun, reportTodoRun, runnableCommands } from "./todo-runs";

const PAY: AgentOwnerTodo = { id: "t-pay", text: "pay", listedAt: "2026-01-01T00:00:00Z" };
const RUN: AgentOwnerTodo = {
  id: "t-run",
  text: "run C35 and C36",
  commands: [
    { label: "C35", code: "\nrm -rf ~/tmp/old\n", info: "bash host=srv_mac" },
    { label: "C36", code: "systemctl --user restart bridge", info: "" },
  ],
  listedAt: "2026-01-01T00:00:00Z",
};

describe("answersTodo", () => {
  const at = (minute: number) => Date.UTC(2026, 0, 1, 0, minute);
  const iso = (minute: number) => new Date(at(minute)).toISOString();

  test("a run from before the to-do was asked does not answer it", () => {
    const todo = { ...RUN, listedAt: iso(10) };
    expect(answersTodo(todo, "C35", at(9))).toBe(false);
    expect(answersTodo(todo, "C35", at(11))).toBe(true);
  });

  test("a run whose end the host heard, or an older one, is not told again", () => {
    const failed = { ...RUN, lastRun: { label: "C35", exitCode: 1, runId: "r1", at: iso(20) } };
    expect(answersTodo(failed, "C35", at(15))).toBe(false);
    expect(answersTodo(failed, "C35", at(21))).toBe(true);
    expect(answersTodo(failed, "C36", at(15))).toBe(true);
    const ran = { ...RUN, commands: [{ ...RUN.commands![0], ranAt: iso(20) }] };
    expect(answersTodo(ran, "C35", at(15))).toBe(false);
  });
});

describe("findTodoForRun", () => {
  test("matches a run from the to-do row and from the chat's own Run on the same block", () => {
    const fromRow = runnableCommands(RUN.commands)[0]?.shell ?? "";
    // The chat's Run button reads the same fence through the markdown renderer.
    const fromChat = shellFenceCommand("bash", "rm -rf ~/tmp/old\n") ?? "";
    expect(findTodoForRun([PAY, RUN], fromRow)).toEqual({ todo: RUN, label: "C35" });
    expect(findTodoForRun([PAY, RUN], fromChat)).toEqual({ todo: RUN, label: "C35" });
    expect(findTodoForRun([PAY, RUN], "systemctl --user restart bridge")).toEqual({
      todo: RUN,
      label: "C36",
    });
  });

  test("a command edited in the Run card, or no to-dos, matches nothing", () => {
    expect(findTodoForRun([PAY, RUN], "rm -rf ~/tmp/old --verbose")).toBeNull();
    expect(findTodoForRun(undefined, "rm -rf ~/tmp/old")).toBeNull();
  });
});

describe("reportTodoRun", () => {
  afterEach(() => useSessionStore.getState().clearSession("host"));

  /** The chat's host, which also ran the command and says how it ended when it can. */
  function openHost(end: { interrupted?: boolean } | null) {
    const client = {
      waitForRunEnd: vi.fn(async () => end),
      reportAgentTodoRun: vi.fn(async () => ({ accepted: true, ticked: true })),
    };
    const store = useSessionStore.getState();
    store.initializeSession("host", client as never);
    store.updateSessionServerInfo("host", {
      serverId: "host",
      features: { ownerTodoCommands: true, runTells: end !== null },
    } as never);
    store.setAgents("host", new Map([["chat", { id: "chat", ownerTodos: [RUN] } as never]]));
    return client;
  }

  async function report(stopped: boolean): Promise<void> {
    reportTodoRun({
      serverId: "host",
      agentId: "chat",
      command: "systemctl --user restart bridge",
      exitCode: 0,
      runId: "paseo-run-1",
      adoptedAt: null,
      stopped,
      run: { serverId: "host", terminalId: "term", lines: [] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  test("a run stopped with Ctrl-C ticks nothing, though the program then ended well", async () => {
    const client = openHost({ interrupted: true });
    // Stopped from another device or from the terminal: this one only saw exit 0.
    await report(false);
    expect(client.waitForRunEnd).toHaveBeenCalledWith({ terminalId: "term", runId: "paseo-run-1" });
    expect(client.reportAgentTodoRun).not.toHaveBeenCalled();
  });

  test("a run that lived on after a Ctrl-C and ended by itself still ticks", async () => {
    const client = openHost({ interrupted: false });
    await report(true);
    expect(client.reportAgentTodoRun).toHaveBeenCalledOnce();
  });

  test("with an older host, this device's own Ctrl-C decides", async () => {
    const client = openHost(null);
    await report(true);
    expect(client.reportAgentTodoRun).not.toHaveBeenCalled();
    await report(false);
    expect(client.reportAgentTodoRun).toHaveBeenCalledOnce();
  });
});

import {
  type Command,
  commands,
  constant,
  assert as assertProperty,
  modelRun,
  nat,
  oneof,
  property,
  string,
} from "fast-check";
import { expect, it } from "vitest";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import {
  applyStreamEvent,
  flushHeadToTail,
  isAgentToolCallItem,
  type StreamItem,
} from "@/types/stream";
import { describeCallItem, type OpenCall, readOpenCall } from "./open-call";

type Status = "running" | "completed" | "failed" | "canceled";
type TimelineItem = Extract<AgentStreamEventPayload, { type: "timeline" }>["item"];

/** What the host said last about one command. */
interface HostCall {
  callId: string;
  status: Status;
  output: string;
}

/** What the open sheet shows of a command: the word for its state, and its output. */
function readSheet(open: OpenCall, tail: readonly StreamItem[], head: readonly StreamItem[]) {
  const { status, detail } = readOpenCall(open, tail, head);
  return { status, output: detail?.type === "shell" ? (detail.output ?? "") : null };
}

/** One chat on the phone, fed by the host, with at most one command opened in the sheet. */
class Phone {
  tail: StreamItem[] = [];
  head: StreamItem[] = [];
  open: OpenCall | null = null;
  private seq = 0;

  receive(item: TimelineItem) {
    this.seq += 1;
    this.apply({ type: "timeline", provider: "claude", turnId: "turn-1", item });
  }

  receiveCall(call: HostCall) {
    this.receive({
      type: "tool_call",
      callId: call.callId,
      name: "Bash",
      detail: { type: "shell", command: "npm test", output: call.output },
      ...(call.status === "failed"
        ? { status: "failed" as const, error: { message: "exit 1" } }
        : { status: call.status, error: null }),
    });
  }

  settle() {
    this.tail = flushHeadToTail(this.tail, this.head);
    this.head = [];
  }

  press(callId: string) {
    const row = [...this.tail, ...this.head].find(
      (item) => isAgentToolCallItem(item) && item.payload.data.callId === callId,
    );
    if (row?.kind !== "tool_call") throw new Error(`No row for ${callId}`);
    this.open = {
      itemId: row.id,
      cwd: undefined,
      serverId: undefined,
      call: describeCallItem(row),
    };
  }

  private apply(event: AgentStreamEventPayload) {
    const next = applyStreamEvent({
      tail: this.tail,
      head: this.head,
      event,
      timestamp: new Date(this.seq),
      timelineCursor: { epoch: "epoch", seq: this.seq, anchorSeq: this.seq },
    });
    this.tail = next.tail;
    this.head = next.head;
  }
}

interface Host {
  calls: HostCall[];
  openId: string | null;
}

type Step = Command<Host, Phone>;

function step(
  name: string,
  check: (host: Readonly<Host>) => boolean,
  run: (host: Host, phone: Phone) => void,
): Step {
  return {
    check,
    run: (host, phone) => {
      run(host, phone);
      if (!phone.open) return;
      const { status, output } = host.calls.find((call) => call.callId === host.openId)!;
      expect(readSheet(phone.open, phone.tail, phone.head)).toEqual({ status, output });
    },
    toString: () => name,
  };
}

const always = () => true;
const anyCall = (host: Readonly<Host>) => host.calls.length > 0;
const anyRunning = (host: Readonly<Host>) => host.calls.some((call) => call.status === "running");
const pick = <T>(items: readonly T[], index: number): T => items[index % items.length]!;
const pickRunning = (host: Readonly<Host>, index: number) =>
  pick(
    host.calls.filter((call) => call.status === "running"),
    index,
  );
const outputs = oneof(
  string({ maxLength: 20 }),
  constant("Test Files  1 failed | 3 passed\n✖ chạy lại đi 🚨"),
);

const steps = [
  constant(
    step("a command starts", always, (host, phone) => {
      const call: HostCall = {
        callId: `call-${host.calls.length}`,
        status: "running",
        output: "",
      };
      host.calls.push(call);
      phone.receiveCall(call);
    }),
  ),
  constant(
    step("the agent writes", always, (_host, phone) => {
      phone.receive({ type: "assistant_message", text: "Working on it. ", messageId: "reply" });
    }),
  ),
  constant(step("the chat settles", always, (_host, phone) => phone.settle())),
  nat({ max: 9 }).map((index) =>
    step(`he opens command ${index}`, anyCall, (host, phone) => {
      const { callId } = pick(host.calls, index);
      host.openId = callId;
      phone.press(callId);
    }),
  ),
  nat({ max: 9 }).chain((index) =>
    outputs.map((output) =>
      step(`command ${index} prints ${JSON.stringify(output)}`, anyRunning, (host, phone) => {
        const call = pickRunning(host, index);
        call.output += output;
        phone.receiveCall(call);
      }),
    ),
  ),
  ...(["completed", "failed", "canceled"] as const).map((status) =>
    nat({ max: 9 }).map((index) =>
      step(`command ${index} ends as ${status}`, anyRunning, (host, phone) => {
        const call = pickRunning(host, index);
        call.status = status;
        phone.receiveCall(call);
      }),
    ),
  ),
];

it("rule: a command he opened always shows its newest state and output", () => {
  assertProperty(
    property(commands(steps, { maxCommands: 40 }), (run) => {
      modelRun(() => ({ model: { calls: [], openId: null }, real: new Phone() }), run);
    }),
  );
});

it("shows the result of a command opened while it ran", () => {
  const phone = new Phone();
  const call: HostCall = { callId: "tests", status: "running", output: "" };
  phone.receiveCall(call);
  phone.press("tests");
  expect(readSheet(phone.open!, phone.tail, phone.head)).toEqual({ status: "running", output: "" });
  phone.receiveCall({ ...call, status: "failed", output: "1 test FAILED" });
  phone.settle();
  expect(readSheet(phone.open!, phone.tail, phone.head)).toEqual({
    status: "failed",
    output: "1 test FAILED",
  });
});

it("keeps the call as pressed when its row left the loaded chat", () => {
  const phone = new Phone();
  phone.receiveCall({ callId: "old", status: "completed", output: "ok" });
  phone.press("old");
  expect(readSheet(phone.open!, [], [])).toEqual({ status: "completed", output: "ok" });
});

import { describe, expect, it } from "vitest";
import type { RunEnd } from "../../../terminal/run-ends.js";
import { formatAgentMessage, projectAgentMessages } from "../agent-messages/index.js";
import { runEndedMessage } from "./message.js";

const NAMES = { runId: "paseo-run-1", name: "C6", command: "npm run build" };
const OK: RunEnd = { outcome: "exited", exitCode: 0, durationSeconds: 6, lines: ["built"] };

/** What the owner's notice holds, read back from the prompt the agent got. */
function notice(input: Partial<Parameters<typeof runEndedMessage>[0]>) {
  const { source, text } = runEndedMessage({ ...NAMES, end: OK, ...input });
  const prompt = formatAgentMessage({ id: "run-ended:paseo-run-1", source, text });
  const [item] = projectAgentMessages({ type: "user_message", text: prompt });
  return item.type === "tool_call" && item.detail.type === "plain_text"
    ? item.detail.commandEnd
    : null;
}

describe("the parts of the owner's notice", () => {
  it.each<[string, Partial<RunEnd>, object]>([
    [
      "ended",
      {},
      { outcome: "ended", exitCode: 0, summary: "C6 ended with exit code 0 after 6s." },
    ],
    [
      "failed",
      { exitCode: 3 },
      { outcome: "failed", exitCode: 3, summary: "C6 failed with exit code 3 after 6s." },
    ],
    ["stopped by Ctrl-C with exit 0", { interrupted: true }, { outcome: "stopped" }],
    [
      "closed",
      { outcome: "closed", exitCode: null, durationSeconds: null },
      { outcome: "stopped" },
    ],
    [
      "lost",
      { outcome: "lost", exitCode: null, durationSeconds: null },
      { outcome: "lost", summary: "C6: the run was lost, result unknown. Its terminal is gone." },
    ],
    [
      "never started",
      { outcome: "unstarted", exitCode: null, durationSeconds: null, lines: [] },
      { outcome: "unstarted" },
    ],
  ])("says how a run %s, without the words for the agent", (_name, end, expected) => {
    const parts = notice({ end: { ...OK, ...end } });
    expect(parts).toMatchObject({ command: "npm run build", ...expected });
    expect(parts?.summary).not.toContain("owner");
  });

  it("keeps a command and an output that look like the message itself", () => {
    const command = "cat <<'E'\n```\n\nLast line of the output:\n```text\nno\n```\nE";
    const lines = ["````", "Last 2 lines of the output:", "```text", "x", "```", "", "end"];
    expect(notice({ command, end: { ...OK, lines } })).toMatchObject({
      command,
      output: lines.join("\n"),
    });
  });

  it("leaves out what there is none of", () => {
    const parts = notice({ command: null, end: { ...OK, lines: [] } });
    expect(parts).not.toHaveProperty("command");
    expect(parts).not.toHaveProperty("output");
  });
});

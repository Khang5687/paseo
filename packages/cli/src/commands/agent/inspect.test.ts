import { describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { connectToDaemon } from "../../utils/client.js";
import { render } from "../../output/render.js";
import { runInspectCommand } from "./inspect.js";

vi.mock("../../utils/client.js", () => ({ connectToDaemon: vi.fn() }));

async function inspect(pause: Pick<AgentSnapshotPayload, "pausedAt" | "pausedBy">) {
  const agent = {
    id: "11111111-1111-4111-8111-111111111111",
    provider: "codex",
    status: "idle",
    cwd: "/tmp/project",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    model: null,
    labels: {},
    ...pause,
  } as AgentSnapshotPayload;
  vi.mocked(connectToDaemon).mockResolvedValue({
    fetchAgent: async () => ({ agent }),
    close: async () => {},
  } as unknown as Awaited<ReturnType<typeof connectToDaemon>>);
  const result = await runInspectCommand(
    agent.id,
    { daemonTarget: { kind: "endpoint", host: "example.test:12345" } },
    new Command(),
  );
  return {
    table: render(result, { format: "table", noColor: true }),
    json: JSON.parse(render(result, { format: "json" })),
  };
}

describe("paseo inspect", () => {
  const pausedAt = "2026-10-01T01:00:00.000Z";

  it.each([
    ["a chat on hold", { pausedAt, pausedBy: "owner" }, true],
    ["a chat that is only paused", { pausedAt }, false],
    ["a running chat", {}, false],
  ])("says whether %s is on hold", async (_, pause, onHold) => {
    const { table, json } = await inspect(pause);
    expect(json.OnHold).toBe(onHold);
    expect(table).toMatch(new RegExp(`^OnHold\\s+${onHold}\\s*$`, "m"));
  });
});

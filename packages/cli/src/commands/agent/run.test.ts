import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonConnectionError, DaemonRpcError } from "@getpaseo/client/internal/daemon-client";
import { connectToDaemon } from "../../utils/client.js";
import { resolveCallerAgentId as resolveRunCallerAgentId } from "../../utils/caller-agent.js";
import {
  resolveExistingRunWorkspace,
  runRunCommand,
  waitsForFinish,
  type AgentRunOptions,
} from "./run";

const daemonTarget = { kind: "endpoint" as const, host: "example.test:12345" };

vi.mock("../../utils/client.js", () => ({
  connectToDaemon: vi.fn(),
}));

// Answers fetchAgent the way a daemon does: an unknown id is an error.
function daemonWithAgents(...agentIds: string[]) {
  return {
    async fetchAgent({ agentId }: { agentId: string }) {
      if (!agentIds.includes(agentId)) {
        throw new Error(`Agent not found: ${agentId}`);
      }
      return { agent: { id: agentId } };
    },
  };
}

describe("run wait policy", () => {
  it("waits by default and stops waiting on --no-wait or a legacy alias", () => {
    expect(waitsForFinish({})).toBe(true);
    expect(waitsForFinish({ wait: false })).toBe(false);
    expect(waitsForFinish({ background: true })).toBe(false);
    expect(waitsForFinish({ detach: true })).toBe(false);
  });
});

describe("managed agent caller context", () => {
  it("uses a trimmed PASEO_AGENT_ID when the target daemon runs that agent", async () => {
    await expect(
      resolveRunCallerAgentId(daemonWithAgents("parent-agent"), {
        PASEO_AGENT_ID: "  parent-agent  ",
      }),
    ).resolves.toBe("parent-agent");
  });

  it("runs without a caller when PASEO_AGENT_ID belongs to another daemon", async () => {
    await expect(
      resolveRunCallerAgentId(daemonWithAgents("other-agent"), {
        PASEO_AGENT_ID: "parent-agent",
      }),
    ).resolves.toBeUndefined();
  });

  it.each(["DAEMON_CONNECTION_LOST", "DAEMON_REQUEST_TIMEOUT"] as const)(
    "preserves %s instead of dropping the caller",
    async (code) => {
      const disconnectedDaemon = {
        async fetchAgent(): Promise<never> {
          throw new DaemonConnectionError("Caller lookup transport failed", code);
        },
      };

      await expect(
        resolveRunCallerAgentId(disconnectedDaemon, { PASEO_AGENT_ID: "parent-agent" }),
      ).rejects.toBeInstanceOf(DaemonConnectionError);
    },
  );

  it("names a hidden caller, so the daemon refuses the run instead of starting it unlinked", async () => {
    const daemon = {
      async fetchAgent(): Promise<never> {
        throw new DaemonRpcError({
          requestId: "r",
          error: "Agent not found: hidden-agent",
          code: "agent_not_found",
        });
      },
    };
    await expect(resolveRunCallerAgentId(daemon, { PASEO_AGENT_ID: "hidden-agent" })).resolves.toBe(
      "hidden-agent",
    );
  });

  it("omits blank caller ids", async () => {
    await expect(
      resolveRunCallerAgentId(daemonWithAgents(), { PASEO_AGENT_ID: "   " }),
    ).resolves.toBeUndefined();
  });
});

describe("existing run workspace resolution", () => {
  it("queries the daemon for an exact workspace id and uses its directory", async () => {
    const fetchWorkspaces = vi.fn().mockResolvedValue({
      entries: [{ id: "workspace-2", workspaceDirectory: "/workspace/two" }],
      pageInfo: { nextCursor: null },
    });

    await expect(resolveExistingRunWorkspace({ fetchWorkspaces }, "workspace-2")).resolves.toEqual({
      id: "workspace-2",
      cwd: "/workspace/two",
    });
    expect(fetchWorkspaces).toHaveBeenCalledWith({
      filter: { query: "workspace-2" },
      page: { limit: 200 },
    });
  });

  it("rejects a workspace id absent from daemon state", async () => {
    const fetchWorkspaces = vi.fn().mockResolvedValue({
      entries: [],
      pageInfo: { nextCursor: null },
    });

    await expect(resolveExistingRunWorkspace({ fetchWorkspaces }, "missing")).rejects.toMatchObject(
      {
        code: "WORKSPACE_NOT_FOUND",
        message: "Workspace not found: missing",
      },
    );
  });
});

// validateRunOptions runs before the CLI ever connects to a daemon, so these
// invalid combinations reject without one running.
describe("runRunCommand option validation", () => {
  const originalWorkspaceId = process.env.PASEO_WORKSPACE_ID;

  beforeEach(() => {
    delete process.env.PASEO_WORKSPACE_ID;
  });

  afterEach(() => {
    if (originalWorkspaceId === undefined) {
      delete process.env.PASEO_WORKSPACE_ID;
    } else {
      process.env.PASEO_WORKSPACE_ID = originalWorkspaceId;
    }
  });

  async function expectInvalidOptions(
    options: Omit<AgentRunOptions, "daemonTarget">,
    messageMatch: RegExp,
  ) {
    await expect(
      runRunCommand("do something", { ...options, daemonTarget }, {} as never),
    ).rejects.toMatchObject({
      code: "INVALID_OPTIONS",
      message: expect.stringMatching(messageMatch),
    });
  }

  it("rejects --output-schema combined with --no-wait", async () => {
    await expectInvalidOptions(
      { outputSchema: '{"type":"object"}', wait: false },
      /--output-schema cannot be used with --no-wait/,
    );
  });

  it("rejects --new-workspace combined with --workspace", async () => {
    await expectInvalidOptions(
      { newWorkspace: "worktree", workspace: "ws-1" },
      /--new-workspace and --workspace cannot be combined/,
    );
  });

  it("allows explicit worktree workspace creation through validation", async () => {
    // Explicit workspace creation with no --workspace
    // must clear validation. It still fails later (provider resolution), which
    // is enough to prove the new guard did not reject it.
    await expect(
      runRunCommand(
        "do something",
        { newWorkspace: "worktree", provider: undefined, daemonTarget },
        {} as never,
      ),
    ).rejects.not.toMatchObject({ code: "INVALID_OPTIONS" });
  });

  it("rejects unknown new workspace kinds", async () => {
    await expectInvalidOptions({ newWorkspace: "container" }, /Unsupported new workspace kind/);
  });

  it("rejects two workspace creation flags", async () => {
    await expectInvalidOptions(
      { newWorkspace: "local", worktree: "legacy-slug" },
      /--new-workspace and --worktree cannot be combined/,
    );
  });

  it("rejects an unknown worktree creation mode before connecting", async () => {
    await expectInvalidOptions(
      { newWorkspace: "worktree", worktreeMode: "container" },
      /Unsupported worktree mode/,
    );
  });
});

describe("ignored --cwd notice", () => {
  const originalAgentId = process.env.PASEO_AGENT_ID;
  const originalWorkspaceId = process.env.PASEO_WORKSPACE_ID;
  const workspaceDir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-run-cwd-workspace-")));
  const otherDir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-run-cwd-other-")));
  const linkDir = join(otherDir, "link");
  symlinkSync(workspaceDir, linkDir);

  // The daemon puts an agent in its workspace's folder, whatever folder the request names.
  const createAgent = vi.fn(async (_request: { cwd: string }) => ({
    id: "agent-1",
    status: "idle",
    provider: "mock",
    cwd: workspaceDir,
    title: null,
  }));
  const waitForFinish = vi.fn(async () => ({ status: "idle", final: null, lastMessage: "{}" }));
  const close = vi.fn(async () => undefined);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => undefined);

  beforeEach(() => {
    createAgent.mockClear();
    waitForFinish.mockClear();
    close.mockClear();
    stderr.mockClear();
    delete process.env.PASEO_AGENT_ID;
    delete process.env.PASEO_WORKSPACE_ID;
    vi.mocked(connectToDaemon).mockResolvedValue({
      fetchAgent: vi.fn(async () => ({ agent: { id: "parent-agent" } })),
      fetchWorkspaces: vi.fn(async () => ({
        entries: [{ id: "workspace-1", workspaceDirectory: workspaceDir }],
        pageInfo: { nextCursor: null },
      })),
      createWorkspace: vi.fn(async () => {
        throw new Error("a run inside a workspace must not create another one");
      }),
      createAgent,
      waitForFinish,
      close,
    } as never);
  });

  afterAll(() => {
    stderr.mockRestore();
    for (const dir of [workspaceDir, otherDir]) rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    if (originalAgentId !== undefined) process.env.PASEO_AGENT_ID = originalAgentId;
    else delete process.env.PASEO_AGENT_ID;
    if (originalWorkspaceId === undefined) {
      delete process.env.PASEO_WORKSPACE_ID;
    } else {
      process.env.PASEO_WORKSPACE_ID = originalWorkspaceId;
    }
  });

  function cwdNotices(): string[] {
    return stderr.mock.calls
      .map(([line]) => line)
      .filter((line): line is string => typeof line === "string" && line.startsWith("--cwd "));
  }

  async function runWithCwd(options: Omit<AgentRunOptions, "daemonTarget" | "provider">) {
    const result = await runRunCommand(
      "do something",
      { provider: "mock", daemonTarget, ...options },
      {} as never,
    );
    return result.data;
  }

  it("says once when --cwd is another folder than the workspace", async () => {
    const data = await runWithCwd({ workspace: "workspace-1", cwd: otherDir });

    expect(data.cwd).toBe(workspaceDir);
    expect(cwdNotices()).toEqual([
      `--cwd ${otherDir} was not used: the agent runs in ${workspaceDir}, the folder of its workspace.`,
    ]);
  });

  it("stays quiet when --cwd is the same folder, a trailing slash, or a link to it", async () => {
    for (const cwd of [workspaceDir, `${workspaceDir}/`, linkDir]) {
      stderr.mockClear();
      await runWithCwd({ workspace: "workspace-1", cwd });
      expect(cwdNotices()).toEqual([]);
    }
  });

  it("stays quiet when no --cwd was given", async () => {
    await runWithCwd({ workspace: "workspace-1" });

    expect(cwdNotices()).toEqual([]);
  });

  it("says the same when an agent starts the run", async () => {
    process.env.PASEO_AGENT_ID = "parent-agent";

    await runWithCwd({ cwd: otherDir });

    expect(cwdNotices()).toEqual([
      `--cwd ${otherDir} was not used: the agent runs in ${workspaceDir}, the folder of its workspace.`,
    ]);
  });

  it.each([
    ["--detach", { detach: true }],
    ["--output-schema", { outputSchema: '{"type":"object"}' }],
  ] as const)("says the same for %s", async (_name, extra) => {
    await runWithCwd({ workspace: "workspace-1", cwd: otherDir, ...extra });

    expect(cwdNotices()).toEqual([
      `--cwd ${otherDir} was not used: the agent runs in ${workspaceDir}, the folder of its workspace.`,
    ]);
  });
});

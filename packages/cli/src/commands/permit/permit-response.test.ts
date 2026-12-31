import { setImmediate as waitForCommandContinuations } from "node:timers/promises";
import { Command } from "commander";
import { assert as assertProperty, asyncProperty, constantFrom, integer, record } from "fast-check";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAllowCommand, type PermitClient } from "./allow.js";
import { createDenyCommand } from "./deny.js";

const agentId = "2d85f428-fdaf-4d98-906f-c583de2b805f";
const otherAgentId = "2d85f428-0b1c-4e6e-9a53-6f1f4f6f9c11";
const requests: AgentPermissionRequest[] = [
  {
    id: "permission-write",
    provider: "codex",
    name: "CodexBash",
    kind: "tool",
  },
  { id: "permission-edit", provider: "codex", name: "CodexBash", kind: "tool" },
];

class PermissionClient implements PermitClient {
  readonly pending = [...requests];
  readonly responses = new Map<string, AgentPermissionResponse>();
  closed = false;
  private notifyReceived = () => {};
  private readonly confirmations = new Map<
    string,
    {
      resolve: () => void;
      reject: (error: Error) => void;
    }
  >();

  async fetchAgent() {
    return { agent: { id: agentId, pendingPermissions: this.pending } };
  }

  async respondToPermission(
    _agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ) {
    this.responses.set(requestId, response);
    this.notifyReceived();
  }

  async respondToPermissionAndWait(
    responseAgentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<void> {
    const confirmation = new Promise<void>((resolve, reject) => {
      this.confirmations.set(requestId, { resolve, reject });
    });
    await this.respondToPermission(responseAgentId, requestId, response);
    await confirmation;
  }

  async close() {
    this.closed = true;
  }

  async waitForResponses(count: number) {
    while (this.responses.size < count) {
      await new Promise<void>((resolve) => {
        this.notifyReceived = resolve;
      });
    }
  }

  confirm(requestId: string) {
    const confirmation = this.confirmations.get(requestId);
    if (!confirmation) throw new Error(`No confirmation waiter: ${requestId}`);
    this.pending.splice(
      this.pending.findIndex((request) => request.id === requestId),
      1,
    );
    confirmation.resolve();
  }

  fail(requestId: string, error: Error) {
    const confirmation = this.confirmations.get(requestId);
    if (!confirmation) throw new Error(`No confirmation waiter: ${requestId}`);
    confirmation.reject(error);
  }
}

const options = {
  daemonTarget: { kind: "endpoint" as const, host: "test.invalid" },
};
const actions = [
  { name: "allow", create: createAllowCommand, result: "allowed" },
  { name: "deny", create: createDenyCommand, result: "denied" },
];
afterEach(() => {
  vi.unstubAllEnvs();
});

/** Confirms every answer at once, so a command that does send one ends too. */
class ConfirmingClient extends PermissionClient {
  override async respondToPermissionAndWait(
    ...answer: Parameters<PermissionClient["respondToPermission"]>
  ): Promise<void> {
    await this.respondToPermission(...answer);
  }
}

/** What `permit allow` or `permit deny` answers from the shell of an agent, and what it sent. */
async function runInShell(input: {
  action: (typeof actions)[number];
  shell: string;
  agent: string;
  request: string;
}) {
  vi.stubEnv("PASEO_AGENT_ID", input.shell);
  const client = new ConfirmingClient();
  const all = input.request === "all";
  const command = input.action.create(async () => client)(
    input.agent,
    all ? undefined : input.request,
    { ...options, ...(all ? { all } : {}) },
    new Command(),
  );
  const code = await command.then(
    () => "answered",
    (error: { code: string }) => error.code,
  );
  return { code, sent: client.responses.size };
}

it("rule: only the shell of the agent that asked sends no answer, however it names the agent or the request", async () => {
  const ask = record({
    action: constantFrom(...actions),
    // The agent itself, another agent, or the user's own terminal.
    shell: constantFrom(agentId, ` ${agentId} `, otherAgentId, ""),
    agent: integer({ min: 4, max: agentId.length }).map((length) => agentId.slice(0, length)),
    request: constantFrom("all", requests[0].id, requests[1].id, requests[1].id.slice(0, 12)),
  });
  await assertProperty(
    asyncProperty(ask, async (input) => {
      const own = input.shell.trim() === agentId;
      const sent = input.request === "all" ? requests.length : 1;
      expect(await runInShell(input)).toEqual(
        own ? { code: "OWN_REQUEST", sent: 0 } : { code: "answered", sent },
      );
    }),
  );
});

for (const action of actions) {
  describe(`permit ${action.name}`, () => {
    it("returns success and closes only after confirmation", async () => {
      const client = new PermissionClient();
      let completed = false;
      const command = action.create(async () => client)(
        agentId,
        requests[0].id,
        options,
        new Command(),
      );
      void command.then(
        () => (completed = true),
        () => false,
      );
      await client.waitForResponses(1);
      await waitForCommandContinuations();
      expect(completed).toBe(false);
      expect(client.closed).toBe(false);
      expect(client.pending).toEqual(requests);
      client.confirm(requests[0].id);
      const result = await command;
      expect(result.data).toEqual([
        {
          requestId: requests[0].id,
          agentId,
          agentShortId: agentId.slice(0, 7),
          name: "CodexBash",
          result: action.result,
        },
      ]);
      expect(client.closed).toBe(true);
      expect(client.pending).toEqual([requests[1]]);
    });

    it("waits for every confirmation with --all", async () => {
      const client = new PermissionClient();
      let completed = false;
      const command = action.create(async () => client)(
        agentId,
        undefined,
        { ...options, all: true },
        new Command(),
      );
      void command.then(
        () => (completed = true),
        () => false,
      );
      await client.waitForResponses(2);
      client.confirm(requests[0].id);
      // Wait beyond the first reply's promise continuations while withholding the second.
      await waitForCommandContinuations();
      expect(completed).toBe(false);
      expect(client.closed).toBe(false);
      client.confirm(requests[1].id);
      const result = await command;
      expect(result.data.map((item) => item.result)).toEqual([action.result, action.result]);
      expect(client.closed).toBe(true);
      expect(client.pending).toEqual([]);
    });

    it("sends no answer from the shell of the agent that asked", async () => {
      vi.stubEnv("PASEO_AGENT_ID", agentId);
      const client = new PermissionClient();
      // A prefix still resolves to the asking agent.
      const command = action.create(async () => client)(
        agentId.slice(0, 7),
        requests[0].id,
        options,
        new Command(),
      );
      await expect(command).rejects.toMatchObject({ code: "OWN_REQUEST" });
      expect(client.responses.size).toBe(0);
      expect(client.closed).toBe(true);
    });

    it("rejects an unconfirmed response without returning success", async () => {
      const client = new PermissionClient();
      const command = action.create(async () => client)(
        agentId,
        requests[0].id,
        options,
        new Command(),
      );
      const failure = expect(command).rejects.toMatchObject({
        code: "PERMISSION_RESPONSE_UNCONFIRMED",
        message: expect.stringContaining(requests[0].id),
        details: 'Use "paseo permit ls" to check whether the request is still pending',
      });
      await client.waitForResponses(1);
      client.fail(requests[0].id, new Error("Timeout waiting for message (15000ms)"));
      await failure;
      expect(client.closed).toBe(true);
      expect(client.pending).toEqual(requests);
    });
  });
}

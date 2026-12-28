import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  nat,
  oneof,
  option,
  record,
} from "fast-check";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { TestAgentStorage } from "../test-utils/agent-storage.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentStreamEvent } from "./agent-sdk-types.js";
import { readAllAgentTimelineItems } from "./timeline/testing.js";
import type { PaseoToolCatalog } from "./tools/types.js";

const logger = createTestLogger();

/** A provider that takes a prompt, or fails before it does when the text says so. */
function createRewindableClient(rewoundTo: string[]): AgentClient {
  let emit: (event: AgentStreamEvent) => void = () => {};
  const client = createTestAgentClient("codex", {
    capabilities: { supportsRewindConversation: true },
    onSession: (session) => (emit = (event) => session.emit(event)),
  });
  const createSession = client.createSession.bind(client);
  let turns = 0;
  client.createSession = async (...args) => {
    const session = await createSession(...args);
    session.startTurn = async (prompt, options) => {
      const turnId = `turn-${++turns}`;
      const turn = { provider: "codex", turnId };
      const text = String(prompt);
      const clientMessageId = options?.clientMessageId;
      setImmediate(() => {
        emit({ type: "turn_started", ...turn });
        if (text.startsWith("refused")) {
          emit({ type: "turn_failed", ...turn, error: "No API key found" });
          return;
        }
        const messageId = `provider-${clientMessageId}`;
        const item = { type: "user_message" as const, text, messageId, clientMessageId };
        emit({ type: "timeline", ...turn, item });
        emit({ type: "turn_completed", ...turn });
      });
      return { turnId };
    };
    session.revertConversation = async ({ messageId }) => void rewoundTo.push(messageId);
    return session;
  };
  return client;
}

test("rule: I can go back to a prompt the provider never took, unless it took a later one", async () => {
  const cwd = createTempDirSync("agent-manager-rules-");
  const send = record({ do: constant("send" as const), isTaken: boolean() });
  const goBack = record({ do: constant("go back" as const), to: nat({ max: 5 }) });
  await assertProperty(
    asyncProperty(
      array(send, { minLength: 1, maxLength: 4 }),
      array(oneof(send, goBack), { minLength: 1, maxLength: 6 }),
      async (first, rest) => {
        const rewoundTo: string[] = [];
        const manager = new AgentManager({
          clients: { codex: createRewindableClient(rewoundTo) },
          logger,
        });
        const { id: agentId } = await manager.createAgent({ provider: "codex", cwd }, undefined, {
          workspaceId: undefined,
        });
        let shown: Array<{ id: string; text: string; isTaken: boolean }> = [];
        const expectedRewinds: string[] = [];
        for (const [index, step] of [...first, ...rest].entries()) {
          if (step.do === "send") {
            const prompt = {
              id: `prompt-${index}`,
              text: `${step.isTaken ? "taken" : "refused"} ${index}`,
              isTaken: step.isTaken,
            };
            shown.push(prompt);
            const run = manager.runAgent(agentId, prompt.text, { clientMessageId: prompt.id });
            await (step.isTaken ? run : expect(run).rejects.toThrow("No API key found"));
            continue;
          }
          const target = shown[step.to];
          if (!target) continue;
          const rewind = manager
            .rewind(agentId, target.id, "conversation")
            .then(() => "done", String);
          const providerKnowsMore = shown.slice(step.to + 1).some((prompt) => prompt.isTaken);
          if (!target.isTaken && providerKnowsMore) {
            expect(await rewind).toContain("Cannot rewind before the provider acknowledges");
            continue;
          }
          expect(await rewind).toBe("done");
          if (target.isTaken) expectedRewinds.push(`provider-${target.id}`);
          shown = shown.slice(0, step.to);
        }
        const texts = (await readAllAgentTimelineItems(manager, agentId)).flatMap((item) =>
          item.type === "user_message" ? [item.text] : [],
        );
        await manager.closeAgent(agentId);
        expect(texts).toEqual(shown.map((prompt) => prompt.text));
        expect(rewoundTo).toEqual(expectedRewinds);
      },
    ),
  );
});

/** Paseo's own tools as a provider with native tool support gets them. */
function createCatalog(hasSpeak: boolean): PaseoToolCatalog {
  const handler = async () => ({ content: [], structuredContent: { ok: true } });
  const speak = { name: "speak", description: "Speak text", handler };
  const tools = new Map(hasSpeak ? [["speak", speak] as const] : []);
  return { tools, getTool: (name) => tools.get(name), executeTool: handler };
}

test("rule: voice mode turns on only for a chat that can speak, and otherwise says why", async () => {
  const cwd = createTempDirSync("agent-manager-rules-");
  const setup = record({
    // Paseo's tools reach an agent in one of two ways: built in, or over a local web address.
    hasNativeTools: boolean(),
    catalogSpeak: option(boolean(), { nil: null }),
    supportsMcpServers: boolean(),
    supportsHttpMcpServers: option(boolean(), { nil: undefined }),
    hasAddress: boolean(),
    toolsEnabled: boolean(),
  });
  let runs = 0;
  await assertProperty(
    asyncProperty(setup, async (host) => {
      let isOnCall = false;
      let canSpeak = false;
      const { catalogSpeak } = host;
      const manager = new AgentManager({
        clients: {
          codex: createTestAgentClient("codex", {
            capabilities: {
              supportsNativePaseoTools: host.hasNativeTools,
              supportsMcpServers: host.supportsMcpServers,
              supportsHttpMcpServers: host.supportsHttpMcpServers,
            },
            onLaunch: ({ config, context }) => {
              const speaksOverHttp =
                host.supportsMcpServers &&
                host.supportsHttpMcpServers !== false &&
                config.mcpServers?.paseo !== undefined;
              canSpeak = speaksOverHttp || context?.paseoTools?.getTool("speak") !== undefined;
            },
          }),
        },
        registry: new TestAgentStorage(join(cwd, `agents-${(runs += 1)}`), logger),
        logger,
        paseoToolsEnabled: host.toolsEnabled,
        hasActiveVoiceTools: () => isOnCall,
        ...(host.hasAddress ? { mcpBaseUrl: "http://127.0.0.1:6767/_internal/mcp/agents" } : {}),
        ...(catalogSpeak === null
          ? {}
          : { paseoToolCatalogFactory: () => createCatalog(catalogSpeak) }),
      });
      const { id: agentId } = await manager.createAgent({ provider: "codex", cwd }, undefined, {
        workspaceId: undefined,
      });
      const before = manager.getAgent(agentId)?.session;

      isOnCall = true;
      const answer = await manager
        .reloadAgentSession(
          agentId,
          { systemPrompt: "You are on a call" },
          { requireVoiceSpeak: true },
        )
        .then(() => "on", String);

      if (canSpeak) {
        expect(answer).toBe("on");
      } else {
        expect(answer).toContain("Voice mode is unavailable for provider 'codex'");
        // The chat goes on as it was.
        expect(manager.getAgent(agentId)?.session).toBe(before);
      }
      await manager.closeAgent(agentId);
    }),
  );
});

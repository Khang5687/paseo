import { cleanup, render } from "@testing-library/react";
import type { PaseoAgentBackgroundWorkItem } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  option,
  property,
  record,
} from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { createTestIdleAgent } from "@/test/agent";
import { withPhoneArrays } from "@/test/phone-arrays";
import { ScriptLogView, useRunningScriptJobs, type BoardScriptJob } from "./script-jobs";

void testI18n;

/** What each chat's host lists, by "server:agent". */
const hostScripts = vi.hoisted(() => new Map<string, { items: PaseoAgentBackgroundWorkItem[] }>());
vi.mock("@/background-work", async (importActual) => ({
  ...(await importActual<typeof import("@/background-work")>()),
  createHostBackgroundWorkModel: (serverId: string, agentId: string) => ({
    subscribe: () => () => {},
    getSnapshot: () => hostScripts.get(`${serverId}:${agentId}`),
  }),
}));
const START = Date.UTC(2026, 11, 24, 10);

/** Perceived brightness of a CSS colour, 0 to 1. */
function brightness(color: string): number {
  const [red, green, blue] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
}

function holdsWords(element: HTMLElement): boolean {
  return [...element.childNodes].some(
    (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
  );
}

interface ShownScript {
  phone: boolean;
  status: "running" | "ok" | "failed";
  estimateMs: number | undefined;
  summary: string | undefined;
  lines: readonly string[];
}

function scriptJob({ status, estimateMs, summary, lines }: ShownScript): BoardScriptJob {
  return {
    key: "job",
    item: {
      id: "job",
      kind: "script-job",
      description: "Fork build 412",
      startedAt: new Date(START).toISOString(),
      outputTail: lines,
      job: { status, estimateMs, summary, logPath: "/home/me/build.log" },
    },
  } as unknown as BoardScriptJob;
}

function expectLightWords(shown: ShownScript): void {
  const job = scriptJob(shown);
  const { container } = render(<ScriptLogView job={job} phone={shown.phone} onClose={null} />);
  const words = [...container.querySelectorAll<HTMLElement>("*")].filter(holdsWords);
  expect(words.map((element) => element.textContent)).toContain("Fork build 412");
  const dark = words.filter((element) => brightness(getComputedStyle(element).color) < 0.4);
  expect(dark.map((element) => element.textContent)).toEqual([]);
  cleanup();
}

afterEach(cleanup);

/** One chat's scripts, as the minutes since `START` at which each one began. */
interface ChatWithScripts {
  host: "omen" | "mac";
  running: number[];
  ended: number[];
}

const HOSTS = ["omen", "mac"] as const;

function seedScripts(chats: readonly ChatWithScripts[]) {
  hostScripts.clear();
  const store = useSessionStore.getState();
  for (const serverId of HOSTS) {
    store.initializeSession(serverId, {} as DaemonClient, 1);
    store.updateSessionServerInfo(serverId, {
      serverId,
      hostname: serverId,
      version: "0.22.0",
      features: { scriptJobs: true },
    });
    const agents = new Map<string, Agent>();
    chats.forEach(({ host, running, ended }, index) => {
      if (host !== serverId) return;
      const id = `chat-${index}`;
      const items = [
        ...running.map((minute) => scriptItem(minute, "running")),
        ...ended.map((minute) => scriptItem(minute, "ok")),
      ];
      hostScripts.set(`${serverId}:${id}`, { items });
      const scriptJobs = items.map((item) => ({
        itemId: item.id,
        title: item.description ?? "",
        running: item.job?.status === "running",
      }));
      const backgroundWork = { count: running.length, scriptJobs };
      const chat = createTestIdleAgent({ serverId, id, workspaceId: `ws-${index}`, title: id });
      agents.set(id, { ...chat, backgroundWork });
    });
    store.setAgents(serverId, agents);
  }
}

let scriptCount = 0;
function scriptItem(minute: number, status: "running" | "ok"): PaseoAgentBackgroundWorkItem {
  scriptCount += 1;
  return {
    id: `script-${scriptCount}`,
    kind: "script-job",
    description: `${minute}`,
    startedAt: new Date(START + minute * 60_000).toISOString(),
    job: { status, logPath: "/tmp/build.log" },
  };
}
function RunningScripts() {
  const { jobs, readers } = useRunningScriptJobs();
  return (
    <>
      {readers}
      <ol>
        {jobs.map(({ key, item }) => (
          <li key={key}>{item.description}</li>
        ))}
      </ol>
    </>
  );
}

it("rule: on a phone the board lists every running script, the one that began first on top", () => {
  const minutes = array(integer({ min: 0, max: 600 }), { maxLength: 3 });
  assertProperty(
    property(
      array(record({ host: constantFrom(...HOSTS), running: minutes, ended: minutes }), {
        maxLength: 4,
      }),
      (chats) => {
        cleanup();
        seedScripts(chats);
        const { container } = withPhoneArrays(() => render(<RunningScripts />));
        const listed = [...container.querySelectorAll("li")].map((row) => Number(row.textContent));
        const expected = chats.flatMap(({ running }) => running).sort((a, b) => a - b);
        expect(listed).toEqual(expected);
      },
    ),
  );
  for (const serverId of HOSTS) useSessionStore.getState().clearSession(serverId);
});
describe("a script's log on the board", () => {
  it("rule: every word of a script's log is light on the dark board", () => {
    assertProperty(
      property(
        record({
          phone: boolean(),
          status: constantFrom("running" as const, "ok" as const, "failed" as const),
          estimateMs: option(integer({ min: 1, max: 9_000_000 }), { nil: undefined }),
          summary: option(constantFrom("3 tests failed"), { nil: undefined }),
          lines: constantFrom([], ["building", "done"]),
        }),
        expectLightWords,
      ),
      { numRuns: 30 },
    );
  });
});

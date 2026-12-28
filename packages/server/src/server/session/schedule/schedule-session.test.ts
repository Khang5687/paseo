import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  record,
  tuple,
} from "fast-check";
import { describe, expect, it } from "vitest";
import pino from "pino";
import { ScheduleSession } from "./schedule-session.js";
import { createStub } from "../../test-utils/class-mocks.js";
import { findByType } from "../../test-utils/session-stubs.js";
import type { SessionOutboundMessage } from "../../messages.js";
import { ScheduleNotFoundError, type ScheduleService } from "../../schedule/service.js";

function makeSession(schedule: { [K in keyof ScheduleService]?: unknown }) {
  const emitted: SessionOutboundMessage[] = [];
  const session = new ScheduleSession({
    host: { emit: (message) => emitted.push(message) },
    scheduleService: createStub<ScheduleService>(schedule),
    view: { isAgentFacing: () => false, hides: () => false },
    findAgent: async () => ({ ok: true }),
    logger: pino({ level: "silent" }),
    flushLiveHeartbeats: async () => {},
  });
  return { session, emitted };
}

const HIDDEN = "hidden-chat";
const REQUESTS = [
  "inspect",
  "logs",
  "pause",
  "resume",
  "delete",
  "run-once",
  "update",
  "create for it",
  "create as self",
] as const;

/** One socket over a host with one schedule per given chat, and what reached those schedules. */
function socketOver(owners: readonly string[], agentFacing: boolean) {
  const changed: string[] = [];
  const stored = new Map(
    owners.map((agentId, index) => [
      `s${index}`,
      { id: `s${index}`, target: { type: "agent" as const, agentId }, runs: [] },
    ]),
  );
  const find = async (id: string) => {
    const schedule = stored.get(id);
    if (!schedule) throw new ScheduleNotFoundError(id);
    return schedule;
  };
  const change = async (id: string) => {
    const schedule = await find(id);
    changed.push(id);
    return schedule;
  };
  const emitted: SessionOutboundMessage[] = [];
  const session = new ScheduleSession({
    host: { emit: (message) => emitted.push(message) },
    scheduleService: createStub<ScheduleService>({
      inspect: find,
      logs: async (id: string) => (await find(id)).runs,
      list: async () => [...stored.values()],
      pause: change,
      resume: change,
      delete: change,
      runOnce: change,
      update: async ({ id }: { id: string }) => change(id),
      create: async ({ target }: { target: { agentId: string } }) => {
        changed.push(`into ${target.agentId}`);
        return { id: "new", target, runs: [] };
      },
    }),
    view: {
      isAgentFacing: () => agentFacing,
      hides: (agentId) => agentFacing && agentId === HIDDEN,
    },
    findAgent: async (agentId) =>
      agentId === "visible-chat" || (agentId === HIDDEN && !agentFacing)
        ? { ok: true }
        : { ok: false, error: `Agent not found: ${agentId}` },
    logger: pino({ level: "silent" }),
  });
  /** The answer to one request, with the id it named taken out. */
  const answer = async (request: (typeof REQUESTS)[number], schedule: string, agentId: string) => {
    emitted.length = 0;
    const named = { requestId: "r", scheduleId: schedule };
    const create = {
      type: "schedule/create" as const,
      requestId: "r",
      prompt: "p",
      cadence: { type: "every" as const, everyMs: 1000 },
    };
    const ask = {
      inspect: () => session.handleScheduleInspectRequest({ type: "schedule/inspect", ...named }),
      logs: () => session.handleScheduleLogsRequest({ type: "schedule/logs", ...named }),
      pause: () => session.handleSchedulePauseRequest({ type: "schedule/pause", ...named }),
      resume: () => session.handleScheduleResumeRequest({ type: "schedule/resume", ...named }),
      delete: () => session.handleScheduleDeleteRequest({ type: "schedule/delete", ...named }),
      "run-once": () =>
        session.handleScheduleRunOnceRequest({ type: "schedule/run-once", ...named }),
      update: () =>
        session.handleScheduleUpdateRequest({ type: "schedule/update", ...named, prompt: "q" }),
      "create for it": () =>
        session.handleScheduleCreateRequest({ ...create, target: { type: "agent", agentId } }),
      "create as self": () =>
        session.handleScheduleCreateRequest({ ...create, target: { type: "self", agentId } }),
    }[request];
    await ask();
    return JSON.stringify(emitted).replaceAll(schedule, "ID").replaceAll(agentId, "CHAT");
  };
  const listed = async () => {
    emitted.length = 0;
    await session.handleScheduleListRequest({ type: "schedule/list", requestId: "r" });
    return findByType(emitted, "schedule/list/response")?.payload.schedules.map(({ id }) => id);
  };
  return { answer, listed, changed };
}

it("rule: to an agent, a schedule of a hidden chat is one nobody has, whatever it asks", async () => {
  const input = record({
    owners: array(constantFrom(HIDDEN, "visible-chat"), { minLength: 1, maxLength: 4 }),
    agentFacing: boolean(),
    asks: array(tuple(constantFrom(...REQUESTS), constantFrom(0, 1, 2, 3)), {
      minLength: 1,
      maxLength: 6,
    }),
  });
  await assertProperty(
    asyncProperty(input, async ({ owners, agentFacing, asks }) => {
      const host = socketOver(owners, agentFacing);
      const inSight = (owner: string) => !agentFacing || owner !== HIDDEN;
      const seen = owners.flatMap((owner, index) => (inSight(owner) ? [`s${index}`] : []));
      expect(await host.listed()).toEqual(seen);
      for (const [request, pick] of asks) {
        const index = pick % owners.length;
        const answer = await host.answer(request, `s${index}`, owners[index]);
        const unknown = await host.answer(request, "deadbeef", "nobody");
        if (inSight(owners[index])) expect(answer).not.toContain("not found");
        else expect(answer).toBe(unknown);
      }
      if (agentFacing) {
        const ofHidden = (id: string) =>
          id.includes(HIDDEN) || owners[Number(id.slice(1))] === HIDDEN;
        expect(host.changed.filter(ofHidden)).toEqual([]);
      }
    }),
  );
});

describe("ScheduleSession", () => {
  it("schedule/create returns a summary with the runs stripped", async () => {
    const stored = {
      id: "s1",
      name: null,
      prompt: "p",
      cadence: { type: "every" as const, everyMs: 1000 },
      target: { type: "agent" as const, agentId: "a" },
      status: "active" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [
        {
          id: "run-1",
          scheduledFor: "2026-01-01T00:00:00.000Z",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: null,
          status: "running" as const,
          agentId: null,
          output: null,
          error: null,
        },
      ],
    };
    const { session, emitted } = makeSession({ create: async () => stored });

    await session.handleScheduleCreateRequest({
      type: "schedule/create",
      requestId: "sc1",
      prompt: "p",
      cadence: { type: "every", everyMs: 1000 },
      target: { type: "agent", agentId: "a" },
    });

    const response = findByType(emitted, "schedule/create/response");
    expect(response?.payload.schedule).toBeDefined();
    expect(response?.payload.schedule).not.toHaveProperty("runs");
    expect(response?.payload.schedule.id).toBe("s1");
  });

  it("schedule/create remaps a self target to an agent target before creating", async () => {
    let received: Parameters<ScheduleService["create"]>[0] | undefined;
    const stored = {
      id: "s2",
      name: null,
      prompt: "p",
      cadence: { type: "every" as const, everyMs: 1000 },
      target: { type: "agent" as const, agentId: "agent-9" },
      status: "active" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      pausedAt: null,
      expiresAt: null,
      maxRuns: null,
      runs: [],
    };
    const { session, emitted } = makeSession({
      create: async (input: Parameters<ScheduleService["create"]>[0]) => {
        received = input;
        return stored;
      },
    });

    await session.handleScheduleCreateRequest({
      type: "schedule/create",
      requestId: "sc2",
      prompt: "p",
      cadence: { type: "every", everyMs: 1000 },
      target: { type: "self", agentId: "agent-9" },
    });

    expect(received?.target).toEqual({ type: "agent", agentId: "agent-9" });
    expect(findByType(emitted, "schedule/create/response")?.payload.error).toBeNull();
  });
});

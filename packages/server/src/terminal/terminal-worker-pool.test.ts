import { array, assert as assertProperty, asyncProperty, nat, option } from "fast-check";
import { describe, expect, it } from "vitest";
import { createTerminalWorkerPool, type TerminalWorkerPoolMember } from "./terminal-worker-pool.js";
import type { DaemonTerminalManager } from "./worker-terminal-manager.js";

// A worker manager that answers requests already sent only when asked to wait for them.
function createFakeMember(requests = 1): {
  member: TerminalWorkerPoolMember;
  answered: () => boolean;
} {
  let waiting = requests;
  const manager = {
    listDirectories: () => ["/work"],
    getTerminal: () => undefined,
    subscribeTerminalsChanged: () => () => {},
    subscribeTerminalActivity: () => () => {},
    subscribeTerminalWorkspaceContributionChanged: () => () => {},
    subscribeTerminalCommandFinished: () => () => {},
    async detach(options?: { afterPendingRequests?: boolean }) {
      if (!options?.afterPendingRequests) return;
      while (waiting > 0) {
        await Promise.resolve();
        waiting -= 1;
      }
    },
  } as unknown as DaemonTerminalManager;
  const member: TerminalWorkerPoolMember = {
    manager,
    workerPid: 1,
    exited: new Promise(() => {}),
    ready: async () => true,
    stopRecovery: () => {},
  };
  return { member, answered: () => waiting === 0 };
}

it("rule: every terminal request already sent gets its answer before the host lets go of the terminals", async () => {
  await assertProperty(
    asyncProperty(
      option(nat({ max: 5 }), { nil: null }),
      array(nat({ max: 5 }), { maxLength: 4 }),
      async (currentRequests, drainingRequests) => {
        const current = currentRequests === null ? null : createFakeMember(currentRequests);
        const draining = drainingRequests.map((requests) => createFakeMember(requests));
        const pool = createTerminalWorkerPool({
          current: current?.member ?? null,
          draining: draining.map(({ member }) => member),
          incompatible: null,
          closeAll: async () => {},
        });

        await pool.detach({ afterPendingRequests: true });

        expect(current?.answered() ?? true).toBe(true);
        expect(draining.map(({ answered }) => answered())).toEqual(draining.map(() => true));
      },
    ),
  );
});

describe("createTerminalWorkerPool", () => {
  it("lets requests already sent get their answers before detaching, as the daemon manager promises", async () => {
    const current = createFakeMember();
    const draining = createFakeMember();
    const pool = createTerminalWorkerPool({
      current: current.member,
      draining: [draining.member],
      incompatible: null,
      closeAll: async () => {},
    });

    await pool.detach({ afterPendingRequests: true });

    expect(current.answered()).toBe(true);
    expect(draining.answered()).toBe(true);
  });
});

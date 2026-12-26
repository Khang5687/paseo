import { array, assert as assertProperty, asyncProperty, boolean, constantFrom } from "fast-check";
import { expect, it } from "vitest";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { deliverPermissionAnswer, type PermissionAnswerClient } from "./permission-delivery";

const YES: AgentPermissionResponse = { behavior: "allow", selectedActionId: "implement" };

/** What happens to one call to the host. */
type Link = "works" | "drops before it leaves" | "loses the call" | "loses the reply";
/** What happens while the host is away. */
type Away = "nothing" | "another device answers" | "he takes it back";

const cut = () => new DaemonConnectionError("Transport closed");
const noReply = () =>
  new DaemonConnectionError("Transport closed", "DAEMON_CONNECTION_LOST", { outcome: "unknown" });

/** A host with one open request, behind a link that fails as told and then works. */
function hostWithOneRequest(links: readonly Link[], waits: readonly Away[], online: boolean) {
  const left = [...links];
  const away = [...waits];
  const host = {
    isOpen: true,
    taken: 0,
    /** His answer reached a request that had ended. */
    late: 0,
    saidItCanBeTakenBack: true,
  };
  const call = async <T>(run: () => T): Promise<T> => {
    const link = left.shift() ?? "works";
    if (link === "drops before it leaves") throw cut();
    if (link === "loses the call") throw noReply();
    const result = run();
    if (link === "loses the reply") throw noReply();
    return result;
  };
  const client: PermissionAnswerClient = {
    isOpen: () => call(() => host.isOpen),
    respond: () =>
      call(() => {
        if (host.isOpen) host.taken += 1;
        else host.late += 1;
        host.isOpen = false;
      }),
  };
  const deliver = () =>
    deliverPermissionAnswer(YES, {
      connectedClient: () => (online ? client : null),
      onWaiting: ({ mayHaveArrived }) => {
        host.saidItCanBeTakenBack = !mayHaveArrived;
      },
      waitForClient: async () => {
        const event = away.shift() ?? "nothing";
        if (event === "another device answers") host.isOpen = false;
        return event === "he takes it back" && host.saidItCanBeTakenBack ? null : client;
      },
    });
  return { host, deliver };
}

it("rule: an answer given with no signal reaches the agent once, or he hears that it did not", async () => {
  await assertProperty(
    asyncProperty(
      array(
        constantFrom<Link>("works", "drops before it leaves", "loses the call", "loses the reply"),
        { maxLength: 12 },
      ),
      array(
        constantFrom<Away>("nothing", "nothing", "another device answers", "he takes it back"),
        {
          maxLength: 6,
        },
      ),
      boolean(),
      async (links, waits, online) => {
        const { host, deliver } = hostWithOneRequest(links, waits, online);

        const end = await deliver();

        expect(host.late).toBe(0);
        expect(host.taken).toBeLessThanOrEqual(1);
        // Nothing is left hanging: the request ended, or he took his answer back.
        expect(host.isOpen).toBe(end === "cancelled");
        if (host.taken === 1) expect(end).toBe("answered");
        if (end !== "answered") expect(host.taken).toBe(0);
      },
    ),
  );
});

it("goes out by itself once the host is back", async () => {
  const { host, deliver } = hostWithOneRequest([], [], false);
  expect(await deliver()).toBe("answered");
  expect(host.taken).toBe(1);
});

it("says so when another device answered first", async () => {
  const { host, deliver } = hostWithOneRequest([], ["another device answers"], false);
  expect(await deliver()).toBe("closed");
  expect(host.taken).toBe(0);
});

it("hands on the host's own refusal at once", async () => {
  const refusal = new Error("An agent cannot answer its own request");
  const client = { isOpen: async () => true, respond: () => Promise.reject(refusal) };
  await expect(
    deliverPermissionAnswer(YES, {
      connectedClient: () => client,
      waitForClient: async () => client,
      onWaiting: () => {},
    }),
  ).rejects.toBe(refusal);
});

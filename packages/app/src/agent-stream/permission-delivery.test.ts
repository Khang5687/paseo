import { array, assert as assertProperty, asyncProperty, boolean, constantFrom } from "fast-check";
import { expect, it } from "vitest";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { deliverPermissionAnswer, type PermissionAnswerClient } from "./permission-delivery";

const YES: AgentPermissionResponse = { behavior: "allow", selectedActionId: "implement" };

/** What happens to one call to the host. */
type Link =
  | "works"
  | "drops before it leaves"
  | "loses the call"
  | "loses the reply"
  | "another device is first"
  | "the host takes long";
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
    /** Whose answer the agent got. */
    answeredBy: null as "him" | "another device" | null,
    timesTaken: 0,
    /** Looks until the answer it works on is done; null: it works on none. */
    busyFor: null as number | null,
    saidItCanBeTakenBack: true,
  };
  const take = (by: "him" | "another device") => {
    if (!host.isOpen) return;
    host.isOpen = false;
    host.answeredBy = by;
    host.timesTaken += 1;
  };
  const call = async <T>(run: (link: Link) => T): Promise<T> => {
    const link = left.shift() ?? "works";
    if (link === "drops before it leaves") throw cut();
    if (link === "loses the call") throw noReply();
    if (link === "another device is first" && host.busyFor === null) take("another device");
    const result = run(link);
    if (link === "loses the reply") throw noReply();
    return result;
  };
  const client: PermissionAnswerClient = {
    isOpen: () =>
      call(() => {
        if (host.busyFor !== null) {
          host.busyFor -= 1;
          if (host.busyFor <= 0) {
            host.busyFor = null;
            take("him");
          }
        }
        return host.isOpen;
      }),
    respond: () =>
      call((link) => {
        if (host.busyFor !== null) throw new Error("A response is already being submitted");
        if (!host.isOpen) throw new Error("No pending permission request");
        if (link === "the host takes long") {
          host.busyFor = 3;
          throw noReply();
        }
        take("him");
      }),
  };
  const deliver = () =>
    deliverPermissionAnswer(YES, {
      connectedClient: () => (online ? client : null),
      onWaiting: ({ mayHaveArrived }) => {
        host.saidItCanBeTakenBack = !mayHaveArrived;
      },
      pause: async () => {},
      waitForClient: async () => {
        const event = away.shift() ?? "nothing";
        if (event === "another device answers" && host.busyFor === null) take("another device");
        return event === "he takes it back" && host.saidItCanBeTakenBack ? null : client;
      },
    });
  return { host, deliver };
}

it("rule: an answer given with no signal reaches the agent once, or he hears that it did not or may not", async () => {
  await assertProperty(
    asyncProperty(
      array(
        constantFrom<Link>(
          "works",
          "drops before it leaves",
          "loses the call",
          "loses the reply",
          "another device is first",
          "the host takes long",
        ),
        { maxLength: 12 },
      ),
      array(
        constantFrom<Away>("nothing", "nothing", "another device answers", "he takes it back"),
        { maxLength: 6 },
      ),
      boolean(),
      async (links, waits, online) => {
        const { host, deliver } = hostWithOneRequest(links, waits, online);

        const end = await deliver();

        expect(host.timesTaken).toBeLessThanOrEqual(1);
        // Nothing is left hanging: the request ended, or he took his answer back.
        if (end === "cancelled") expect(host.answeredBy).not.toBe("him");
        else expect(host.isOpen).toBe(false);
        if (end === "answered") expect(host.answeredBy).toBe("him");
        if (end === "closed") expect(host.answeredBy).toBe("another device");
      },
    ),
    { numRuns: 1000 },
  );
});

it("goes out by itself once the host is back", async () => {
  const { host, deliver } = hostWithOneRequest([], [], false);
  expect(await deliver()).toBe("answered");
  expect(host.answeredBy).toBe("him");
});

it("says so when another device answered first", async () => {
  const { host, deliver } = hostWithOneRequest([], ["another device answers"], false);
  expect(await deliver()).toBe("closed");
  expect(host.answeredBy).toBe("another device");
});

it("says so when another device answers in the moment between the look and the answer", async () => {
  const { deliver } = hostWithOneRequest(["works", "another device is first"], [], false);
  expect(await deliver()).toBe("closed");
});

it("says that it is not sure when the reply got lost and the question closed", async () => {
  const { deliver } = hostWithOneRequest(["loses the call"], ["another device answers"], true);
  expect(await deliver()).toBe("unsure");
});

it("waits for a host that works on the answer for longer than its reply may take", async () => {
  const { deliver } = hostWithOneRequest(["the host takes long"], [], true);
  expect(await deliver()).toBe("answered");
});

it("hands on the host's own refusal at once", async () => {
  const refusal = new Error("An agent cannot answer its own request");
  const client = { isOpen: async () => true, respond: () => Promise.reject(refusal) };
  await expect(
    deliverPermissionAnswer(YES, {
      connectedClient: () => client,
      waitForClient: async () => client,
      onWaiting: () => {},
      pause: async () => {},
    }),
  ).rejects.toBe(refusal);
});

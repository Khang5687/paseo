import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  oneof,
  option,
  record as shape,
} from "fast-check";
import { expect, it } from "vitest";
import type { HostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import {
  describeHostConnection,
  isHostRestarting,
  useHostRestartStore,
  whileHostRestarts,
} from "./host-restarting";

const connection = shape({
  connectionStatus: constantFrom<HostRuntimeConnectionStatus>(
    "idle",
    "connecting",
    "online",
    "offline",
    "error",
  ),
  lastError: constantFrom(
    null,
    "",
    "  ",
    "Transport closed (code 1006)",
    "Mất kết nối 🔌\nthử lại",
  ),
  // A host that refuses this app is rare and needs him, so it shows in every state.
  helloRejection: option(constant({ reason: "app_too_old", accepts: [] }), { freq: 6, nil: null }),
});

/** A restart of `host` that runs until the returned function ends it, well or not. */
function startRestart(host: string): (works: boolean) => Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const restart = whileHostRestarts(host, () => promise);
  return (works) => {
    if (works) resolve();
    else reject(new Error("timed out"));
    return Promise.allSettled([restart]);
  };
}

const REFUSAL = {
  code: "auth_required",
  reason: "Password required",
  retryable: false,
  accepts: ["password"],
} as const;

it("shows one notice at a time: a refusal, then the lost connection, then the page's own", () => {
  const offline = { connectionStatus: "offline" as const, helloRejection: null, lastError: null };
  const noticeOf = (patch: object, restarting = false, hasFallback = true) =>
    describeHostConnection({ ...offline, ...patch }, restarting, hasFallback).notice;

  expect(noticeOf({ helloRejection: REFUSAL, lastError: "Transport closed" })).toEqual({
    kind: "refused",
    rejection: REFUSAL,
  });
  expect(noticeOf({ lastError: "  Transport closed (code 1006)  " })).toEqual({
    kind: "error",
    message: "Transport closed (code 1006)",
  });
  expect(noticeOf({ lastError: "Transport closed" }, true)).toEqual({ kind: "restarting" });
  expect(noticeOf({})).toEqual({ kind: "fallback" });
  expect(noticeOf({ lastError: "   " })).toEqual({ kind: "fallback" });
  expect(noticeOf({}, false, false)).toEqual({ kind: "none" });
});

const event = oneof(
  { weight: 4, arbitrary: shape({ connection }) },
  { weight: 3, arbitrary: shape({ restart: constantFrom("omen", "mac") }) },
  { weight: 2, arbitrary: shape({ ends: constantFrom("omen", "mac"), works: boolean() }) },
);

it("rule: a restart he asked for shows no error while it runs, and any other lost connection does", async () => {
  await assertProperty(
    asyncProperty(array(event, { maxLength: 20 }), async (events) => {
      const running: Record<string, Array<ReturnType<typeof startRestart>>> = {
        omen: [],
        mac: [],
      };
      for (const step of events) {
        if ("restart" in step) {
          running[step.restart]!.push(startRestart(step.restart));
          continue;
        }
        if ("ends" in step) {
          await running[step.ends]!.shift()?.(step.works);
          continue;
        }
        const { connectionStatus, lastError, helloRejection } = step.connection;
        for (const host of ["omen", "mac"]) {
          const shown = describeHostConnection(
            step.connection,
            isHostRestarting(useHostRestartStore.getState(), host),
          );
          if (helloRejection) {
            expect(shown.notice).toEqual({ kind: "refused", rejection: helloRejection });
          } else if (running[host]!.length === 0) {
            const message = lastError?.trim();
            expect(shown).toEqual({
              status: connectionStatus,
              notice: message ? { kind: "error", message } : { kind: "none" },
            });
          } else if (connectionStatus === "online") {
            expect(shown).toEqual({ status: "online", notice: { kind: "none" } });
          } else {
            expect(shown).toEqual({ status: "connecting", notice: { kind: "restarting" } });
          }
        }
      }
      for (const end of [...running.omen!, ...running.mac!]) await end(true);
    }),
  );
});

it("shows a calm note, not 'Transport closed', while the host restarts", async () => {
  const lost = {
    connectionStatus: "error" as const,
    lastError: "Transport closed (code 1006)",
    helloRejection: null,
  };
  const noticeNow = () =>
    describeHostConnection(lost, isHostRestarting(useHostRestartStore.getState(), "omen")).notice;

  await whileHostRestarts("omen", async () => {
    expect(noticeNow()).toEqual({ kind: "restarting" });
  });
  expect(noticeNow()).toEqual({ kind: "error", message: "Transport closed (code 1006)" });
});

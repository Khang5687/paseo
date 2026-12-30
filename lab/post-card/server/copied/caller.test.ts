import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { isOwner } from "./caller";

type Caller = Parameters<typeof isOwner>[0];
type Handed = Record<keyof typeof wayIn, Caller>;

// What two daemons handed a plugin for each way in, written down by Paseo itself (docs/send-approval.md, Tests).
const handed = JSON.parse(readFileSync(new URL("./callers.json", import.meta.url), "utf8")) as Record<
  "beforeVia" | "withVia",
  Handed
>;
/** Whether it is the owner. */
const wayIn = {
  "the app on this machine": true,
  "the app straight to this machine": true,
  "the app over the relay": true,
  "the Mac app through the Mac's Paseo": true,
  "the same with a relay between the machines": true,
  "a link that does not say who opened it": true,
  "a plugin on the Mac": false,
  "an agent's tools on the Mac": false,
  "another person on the Mac": false,
};

test("a call through another machine is the owner's only when that machine says he opened the way", () => {
  const seen = Object.fromEntries(Object.entries(handed.withVia).map(([way, caller]) => [way, isOwner(caller)]));
  assert.deepEqual(seen, wayIn);
});

test("a Paseo that does not say who opened the way does not lock him out", () => {
  // It hands over the same for the owner and for software on the Mac, so nothing can tell them apart there.
  for (const [way, caller] of Object.entries(handed.beforeVia)) assert.equal(isOwner(caller), true, way);
});

function caller(id: string, service: boolean, origin: Caller["origin"]): Caller {
  return { account: { id, service, label: id, permissions: [], metadata: {} }, origin };
}

test("no software may answer, whatever way it comes in", () => {
  for (const transport of ["direct", "relay", "local_ipc", "plugin", "hub"] as const) {
    for (const id of ["system", "schedule", "plugin:other", "hub:1"]) {
      assert.equal(isOwner(caller(id, true, { transport })), false, `${id} over ${transport}`);
    }
  }
  assert.equal(isOwner(caller("system", true, {})), false);
  for (const service of [true, false]) {
    assert.equal(isOwner(caller("owner", service, { transport: "direct", agentId: "a" })), false);
    assert.equal(isOwner(caller("owner", service, { transport: "direct", scheduleId: "s" })), false);
    assert.equal(isOwner(caller("owner", service, { transport: "plugin" })), false);
    assert.equal(isOwner(caller("owner", service, { transport: "hub" })), false);
  }
});

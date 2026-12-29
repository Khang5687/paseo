import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { LaunchSteps } from "./launch-steps.js";

function work(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

it("says which step held the thread", async () => {
  const launches = new LaunchSteps();
  launches.enter("agent", "waiting");
  await delay(120);
  launches.enter("agent", "working");
  expect(launches.current("agent")).toBe("working");
  await delay(1);
  work(120);
  await delay(1);

  const [waiting, working] = launches.finish("agent");

  expect(waiting).toMatchObject({ step: "waiting" });
  expect(waiting!.ms).toBeGreaterThanOrEqual(110);
  expect(working).toMatchObject({ step: "working" });
  expect(working!.busyMs).toBeGreaterThanOrEqual(110);
  expect(waiting!.busyMs).toBeLessThan(working!.busyMs);
  expect(launches.current("agent")).toBeUndefined();
  expect(launches.finish("agent")).toEqual([]);
});

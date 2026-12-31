import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { Worker } from "node:worker_threads";
import { expect, onTestFinished, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { createFileObserver, type FileObserver } from "../index.js";
import { FileObserverThread } from "./observer-thread.js";

async function createRoot(directories = 0): Promise<string> {
  const root = await createTempDir("observer-thread-", { cleanup: "manual" });
  onTestFinished(() => removeTempDir(root));
  for (let index = 0; index < directories; index += 1) await mkdir(join(root, `dir-${index}`));
  return root;
}

function createObserver(): FileObserver {
  const observer = createFileObserver({ largeTrees: true });
  onTestFinished(() => observer.close());
  return observer;
}

test.skipIf(process.platform !== "linux")(
  "watching a large tree leaves the main thread free",
  async () => {
    const root = await createRoot(3_000);
    const observer = createObserver();
    const before = performance.eventLoopUtilization();
    await observer.subscribe(root, () => undefined);
    const { active } = performance.eventLoopUtilization(before);
    expect(observer.getDiagnostics().nativeHandleCount).toBe(3_001);
    expect(active).toBeLessThan(100);
  },
  30_000,
);

test.skipIf(process.platform !== "linux")(
  "a thread that stops answering is given up, and the next watch starts a new one",
  async () => {
    const root = await createRoot();
    const lostThreads: Error[] = [];
    const observer = new FileObserverThread({
      onLost: (error) => lostThreads.push(error),
      silenceMs: 1_000,
    });
    onTestFinished(() => observer.close());
    const started = Promise.withResolvers<Worker>();
    process.once("worker", started.resolve);
    const failed = Promise.withResolvers<Error | null>();
    const lost = await observer.subscribe(root, (error) => failed.resolve(error));
    const other = await observer.subscribe(root, () => undefined);

    // To the observer a thread that never gets its messages looks the same as one that hangs.
    (await started.promise).postMessage = () => undefined;
    // Letting go of a watch works all the same: the thread took it with it.
    await other.unsubscribe();
    expect((await failed.promise)?.message).toContain("does not answer");
    expect(lostThreads).toHaveLength(1);
    expect(observer.getDiagnostics().activeObservationCount).toBe(0);
    // Whoever held the lost watch can still release it.
    await lost.updateIgnore([join(root, "ignored")]);
    await lost.unsubscribe();

    const changed = new Set<string>();
    await observer.subscribe(root, (_error, events) => {
      for (const { path } of events) changed.add(path);
    });
    const file = join(root, "after.txt");
    await writeFile(file, "x");
    await expect.poll(() => changed.has(file), { timeout: 5_000 }).toBe(true);
  },
  30_000,
);

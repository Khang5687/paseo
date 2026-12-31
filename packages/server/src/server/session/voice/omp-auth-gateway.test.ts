import { EventEmitter } from "node:events";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, test, vi } from "vitest";

import {
  createOmpAuthGateway,
  OmpAuthGatewayClient,
  OmpGatewayFailure,
  resolveOmpExecutable,
  type OmpGatewayChild,
  type OmpGatewayChildFactory,
} from "./omp-auth-gateway.js";
import { createTempDir } from "../../../test-utils/temp-dir.js";

class FakeChild extends EventEmitter implements OmpGatewayChild {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kill = vi.fn(() => true);
  readonly lines: Array<Record<string, unknown>> = [];
  readonly stdin = {
    write: (chunk: string) => {
      this.lines.push(JSON.parse(chunk));
      return true;
    },
    end: () => undefined,
  };

  send(frame: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(frame)}\n`);
  }

  ready(): void {
    this.send({ ready: true, version: "test" });
  }

  respond(id: number, content: string, status = 200): void {
    this.send({ id, status, body: { choices: [{ message: { role: "assistant", content } }] } });
  }
}

interface Scheduled {
  at: number;
  id: number;
  callback: () => void;
}

/** Deterministic replacement for the gateway's timers; no real waiting in tests. */
function readyChild(child: FakeChild): void {
  queueMicrotask(() => child.ready());
}

class FakeTimers {
  private now = 0;
  private nextId = 1;
  private scheduled: Scheduled[] = [];

  setTimeout = (callback: () => void, ms: number): unknown => {
    const timer = { at: this.now + ms, id: this.nextId++, callback };
    this.scheduled.push(timer);
    return timer;
  };

  clearTimeout = (timer: unknown): void => {
    this.scheduled = this.scheduled.filter((entry) => entry !== timer);
  };

  advanceBy(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      const due = this.scheduled
        .filter((entry) => entry.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.scheduled = this.scheduled.filter((entry) => entry !== due);
      this.now = due.at;
      due.callback();
    }
    this.now = target;
  }
}

function harness(
  options: { autoReady?: boolean; timers?: FakeTimers; readyTimeoutMs?: number } = {},
) {
  const children: FakeChild[] = [];
  const spawnChild: OmpGatewayChildFactory = () => {
    const child = new FakeChild();
    children.push(child);
    if (options.autoReady !== false) readyChild(child);
    return child;
  };
  const gateway = new OmpAuthGatewayClient({
    spawnChild,
    logger: { warn: vi.fn() },
    readyTimeoutMs: options.readyTimeoutMs ?? 20,
    timers: options.timers,
  });
  return { gateway, children };
}

describe("createOmpAuthGateway", () => {
  test("starts lazily, resolves the command once, and shares one child across requests", async () => {
    const children: FakeChild[] = [];
    const resolveCommand = vi.fn(async () => "/opt/omp/bin/omp");
    const spawn = vi.fn((_command: string, _args: string[], _options: unknown) => {
      const child = new FakeChild();
      children.push(child);
      readyChild(child);
      return child;
    });
    const gateway = createOmpAuthGateway({
      paseoHome: "/tmp/paseo-home",
      env: {},
      resolveCommand,
      logger: { warn: vi.fn() },
      spawn,
    });

    expect(spawn).not.toHaveBeenCalled();
    const first = gateway.request({ model: "m" }, { timeoutMs: 100 });
    const second = gateway.request({ model: "m" }, { timeoutMs: 100 });
    await vi.waitFor(() => expect(children[0]?.lines).toHaveLength(2));
    expect(resolveCommand).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.slice(0, 2)).toEqual([
      "/opt/omp/bin/omp",
      ["auth-gateway", "stdio"],
    ]);
    const [one, two] = children[0]!.lines;
    children[0]!.respond(two!.id as number, "second");
    children[0]!.respond(one!.id as number, "first");
    await expect(first).resolves.toMatchObject({
      body: { choices: [{ message: { content: "first" } }] },
    });
    await expect(second).resolves.toMatchObject({
      body: { choices: [{ message: { content: "second" } }] },
    });
    await gateway.close();
    expect(children[0]!.kill).toHaveBeenCalledWith("SIGTERM");
  });

  test("a missing executable fails every request without spawning", async () => {
    const resolveCommand = vi.fn(async () => null);
    const spawn = vi.fn();
    const gateway = createOmpAuthGateway({
      paseoHome: "/tmp/paseo-home",
      env: {},
      resolveCommand,
      logger: { warn: vi.fn() },
      spawn,
    });

    await expect(gateway.request({}, { timeoutMs: 10 })).rejects.toThrow(
      new OmpGatewayFailure("omp executable not found"),
    );
    await expect(gateway.request({}, { timeoutMs: 10 })).rejects.toThrow("omp executable");
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("OmpAuthGatewayClient", () => {
  test("waits for ready, correlates out-of-order answers, and shares one child", async () => {
    const { gateway, children } = harness();
    const first = gateway.request({ model: "m" }, { timeoutMs: 200 });
    const second = gateway.request({ model: "m" }, { timeoutMs: 200 });
    await vi.waitFor(() => expect(children[0]?.lines).toHaveLength(2));

    const [one, two] = children[0]!.lines;
    children[0]!.respond(two!.id as number, "second");
    children[0]!.respond(one!.id as number, "first");

    await expect(first).resolves.toMatchObject({
      body: { choices: [{ message: { content: "first" } }] },
    });
    await expect(second).resolves.toMatchObject({
      body: { choices: [{ message: { content: "second" } }] },
    });
    await gateway.close();
  });

  test("a timed-out request ignores its late answer and does not poison the next one", async () => {
    const timers = new FakeTimers();
    const { gateway, children } = harness({ timers });
    const timedOut = gateway.request({ model: "m" }, { timeoutMs: 10 });
    const next = gateway.request({ model: "m" }, { timeoutMs: 200 });
    await vi.waitFor(() => expect(children[0]?.lines).toHaveLength(2));
    const [late, current] = children[0]!.lines;

    const rejection = expect(timedOut).rejects.toThrow("timeout after 10 ms");
    timers.advanceBy(10);
    await rejection;
    children[0]!.respond(late!.id as number, "late");
    children[0]!.respond(current!.id as number, "current");

    await expect(next).resolves.toMatchObject({
      body: { choices: [{ message: { content: "current" } }] },
    });
    await gateway.close();
  });

  test("malformed and non-object lines are ignored", async () => {
    const { gateway, children } = harness();
    const pending = gateway.request({ model: "m" }, { timeoutMs: 200 });
    await vi.waitFor(() => expect(children[0]?.lines).toHaveLength(1));

    children[0]!.stdout.write("not json\n[]\nnull\n");
    children[0]!.respond(children[0]!.lines[0]!.id as number, "ok");

    await expect(pending).resolves.toMatchObject({ status: 200 });
    await gateway.close();
  });

  test("a child that exits rejects pending work and the next request starts a fresh child", async () => {
    const { gateway, children } = harness();
    const pending = gateway.request({ model: "m" }, { timeoutMs: 500 });
    await vi.waitFor(() => expect(children[0]?.lines).toHaveLength(1));

    children[0]!.emit("exit", 1, null);
    await expect(pending).rejects.toThrow("gateway exit code 1");

    const next = gateway.request({ model: "m" }, { timeoutMs: 200 });
    await vi.waitFor(() => expect(children).toHaveLength(2));
    await vi.waitFor(() => expect(children[1]?.lines).toHaveLength(1));
    children[1]!.respond(children[1]!.lines[0]!.id as number, "fresh");

    await expect(next).resolves.toMatchObject({
      body: { choices: [{ message: { content: "fresh" } }] },
    });
    await gateway.close();
  });

  test("a child that never becomes ready fails the request, and the next request retries", async () => {
    const timers = new FakeTimers();
    const { gateway, children } = harness({ autoReady: false, timers });
    const failed = gateway.request({ model: "m" }, { timeoutMs: 100 });
    const rejection = expect(failed).rejects.toThrow("gateway did not become ready");

    timers.advanceBy(20);
    await rejection;
    expect(children[0]?.kill).toHaveBeenCalledWith("SIGTERM");

    queueMicrotask(() => children[1]?.ready());
    const next = gateway.request({ model: "m" }, { timeoutMs: 200 });
    await vi.waitFor(() => expect(children[1]?.lines).toHaveLength(1));
    children[1]!.respond(children[1]!.lines[0]!.id as number, "back");
    await expect(next).resolves.toMatchObject({ status: 200 });
    await gateway.close();
  });

  test("the timeout includes a cold start, and a late ready does not send", async () => {
    const timers = new FakeTimers();
    const { gateway, children } = harness({ autoReady: false, timers, readyTimeoutMs: 1000 });
    const pending = gateway.request({ model: "m" }, { timeoutMs: 50 });
    const rejection = expect(pending).rejects.toThrow("timeout after 50 ms");

    timers.advanceBy(50);
    await rejection;
    expect(children[0]?.lines).toHaveLength(0);

    // The child becomes ready after the caller stopped waiting: no line may reach OMP.
    children[0]?.ready();
    await vi.waitFor(() => expect(children[0]?.lines).toHaveLength(0));

    // The next request reuses the ready child and gets its answer.
    const next = gateway.request({ model: "m" }, { timeoutMs: 100 });
    await vi.waitFor(() => expect(children[0]?.lines).toHaveLength(1));
    children[0]!.respond(children[0]!.lines[0]!.id as number, "back");
    await expect(next).resolves.toMatchObject({ status: 200 });
    await gateway.close();
  });
});

describe.skipIf(process.platform === "win32")("resolveOmpExecutable", () => {
  test("finds OMP in user-local bins when the daemon PATH misses it, and honors OMP_COMMAND", async () => {
    const home = await createTempDir("omp-resolve-");
    const xdg = join(home, "xdg");
    const local = join(home, ".local", "bin");
    await mkdir(xdg);
    await mkdir(local, { recursive: true });
    const localOmp = join(local, "omp");
    const customOmp = join(local, "custom-omp");
    for (const path of [join(xdg, "omp"), localOmp, customOmp]) {
      await writeFile(path, "#!/bin/sh\n");
      await chmod(path, 0o755);
    }
    const env = { HOME: home, PATH: "/usr/bin", XDG_BIN_HOME: xdg };

    await expect(resolveOmpExecutable(env)).resolves.toBe(join(xdg, "omp"));
    await expect(resolveOmpExecutable({ ...env, XDG_BIN_HOME: "" })).resolves.toBe(localOmp);
    await expect(
      resolveOmpExecutable({ ...env, XDG_BIN_HOME: "", OMP_COMMAND: customOmp }),
    ).resolves.toBe(customOmp);
  });
});

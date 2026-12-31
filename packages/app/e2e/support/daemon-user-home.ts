import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "./fixtures";

type DaemonEnvironment = (home: string) => Record<string, string> | Promise<Record<string, string>>;

/**
 * `test` whose daemon runs with a HOME of its own, the `daemonUserHome` fixture. OMP unpacks a
 * 155 MB file into it, so the folder is removed once the daemon has stopped, also after a failure.
 */
export function testWithDaemonUserHome(
  environment: DaemonEnvironment = (home) => ({ HOME: home, USERPROFILE: home }),
) {
  return test.extend<object, { daemonUserHome: string }>({
    daemonUserHome: [
      async ({ browserName: _browserName }, provide) => {
        const home = await mkdtemp(path.join(tmpdir(), "paseo-e2e-user-home-"));
        try {
          await provide(home);
        } finally {
          await rm(home, { recursive: true, force: true, maxRetries: 10 });
        }
      },
      { scope: "worker" },
    ],
    // The daemon fixture depends on this one, so it stops before the home is removed.
    e2eDaemonEnvironment: [
      async ({ daemonUserHome }, provide) => {
        await provide(await environment(daemonUserHome));
      },
      { scope: "worker" },
    ],
  });
}

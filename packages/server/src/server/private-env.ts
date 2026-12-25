import type { ProcessEnvRecord } from "./paseo-env.js";

// Names the variables only the daemon reads, separated by commas or spaces. They leave
// `process.env` at startup, so every child starts without them, whichever code spawns it. A value
// set on purpose for one provider is an overlay and still arrives.
const LIST_KEY = "PASEO_PRIVATE_ENV";

let held: Readonly<ProcessEnvRecord> = {};

/** Removes the listed variables, and the list, from `env`. Returns what it removed, without the list. */
export function takePrivateEnv(
  env: ProcessEnvRecord,
  platform: NodeJS.Platform = process.platform,
): ProcessEnvRecord {
  // Windows names are case-insensitive, and a copy of process.env no longer is.
  const fold = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
  const entries = Object.entries(env);
  const list = entries.find(([key]) => fold(key) === LIST_KEY)?.[1] ?? "";
  const names = new Set(list.split(/[\s,]+/).map(fold));
  const taken: ProcessEnvRecord = {};
  for (const [key, value] of entries) {
    const name = fold(key);
    if (name === LIST_KEY) {
      delete env[key];
    } else if (names.has(name)) {
      taken[name] = value;
      delete env[key];
    }
  }
  return taken;
}

/** Call in the daemon worker before anything copies its environment or starts a process. */
export function holdPrivateEnv(): void {
  held = takePrivateEnv(process.env);
}

/** The environment the daemon was started with. Never hand it to a child process. */
export function daemonEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ...held };
}

export function readDaemonEnv(name: string): string | undefined {
  return held[name] ?? process.env[name];
}

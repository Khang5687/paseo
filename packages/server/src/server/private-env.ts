import type { ProcessEnvRecord } from "./paseo-env.js";

// Names the variables only the daemon reads, separated by commas or spaces. They leave
// `process.env` at startup, so every child starts without them, whichever code spawns it. A value
// set on purpose for one provider is an overlay and still arrives.
const LIST_KEY = "PASEO_PRIVATE_ENV";

let held: Readonly<ProcessEnvRecord> = {};

interface TakenEnv {
  /** The variables that were removed, without the list itself. */
  taken: ProcessEnvRecord;
  /** The entries of the list that match no variable. */
  unmatched: string[];
}

/** Removes the listed variables, and the list, from `env`. */
export function takePrivateEnv(
  env: ProcessEnvRecord,
  platform: NodeJS.Platform = process.platform,
): TakenEnv {
  // Windows names are case-insensitive, and a copy of process.env no longer is.
  const fold = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
  const entries = Object.entries(env);
  const list = entries.find(([key]) => fold(key) === LIST_KEY)?.[1] ?? "";
  const names = new Set(
    list
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(fold),
  );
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
  return { taken, unmatched: [...names].filter((name) => !(name in taken)) };
}

/**
 * Call in the daemon worker before anything copies its environment or starts a process. Returns
 * the entries of the list that match no variable: a misspelled name protects nothing.
 */
export function holdPrivateEnv(): string[] {
  const { taken, unmatched } = takePrivateEnv(process.env);
  held = taken;
  return unmatched;
}

/** The environment the daemon was started with. Never hand it to a child process. */
export function daemonEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ...held };
}

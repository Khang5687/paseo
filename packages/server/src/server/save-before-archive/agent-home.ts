import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { findExecutable } from "../../executable-resolution/executable-resolution.js";
import { execCommand } from "../../utils/spawn.js";

/**
 * Where the daemon looks for the agent-home CLI (the owner's cross-agent setup, which owns the
 * chat-retire rules). `PASEO_AGENT_HOME_BIN` first (tests point it at a fake), then PATH, then the
 * two places agent-home installs itself: a service's PATH need not hold `~/.local/bin`.
 */
export async function findAgentHome(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const candidates = [
    env.PASEO_AGENT_HOME_BIN,
    "agent-home",
    env.AGENT_HOME ? path.join(env.AGENT_HOME, "bin", "agent-home") : undefined,
    path.join(homedir(), ".local", "bin", "agent-home"),
    path.join(homedir(), "git", "agent-home", "bin", "agent-home"),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const found = await findExecutable(candidate, { probe: false });
    if (found) return found;
  }
  return null;
}

export const AGENT_HOME_MISSING = "agent-home is not installed on this host, so nothing was saved";

/** An agent-home command that failed, told by the first line it wrote to stderr. */
class AgentHomeError extends Error {
  readonly stderr: string;

  constructor(command: string, cause: unknown) {
    const stderr =
      cause && typeof cause === "object" && "stderr" in cause ? String(cause.stderr).trim() : "";
    let detail = cause instanceof Error ? cause.message : String(cause);
    if (stderr) detail = stderr.split("\n")[0];
    super(`agent-home ${command} failed: ${detail}`, { cause });
    this.stderr = stderr;
  }
}

/** agent-home asks this daemon for the chats, so the child gets this daemon's home. */
async function runAgentHome(
  args: string[],
  options: { paseoHome: string; timeout: number; signal?: AbortSignal },
): Promise<string> {
  const { paseoHome, signal, timeout } = options;
  const bin = await findAgentHome();
  if (!bin) throw new Error(AGENT_HOME_MISSING);
  try {
    const { stdout } = await execCommand(bin, args, {
      envOverlay: { PASEO_HOME: paseoHome },
      signal,
      timeout,
    });
    return String(stdout).trim();
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    throw new AgentHomeError(args.slice(0, 2).join(" "), error);
  }
}

/** `agent-home retire check <id>`: one line, `sure` or `needs-reader: <why>`. No model runs. */
export function runRetireCheck(input: {
  agentId: string;
  paseoHome: string;
  signal: AbortSignal;
}): Promise<string> {
  const { agentId, paseoHome, signal } = input;
  return runAgentHome(["retire", "check", agentId], { paseoHome, signal, timeout: 120_000 });
}

const HandoverCheckSchema = z.object({
  open: z.boolean(),
  items: z.array(z.object({ kind: z.string().optional(), text: z.string() })).default([]),
  suggest: z.array(z.object({ id: z.string(), title: z.string(), why: z.string() })).default([]),
});
export type HandoverCheck = z.infer<typeof HandoverCheckSchema>;

// `stage` stays a plain string: a stage this daemon does not know counts as still going.
const HandoverStatusSchema = z.object({ stage: z.string(), why: z.string().nullish() });
export type HandoverStatus = z.infer<typeof HandoverStatusSchema>;

/** `agent-home handover`: moves a main agent's open work to another chat. */
export interface HandoverCli {
  /** What the chat leaves open and who could take it; null when agent-home has no `handover`. */
  check(agentId: string): Promise<HandoverCheck | null>;
  /** Starts the handover in the background; at its end agent-home leaves the chat open. */
  start(agentId: string, to: string): Promise<HandoverStatus>;
  status(agentId: string): Promise<HandoverStatus>;
  /** Drops a handover that has not moved anything yet; rejects once it has. */
  cancel(agentId: string): Promise<void>;
}

export function createHandoverCli(paseoHome: string): HandoverCli {
  const run = (args: string[], timeout: number) =>
    runAgentHome(["handover", ...args], { paseoHome, timeout });
  return {
    check: async (agentId) => {
      let stdout: string;
      try {
        stdout = await run(["check", agentId, "--json"], 20_000);
      } catch (error) {
        if (error instanceof AgentHomeError && /unknown command: handover\b/.test(error.stderr)) {
          return null;
        }
        throw error;
      }
      return HandoverCheckSchema.parse(JSON.parse(stdout));
    },
    start: async (agentId, to) =>
      HandoverStatusSchema.parse(
        JSON.parse(await run(["start", agentId, "--to", to, "--no-archive", "--json"], 60_000)),
      ),
    status: async (agentId) =>
      HandoverStatusSchema.parse(JSON.parse(await run(["status", agentId, "--json"], 30_000))),
    cancel: async (agentId) => {
      await run(["cancel", agentId], 30_000);
    },
  };
}

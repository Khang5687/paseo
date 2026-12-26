import { homedir } from "node:os";
import path from "node:path";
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

/**
 * `agent-home retire check <id>`: one line, `sure` or `needs-reader: <why>`. No model runs. The
 * check asks this daemon for the chat, so the child gets this daemon's home.
 */
export async function runRetireCheck(input: {
  agentId: string;
  paseoHome: string;
  signal: AbortSignal;
}): Promise<string> {
  const bin = await findAgentHome();
  if (!bin) throw new Error(AGENT_HOME_MISSING);
  try {
    const { stdout } = await execCommand(bin, ["retire", "check", input.agentId], {
      envOverlay: { PASEO_HOME: input.paseoHome },
      signal: input.signal,
      timeout: 120_000,
    });
    return String(stdout).trim();
  } catch (error) {
    if (input.signal.aborted) throw input.signal.reason;
    const stderr =
      error && typeof error === "object" && "stderr" in error ? String(error.stderr).trim() : "";
    let detail = error instanceof Error ? error.message : String(error);
    if (stderr) detail = stderr.split("\n")[0];
    throw new Error(`agent-home retire check failed: ${detail}`, { cause: error });
  }
}

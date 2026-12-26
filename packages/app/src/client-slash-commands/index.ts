import type { Agent } from "@/stores/session-store";
import type { WorkspaceDraftTabSetup } from "@/workspace-tabs/model";

export type ClientSlashCommandKind =
  | "archive-agent"
  | "replace-agent-with-draft"
  | "fork-agent"
  | "side-topic";
export type ClientSlashCommandExecution = "immediate" | "insert";

export interface ClientSlashCommand {
  name: string;
  aliases: readonly string[];
  description: string;
  descriptionKey:
    | "composer.clientCommands.archiveAgent"
    | "composer.clientCommands.freshDraft"
    | "composer.clientCommands.forkAgent"
    | "composer.clientCommands.btw";
  argumentHint: string;
  kind: ClientSlashCommandKind;
  execution: ClientSlashCommandExecution;
  /** Only offered and runnable when the host reports `server_info.features.agentFork`. */
  requiresAgentFork?: boolean;
  /** Takes the rest of the line as its argument (`/btw why is this slow?`). */
  takesArgument?: boolean;
}

export const CLIENT_SLASH_COMMANDS: readonly ClientSlashCommand[] = [
  {
    name: "exit",
    aliases: ["quit", "q"],
    description: "Archive the current agent",
    descriptionKey: "composer.clientCommands.archiveAgent",
    argumentHint: "",
    kind: "archive-agent",
    execution: "immediate",
  },
  {
    name: "clear",
    aliases: ["new"],
    description: "Archive this agent and start a fresh draft",
    descriptionKey: "composer.clientCommands.freshDraft",
    argumentHint: "",
    kind: "replace-agent-with-draft",
    execution: "immediate",
  },
  {
    name: "fork",
    aliases: [],
    description: "Fork this chat into a new tab",
    descriptionKey: "composer.clientCommands.forkAgent",
    argumentHint: "",
    kind: "fork-agent",
    execution: "immediate",
    requiresAgentFork: true,
  },
  {
    name: "btw",
    aliases: [],
    description: "Ask a side question without stopping the agent",
    descriptionKey: "composer.clientCommands.btw",
    argumentHint: "[question]",
    kind: "side-topic",
    execution: "immediate",
    takesArgument: true,
  },
];

const COMMAND_BY_NAME = new Map<string, ClientSlashCommand>();
for (const command of CLIENT_SLASH_COMMANDS) {
  COMMAND_BY_NAME.set(command.name, command);
  for (const alias of command.aliases) {
    COMMAND_BY_NAME.set(alias, command);
  }
}

export function isClientSlashCommandAvailable(
  command: ClientSlashCommand,
  host: { supportsAgentFork: boolean },
): boolean {
  return !command.requiresAgentFork || host.supportsAgentFork;
}

export function resolveClientSlashCommand(input: {
  text: string;
  hasAttachments: boolean;
  supportsAgentFork: boolean;
}): ClientSlashCommand | null {
  if (input.hasAttachments) {
    return null;
  }

  const trimmed = input.text.trim();
  if (!trimmed.startsWith("/")) {
    return null;
  }

  const [commandName = "", ...rest] = trimmed.slice(1).split(/\s+/);
  if (!commandName) {
    return null;
  }

  const command = COMMAND_BY_NAME.get(commandName) ?? null;
  if (!command || (rest.length > 0 && !command.takesArgument)) return null;
  return isClientSlashCommandAvailable(command, input) ? command : null;
}

/** The text after a client command's name: the question of `/btw why is this slow?`. */
export function clientSlashCommandArgument(text: string): string {
  return text.trim().replace(/^\/\S+\s*/, "");
}

export function buildDraftAgentSetup(agent: Agent): WorkspaceDraftTabSetup {
  return {
    provider: agent.provider,
    cwd: agent.cwd,
    modeId: agent.currentModeId ?? agent.runtimeInfo?.modeId ?? null,
    model: agent.model ?? agent.runtimeInfo?.model ?? null,
    thinkingOptionId: agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? null,
    providerOptions: { ...agent.options },
  };
}

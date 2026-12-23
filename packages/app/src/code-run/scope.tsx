import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { ComposerEditingSession } from "@/composer/editing-session";

/**
 * Where a chat message's commands run: the agent's host and workspace. A fence can name
 * another host and folder in its info string (```` ```bash host=mac cwd=~/src ````); the host
 * is a host label (case and spaces ignored) or serverId, and the folder defaults to that
 * host's home. See `target.ts`.
 */
export interface CodeRunScope {
  serverId: string;
  agentId: string;
  workspaceId: string;
  cwd: string;
  /** Identifies the message, so the same command in two replies keeps two runs. */
  messageKey: string;
  /** Shows a run's terminal as a tab of its workspace, on the host the run lives on. */
  openTerminal: (input: { serverId: string; workspaceId: string; terminalId: string }) => void;
}

const ScopeContext = createContext<CodeRunScope | null>(null);
const ComposerContext = createContext<ComposerEditingSession | null>(null);

/** Shell fences under this provider get a Run button. Without it they render as plain code. */
export function CodeRunScopeProvider({
  serverId,
  agentId,
  workspaceId,
  cwd,
  messageKey,
  openTerminal,
  children,
}: CodeRunScope & { children: ReactNode }) {
  const scope = useMemo(
    () => ({ serverId, agentId, workspaceId, cwd, messageKey, openTerminal }),
    [serverId, agentId, workspaceId, cwd, messageKey, openTerminal],
  );
  return <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>;
}

export function useCodeRunScope(): CodeRunScope | null {
  return useContext(ScopeContext);
}

/** Lets a finished run hand its output to the chat's next message. Null: the chat has no composer. */
export function CodeRunComposerProvider({
  editingSession,
  children,
}: {
  editingSession: ComposerEditingSession | null;
  children: ReactNode;
}) {
  return <ComposerContext.Provider value={editingSession}>{children}</ComposerContext.Provider>;
}

export function useCodeRunComposer(): ComposerEditingSession | null {
  return useContext(ComposerContext);
}

/** `serverId` is the host the run lives on, which a fence's `host=` can make another host. */
export function codeRunKey(
  serverId: string,
  scope: Pick<CodeRunScope, "agentId" | "messageKey">,
  codeHash: string,
): string {
  return [serverId, scope.agentId, scope.messageKey, codeHash].join("\u0000");
}

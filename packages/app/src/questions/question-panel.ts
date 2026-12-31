import { useLayoutEffect } from "react";

/** A chat's questions bar on the screen, whose panel can open at one card. */
interface QuestionPanel {
  serverId: string;
  agentId: string;
  /** Its pane is the one he is in. */
  isInteractive: boolean;
  openAt(questionId: string): void;
}

const panels = new Set<QuestionPanel>();

/**
 * Opens the chat's questions panel at a card. The same chat can stand in two panes, and in a
 * workspace that is out of sight. A chat without a bar (Board, a plugin's) opens nothing.
 */
export function openQuestionPanelAt(
  { serverId, agentId }: { serverId: string; agentId: string },
  questionId: string,
): void {
  for (const panel of panels) {
    if (!panel.isInteractive || panel.serverId !== serverId || panel.agentId !== agentId) continue;
    panel.openAt(questionId);
    return;
  }
}

/** Makes the chat's panel reachable while its bar is on the screen. */
export function useQuestionPanel({
  serverId,
  agentId,
  isInteractive,
  openAt,
}: QuestionPanel): void {
  useLayoutEffect(() => {
    const panel = { serverId, agentId, isInteractive, openAt };
    panels.add(panel);
    return () => {
      panels.delete(panel);
    };
  }, [agentId, isInteractive, openAt, serverId]);
}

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

/** Opens the chat's questions panel at a card. The same chat can stand in two panes. */
export function openQuestionPanelAt(
  { serverId, agentId }: { serverId: string; agentId: string },
  questionId: string,
): void {
  const here = [...panels].filter(
    (panel) => panel.serverId === serverId && panel.agentId === agentId,
  );
  (here.find((panel) => panel.isInteractive) ?? here[0])?.openAt(questionId);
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

import { memo } from "react";
import type { ActivePromptSource, ChatOutlinePrompt } from "./model";
import { OwnMessages, type OwnMessagesProps } from "./own-messages";
import { ChatOutlineRail } from "./rail";

/** The desktop's lines where the pane keeps a gutter for them, and "Your messages" on every pane. */
export const ChatOutline = memo(function ChatOutline({
  inset,
  prompts,
  activePrompt,
  hasOlder,
  hasNewer,
  ...own
}: Omit<OwnMessagesProps, "hasRail" | "hasBothEnds"> & {
  inset: number;
  prompts: ChatOutlinePrompt[];
  activePrompt: ActivePromptSource;
  hasOlder: boolean;
  hasNewer: boolean;
}) {
  return (
    <>
      {inset > 0 && prompts.length >= 2 ? (
        <ChatOutlineRail
          prompts={prompts}
          activePrompt={activePrompt}
          onJumpToPrompt={own.onJump}
        />
      ) : null}
      <OwnMessages {...own} hasRail={inset > 0} hasBothEnds={!hasOlder && !hasNewer} />
    </>
  );
});

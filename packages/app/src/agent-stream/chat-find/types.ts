import type { ReactNode, RefObject } from "react";
import type { StreamItem } from "@/types/stream";
import type { StreamViewportHandle } from "../strategy";

export interface MountedMessageIds {
  has(messageId: string): boolean;
}
export interface ChatFindProps {
  agentId: string;
  serverId: string;
  epoch: string | null;
  /** The sequence number of the latest rewind applied to this history, if any. */
  rewindSeq: number | null;
  items: StreamItem[];
  viewportRef: RefObject<StreamViewportHandle | null>;
  revealLoadedMessage(messageId: string): boolean;
  visibleMessageIds: MountedMessageIds;
  children: ReactNode;
}
/**
 * Words a search result jumped to, marked in their message until the mark fades. Native only:
 * web marks the rendered text with a CSS highlight instead.
 */
export interface ChatFindMark {
  text: string;
  /** 1 while the mark holds, down to 0 as it fades. */
  opacity: number;
}
export interface ChatFindExpansionProps {
  messageId: string;
  children(renderFullContent: boolean, mark: ChatFindMark | null): ReactNode;
}

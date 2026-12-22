import { create } from "zustand";

/**
 * The mark-up open right now, and the chats waiting for a Show me picture. Nothing here is kept
 * across a restart: an open editor closes with the app, and a Show me answered after a restart
 * still shows its picture in the chat, it only does not open by itself.
 */

export interface MarkUpRequest {
  id: number;
  serverId: string;
  agentId: string;
  /** The picture to mark: a file, https or data URL. */
  uri: string;
  /** Heading over the picture in the editor. */
  title: string;
  /** The picture stage it was opened on (`PictureStage`); null opens it over the window. */
  stage: string | null;
}

interface MarkUpSessionState {
  request: MarkUpRequest | null;
  /** When Show me asked each chat, by `chatKey`. */
  showMeAskedAt: Record<string, number>;
}

export const useMarkUpSession = create<MarkUpSessionState>()(() => ({
  request: null,
  showMeAskedAt: {},
}));

let nextRequestId = 1;

export function chatKey(serverId: string, agentId: string): string {
  return `${serverId}\u0000${agentId}`;
}

export function openMarkUp(request: Omit<MarkUpRequest, "id">): void {
  useMarkUpSession.setState({ request: { ...request, id: nextRequestId++ } });
}

export function closeMarkUp(id: number): void {
  useMarkUpSession.setState((state) => (state.request?.id === id ? { request: null } : state));
}

export function noteShowMeAsked(serverId: string, agentId: string, at: number): void {
  useMarkUpSession.setState((state) => ({
    showMeAskedAt: { ...state.showMeAskedAt, [chatKey(serverId, agentId)]: at },
  }));
}

export function forgetShowMe(serverId: string, agentId: string): void {
  useMarkUpSession.setState((state) => {
    const key = chatKey(serverId, agentId);
    if (!(key in state.showMeAskedAt)) return state;
    const { [key]: _done, ...rest } = state.showMeAskedAt;
    return { showMeAskedAt: rest };
  });
}

/**
 * Takes the chat's waiting Show me when a picture posted at `postedAt` answers it: posted after the
 * ask. True once; the picture then opens in the editor.
 */
export function claimShowMe(serverId: string, agentId: string, postedAt: number): boolean {
  const askedAt = useMarkUpSession.getState().showMeAskedAt[chatKey(serverId, agentId)];
  if (askedAt === undefined || postedAt < askedAt) return false;
  forgetShowMe(serverId, agentId);
  return true;
}

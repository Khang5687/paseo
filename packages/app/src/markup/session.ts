import { create } from "zustand";
import { isEdited, startHistory, type EditHistory } from "@/composer/photo-editor/model";

/**
 * The mark-up open right now, the chats waiting for a Show me picture, and the drawings left unsent
 * on the board's pad. Nothing here is kept across a restart: an open editor closes with the app,
 * and a Show me answered after a restart still shows its picture in the chat, it only does not open
 * by itself.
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

/** What the pad draws on: the first picture of the agent's reply, or a white page. */
export type PadPage = "picture" | "blank";

/** The unsent drawings of one chat's pad. */
export interface PadDraft {
  /** The page the pad opens on. */
  page: PadPage;
  drawings: Partial<Record<PadPage, EditHistory>>;
}

/** The chat the pad sends to, and the reply its picture is in. */
export interface PadSource {
  serverId: string;
  agentId: string;
  reply: string;
}

interface MarkUpSessionState {
  request: MarkUpRequest | null;
  /** When Show me asked each chat, by `chatKey`. */
  showMeAskedAt: Record<string, number>;
  /** By `chatKey`, with the reply the picture's drawing belongs to. */
  padDrafts: Record<string, PadDraft & { reply: string }>;
}

export const useMarkUpSession = create<MarkUpSessionState>()(() => ({
  request: null,
  showMeAskedAt: {},
  padDrafts: {},
}));

const NO_DRAFT: PadDraft = { page: "picture", drawings: {} };

/** What waits on a chat's pad. A new reply has a new picture, so only the white page carries over. */
export function readPadDraft({ serverId, agentId, reply }: PadSource): PadDraft {
  const draft = useMarkUpSession.getState().padDrafts[chatKey(serverId, agentId)];
  if (!draft) return NO_DRAFT;
  if (draft.reply === reply) return draft;
  const { blank } = draft.drawings;
  return blank ? { page: "blank", drawings: { blank } } : NO_DRAFT;
}

/** Keeps the drawing `page` was left with; one with nothing on it leaves nothing to come back to. */
export function keepPadDrawing(source: PadSource, page: PadPage, history: EditHistory): void {
  const drawings = { ...readPadDraft(source).drawings };
  if (isEdited(history.present)) drawings[page] = history;
  else delete drawings[page];
  const other: PadPage = page === "blank" ? "picture" : "blank";
  let opensOn: PadPage = "picture";
  if (drawings[page]) opensOn = page;
  else if (drawings[other]) opensOn = other;
  const key = chatKey(source.serverId, source.agentId);
  useMarkUpSession.setState((state) => {
    const { [key]: _old, ...padDrafts } = state.padDrafts;
    if (drawings.picture || drawings.blank) {
      padDrafts[key] = { reply: source.reply, page: opensOn, drawings };
    }
    return { padDrafts };
  });
}

/** The page's drawing was sent. */
export function forgetPadDrawing(source: PadSource, page: PadPage): void {
  keepPadDrawing(source, page, startHistory());
}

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

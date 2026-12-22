import equal from "fast-deep-equal";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { WorkingChat } from "@/control-board/model";
import { usePluginNeedsYouCount } from "@/plugins/needs-you-items";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import {
  countNeedsYouChats,
  listHeldQuestionChats,
  listNeedsYouChats,
  listOwnerTodos,
  type HeldQuestionsChat,
  type NeedsYouChat,
  type OwnerTodoRow,
} from "./model";
import { listChatsAtWork } from "./watch-column/model";

interface HostSessions {
  sessions: Record<string, SessionState>;
}

const selectNeedsYouChats = ({ sessions }: HostSessions) => listNeedsYouChats(sessions);
const selectHeldQuestionChats = ({ sessions }: HostSessions) => listHeldQuestionChats(sessions);
const selectOwnerTodos = ({ sessions }: HostSessions) => listOwnerTodos(sessions);
const selectWorkingChats = ({ sessions }: HostSessions) => listChatsAtWork(sessions);

/** The rail's Needs you number: waiting chats on every host, plus what plugins count. */
export function useNeedsYouCount(): number {
  const chats = useSessionStore((state) => countNeedsYouChats(state.sessions));
  return chats + usePluginNeedsYouCount();
}

/**
 * Every waiting chat, oldest first. The list keeps its identity until a waiting chat changes, so
 * a chat streaming beside the Watch column does not render it.
 */
export function useNeedsYouChats(): NeedsYouChat[] {
  return useStoreWithEqualityFn(useSessionStore, selectNeedsYouChats, equal);
}

/** Chats whose agents hold questions for later; the page's gray lines. */
export function useHeldQuestionChats(): HeldQuestionsChat[] {
  return useStoreWithEqualityFn(useSessionStore, selectHeldQuestionChats, equal);
}

/** The owner's to-dos from every chat; the page's "Your to-dos" part. */
export function useOwnerTodos(): OwnerTodoRow[] {
  return useStoreWithEqualityFn(useSessionStore, selectOwnerTodos, equal);
}

/** Every chat at work, on every host. */
export function useWorkingChats(): WorkingChat[] {
  return useStoreWithEqualityFn(useSessionStore, selectWorkingChats, equal);
}

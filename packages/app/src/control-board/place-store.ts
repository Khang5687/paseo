import { create } from "zustand";
import type { BoardChatTarget } from "./chat-side";
import type { ClosedQuestion } from "./closed-question";
import type { SentQuestions } from "./model";
import type { WideTab } from "./wide/model";

// Where the owner is on the board (docs/control-board.md, "One way back"). The board screen
// renders nothing while another screen sits on top of it, so everything it must keep across a
// chat, a log, the project page or New chat lives here instead of in component state: the chat in
// focus, what the big area shows, the scroll places, what a SEND just sent and the replies waiting
// for SEND. Half answers live in the shared answer store already. Kept in memory only: a fresh
// start of the app opens the board on the oldest waiting chat.

/** What the big area shows. */
export type BoardView =
  | { kind: "round" }
  | { kind: "review" }
  | { kind: "ready"; filter: ReadyFilter }
  | { kind: "project"; viewKey: string }
  | { kind: "todo"; key: string; label: string }
  | { kind: "script"; key: string }
  | { kind: "markup"; pad: BoardPad };

/** A READY chat's picture on the mark-up pad, and where Send to agent sends it. */
export interface BoardPad {
  serverId: string;
  agentId: string;
  /** The chat's title, for "Mark up · to <chat>" and "Sent to <chat>". */
  title: string;
  /** The agent's last reply; its first picture opens on the pad. */
  reply: string;
}

export type ReadyFilter = "all" | "failed" | "finished";

/** A reply typed on a READY row; it goes out with the next SEND. */
export interface BoardReply {
  /** The chat's key, `serverId:workspaceId`. */
  key: string;
  serverId: string;
  workspaceId: string;
  agentId: string;
  projectName: string | null;
  title: string;
  text: string;
}

/** The last SEND did not reach a chat: what it would have sent, and why not. */
export interface SendFailure {
  /** The answered questions (`questionKey`), still answered; none for a READY row's reply. */
  questions: readonly string[];
  /** The error's own words; null when it had none. */
  reason: string | null;
}

/** The question whose answer box has the cursor, and the words in it. */
export interface TypedIn {
  key: string;
  words: string;
}

/** What the wide board's answer box shows of one chat; another chat starts at its first open ask. */
export interface DockPlace {
  chatKey: string;
  /** The ask he picked; null for the first one open. */
  ask: string | null;
  /** `message`: the chat's own composer. `read`: one line, so the chat has the room. */
  mode: "ask" | "message" | "read";
}

interface BoardPlaceState {
  focusKey: string | null;
  view: BoardView;
  /** The chat beside the question: open until the owner closes it, whatever chat is in focus. */
  chatOpen: boolean;
  /** The chat it showed last, kept so it stays when that chat stops waiting. */
  chatShown: BoardChatTarget | null;
  /** Where Close goes back to: the list the chat was opened from. */
  chatReturn: BoardView;
  /** Phone: the question is pulled up over the chat. */
  questionUp: boolean;
  /** The chat (`serverId:workspaceId`) the board last left for: its header offers the way back. */
  leftFor: string | null;
  /** Questions the last SEND answered, hidden until the host closes them and ends the waiting. */
  sent: SentQuestions;
  /** Scroll offsets by scroll area ("page", "ready", "project:<viewKey>", ...). */
  scroll: Record<string, number>;
  /** READY rows opened to their whole last reply, and rows with the reply box open. */
  expanded: ReadonlySet<string>;
  replying: ReadonlySet<string>;
  replies: Record<string, BoardReply>;
  /** Chats the last SEND did not reach, by chat key; the next SEND starts clean. */
  sendFailures: Record<string, SendFailure>;
  typedIn: TypedIn | null;
  /** Questions that closed while he typed in them; each stays until he closes its card. */
  closedQuestions: readonly ClosedQuestion[];
  /** Wide board: the list he looks at, and the group of old asks he opened. */
  tab: WideTab;
  olderOpen: boolean;
  /** Wide board: the street over the whole right side. */
  bigStreet: boolean;
  dock: DockPlace | null;
}

const ROUND: BoardView = { kind: "round" };

function initialPlace(): BoardPlaceState {
  return {
    focusKey: null,
    view: ROUND,
    chatOpen: false,
    chatShown: null,
    chatReturn: ROUND,
    questionUp: false,
    leftFor: null,
    sent: new Map(),
    scroll: {},
    expanded: new Set(),
    replying: new Set(),
    replies: {},
    sendFailures: {},
    typedIn: null,
    closedQuestions: [],
    tab: "need",
    olderOpen: false,
    bigStreet: false,
    dock: null,
  };
}

export const useBoardPlace = create<BoardPlaceState>(initialPlace);

export function resetBoardPlace(): void {
  useBoardPlace.setState(initialPlace());
}

export function setBoardView(view: BoardView): void {
  useBoardPlace.setState({ view, bigStreet: false });
}

export function showRound(): void {
  useBoardPlace.setState({ view: ROUND });
}

/** Brings a waiting chat into the big area; an open chat side goes along. */
export function focusBoardChat(key: string | null): void {
  useBoardPlace.setState({
    focusKey: key,
    view: ROUND,
    chatShown: null,
    chatReturn: ROUND,
    tab: "need",
    bigStreet: false,
    dock: null,
  });
}

/** Opens the chat of the question in focus beside it. */
export function openFocusedChat(target: BoardChatTarget): void {
  useBoardPlace.setState({
    focusKey: target.key,
    view: ROUND,
    chatOpen: true,
    chatShown: target,
    chatReturn: ROUND,
    questionUp: false,
  });
}

/**
 * Opens a chat from a list (READY). The pick in the round stays: Close goes back to the list. `ask`
 * is what the wide board's answer box starts on.
 */
export function openListedChat(
  target: BoardChatTarget,
  { tab, ask = null }: { tab?: WideTab; ask?: string | null } = {},
): void {
  useBoardPlace.setState((state) => ({
    view: ROUND,
    chatOpen: true,
    chatShown: target,
    chatReturn: state.view,
    questionUp: false,
    tab: tab ?? state.tab,
    bigStreet: false,
    dock: ask === null ? null : { chatKey: target.key, ask, mode: "ask" },
  }));
}

export function closeBoardChat(): void {
  useBoardPlace.setState((state) => ({
    view: state.chatReturn,
    chatOpen: false,
    chatShown: null,
    chatReturn: ROUND,
    questionUp: false,
  }));
}

/** The chat side moved to the chat in focus: that chat is now the pick, so nothing moves it. */
export function followBoardChat(target: BoardChatTarget): void {
  useBoardPlace.setState({ focusKey: target.key, chatShown: target });
}

/** A SEND answered the chat shown: both sides go on to the oldest chat that still waits. */
export function releaseBoardChat(): void {
  useBoardPlace.setState({ focusKey: null, chatShown: null });
}

export function setWideTab(tab: WideTab): void {
  useBoardPlace.setState({ tab });
}

export function setOlderOpen(olderOpen: boolean): void {
  useBoardPlace.setState({ olderOpen });
}

export function setBigStreet(bigStreet: boolean): void {
  useBoardPlace.setState({ bigStreet });
}

export function setDock(dock: DockPlace | null): void {
  useBoardPlace.setState({ dock });
}

export function leaveBoardFor(chatKey: string | null): void {
  useBoardPlace.setState({ leftFor: chatKey });
}

export function setQuestionUp(questionUp: boolean): void {
  useBoardPlace.setState({ questionUp });
}

export function setBoardSent(sent: SentQuestions): void {
  useBoardPlace.setState({ sent });
}

export function setSendFailures(sendFailures: Record<string, SendFailure>): void {
  useBoardPlace.setState({ sendFailures });
}

export function setTypedIn(typedIn: TypedIn): void {
  useBoardPlace.setState({ typedIn });
}

/** The box let go of the cursor, or it is gone. The next box can have taken it already. */
export function clearTypedIn(key: string): void {
  useBoardPlace.setState((state) => (state.typedIn?.key === key ? { typedIn: null } : state));
}

export function addClosedQuestion(closed: ClosedQuestion): void {
  useBoardPlace.setState((state) => ({ closedQuestions: [...state.closedQuestions, closed] }));
}

export function setClosedQuestionWords(key: string, words: string): void {
  useBoardPlace.setState((state) => ({
    closedQuestions: state.closedQuestions.map((entry) =>
      entry.key === key ? { ...entry, words } : entry,
    ),
  }));
}

export function dropClosedQuestion(key: string): void {
  useBoardPlace.setState((state) => ({
    closedQuestions: state.closedQuestions.filter((entry) => entry.key !== key),
  }));
}

export function rememberBoardScroll(area: string, y: number): void {
  const { scroll } = useBoardPlace.getState();
  if (scroll[area] === y) return;
  useBoardPlace.setState({ scroll: { ...scroll, [area]: y } });
}

function toggled(set: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> {
  if (set.has(key) === on) return set;
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

export function setReadyExpanded(key: string, on: boolean): void {
  useBoardPlace.setState((state) => ({ expanded: toggled(state.expanded, key, on) }));
}

export function setReplying(key: string, on: boolean): void {
  useBoardPlace.setState((state) => ({ replying: toggled(state.replying, key, on) }));
}

/** Saves a reply's words; blank words take the reply out. */
export function saveBoardReply(reply: BoardReply): void {
  useBoardPlace.setState((state) => {
    const replies = { ...state.replies };
    if (reply.text.trim().length > 0) replies[reply.key] = reply;
    else delete replies[reply.key];
    return { replies };
  });
}

export function takeOutBoardReply(key: string): void {
  useBoardPlace.setState((state) => {
    if (!state.replies[key]) return state;
    const replies = { ...state.replies };
    delete replies[key];
    return { replies };
  });
}

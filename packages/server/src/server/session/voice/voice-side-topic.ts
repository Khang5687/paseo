import { scoreGoToTarget } from "@getpaseo/protocol/voice/chat-match";
import type { VoiceChat, VoiceChatProject } from "@getpaseo/protocol/voice/chat-directory";
import type { SideTopicsService } from "../../side-topics/side-topics-service.js";
import { parseSideHelperCall } from "./voice-side-helper.js";

/** "and…" or "what about…" this long after a side answer follows up in the same topic. */
export const SIDE_TOPIC_FOLLOW_UP_MS = 2 * 60_000;
/** A side copy's first answer reads the whole chat, so it gets far longer than the side helper. */
export const SIDE_TOPIC_TIMEOUT_MS = 120_000;
/** Spoken answers stop near this length; the rest stays in the By the way panel. */
export const SIDE_TOPIC_SPEECH_CHARS = 600;

export const SIDE_TOPIC_NEW_SPEECH = "Okay, a new question. Go ahead.";
export const SIDE_TOPIC_SLOW_SPEECH = "Still thinking. The answer will be in By the way.";
export const SIDE_TOPIC_MORE_SPEECH = "The rest is in By the way.";

/** The side topic voice last asked, and its follow-up window. */
export interface VoiceSideTopicThread {
  agentId: string;
  topicId: string;
  until: number;
  /** "new question" was said alone: the next words start a fresh topic in this chat. */
  awaitingQuestion: boolean;
}

/** Words that name the chat voice is on: "ask this chat why…". */
const CURRENT_CHAT_NAMES = new Set(["this chat", "this one", "here", "it"]);
/** The chat name is at most this many words. */
const MAX_NAME_WORDS = 6;

const WORD = /[\p{L}\p{N}'\u2019]+/gu;

/** The words after "ask" in "Paseo, ask <chat> <question>", or null for any other question. */
export function parseAskChat(question: string): string | null {
  const match = /^\s*ask\s+(.+)$/isu.exec(question);
  return match ? match[1].trim() : null;
}

export interface AskChatTarget {
  chat: VoiceChat;
  question: string;
}

/**
 * Splits "fitup food scan why is it slow" into the chat it names and the question. A comma or
 * colon after the name ends it; otherwise every split of up to six name words is scored like a
 * go-to target and the best wins, the longer name on a tie. A project named alone means its
 * newest chat. null when no split names a chat with a question left over.
 */
export function resolveAskChat(
  words: string,
  directory: VoiceChatProject[],
  current: { projectId: string | null; chat: VoiceChat | null },
): AskChatTarget | null {
  const tokens = [...words.matchAll(WORD)];
  let best: { chat: VoiceChat; question: string; score: number; size: number } | null = null;
  for (let size = 1; size <= Math.min(MAX_NAME_WORDS, tokens.length - 1); size += 1) {
    const last = tokens[size - 1];
    const nameEnd = (last.index ?? 0) + last[0].length;
    const name = words.slice(0, nameEnd);
    const rest = words.slice(nameEnd);
    const question = rest.replace(/^[\s,:;.!?-]+/u, "").trim();
    if (!question) continue;
    const pause = /^\s*[,:;]/u.test(rest);
    const found = scoreChatName(name, directory, current);
    if (found && (!best || found.score >= best.score)) {
      best = { ...found, question, size };
    }
    // "ask fitup, why…": the name ends at the pause whatever scores later.
    if (pause) break;
  }
  if (!best) return null;
  // "ask food scan" with nothing after: the words are all a name, so nothing was asked.
  if (tokens.length <= MAX_NAME_WORDS) {
    const whole = scoreChatName(words, directory, current);
    if (whole && whole.score >= best.score) return null;
  }
  return { chat: best.chat, question: best.question };
}

function scoreChatName(
  name: string,
  directory: VoiceChatProject[],
  current: { projectId: string | null; chat: VoiceChat | null },
): { chat: VoiceChat; score: number } | null {
  const plain = name
    .toLowerCase()
    .replace(/^the\s+/u, "")
    .trim();
  if (current.chat && CURRENT_CHAT_NAMES.has(plain)) return { chat: current.chat, score: 1 };
  const found = scoreGoToTarget(name, directory, current.projectId);
  if (!found) return null;
  const chat = found.target.chat ?? newestChat(found.target.project.chats);
  return chat ? { chat, score: found.score } : null;
}

function newestChat(chats: VoiceChat[]): VoiceChat | null {
  let newest: VoiceChat | null = null;
  for (const chat of chats) {
    if (!newest || chat.lastActiveAt > newest.lastActiveAt) newest = chat;
  }
  return newest;
}

export type SideTopicFollowUp =
  /** "and the cache?", "what about the tests?": the same topic. */
  | { kind: "follow"; question: string }
  /** "new question, why…" or "new question" alone (the question comes next). */
  | { kind: "new"; question: string | null };

/** Reads a follow-up to the last spoken side answer, with or without "Paseo," first. */
export function parseSideTopicFollowUp(text: string): SideTopicFollowUp | null {
  const call = parseSideHelperCall(text);
  const words = (call?.kind === "question" ? call.question : text).trim();
  const fresh = /^new question\b[\s,.:;!?-]*(.*)$/isu.exec(words);
  if (fresh) return { kind: "new", question: fresh[1].trim() || null };
  if (/^(and|what about)\b/iu.test(words)) return { kind: "follow", question: words };
  return null;
}

/**
 * The part of a side answer to say out loud: whole paragraphs, then whole sentences, up to about
 * `SIDE_TOPIC_SPEECH_CHARS`, with a pointer to the panel when something was left out.
 */
export function sideTopicSpeech(answer: string): string {
  const text = answer.trim();
  if (text.length <= SIDE_TOPIC_SPEECH_CHARS) return text;
  let spoken = "";
  for (const sentence of text.split(/(?<=[.!?])\s+|\n{2,}/u)) {
    const next = spoken ? `${spoken} ${sentence}` : sentence;
    if (next.length > SIDE_TOPIC_SPEECH_CHARS && spoken) break;
    spoken = next;
    if (spoken.length > SIDE_TOPIC_SPEECH_CHARS) break;
  }
  return `${spoken.trim()} ${SIDE_TOPIC_MORE_SPEECH}`;
}

/**
 * Asks a side topic and waits for its answer. Aborting `signal` stops the wait only: the copy
 * still answers, and the answer lands in the By the way panel.
 */
export async function askVoiceSideTopic(
  service: Pick<SideTopicsService, "ask">,
  input: { agentId: string; topicId: string | null; question: string; signal: AbortSignal },
): Promise<{ topicId: string; answer: string | null }> {
  const { topic, answered } = await service.ask({
    agentId: input.agentId,
    ...(input.topicId ? { topicId: input.topicId } : {}),
    question: input.question,
  });
  const done = await untilAborted(answered, input.signal);
  const last = done?.entries.at(-1);
  return { topicId: topic.id, answer: last?.kind === "answer" ? last.text : null };
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  // The server's lib target has no Promise.withResolvers.
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

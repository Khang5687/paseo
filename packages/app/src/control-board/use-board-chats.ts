import { useEffect, useMemo, useRef } from "react";
import type { NeedsYouChat } from "@/needs-you/model";
import { useNeedsYouChats } from "@/needs-you/use-needs-you";
import { saveQuestionAnswer } from "@/questions/answer-store";
import { findClosedQuestion, isAskedAgain, keepClosedQuestions } from "./closed-question";
import { hideSentQuestions, listBoardQuestions } from "./model";
import {
  addClosedQuestion,
  dropClosedQuestion,
  setBoardSent,
  setSendFailures,
  useBoardPlace,
} from "./place-store";

/**
 * The chats in the round: the waiting ones less what a SEND just answered, plus a question that
 * closed while the owner typed in it.
 */
export function useBoardChats(): NeedsYouChat[] {
  const waiting = useNeedsYouChats();
  const sent = useBoardPlace((state) => state.sent);
  useForgetClosed(waiting, sent);
  const live = useMemo(() => hideSentQuestions(waiting, sent), [sent, waiting]);
  return useKeepTypedQuestion(live, sent);
}

/** What a SEND left behind goes once the host closes the question, so neither set grows. */
function useForgetClosed(waiting: readonly NeedsYouChat[], sent: ReadonlySet<string>): void {
  const failures = useBoardPlace((state) => state.sendFailures);
  useEffect(() => {
    const failed = Object.entries(failures);
    if (sent.size === 0 && failed.length === 0) return;
    const open = new Set(waiting.flatMap((chat) => listBoardQuestions(chat).map((q) => q.key)));
    const stillOpen = [...sent].filter((key) => open.has(key));
    if (stillOpen.length !== sent.size) setBoardSent(new Set(stillOpen));
    const stillFailed = failed.filter(
      ([, { questions }]) => questions.length === 0 || questions.some((key) => open.has(key)),
    );
    if (stillFailed.length !== failed.length) setSendFailures(Object.fromEntries(stillFailed));
  }, [failures, sent, waiting]);
}

function useKeepTypedQuestion(live: NeedsYouChat[], sent: ReadonlySet<string>): NeedsYouChat[] {
  const typedKey = useBoardPlace((state) => state.typedIn?.key ?? null);
  const kept = useBoardPlace((state) => state.closedQuestions);
  const shown = useRef<readonly NeedsYouChat[]>(live);
  // Found while rendering: one frame without its box would already move the cursor.
  const justClosed = useMemo(() => {
    const { typedIn } = useBoardPlace.getState();
    if (!typedIn || typedIn.key !== typedKey || sent.has(typedKey)) return null;
    if (kept.some((entry) => entry.key === typedKey)) return null;
    return findClosedQuestion({ chats: live, shown: shown.current, typedIn });
  }, [kept, live, sent, typedKey]);
  const chats = useMemo(
    () => keepClosedQuestions(live, justClosed ? [...kept, justClosed] : kept),
    [justClosed, kept, live],
  );
  useEffect(() => {
    shown.current = chats;
  }, [chats]);
  useEffect(() => {
    if (justClosed) addClosedQuestion(justClosed);
  }, [justClosed]);
  useEffect(() => {
    for (const entry of kept) {
      if (!isAskedAgain(live, entry)) continue;
      if (entry.words.trim()) {
        saveQuestionAnswer({
          serverId: entry.chat.serverId,
          agentId: entry.agentId,
          questionId: entry.question.id,
          answer: { pick: false, text: entry.words, files: [] },
        });
      }
      dropClosedQuestion(entry.key);
    }
  }, [kept, live]);
  return chats;
}

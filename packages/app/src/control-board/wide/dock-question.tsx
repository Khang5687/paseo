import type { ReactElement, ReactNode } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import type { AnswerFor } from "@/needs-you/model";
import type { BoardQuestion } from "../model";
import {
  ClosedNote,
  InMessageBox,
  OwnWordsField,
  PickNote,
  QuestionBody,
  SetKeys,
  TakePickKey,
  useQuestionAnswer,
  type QuestionAnswering,
} from "../question-card";
import { DockAsk, dockText } from "./dock-frame";

/** One question in the answer box. Mount it with a key per question: each has its own words. */
export function QuestionDock({
  note,
  serverId,
  entry,
  answerFor,
  onEnter,
  onAnswered,
}: {
  note: ReactNode;
  serverId: string;
  entry: BoardQuestion;
  answerFor: AnswerFor;
  /** The cursor is in the box: the question stays, though his words count as its answer. */
  onEnter: () => void;
  onAnswered: () => void;
}): ReactElement {
  const { agentId, question } = entry;
  const answering = useQuestionAnswer({
    serverId,
    agentId,
    question,
    answer: answerFor(serverId, agentId, question),
    folds: false,
    onEnter,
    onAnswered,
  });
  const keys = (
    <>
      {answering.isInMessageBox ? <InMessageBox answering={answering} /> : null}
      {answering.isInMessageBox ? null : (
        <AnswerKeys answering={answering} hasPick={Boolean(question.pick)} />
      )}
    </>
  );
  return (
    <DockAsk note={note} keys={keys} keysWrap testID={answering.testId}>
      <Text style={dockText.title}>{stripMarkdownToText(question.title)}</Text>
      <QuestionBody text={question.body} />
      <ClosedNote answering={answering} />
      {question.pick ? <PickNote pick={question.pick} style={styles.pick} /> : null}
    </DockAsk>
  );
}

function AnswerKeys({
  answering,
  hasPick,
}: {
  answering: QuestionAnswering;
  hasPick: boolean;
}): ReactElement {
  return (
    <>
      {hasPick && !answering.closed ? <TakePickKey answering={answering} /> : null}
      <OwnWordsField answering={answering} style={styles.field} />
      <SetKeys answering={answering} />
    </>
  );
}

const styles = StyleSheet.create({
  field: {
    minHeight: 52,
  },
  pick: {
    marginTop: 2,
  },
});

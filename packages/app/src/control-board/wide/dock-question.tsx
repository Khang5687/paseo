import type { ReactElement, ReactNode } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import type { AnswerFor } from "@/needs-you/model";
import { Key } from "../keycap";
import type { BoardQuestion } from "../model";
import {
  ClosedNote,
  OwnWordsField,
  PickNote,
  QuestionBody,
  SetKeys,
  useQuestionAnswer,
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
  const { t } = useTranslation();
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
      {question.pick && !answering.closed ? (
        <Key
          label={t("board.takePick")}
          tone="lit"
          onPress={answering.takePick}
          testID={`${answering.testId}-pick`}
        />
      ) : null}
      <OwnWordsField answering={answering} placeholder={t("board.ownWords")} style={styles.field} />
      <SetKeys answering={answering} />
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

const styles = StyleSheet.create({
  field: {
    minHeight: 52,
  },
  pick: {
    marginTop: 2,
  },
});

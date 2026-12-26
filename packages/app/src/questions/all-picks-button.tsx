import { useCallback, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Keyboard } from "react-native";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { takePicks, type PickToTake } from "./take-picks";

/**
 * Takes every pick he has not answered himself; Send stays his. Shown when two or more questions
 * have a pick, and dark once there is none left to take, so the keys beside it hold still.
 */
export function AllPicksButton({
  questions,
  picks,
  testID,
}: {
  questions: readonly AgentOpenQuestion[];
  picks: readonly PickToTake[];
  testID: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const handlePress = useCallback(() => {
    // The box he types in may fold away; Android then gives its keyboard to the next box.
    Keyboard.dismiss();
    takePicks(picks);
  }, [picks]);
  if (questions.filter((question) => question.pick).length < 2) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={picks.length === 0}
      onPress={handlePress}
      testID={testID}
    >
      {t("board.allPicks")}
    </Button>
  );
}

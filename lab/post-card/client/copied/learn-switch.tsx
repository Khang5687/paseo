// "Learn from this": the words he changed are kept once they are out. Nothing here knows about chats, apps or posts.
import { SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { View } from "react-native";
import type { CardStyles } from "./styles";

/** Stands by the words about his change, and is no answer: the buttons of the card stay awake. */
export function LearnSwitch({ value, onChange, styles }: { value: boolean; onChange: (value: boolean) => Promise<boolean>; styles: CardStyles }) {
  /** What he just chose, until the host says the same. */
  const [asked, setAsked] = useState<boolean | null>(null);
  useEffect(() => setAsked(null), [value]);
  const choose = async (next: boolean) => {
    setAsked(next);
    if (!(await onChange(next))) setAsked(null);
  };
  return (
    <View style={styles.learn} testID="learn-switch">
      <SettingsSwitch label="Learn from this" value={asked ?? value} onValueChange={(next) => void choose(next)} />
    </View>
  );
}

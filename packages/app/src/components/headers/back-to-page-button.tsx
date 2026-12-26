import type { ReactElement } from "react";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";

/**
 * In a phone chat's header: back to the page that opened the chat. The header needs its width for
 * the chat's title, so the page's own icon stands in for its name.
 */
export function BackToPageButton({
  icon,
  label,
  onPress,
  testID,
}: {
  icon: ReactElement;
  label: string;
  onPress: () => void;
  testID: string;
}): ReactElement {
  return (
    <Button
      variant="secondary"
      size="sm"
      leftIcon={ArrowLeft}
      trailing={icon}
      onPress={onPress}
      style={styles.button}
      accessibilityLabel={label}
      testID={testID}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  // Two icons, so wider than the square of a one-icon button.
  button: {
    width: "auto",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
  },
}));

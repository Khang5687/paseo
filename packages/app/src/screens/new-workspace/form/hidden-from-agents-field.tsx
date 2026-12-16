import { useCallback, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import EyeOff from "lucide-react-native/icons/eye-off";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { Switch } from "@/components/ui/switch";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { useFieldTriggerStyle, type FieldTriggerVariant } from "./field-trigger";

const ThemedEyeOff = withUnistyles(EyeOff);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const EYE_OFF_ICON = <ThemedEyeOff size={ICON_SIZE.md} uniProps={mutedColorMapping} />;

/**
 * "Hidden from agents" on the New workspace form (docs/hidden-chats.md): the chat starts out of
 * every agent's sight. Off by default. The whole field toggles; the switch is the control a screen
 * reader finds. Compact: a full-width field with the hint under the label. Desktop: a badge.
 */
export function HiddenFromAgentsField({
  variant,
  value,
  onValueChange,
  disabled,
}: {
  variant: FieldTriggerVariant;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const style = useFieldTriggerStyle(variant, disabled);
  const toggle = useCallback(() => onValueChange(!value), [onValueChange, value]);
  const label = t("hiddenChats.newChatSwitch");
  const control = (
    <Switch
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      accessibilityLabel={label}
      testID="new-workspace-hidden-from-agents-switch"
    />
  );
  // The field is only a bigger tap target; the switch inside is the control assistive tech finds.
  return (
    <ComboboxTrigger
      chevron={null}
      block={variant === "field"}
      style={style}
      onPress={toggle}
      disabled={disabled}
      accessible={false}
      focusable={false}
      testID="new-workspace-hidden-from-agents"
    >
      <View style={styles.iconBox}>{EYE_OFF_ICON}</View>
      {variant === "field" ? (
        <View style={styles.fieldBody}>
          <Text style={styles.fieldValue} numberOfLines={1}>
            {label}
          </Text>
          <Text style={styles.fieldHint} numberOfLines={1}>
            {t("hiddenChats.newChatSwitchHint")}
          </Text>
        </View>
      ) : (
        <Text style={styles.badgeValue} numberOfLines={1}>
          {label}
        </Text>
      )}
      {control}
    </ComboboxTrigger>
  );
}

const styles = StyleSheet.create((theme) => ({
  iconBox: {
    width: theme.iconSize.md,
    height: theme.iconSize.md,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  fieldBody: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[0.5],
  },
  fieldValue: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  fieldHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  badgeValue: {
    minWidth: 0,
    flexShrink: 1,
    fontSize: theme.fontSize.base,
    color: theme.colors.foregroundMuted,
    marginRight: theme.spacing[1],
  },
}));

import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { openTodoCommands } from "@getpaseo/protocol/owner-todo-commands";
import { Button } from "@/components/ui/button";
import { bySizing, TOUCH_TARGET } from "@/components/ui/control-geometry";
import { FormTextInput } from "@/components/ui/form-field";
import { useToast } from "@/contexts/toast-context";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { useCurrentOverlayLayer } from "@/lib/overlay-root";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { OwnerTodoRow } from "./model";

const ESCAPE = ["Escape"] as const;

export interface TodoSkip {
  /** The item names a command, or did before he ran or skipped it, and its host can skip one. */
  available: boolean;
  /** "Skip C19, C20?" */
  title: string;
  /** The same for a screen reader on the button. */
  label: string;
  /** Why he may not want to run it, in the agent's words. */
  reasons: string[];
  open: boolean;
  sending: boolean;
  /** The host is not connected. */
  disabled: boolean;
  toggle: () => void;
  close: () => void;
  send: (reason?: string) => void;
}

/**
 * Skip on a to-do that names a command, for every row that shows one (docs/owner-todos.md). With no
 * command left to run it skips the item's other job.
 */
export function useTodoSkip(row: OwnerTodoRow): TodoSkip {
  const { t } = useTranslation();
  const toast = useToast();
  const client = useHostRuntimeClient(row.serverId);
  const hostSkips = useHostFeature(row.serverId, "ownerTodoSkip");
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const { agentId } = row;
  const { id: todoId, commands, skipped } = row.todo;
  const openCommands = useMemo(() => openTodoCommands({ commands }), [commands]);
  const labels = openCommands.map((command) => command.label).join(", ");
  const reasons = useMemo(
    () => [...new Set(openCommands.flatMap((command) => command.skipReasons ?? []))],
    [openCommands],
  );
  const toggle = useCallback(() => setOpen((value) => !value), []);
  const close = useCallback(() => setOpen(false), []);
  const send = useCallback(
    (reason?: string) => {
      if (!client) return;
      const words = reason?.trim();
      setSending(true);
      client
        .skipAgentTodo({ agentId, todoId, ...(words ? { reason: words } : {}) })
        .then((accepted) => {
          // The row stays when the item holds another job, which has a Skip of its own.
          setOpen(false);
          return toast.show(t(accepted ? "needsYou.todos.skipToast" : "needsYou.todos.gone"));
        })
        .catch(() => toast.error(t("needsYou.todos.skipFailed")))
        .finally(() => setSending(false));
    },
    [agentId, client, t, toast, todoId],
  );
  return {
    available: hostSkips && Boolean(commands?.length || skipped?.length),
    title: labels
      ? t("needsYou.todos.skipTitle", { commands: labels })
      : t("needsYou.todos.skipItemTitle"),
    label: labels ? t("needsYou.todos.skipLabel", { commands: labels }) : t("needsYou.todos.skip"),
    reasons,
    open,
    sending,
    disabled: !client,
    toggle,
    close,
    send,
  };
}

/** What an open Skip panel does, for each screen that draws one: his line, Enter and Escape. */
export function useSkipPanel({ close, send, sending }: TodoSkip): {
  autoFocus: boolean;
  onChangeText: (text: string) => void;
  onSkip: () => void;
} {
  const words = useRef("");
  // With a mouse he can type or press Enter right away; on a phone the keyboard stays down.
  const autoFocus = !useRevealsWithoutHover();
  const handleKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key !== "Escape") return false;
      event.preventDefault();
      close();
      return true;
    },
    [close],
  );
  // The layer of the panel it sits in, opened later: Escape closes this first, then that.
  const layer = useCurrentOverlayLayer();
  useOverlayRegistration({
    keys: ESCAPE,
    active: true,
    layer,
    manageFocus: false,
    onKeyDown: handleKeyDown,
  });
  const handleChangeText = useCallback((text: string) => {
    words.current = text;
  }, []);
  const handleSkip = useCallback(() => {
    if (!sending) send(words.current);
  }, [send, sending]);
  return { autoFocus, onChangeText: handleChangeText, onSkip: handleSkip };
}

/**
 * "Skip C19?" under the row: the agent's reasons, each sent with one tap, and a line for his own
 * words. Skip with an empty line gives no reason.
 */
export function TodoSkipPanel({ skip, testID }: { skip: TodoSkip; testID: string }): ReactElement {
  const { t } = useTranslation();
  const { autoFocus, onChangeText, onSkip } = useSkipPanel(skip);
  const placeholder = t("needsYou.todos.skipReason");
  return (
    <View style={styles.panel} testID={testID}>
      <Text style={styles.title}>{skip.title}</Text>
      {skip.reasons.length > 0 ? (
        <View style={styles.reasons}>
          {skip.reasons.map((reason) => (
            <SkipReason key={reason} reason={reason} skip={skip} testID={`${testID}-reason`} />
          ))}
        </View>
      ) : null}
      <View style={styles.own}>
        <FormTextInput
          size="sm"
          autoFocus={autoFocus}
          onChangeText={onChangeText}
          onSubmitEditing={onSkip}
          returnKeyType="done"
          placeholder={placeholder}
          accessibilityLabel={placeholder}
          frameStyle={styles.field}
          testID={`${testID}-text`}
        />
        <Button
          variant="default"
          size="sm"
          loading={skip.sending}
          disabled={skip.disabled}
          onPress={onSkip}
          style={todoButtonStyles.button}
          testID={`${testID}-send`}
        >
          {t("needsYou.todos.skip")}
        </Button>
      </View>
    </View>
  );
}

function SkipReason({
  reason,
  skip,
  testID,
}: {
  reason: string;
  skip: TodoSkip;
  testID: string;
}): ReactElement {
  const { send } = skip;
  const handlePress = useCallback(() => send(reason), [reason, send]);
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={skip.disabled || skip.sending}
      onPress={handlePress}
      style={styles.reason}
      textStyle={styles.reasonText}
      testID={testID}
    >
      {reason}
    </Button>
  );
}

export const todoButtonStyles = StyleSheet.create((theme) => ({
  /** Small with a mouse, a full touch target under a finger. */
  button: {
    minHeight: bySizing({ touch: TOUCH_TARGET, pointer: 28 }),
  },
  /** Skip and Done have no border: a grey label would read as one more line of small text. */
  quietLabel: {
    color: theme.colors.foreground,
  },
}));

const styles = StyleSheet.create((theme) => ({
  panel: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  reasons: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  reason: {
    maxWidth: "100%",
    minHeight: bySizing({ touch: TOUCH_TARGET, pointer: 28 }),
    paddingVertical: theme.spacing[1],
  },
  reasonText: {
    flexShrink: 1,
  },
  own: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  field: {
    flex: 1,
    minWidth: 0,
    minHeight: bySizing({ touch: TOUCH_TARGET, pointer: 28 }),
    borderColor: theme.colors.borderAccent,
  },
}));

import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentPermissionAction } from "@getpaseo/protocol/agent-types";
import { permissionActionTestId, usePermissionAnswer } from "@/agent-stream/permission-answer";
import { useWaitingAnswerText } from "@/agent-stream/permission-answer-notice";
import { PermissionRequestCard } from "@/agent-stream/view";
import { PlanCard } from "@/components/plan-card";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import type { PendingPermission } from "@/types/shared";
import { CardWithBoxes, useTypingInLittleRoom } from "../answer-typing";
import { BOARD } from "../board-colors";
import { Key } from "../keycap";
import { DockAsk, dockText } from "./dock-frame";
import { boardText } from "../text-size";

interface PermissionDockProps {
  serverId: string;
  permission: PendingPermission;
}

/** The agent asks for his OK. It goes at once, not with SEND. */
export function PermissionDock(props: PermissionDockProps): ReactElement {
  return props.permission.request.kind === "question" ? (
    <QuestionBoxDock {...props} />
  ) : (
    <OkDock {...props} />
  );
}

/**
 * A box of questions has its own fields and keys: the chat's own card, which keeps its keys in view,
 * in the app's own theme, since its fields redraw alone and would lose a dark one.
 * With the keyboard up there is no room for that: the dock scrolls the whole card to the box he
 * types in.
 */
function QuestionBoxDock({ serverId, permission }: PermissionDockProps): ReactElement {
  const typing = useTypingInLittleRoom();
  return (
    <DockAsk keys={null}>
      <CardWithBoxes>
        <PermissionRequestCard permission={permission} serverId={serverId} isUncapped={typing} />
      </CardWithBoxes>
    </DockAsk>
  );
}

function OkDock({ serverId, permission }: PermissionDockProps): ReactElement {
  const { t } = useTranslation();
  const given = usePermissionAnswer(serverId, permission);
  const { answer, pickedActionId } = given;
  const isWaiting = answer?.status === "waiting";
  const waitingText = useWaitingAnswerText(serverId);
  // Allow first, as his thumb expects it on every ask; the rest as the agent listed them.
  const actions = useMemo(
    () => [
      ...given.actions.filter((action) => action.behavior === "allow"),
      ...given.actions.filter((action) => action.behavior !== "allow"),
    ],
    [given.actions],
  );
  const draw = (action: AgentPermissionAction): ReactElement => (
    <ActionKey
      key={action.id}
      action={action}
      lit={
        isWaiting
          ? action.id === pickedActionId
          : action === actions[0] && action.behavior === "allow"
      }
      disabled={given.isLocked}
      isPassedOver={isWaiting && action.id !== pickedActionId}
      onTake={given.takeAction}
    />
  );
  // A choice in whole sentences scrolls with the words: as a key it would be cut.
  const choices = actions.filter(isLongChoice);
  const short = actions.filter((action) => !isLongChoice(action));
  return (
    <DockAsk keys={short.length > 0 ? short.map(draw) : null} keysWrap testID="board-permission">
      <Text style={dockText.title}>{given.title}</Text>
      {given.description ? <Text style={dockText.body}>{given.description}</Text> : null}
      {isWaiting ? (
        <View style={styles.waiting} testID="permission-answer-waiting">
          <Text style={[dockText.body, styles.waitingText]}>{waitingText}</Text>
          {answer.canCancel ? (
            <Key
              label={t("common.actions.cancel")}
              small
              onPress={given.cancel}
              testID="permission-answer-cancel"
            />
          ) : null}
        </View>
      ) : null}
      {answer?.status === "failed" ? (
        <Text style={styles.failed} accessibilityRole="alert">
          {t("board.wide.okNotSent")}
        </Text>
      ) : null}
      {/* In the app's own theme, as in the chat: a dark one is lost where a part redraws alone. */}
      {given.planMarkdown ? (
        <PlanCard
          title={given.title}
          text={given.planMarkdown}
          disableOuterSpacing
          testID="permission-plan-card"
        />
      ) : (
        <View style={styles.detail}>
          <ToolCallDetailsContent detail={given.detail} maxHeight={DETAIL_HEIGHT} hideWhenEmpty />
        </View>
      )}
      {choices.map(draw)}
    </DockAsk>
  );
}

/** More than a key's legend holds in the narrow layout. */
const LONGEST_KEY = 40;

function isLongChoice(action: AgentPermissionAction): boolean {
  return action.label.length > LONGEST_KEY;
}

/** Longer than any box: the box's own scroll is the one that moves. */
const DETAIL_HEIGHT = 4000;

function ActionKey({
  action,
  lit,
  disabled,
  isPassedOver,
  onTake,
}: {
  action: AgentPermissionAction;
  lit: boolean;
  disabled: boolean;
  /** Another answer waits for the host. */
  isPassedOver: boolean;
  onTake: (action: AgentPermissionAction) => void;
}): ReactElement {
  const handlePress = useCallback(() => onTake(action), [action, onTake]);
  if (isLongChoice(action)) {
    return (
      <PressHighlight
        onPress={handlePress}
        disabled={disabled}
        accessibilityRole="button"
        style={isPassedOver ? [styles.choice, styles.choicePassedOver] : styles.choice}
        highlightStyle={styles.choicePressed}
        testID={permissionActionTestId(action)}
      >
        <Text style={styles.choiceText}>{action.label}</Text>
      </PressHighlight>
    );
  }
  return (
    <Key
      label={action.label}
      tone={lit ? "lit" : "plain"}
      disabled={disabled}
      onPress={handlePress}
      style={styles.key}
      testID={permissionActionTestId(action)}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  detail: {
    overflow: "hidden",
    borderRadius: 10,
    backgroundColor: theme.colors.surface1,
  },
  waiting: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  waitingText: {
    flexShrink: 1,
  },
  failed: {
    color: BOARD.red,
    fontSize: boardText(theme, 15),
    fontWeight: "600",
  },
  key: {
    minWidth: 110,
  },
  choice: {
    minHeight: 48,
    justifyContent: "center",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 11,
    backgroundColor: BOARD.keyFace,
  },
  choicePassedOver: {
    opacity: 0.5,
  },
  choicePressed: {
    backgroundColor: "#2b2c34",
  },
  choiceText: {
    color: BOARD.keyInk,
    fontSize: boardText(theme, 16),
    lineHeight: boardText(theme, 22),
    fontWeight: "600",
  },
}));

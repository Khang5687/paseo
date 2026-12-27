import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PaneFind, type PaneFindHandle } from "@/pane-find";
import type { ChatFindFailure, ChatFindModel } from "./model";
import { subscribeChatFindRequests, takeChatFindRequest } from "./request";
import { useReportTyping } from "@/utils/typing-in-chat";

const FAILURE_TEXT: Record<ChatFindFailure, string> = {
  connection: "paneFind.connectionFailure",
  historyChanged: "paneFind.historyChangedFailure",
  reveal: "paneFind.revealFailure",
};

/** Opens find when the chat menu asks for it, and selects the words when it is open already. */
export function useChatFindRequests(input: {
  model: ChatFindModel;
  serverId: string;
  agentId: string;
  active: boolean;
}): RefObject<PaneFindHandle | null> {
  const { model, serverId, agentId, active } = input;
  const widget = useRef<PaneFindHandle>(null);
  useEffect(() => {
    if (!active) return;
    const take = () => {
      if (!takeChatFindRequest({ serverId, agentId })) return;
      model.open();
      widget.current?.focus();
    };
    take();
    return subscribeChatFindRequests(take);
  }, [active, agentId, model, serverId]);
  return widget;
}

/** The find field with its position, and why a search stopped. The caller places it. */
export function ChatFindBar({
  serverId,
  agentId,
  model,
  state,
  widget,
  onNext,
  onPrevious,
  onClose,
}: {
  serverId: string;
  agentId: string;
  model: ChatFindModel;
  state: ReturnType<ChatFindModel["getSnapshot"]>;
  widget: RefObject<PaneFindHandle | null>;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const reportTyping = useReportTyping({ serverId, agentId, field: "find" });
  // More matches may turn up while the rest of the chat is searched.
  const total = state.complete ? state.count : `${state.count}+`;
  let status = "";
  if (state.phase === "searching") status = t("paneFind.searching");
  else if (state.phase === "loading") status = t("paneFind.loading");
  else if (state.phase === "error") status = t("paneFind.failed");
  else if (state.query.trim()) {
    if (!state.count) status = t("paneFind.noMatches");
    // A message that arrived after the search found nothing: the reader stays where they are.
    else if (!state.selectedItemId) status = t("paneFind.total", { total });
    else status = t("paneFind.position", { current: state.occurrence + 1, total });
  }
  return (
    <>
      <PaneFind
        ref={widget}
        label={t("chatMenu.find")}
        query={state.query}
        status={status}
        canNavigate={state.phase !== "error" && state.count > 0}
        nextIsUp
        onQueryChange={model.setQuery}
        onNext={onNext}
        onPrevious={onPrevious}
        onClose={onClose}
        onFocusChange={reportTyping}
      />
      {state.failure ? (
        <View style={styles.error}>
          <Text style={styles.errorText}>{t(FAILURE_TEXT[state.failure])}</Text>
          <Button size="sm" variant="ghost" onPress={model.retry}>
            {t("paneFind.retry")}
          </Button>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  error: {
    flexDirection: "row",
    alignItems: "center",
    padding: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
  },
  errorText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm, flex: 1 },
}));

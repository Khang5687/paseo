import { useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { type SaveBeforeArchiveAsk, useSaveBeforeArchiveAskStore } from "./ask";

interface OpenWorkGroup {
  key: string;
  heading: string | null;
  items: Array<{ key: string; text: string }>;
}

function groupOpenWork(ask: SaveBeforeArchiveAsk): OpenWorkGroup[] {
  const many = ask.workspaces.length > 1;
  return ask.workspaces.flatMap((workspace) =>
    workspace.chats.map((chat) => {
      const chatName = chat.title?.trim() || null;
      let heading: string | null = null;
      if (many) {
        heading =
          workspace.chats.length > 1 && chatName
            ? `${workspace.name} · ${chatName}`
            : workspace.name;
      } else if (workspace.chats.length > 1) {
        heading = chatName ?? chat.agentId.slice(0, 8);
      }
      // The list is fixed while the box is open, so the position is a stable key.
      const items = chat.items.map((text, index) => ({ key: `${chat.agentId}:${index}`, text }));
      return { key: chat.agentId, heading, items };
    }),
  );
}

/**
 * Says once when a save this app saw running fails: the host kept the workspace, and the row's
 * "Not saved" alone does not say why.
 */
function useSaveFailureToasts(): void {
  const toast = useToast();
  const { t } = useTranslation();
  useEffect(() => {
    const statuses = new Map<string, "saving" | "failed">();
    const scanned = new Map<string, Map<string, WorkspaceDescriptor>>();
    const check = (sessions: ReturnType<typeof useSessionStore.getState>["sessions"]) => {
      for (const [serverId, session] of Object.entries(sessions)) {
        if (scanned.get(serverId) === session.workspaces) continue;
        scanned.set(serverId, session.workspaces);
        for (const workspace of session.workspaces.values()) {
          const key = `${serverId}:${workspace.id}`;
          const before = statuses.get(key);
          const save = workspace.archiveSave;
          if (save) statuses.set(key, save.status);
          else statuses.delete(key);
          if (save?.status === "failed" && before === "saving") {
            toast.error(
              t("saveBeforeArchive.failedToast", {
                name: workspace.name,
                reason: save.reason ?? "",
              }),
            );
          }
        }
      }
    };
    check(useSessionStore.getState().sessions);
    return useSessionStore.subscribe((state) => check(state.sessions));
  }, [t, toast]);
}

/** The "save it first?" box of an archive (docs/save-before-archive.md). Mount once at the app root. */
export function SaveBeforeArchiveHost() {
  useSaveFailureToasts();
  const { t } = useTranslation();
  const ask = useSaveBeforeArchiveAskStore((state) => state.ask);
  const answer = useSaveBeforeArchiveAskStore((state) => state.answer);
  const cancel = useCallback(() => answer(null), [answer]);
  const save = useCallback(() => answer("save"), [answer]);
  const archiveNow = useCallback(() => answer("now"), [answer]);

  const single = ask !== null && ask.totalCount === 1;
  const title = useMemo(() => {
    if (!ask) return "";
    return single
      ? t("saveBeforeArchive.titleOne", { name: ask.workspaces[0]?.name ?? "" })
      : t("saveBeforeArchive.titleMany", { count: ask.totalCount });
  }, [ask, single, t]);
  const header = useMemo<SheetHeader>(() => ({ title }), [title]);
  const groups = useMemo(() => (ask ? groupOpenWork(ask) : []), [ask]);

  if (!ask) return null;

  const cleanCount = ask.totalCount - ask.workspaces.length;
  let note = t("saveBeforeArchive.noteOne");
  if (!single) {
    note =
      cleanCount > 0
        ? t("saveBeforeArchive.noteManyWithClean", { count: cleanCount })
        : t("saveBeforeArchive.noteMany");
  }

  return (
    <AdaptiveModalSheet header={header} visible onClose={cancel} testID="save-before-archive">
      <View style={styles.body}>
        <Text style={styles.intro}>
          {single
            ? t("saveBeforeArchive.introOne")
            : t("saveBeforeArchive.introMany", { count: ask.workspaces.length })}
        </Text>
        {groups.map((group) => (
          <View key={group.key} style={styles.group}>
            {group.heading ? <Text style={styles.heading}>{group.heading}</Text> : null}
            {group.items.map((item) => (
              <View key={item.key} style={styles.itemRow}>
                <Text style={styles.bullet}>•</Text>
                <Text style={styles.item}>{item.text}</Text>
              </View>
            ))}
          </View>
        ))}
        <Text style={styles.note}>{note}</Text>
        <View style={styles.actions}>
          <Button variant="default" onPress={save} testID="save-before-archive-save">
            {t("saveBeforeArchive.save")}
          </Button>
          <Button variant="secondary" onPress={archiveNow} testID="save-before-archive-now">
            {single ? t("saveBeforeArchive.archiveNow") : t("saveBeforeArchive.archiveAllNow")}
          </Button>
          <Button variant="ghost" onPress={cancel} testID="save-before-archive-cancel">
            {t("common.actions.cancel")}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  intro: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  group: {
    gap: theme.spacing[1],
  },
  heading: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  itemRow: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  bullet: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  item: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    gap: theme.spacing[2],
  },
}));

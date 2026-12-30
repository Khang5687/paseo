import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import type { SheetReveal } from "@/components/ui/sheet-reveal";
import { useToast } from "@/contexts/toast-context";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { type SaveBeforeArchiveAsk, useSaveBeforeArchiveAskStore } from "./ask";
import type { TakerChat } from "./taker-chats";
import { useTakerPage, type TakerPageTarget } from "./taker-page";
import { FRESH_TAKER, TakerPicker } from "./taker-picker";

/** A main agent can leave dozens of items open, and all of them go to the taker. */
const MAX_HANDOVER_ITEMS = 5;
/** The takers and the buttons need the room at once. */
const HANDOVER_SNAP_POINTS = ["90%"];

interface OpenWorkGroup {
  /** The chat's id. */
  key: string;
  serverId: string;
  workspaceId: string;
  heading: string | null;
  items: Array<{ key: string; text: string }>;
  /** Items left out of `items`. */
  moreCount: number;
  handover: WorkspaceOpenWorkChat["handover"];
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
      const items = chat.items
        .slice(0, chat.handover ? MAX_HANDOVER_ITEMS : undefined)
        .map((text, index) => ({ key: `${chat.agentId}:${index}`, text }));
      return {
        key: chat.agentId,
        serverId: workspace.serverId,
        workspaceId: workspace.workspaceId,
        heading,
        items,
        moreCount: chat.items.length - items.length,
        handover: chat.handover,
      };
    }),
  );
}

/**
 * Says once when a save or handover this app saw running leaves the workspace in place: the row's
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
            const words = { name: workspace.name, reason: save.reason ?? "" };
            if (save.handover?.done) toast.show(t("saveBeforeArchive.handedOverToast", words));
            else if (save.handover) toast.error(t("saveBeforeArchive.notHandedOverToast", words));
            else toast.error(t("saveBeforeArchive.failedToast", words));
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
  const ask = useSaveBeforeArchiveAskStore((state) => state.ask);
  const askNumber = useSaveBeforeArchiveAskStore((state) => state.askNumber);
  return ask ? <SaveBeforeArchiveBox key={askNumber} ask={ask} /> : null;
}

function SaveBeforeArchiveBox({ ask }: { ask: SaveBeforeArchiveAsk }) {
  const { t } = useTranslation();
  const answer = useSaveBeforeArchiveAskStore((state) => state.answer);
  const cancel = useCallback(() => answer(null), [answer]);
  const archiveNow = useCallback(() => answer("now"), [answer]);
  // Who you picked, by main agent. One you did not touch goes to the host's first suggestion.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const pick = useCallback(
    (agentId: string, to: string) => setPicked((current) => ({ ...current, [agentId]: to })),
    [],
  );
  // The chats you looked up yourself. Each keeps its row when you pick another one.
  const [others, setOthers] = useState<Record<string, TakerChat>>({});
  /** The main agent whose list of chats is open, in place of the box. */
  const [findingFor, setFindingFor] = useState<string | null>(null);
  // Back from the list the box starts at its top, so it scrolls to the picker you came from.
  const [returnedTo, setReturnedTo] = useState<string | null>(null);
  const closeList = useCallback(() => {
    setReturnedTo(findingFor);
    setFindingFor(null);
  }, [findingFor]);
  const pickOther = useCallback(
    (agentId: string, chat: TakerChat) => {
      setOthers((current) => ({ ...current, [agentId]: chat }));
      pick(agentId, chat.id);
      closeList();
    },
    [closeList, pick],
  );
  const bodyRef = useRef<SheetReveal>(null);
  const revealPicker = useCallback((view: View) => {
    setReturnedTo(null);
    void bodyRef.current?.reveal(view, { animated: false });
  }, []);

  const totalCount = ask.archiving.length;
  const single = totalCount === 1;
  const header = useMemo<SheetHeader>(
    () => ({
      title: single
        ? t("saveBeforeArchive.titleOne", { name: ask.workspaces[0]?.name ?? "" })
        : t("saveBeforeArchive.titleMany", { count: totalCount }),
    }),
    [ask, single, t, totalCount],
  );
  const groups = useMemo(() => groupOpenWork(ask), [ask]);
  const takers = useMemo(
    () =>
      groups.flatMap(({ key: agentId, handover }) =>
        handover
          ? [{ agentId, to: picked[agentId] ?? handover.suggest[0]?.id ?? FRESH_TAKER }]
          : [],
      ),
    [groups, picked],
  );
  const save = useCallback(() => answer({ handovers: takers }), [answer, takers]);
  const handsOver = takers.length > 0;
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
        <Button variant="default" onPress={save} testID="save-before-archive-save">
          {handsOver ? t("saveBeforeArchive.handOver") : t("saveBeforeArchive.save")}
        </Button>
        <Button variant="secondary" onPress={archiveNow} testID="save-before-archive-now">
          {single ? t("saveBeforeArchive.archiveNow") : t("saveBeforeArchive.archiveAllNow")}
        </Button>
        <Button variant="ghost" onPress={cancel} testID="save-before-archive-cancel">
          {t("common.actions.cancel")}
        </Button>
      </View>
    ),
    [archiveNow, cancel, handsOver, save, single, t],
  );

  const target = useMemo<TakerPageTarget | null>(() => {
    const group = groups.find(({ key }) => key === findingFor);
    const taker = takers.find(({ agentId }) => agentId === findingFor);
    if (!group || !taker) return null;
    return {
      serverId: group.serverId,
      agentId: group.key,
      workspaceId: group.workspaceId,
      heading: group.heading,
      selected: taker.to,
    };
  }, [findingFor, groups, takers]);
  const page = useTakerPage({
    target,
    leaving: ask.archiving,
    onPick: pickOther,
    onBack: closeList,
  });
  if (page) {
    return (
      <AdaptiveModalSheet
        header={page.header}
        keyboard={page.keyboard}
        visible
        onClose={cancel}
        scrollable={false}
        desktopHeight="80%"
        contentStyle={styles.page}
        snapPoints={HANDOVER_SNAP_POINTS}
        testID="save-before-archive"
      >
        {page.body}
      </AdaptiveModalSheet>
    );
  }

  const cleanCount = totalCount - ask.workspaces.length;
  let intro = t("saveBeforeArchive.introMany", { count: ask.workspaces.length });
  let note =
    cleanCount > 0
      ? t("saveBeforeArchive.noteManyWithClean", { count: cleanCount })
      : t("saveBeforeArchive.noteMany");
  if (single) {
    intro = handsOver ? t("saveBeforeArchive.introHandover") : t("saveBeforeArchive.introOne");
    note = t("saveBeforeArchive.noteOne");
  }
  if (handsOver) {
    note =
      takers.length === groups.length
        ? t("saveBeforeArchive.noteHandover")
        : t("saveBeforeArchive.noteHandoverAndSave");
    if (cleanCount > 0) {
      note = `${t("saveBeforeArchive.noteCleanNow", { count: cleanCount })} ${note}`;
    }
  }

  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={cancel}
      footer={footer}
      bodyRef={bodyRef}
      showsMoreBelow
      snapPoints={handsOver ? HANDOVER_SNAP_POINTS : undefined}
      testID="save-before-archive"
    >
      <View style={styles.body}>
        <Text style={styles.intro}>{intro}</Text>
        {groups.map((group, index) => (
          <View key={group.key} style={index === 0 ? styles.group : styles.nextGroup}>
            {group.heading ? <Text style={styles.heading}>{group.heading}</Text> : null}
            {group.items.map((item) => (
              <View key={item.key} style={styles.itemRow}>
                <Text style={styles.bullet}>•</Text>
                <Text style={styles.item}>{item.text}</Text>
              </View>
            ))}
            {group.moreCount > 0 ? (
              <Text style={styles.note}>
                {t("saveBeforeArchive.moreItems", { count: group.moreCount })}
              </Text>
            ) : null}
            {group.handover ? (
              <TakerPicker
                agentId={group.key}
                handover={group.handover}
                other={otherThanSuggested(others[group.key], group.handover)}
                selected={takers.find(({ agentId }) => agentId === group.key)?.to ?? FRESH_TAKER}
                onSelect={pick}
                onFindOther={setFindingFor}
                onReturn={returnedTo === group.key ? revealPicker : undefined}
              />
            ) : null}
          </View>
        ))}
        <Text style={styles.note}>{note}</Text>
      </View>
    </AdaptiveModalSheet>
  );
}

/** A suggested chat you also find in the list keeps its one row. */
function otherThanSuggested(
  chat: TakerChat | undefined,
  handover: NonNullable<OpenWorkGroup["handover"]>,
): TakerChat | null {
  return chat && !handover.suggest.some(({ id }) => id === chat.id) ? chat : null;
}

const styles = StyleSheet.create((theme) => ({
  // The list pads itself, so it scrolls to the sheet's edges.
  page: {
    gap: 0,
    padding: 0,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  body: {
    gap: theme.spacing[3],
  },
  intro: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  group: {
    gap: theme.spacing[1],
  },
  nextGroup: {
    gap: theme.spacing[1],
    marginTop: theme.spacing[3],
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
    flex: 1,
    gap: theme.spacing[2],
  },
}));

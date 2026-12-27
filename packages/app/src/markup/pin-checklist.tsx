import { memo, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { UserMessageImageAttachment } from "@/types/stream";
import { useSessionStreamStore } from "@/stores/session-store";
import { parsePinStatuses, replyAfterItem, type PinStatus } from "./checklist";
import { selectNumberedPhotos, useMarkupStore, type MarkedPhoto } from "./store";

/**
 * Under a message that sent marked photos: one chip per numbered mark, ticked when the agent's
 * reply says it is done and a purple dot when it says it needs you (docs/photo-edit.md, "After
 * you send"). Nothing for a message without numbered marks.
 */
export const PinChecklist = memo(function PinChecklist({
  serverId,
  agentId,
  itemId,
  images,
}: {
  serverId?: string;
  agentId?: string;
  itemId: string;
  images: readonly UserMessageImageAttachment[];
}): ReactElement | null {
  const photos = useMarkupStore((state) => state.photos);
  const numbered = useMemo(
    () =>
      selectNumberedPhotos(
        photos,
        images.map((image) => image.id),
      ),
    [images, photos],
  );
  if (!serverId || !agentId || numbered.length === 0) return null;
  return <Checklist serverId={serverId} agentId={agentId} itemId={itemId} photos={numbered} />;
});

function Checklist({
  serverId,
  agentId,
  itemId,
  photos,
}: {
  serverId: string;
  agentId: string;
  itemId: string;
  photos: readonly MarkedPhoto[];
}): ReactElement {
  const { t } = useTranslation();
  const reply = useSessionStreamStore((state) => {
    const session = state.sessions[serverId];
    if (!session) return "";
    // Oldest first: the head holds the newest items, still being written.
    const items = [
      ...(session.agentStreamTail.get(agentId) ?? []),
      ...(session.agentStreamHead.get(agentId) ?? []),
    ];
    return replyAfterItem(items, itemId);
  });
  const entries = useMemo(
    () =>
      photos.flatMap((marked) =>
        marked.numbered.map((entry) => ({ ...entry, key: `${marked.photo.id}:${entry.number}` })),
      ),
    [photos],
  );
  const statuses = useMemo(
    () =>
      parsePinStatuses(
        reply,
        entries.map((entry) => entry.number),
      ),
    [entries, reply],
  );
  return (
    <View style={styles.row} testID="pin-checklist">
      {entries.map((entry) => (
        <PinChip
          key={entry.key}
          number={entry.number}
          status={statuses.get(entry.number) ?? null}
          label={t(chipLabelKey(statuses.get(entry.number) ?? null), { number: entry.number })}
        />
      ))}
    </View>
  );
}

function chipLabelKey(status: PinStatus | null) {
  if (status === "done") return "markup.pinDone" as const;
  if (status === "needs-you") return "markup.pinNeedsYou" as const;
  return "markup.pinOpen" as const;
}

function PinChip({
  number,
  status,
  label,
}: {
  number: number;
  status: PinStatus | null;
  label: string;
}): ReactElement {
  return (
    <View
      style={styles.chip}
      accessible
      accessibilityLabel={label}
      testID={`pin-checklist-${number}-${status ?? "open"}`}
    >
      <View style={styles.number}>
        <Text style={styles.numberText}>{number}</Text>
      </View>
      {status === "done" ? <CheckMark /> : null}
      {status === "needs-you" ? <View style={styles.needsYouDot} /> : null}
    </View>
  );
}

function CheckMark(): ReactElement {
  return <Text style={styles.checkText}>✓</Text>;
}

const PIN = 18;

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignSelf: "flex-end",
    gap: theme.spacing[2],
    marginTop: theme.spacing[1],
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  number: {
    width: PIN,
    height: PIN,
    borderRadius: PIN / 2,
    backgroundColor: "#ef4444",
    alignItems: "center",
    justifyContent: "center",
  },
  numberText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: theme.fontWeight.semibold,
  },
  checkText: {
    color: theme.colors.statusSuccess,
    fontSize: 13,
    fontWeight: theme.fontWeight.semibold,
  },
  needsYouDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.colors.signature,
  },
}));

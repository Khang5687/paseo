import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { OLD_AFTER_MS, decideCard, type DecideInput, type Refusal, type SendCard } from "../shared/approval";
import { APP_ICONS } from "./app-icons";
import { Attachments, type OpenFile } from "./attachments";
import { useCardMemory } from "./card-memory";
import { makeStyles, type CardStyles } from "./styles";
import { ageText, appName, chatName, clockText, isDone, lineText, problemText } from "./wording";

const REFUSALS: Record<Exclude<Refusal, "confirm-old" | "confirm-again">, string> = {
  gone: "Already answered",
  changed: "The message changed. Look at it again.",
  empty: "There is nothing to send",
  "not-owner": "Only you can answer this, from the Paseo app",
};

interface SendCardViewProps {
  card: SendCard;
  now: number;
  theme: PluginTheme;
  compact: boolean;
  openFile: OpenFile;
  /** Null where the card always shows in full. */
  foldedAtFirst: boolean | null;
}

/** One send that waits for the owner. Its buttons are the only code that answers one. */
export function SendCardView({ card, now, theme, compact, openFile, foldedAtFirst }: SendCardViewProps) {
  const styles = useMemo(() => makeStyles(theme, compact, card.platform), [card.platform, compact, theme]);
  const [memory, remember] = useCardMemory(card.id);
  const toast = useToast();
  const { answer, busy, confirm, dropConfirm } = useAnswer(card, now, () => {
    remember({ draft: undefined });
    // Needs you drops the card once it is out, so say there that the tap counted.
    if (foldedAtFirst === null && card.kind === "send") toast.show(`On its way to ${chatName(card)}`);
  });

  if (isDone(card)) return <DoneLine card={card} now={now} styles={styles} onClose={() => answer("close")} />;
  if (foldedAtFirst !== null && (memory.folded ?? foldedAtFirst)) {
    return <FoldedLine card={card} now={now} styles={styles} onOpen={() => remember({ folded: false })} />;
  }

  const editing = memory.draft !== undefined && card.state !== "sending";
  const text = editing ? memory.draft : undefined;
  return (
    <View style={styles.card} testID="send-card">
      <Head
        card={card}
        now={now}
        styles={styles}
        onFold={foldedAtFirst === null ? null : () => remember({ folded: true })}
      />
      {editing ? (
        <View style={styles.editor}>
          <TextInput
            accessibilityLabel="Message text"
            autoFocus
            multiline
            onChangeText={(draft) => remember({ draft })}
            style={styles.input}
            testID="send-card-input"
            value={memory.draft}
          />
        </View>
      ) : (
        <Body card={card} now={now} styles={styles} openFile={openFile} onEdit={() => remember({ draft: card.text })} />
      )}
      <Problem card={card} styles={styles} />
      {confirm ? (
        <>
          <Text style={styles.question}>
            {confirm === "old" ? `Asked ${ageText(card.askedAt, now)}. Still send it?` : "Send it a second time?"}
          </Text>
          <Buttons
            styles={styles}
            busy={busy}
            quiet={{ label: "Not now", onPress: dropConfirm }}
            main={{ label: "Yes, send", onPress: () => answer("send", { text, confirm }) }}
          />
        </>
      ) : (
        <Choices
          card={card}
          styles={styles}
          busy={busy}
          answer={(action) => answer(action, { text })}
          editing={editing}
          sendable={text === undefined || text.trim() !== "" || card.attachments.length > 0}
          onUndoEdit={() => remember({ draft: undefined })}
        />
      )}
    </View>
  );
}

type Action = DecideInput["action"];

function useAnswer(card: SendCard, now: number, onSent: () => void) {
  const decide = useRpc(decideCard);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<DecideInput["confirm"] | null>(null);

  const answer = async (action: Action, extra: Pick<DecideInput, "text" | "confirm"> = {}) => {
    if (action === "send" && !extra.confirm) {
      if (card.state === "unknown") return setConfirm("again");
      if (now - card.askedAt > OLD_AFTER_MS) return setConfirm("old");
    }
    setBusy(true);
    try {
      const { reason } = await decide({ id: card.id, action, seen: card.digest, ...extra });
      if (reason === "confirm-old") setConfirm("old");
      else if (reason === "confirm-again") setConfirm("again");
      else {
        setConfirm(null);
        if (reason) toast.show(REFUSALS[reason], { variant: "warning" });
        else if (action === "send") onSent();
      }
    } catch (err) {
      // The answer may have arrived all the same. The card shows what is true once the host is back.
      toast.error(err instanceof Error ? err.message : "Could not reach the host");
    } finally {
      setBusy(false);
    }
  };
  return {
    answer: (action: Action, extra?: Pick<DecideInput, "text" | "confirm">) => void answer(action, extra),
    busy,
    // The question belongs to the state it was asked in.
    confirm: card.state === "sending" ? null : confirm,
    dropConfirm: () => setConfirm(null),
  };
}

function AppIcon({ card, size, styles }: { card: SendCard; size: number; styles: CardStyles }) {
  const icon = APP_ICONS[card.platform];
  return icon ? (
    <Icon icon={icon} size={size} />
  ) : (
    <Icon name="MessageCircle" size={size} color={styles.muted.color} />
  );
}

function Head({
  card,
  now,
  styles,
  onFold,
}: {
  card: SendCard;
  now: number;
  styles: CardStyles;
  onFold: (() => void) | null;
}) {
  const planned = card.plannedAt === null ? "" : ` · planned for ${clockText(card.plannedAt, now)}`;
  return (
    <View style={styles.head}>
      <AppIcon card={card} size={32} styles={styles} />
      <View style={styles.headText}>
        <Text numberOfLines={1} style={styles.name}>
          {card.chatName ?? "Unknown chat"}
        </Text>
        <Text numberOfLines={1} style={styles.small}>
          {`${appName(card)} · asked ${ageText(card.askedAt, now)}${planned}`}
        </Text>
      </View>
      {onFold ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fold. It keeps waiting."
          onPress={onFold}
          style={styles.iconButton}
          testID="send-card-fold"
        >
          <Icon name="ChevronDown" size={20} color={styles.muted.color} />
        </Pressable>
      ) : (
        <View style={styles.iconButton} />
      )}
    </View>
  );
}

function Body({
  card,
  now,
  styles,
  openFile,
  onEdit,
}: {
  card: SendCard;
  now: number;
  styles: CardStyles;
  openFile: OpenFile;
  onEdit: () => void;
}) {
  const [details, setDetails] = useState(false);
  const editable = card.kind === "send" && card.partsSent === 0 && card.state !== "sending" && card.state !== "unknown";
  return (
    <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} testID="send-card-body">
      {card.kind === "allow" ? (
        <Text style={styles.note}>
          Nothing goes out now. Your yes lets exactly this go out once, within 24 hours. The file may still change until
          then.
        </Text>
      ) : null}
      {card.text === "" ? null : (
        <View style={styles.bubble}>
          <Text selectable style={styles.bubbleText}>
            {card.text}
          </Text>
        </View>
      )}
      <Attachments card={card} openFile={openFile} styles={styles} />
      <View style={styles.links}>
        {editable ? (
          <Link icon="Pencil" label={card.text === "" ? "Add text" : "Edit"} onPress={onEdit} styles={styles} />
        ) : null}
        <Link
          icon={details ? "ChevronUp" : "Info"}
          label="Details"
          onPress={() => setDetails((shown) => !shown)}
          styles={styles}
        />
      </View>
      {details ? (
        <View style={styles.details}>
          <Text selectable style={styles.small}>{`Chat id: ${card.chatId}`}</Text>
          <Text selectable style={styles.small}>{`Profile: ${card.profile}`}</Text>
          <Text style={styles.small}>{`Asked: ${clockText(card.askedAt, now)}`}</Text>
        </View>
      ) : null}
    </ScrollView>
  );
}

function Link({
  icon,
  label,
  onPress,
  styles,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  styles: CardStyles;
}) {
  return (
    <Pressable accessibilityRole="button" hitSlop={6} onPress={onPress} style={styles.link} testID={`send-card-${label}`}>
      <Icon name={icon} size={15} color={styles.muted.color} />
      <Text style={styles.linkText}>{label}</Text>
    </Pressable>
  );
}

function Problem({ card, styles }: { card: SendCard; styles: CardStyles }) {
  const text = problemText(card);
  if (!text) return null;
  return (
    <View style={styles.problem} testID="send-card-problem">
      <Icon name="TriangleAlert" size={18} color={styles.danger.color} />
      <Text selectable style={styles.problemText}>
        {text}
      </Text>
    </View>
  );
}

interface Choice {
  label: string;
  onPress: () => void;
}

/** The two buttons that fit what the card is. */
function Choices({
  card,
  styles,
  busy,
  answer,
  editing,
  sendable,
  onUndoEdit,
}: {
  card: SendCard;
  styles: CardStyles;
  busy: boolean;
  answer: (action: Action) => void;
  editing: boolean;
  sendable: boolean;
  onUndoEdit: () => void;
}) {
  if (card.state === "sending") {
    return (
      <View style={styles.buttons}>
        <View style={[styles.main, styles.faded]}>
          <ActivityIndicator color={styles.mainText.color} />
        </View>
      </View>
    );
  }
  // What is in the chat already must not go out twice, so a part send can only be put away.
  if (card.partsSent > 0) {
    return <Buttons styles={styles} busy={busy} quiet={null} main={{ label: "Close", onPress: () => answer("close") }} />;
  }
  if (card.state === "unknown") {
    return (
      <Buttons
        styles={styles}
        busy={busy}
        quiet={{ label: "Send again", onPress: () => answer("send") }}
        main={{ label: "It went out", onPress: () => answer("sent-already") }}
      />
    );
  }
  if (card.kind === "allow") {
    return (
      <Buttons
        styles={styles}
        busy={busy}
        quiet={{ label: "Don't allow", onPress: () => answer("decline") }}
        main={{ label: "Allow once", onPress: () => answer("send") }}
      />
    );
  }
  return (
    <Buttons
      styles={styles}
      busy={busy}
      blocked={!sendable}
      quiet={
        editing
          ? { label: "Undo edit", onPress: onUndoEdit }
          : { label: "Don't send", onPress: () => answer("decline") }
      }
      main={{ label: card.state === "failed" ? "Try again" : "Send", onPress: () => answer("send") }}
    />
  );
}

function Buttons({
  styles,
  busy,
  blocked = false,
  quiet,
  main,
}: {
  styles: CardStyles;
  busy: boolean;
  /** Nothing to send. */
  blocked?: boolean;
  quiet: Choice | null;
  main: Choice;
}) {
  return (
    <View style={styles.buttons}>
      {quiet ? (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={quiet.onPress}
          style={styles.quiet}
          testID="send-card-quiet"
        >
          <Text style={styles.quietText}>{quiet.label}</Text>
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={busy || blocked}
        onPress={main.onPress}
        style={busy || blocked ? [styles.main, styles.faded] : styles.main}
        testID="send-card-main"
      >
        <Text style={styles.mainText}>{main.label}</Text>
      </Pressable>
    </View>
  );
}

function FoldedLine({
  card,
  now,
  styles,
  onOpen,
}: {
  card: SendCard;
  now: number;
  styles: CardStyles;
  onOpen: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onOpen} style={styles.line} testID="send-card-line">
      <AppIcon card={card} size={20} styles={styles} />
      <Text numberOfLines={1} style={styles.lineText}>
        {lineText(card, now)}
      </Text>
      {problemText(card) ? <Icon name="TriangleAlert" size={16} color={styles.danger.color} /> : null}
      <View style={styles.iconButton}>
        <Icon name="ChevronUp" size={20} color={styles.muted.color} />
      </View>
    </Pressable>
  );
}

function DoneLine({
  card,
  now,
  styles,
  onClose,
}: {
  card: SendCard;
  now: number;
  styles: CardStyles;
  onClose: () => void;
}) {
  return (
    <View style={styles.line} testID="send-card-done">
      <Icon name="Check" size={18} color={styles.success.color} />
      <Text numberOfLines={1} style={styles.lineText}>
        {lineText(card, now)}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.iconButton}>
        <Icon name="X" size={18} color={styles.muted.color} />
      </Pressable>
    </View>
  );
}

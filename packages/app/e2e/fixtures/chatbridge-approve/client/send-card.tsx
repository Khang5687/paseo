import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  OLD_AFTER_MS,
  decideCard,
  isUnclear,
  isUnsent,
  type CardMessage,
  type DecideInput,
  type Refusal,
  type SendCard,
} from "../shared/approval";
import { APP_BUBBLES, APP_ICONS } from "./app-icons";
import { Attachments, type OpenFile } from "./attachments";
import { forgetEdits, setChange, setDraft, useChanges, useDraft, type Changes } from "./card-memory";
import { Bubble, BubbleList, Buttons, BusyButton, Link, Problem, RemovedBubble } from "./review-parts";
import { makeStyles, type CardStyles } from "./styles";
import { ageText, appName, chatName, clockText, lineText, markOf, plural, problemText, unclearName } from "./wording";

const REFUSALS: Record<Exclude<Refusal, "confirm-old" | "confirm-again">, string> = {
  gone: "Already answered",
  changed: "The message changed. Look at it again.",
  files: "Its files changed on that machine, so it was not sent now. The agent has been told.",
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
  onFold: (() => void) | null;
}

/** One ask that waits for the owner. Its buttons are the only code that answers one. */
export function SendCardView({ card, now, theme, compact, openFile, onFold }: SendCardViewProps) {
  const styles = useMemo(() => makeStyles(theme, compact, APP_BUBBLES[card.platform]), [card.platform, compact, theme]);
  const allChanges = useChanges(card.id);
  const draft = useDraft(card.id);
  const toast = useToast();
  const { answer, busy, confirm, dropConfirm } = useAnswer(card, now, () => {
    forgetEdits(card.id);
    // Needs you drops the card once it is out, so say there that the tap counted.
    if (onFold === null && card.kind === "send") toast.show(`On its way to ${chatName(card)}`);
  });

  // He may have changed one here that went out from another device since.
  const canChange = (index: number) => isEditable(card) && card.messages.some((m) => m.index === index && isUnsent(m));
  const changes = new Map([...allChanges].filter(([index]) => canChange(index)));
  const typing = draft && canChange(draft.index) ? draft : undefined;
  const typingIn = card.messages.find((m) => m.index === typing?.index);
  const alone = card.messages.length === 1;
  // With one message he sends straight from the text box; with several he goes back to see them all first.
  if (typing && alone) changes.set(typing.index, typing.text);
  const send = (again?: DecideInput["confirm"]) =>
    answer("send", { changes: [...changes].map(([index, text]) => ({ index, text })), confirm: again });

  const question = confirm === "old" ? `Asked ${ageText(card.askedAt, now)}. Still send ${alone ? "it" : "them"}?` : againText(card);
  return (
    <View style={styles.card} testID="send-card">
      <Head card={card} now={now} styles={styles} onFold={onFold} />
      {typing ? (
        <View style={styles.editor}>
          {alone ? null : (
            <Text style={styles.which}>{`Message ${card.messages.findIndex((m) => m === typingIn) + 1} of ${card.messages.length}`}</Text>
          )}
          <TextInput
            accessibilityLabel="Message text"
            autoFocus
            multiline
            onChangeText={(text) => setDraft(card.id, { ...typing, text })}
            numberOfLines={editorRows(typing.text, compact)}
            style={styles.input}
            testID="send-card-input"
            value={typing.text}
          />
        </View>
      ) : (
        <Body card={card} changes={changes} now={now} styles={styles} openFile={openFile} />
      )}
      {typing && typingIn && !alone ? (
        <Buttons
          styles={styles}
          busy={busy}
          blocked={isEmpty(typingIn, typing.text)}
          quiet={{ label: "Cancel", onPress: () => setDraft(card.id, undefined) }}
          main={{
            label: "Done",
            onPress: () => {
              setChange(card.id, typing.index, typing.text === typingIn.text ? undefined : typing.text);
              setDraft(card.id, undefined);
            },
          }}
        />
      ) : confirm ? (
        <>
          <Text style={styles.question}>{question}</Text>
          <Buttons
            styles={styles}
            busy={busy}
            quiet={{ label: "Not now", onPress: dropConfirm }}
            main={{ label: "Yes, send", onPress: () => send(confirm) }}
          />
        </>
      ) : (
        <Choices
          card={card}
          changes={changes}
          styles={styles}
          busy={busy}
          onAnswer={(action) => (action === "send" ? send() : answer(action))}
          onUndoEdit={typing ? () => setDraft(card.id, undefined) : null}
        />
      )}
    </View>
  );
}

const isEditable = (card: SendCard): boolean =>
  card.kind === "send" && (card.state === "waiting" || (card.state === "failed" && !card.messages.some(isUnclear)));

const isEmpty = (message: CardMessage, text: string): boolean => text.trim() === "" && message.attachments.length === 0;

function againText(card: SendCard): string {
  if (card.messages.length === 1) return "Send it a second time?";
  const more = card.messages.some(isUnsent) ? " The rest goes out after it." : "";
  return `Send ${unclearName(card)} a second time?${more}`;
}

/** A web text box does not grow by itself, so guess the lines; past eight it scrolls. */
function editorRows(text: string, compact: boolean): number {
  const width = compact ? 36 : 80;
  const rows = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0);
  return Math.min(8, Math.max(2, rows));
}

type Action = DecideInput["action"];

function useAnswer(card: SendCard, now: number, onSent: () => void) {
  const decide = useRpc(decideCard);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // His second yes is for what the card said when it asked, so the question goes when the card changes, also when
  // another device changed it.
  const [question, setQuestion] = useState<{ confirm: DecideInput["confirm"]; digest: string } | null>(null);
  const setConfirm = (confirm: DecideInput["confirm"]) => setQuestion({ confirm, digest: card.digest });

  const answer = async (action: Action, extra: Pick<DecideInput, "changes" | "confirm"> = {}) => {
    if (action === "send" && !extra.confirm) {
      if (card.messages.some(isUnclear)) return setConfirm("again");
      if (now - card.askedAt > OLD_AFTER_MS) return setConfirm("old");
    }
    setBusy(true);
    try {
      const { reason } = await decide({ id: card.id, action, seen: card.digest, ...extra });
      if (reason === "confirm-old") setConfirm("old");
      else if (reason === "confirm-again") setConfirm("again");
      else {
        setQuestion(null);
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
    answer: (action: Action, extra?: Pick<DecideInput, "changes" | "confirm">) => void answer(action, extra),
    busy,
    confirm: question?.digest === card.digest && card.state !== "sending" ? question.confirm : undefined,
    dropConfirm: () => setQuestion(null),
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
  const files = card.messages.reduce((sum, m) => sum + m.attachments.length, 0);
  const several = card.messages.length > 1;
  const what = several ? ` · ${card.messages.length} messages` : files > 0 ? ` · ${plural(files, "file")}` : "";
  // A queued one is asked at its planned time; both would not fit on a phone.
  // Neither does "asked" next to the number of messages.
  const when =
    card.plannedAt === null
      ? `${several ? "" : "asked "}${ageText(card.askedAt, now)}`
      : `planned ${several ? "" : "for "}${clockText(card.plannedAt, now)}`;
  return (
    <View style={styles.head}>
      <AppIcon card={card} size={32} styles={styles} />
      <View style={styles.headText}>
        <Text numberOfLines={1} style={styles.name}>
          {chatName(card)}
        </Text>
        <Text numberOfLines={1} style={styles.small}>
          {`${appName(card)}${what} · ${when}`}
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
  changes,
  now,
  styles,
  openFile,
}: {
  card: SendCard;
  changes: Changes;
  now: number;
  styles: CardStyles;
  openFile: OpenFile;
}) {
  const [details, setDetails] = useState(false);
  const alone = card.messages.length === 1;
  const detailsLink = (
    <Link
      icon={details ? "ChevronUp" : "Info"}
      label="Details"
      onPress={() => setDetails((shown) => !shown)}
      styles={styles}
    />
  );
  const content = (
    <>
      <Problem text={problemText(card)} styles={styles} />
      {card.kind === "allow" ? (
        <Text style={styles.note}>
          Nothing goes out now. Your yes lets exactly this go out once, within 24 hours. The file may still change until
          then.
        </Text>
      ) : null}
      {card.messages.map((message) => (
        <Message
          key={message.index}
          card={card}
          message={message}
          change={changes.get(message.index)}
          openFile={openFile}
          more={alone ? detailsLink : null}
          styles={styles}
        />
      ))}
      {alone ? null : <View style={styles.links}>{detailsLink}</View>}
      {details ? (
        <View style={styles.details}>
          <Text selectable style={styles.small}>{`Chat id: ${card.chatId}`}</Text>
          <Text selectable style={styles.small}>{`Profile: ${card.profile}`}</Text>
          <Text style={styles.small}>{`Asked: ${clockText(card.askedAt, now)}`}</Text>
        </View>
      ) : null}
    </>
  );
  if (!alone) return <BubbleList styles={styles}>{content}</BubbleList>;
  return (
    <ScrollView nestedScrollEnabled style={styles.body} contentContainerStyle={styles.bodyContent} testID="send-card-body">
      {content}
    </ScrollView>
  );
}

function Message({
  card,
  message,
  change,
  openFile,
  more,
  styles,
}: {
  card: SendCard;
  message: CardMessage;
  change: string | null | undefined;
  openFile: OpenFile;
  more: ReactNode;
  styles: CardStyles;
}) {
  const { index, attachments } = message;
  if (change === null) {
    return (
      <RemovedBubble
        text={message.text.trim() || (attachments[0]?.name ?? "")}
        onPutBack={() => setChange(card.id, index, undefined)}
        styles={styles}
      />
    );
  }
  const text = change ?? message.text;
  const editable = isEditable(card) && isUnsent(message);
  const alone = card.messages.length === 1;
  return (
    <Bubble
      text={text}
      mark={markOf(card, message)}
      styles={styles}
      links={
        editable || more ? (
          <>
            {editable ? (
              <Link
                icon="Pencil"
                label={text === "" ? "Add text" : "Edit"}
                onPress={() => setDraft(card.id, { index, text })}
                styles={styles}
              />
            ) : null}
            {editable && change !== undefined ? (
              <Link icon="Undo2" label="Undo edit" onPress={() => setChange(card.id, index, undefined)} styles={styles} />
            ) : null}
            {editable && !alone ? (
              <Link icon="Trash2" label="Remove" onPress={() => setChange(card.id, index, null)} styles={styles} />
            ) : null}
            {more}
          </>
        ) : null
      }
    >
      <Attachments cardId={card.id} message={message} openFile={openFile} styles={styles} />
    </Bubble>
  );
}

/** The two buttons that fit what the card is. */
function Choices({
  card,
  changes,
  styles,
  busy,
  onAnswer,
  onUndoEdit,
}: {
  card: SendCard;
  changes: Changes;
  styles: CardStyles;
  busy: boolean;
  onAnswer: (action: Action) => void;
  /** Set while he types in a card with one message. */
  onUndoEdit: (() => void) | null;
}) {
  if (card.state === "sending") return <BusyButton styles={styles} />;
  if (card.messages.some(isUnclear) && card.state !== "missed") {
    return (
      <Buttons
        styles={styles}
        busy={busy}
        quiet={{ label: "Send again", onPress: () => onAnswer("send") }}
        main={{ label: "It went out", onPress: () => onAnswer("sent-already") }}
      />
    );
  }
  // What is in the chat already must not go out twice, so a part send can only be put away. A missed one was never
  // this card's to send.
  const unsent = card.messages.filter(isUnsent);
  if (unsent.length === 0 || card.state === "missed") {
    return <Buttons styles={styles} busy={busy} quiet={null} main={{ label: "Close", onPress: () => onAnswer("close") }} />;
  }
  if (card.kind === "allow") {
    return (
      <Buttons
        styles={styles}
        busy={busy}
        quiet={{ label: "Don't allow", onPress: () => onAnswer("decline") }}
        main={{ label: "Allow once", onPress: () => onAnswer("send") }}
      />
    );
  }
  const kept = unsent.filter((m) => changes.get(m.index) !== null);
  const started = unsent.length < card.messages.length;
  const stop = { label: started ? "Stop here" : "Don't send", onPress: () => onAnswer("decline") };
  return (
    <Buttons
      styles={styles}
      busy={busy}
      blocked={kept.length === 0 || kept.some((m) => isEmpty(m, changes.get(m.index) ?? m.text))}
      quiet={onUndoEdit ? { label: "Undo edit", onPress: onUndoEdit } : stop}
      main={{ label: sendLabel(card, kept.length, started), onPress: () => onAnswer("send") }}
    />
  );
}

function sendLabel(card: SendCard, count: number, started: boolean): string {
  if (started) return count > 1 ? `Send the other ${count}` : "Send the other one";
  if (card.state === "failed") return "Try again";
  return count > 1 ? `Send ${count} messages` : "Send";
}

export function FoldedLine({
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

export function DoneLine({ card, now, styles }: { card: SendCard; now: number; styles: CardStyles }) {
  const { answer } = useAnswer(card, now, () => {});
  return (
    <View style={styles.line} testID="send-card-done">
      <Icon name="Check" size={18} color={styles.success.color} />
      <Text numberOfLines={1} style={styles.lineText}>
        {lineText(card, now)}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => answer("close")} style={styles.iconButton}>
        <Icon name="X" size={18} color={styles.muted.color} />
      </Pressable>
    </View>
  );
}

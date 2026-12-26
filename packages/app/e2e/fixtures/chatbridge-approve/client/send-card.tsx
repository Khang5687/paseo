import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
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
import { forgetEdits, putMessageBack, removeMessage, setChange, setDraft, useChanges, useDraft, type Changes } from "./card-memory";
import { Bubble, BubbleList, Buttons, BusyButton, ChangeLine, Problem } from "./review-parts";
import { makeStyles, type CardStyles } from "./styles";
import {
  ageText,
  appName,
  chatName,
  chatTitle,
  clockText,
  lineText,
  markOf,
  plural,
  problemText,
  shortAge,
  unclearName,
} from "./wording";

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
  /** Changes when the card moves. */
  place?: string;
}

/** One ask that waits for the owner. Its buttons are the only code that answers one. */
export function SendCardView({ card, now, theme, compact, openFile, onFold, place = "" }: SendCardViewProps) {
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

  const [details, setDetails] = useState(false);
  // His saved edits too: "Undo edit" takes its own line away, and the buttons move up under his finger.
  const acts = `${card.digest} ${place} ${JSON.stringify([...allChanges])}`;
  const question = confirm === "old" ? `Asked ${ageText(card.askedAt, now)}. Still send ${alone ? "it" : "them"}?` : againText(card);
  return (
    <View style={styles.card} testID="send-card">
      <Head
        card={card}
        what={typingIn && !alone ? `message ${card.messages.indexOf(typingIn) + 1} of ${card.messages.length}` : null}
        now={now}
        styles={styles}
        details={details}
        onDetails={() => setDetails((shown) => !shown)}
        onFold={onFold}
      />
      {details ? <Details card={card} now={now} styles={styles} /> : null}
      {typing ? (
        <View style={styles.editor}>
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
        <Body card={card} changes={changes} styles={styles} openFile={openFile} />
      )}
      {typing && typingIn && !alone ? (
        <Buttons
          acts={acts}
          styles={styles}
          busy={busy}
          blocked={isEmpty(typingIn, typing.text)}
          quiet={{ label: "Cancel", onPress: () => setDraft(card.id, undefined) }}
          extra={{
            label: "Remove",
            // An emptied one comes back as the agent wrote it: without words there is nothing to put back.
            onPress: () => removeMessage(card.id, isEmpty(typingIn, typing.text) ? { ...typing, text: typingIn.text } : typing),
          }}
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
            acts={acts}
            styles={styles}
            busy={busy}
            quiet={{ label: "Not now", onPress: dropConfirm }}
            main={{ label: "Yes, send", onPress: () => send(confirm) }}
          />
        </>
      ) : (
        <Choices
          acts={acts}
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
  const width = compact ? 38 : 80;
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
  what,
  now,
  styles,
  details,
  onDetails,
  onFold,
}: {
  card: SendCard;
  /** In place of what the card holds and how old it is. */
  what: string | null;
  now: number;
  styles: CardStyles;
  details: boolean;
  onDetails: () => void;
  onFold: (() => void) | null;
}) {
  return (
    <View style={styles.head}>
      <AppIcon card={card} size={32} styles={styles} />
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Shows the chat id and when it was asked"
        accessibilityState={{ expanded: details }}
        onPress={onDetails}
        style={styles.headText}
        testID="send-card-details"
      >
        <Text numberOfLines={1} style={styles.name}>
          {chatTitle(card)}
        </Text>
        <Text numberOfLines={2} style={styles.small}>
          {`${appName(card)} · ${what ?? summary(card, now)}`}
        </Text>
      </Pressable>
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
      ) : null}
    </View>
  );
}

/** "2 messages · 4 h", short enough for one line on a phone. */
function summary(card: SendCard, now: number): string {
  const count = card.messages.length;
  const files = card.messages.reduce((sum, m) => sum + m.attachments.length, 0);
  const what = count > 1 ? `${count} messages · ` : files > 0 ? `${plural(files, "file")} · ` : "";
  // A queued one is asked at its planned time, so that time says how old it is.
  return what + (card.plannedAt === null ? shortAge(card.askedAt, now) : `for ${clockText(card.plannedAt, now)}`);
}

function Details({ card, now, styles }: { card: SendCard; now: number; styles: CardStyles }) {
  return (
    <View style={styles.details}>
      <Text selectable style={styles.small}>{`Chat id: ${card.chatId}`}</Text>
      <Text selectable style={styles.small}>{`Profile: ${card.profile}`}</Text>
      <Text style={styles.small}>{`Asked: ${clockText(card.askedAt, now)}`}</Text>
    </View>
  );
}

function Body({
  card,
  changes,
  styles,
  openFile,
}: {
  card: SendCard;
  changes: Changes;
  styles: CardStyles;
  openFile: OpenFile;
}) {
  return (
    <>
      <Problem text={problemText(card)} styles={styles} />
      {card.kind === "allow" ? (
        <Text style={styles.note}>
          Nothing goes out now. Your yes lets exactly this go out once, within 24 hours. The file may still change until
          then.
        </Text>
      ) : null}
      <BubbleList
        styles={styles}
        items={card.messages.map((message, at) => ({
          key: message.index,
          node: (
            <Message
              card={card}
              message={message}
              number={card.messages.length > 1 ? at + 1 : null}
              change={changes.get(message.index)}
              openFile={openFile}
              styles={styles}
            />
          ),
        }))}
      />
    </>
  );
}

function Message({
  card,
  message,
  number,
  change,
  openFile,
  styles,
}: {
  card: SendCard;
  message: CardMessage;
  /** Its place among several. */
  number: number | null;
  change: string | null | undefined;
  openFile: OpenFile;
  styles: CardStyles;
}) {
  const { index, attachments } = message;
  if (change === null) {
    const what = message.text.trim() || (attachments[0]?.name ?? "");
    return <ChangeLine text={`Removed: ${what}`} undo="Put back" onUndo={() => putMessageBack(card.id, index, message.text)} styles={styles} testID="send-card-removed" />;
  }
  const text = change ?? message.text;
  const editable = isEditable(card) && isUnsent(message);
  const name = number === null ? "message" : `message ${number}`;
  return (
    <Bubble
      text={text}
      edit={
        editable
          ? { label: text === "" ? `Add text to ${name}` : `Edit ${name}`, onPress: () => setDraft(card.id, { index, text }) }
          : null
      }
      mark={markOf(card, message)}
      note={
        editable && change !== undefined ? (
          <ChangeLine text="Your words" undo="Undo edit" onUndo={() => setChange(card.id, index, undefined)} styles={styles} testID="send-card-edited" />
        ) : null
      }
      styles={styles}
    >
      {attachments.length > 0 ? (
        <Attachments cardId={card.id} message={message} openFile={openFile} styles={styles} />
      ) : null}
    </Bubble>
  );
}

/** The two buttons that fit what the card is. */
function Choices({
  acts,
  card,
  changes,
  styles,
  busy,
  onAnswer,
  onUndoEdit,
}: {
  acts: string;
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
        acts={acts}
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
    return <Buttons acts={acts} styles={styles} busy={busy} quiet={null} main={{ label: "Close", onPress: () => onAnswer("close") }} />;
  }
  if (card.kind === "allow") {
    return (
      <Buttons
        acts={acts}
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
      acts={acts}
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

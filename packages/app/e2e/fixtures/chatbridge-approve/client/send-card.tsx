import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Pressable, Text, View } from "react-native";
import {
  CHECK_SAID_NO,
  OLD_AFTER_MS,
  decideCard,
  isOpen,
  isUnclear,
  isUnsent,
  waitsForJob,
  type CardMessage,
  type DecideInput,
  type JobTerms,
  type Refusal,
  type SendCard,
} from "../shared/approval";
import { fillIn } from "../shared/blanks";
import { APP_BUBBLES, APP_ICONS } from "./app-icons";
import { Attachments, type OpenFile } from "./attachments";
import {
  changeDraft,
  endDraft,
  forgetEdits,
  hasEdits,
  keepOpen,
  putMessageBack,
  removeMessage,
  removedText,
  setChange,
  setDraft,
  useChanges,
  useDraft,
  type Changes,
  type Edit,
} from "./card-memory";
import { EditView, type EditChip } from "./edit-view";
import { Countdown, PlanLine, TermsPanel, TimePanel, pickedFrom, planText, type PickedTime } from "./plan";
import { makePlanStyles, type PlanStyles } from "./plan-styles";
import {
  Bubble,
  BubbleList,
  Buttons,
  BusyButton,
  ChangeLine,
  Link,
  Problem,
  usePullToFold,
  useRest,
  type Choice,
  type Pull,
} from "./review-parts";
import { makeStyles, type CardStyles } from "./styles";
import { whenText } from "./times";
import {
  ageText,
  appName,
  chatName,
  chatTitle,
  clockText,
  lineText,
  markOf,
  openBlanks,
  plural,
  problemText,
  sentenceIn,
  shortAge,
  strangeBlanks,
  stretchesOf,
  unclearName,
} from "./wording";

const REFUSALS: Record<Exclude<Refusal, "confirm-old" | "confirm-again">, string> = {
  gone: "Already answered",
  changed: "The message changed. Look at it again.",
  files: "Its files changed on that machine, so it was not sent now. The agent has been told.",
  empty: "There is nothing to send",
  gaps: "A part of it is still missing",
  blanks: "The agent does not know that blank",
  past: "That time is over. Pick another one.",
  "not-owner": "Only you can answer this, from the Paseo app",
};

interface SendCardViewProps {
  card: SendCard;
  now: number;
  /** The host's clock minus this device's. */
  skew: number;
  theme: PluginTheme;
  compact: boolean;
  openFile: OpenFile;
  /** Null where the card always shows in full. */
  onFold: (() => void) | null;
  /** He just opened it, so its buttons are there at once. */
  opened?: boolean;
  /** The way to all sends. Null on that page itself. */
  onPage: (() => void) | null;
  /** Changes when the card moves. */
  place?: string;
}

/** One ask that waits for the owner, or that he can still change. Its buttons are the only code that answers one. */
export function SendCardView({ card, now, skew, theme, compact, openFile, onFold, opened = false, onPage, place = "" }: SendCardViewProps) {
  const styles = useMemo(() => makeStyles(theme, compact, APP_BUBBLES[card.platform]), [card.platform, compact, theme]);
  const plan = useMemo(() => makePlanStyles(theme), [theme]);
  const allChanges = withValues(card, useChanges(card.id));
  const kept = useDraft(card.id);
  const draft = kept && { ...kept, text: wordsWithValues(card, kept) };
  const toast = useToast();
  const [panel, setPanel] = useState(false);
  const [picked, setPicked] = useState<PickedTime | null>(null);
  const [ownTerms, setOwnTerms] = useState<JobTerms | null>(null);
  const { answer, busy, confirm, dropConfirm } = useAnswer(card, now, (action, extra) => {
    if (action === "stop") keepOpen(card.id);
    if (action === "stop" || action === "sent-already" || action === "close") return;
    forgetEdits(card.id);
    setPanel(false);
    setOwnTerms(null);
    // In the chat its line says so. Elsewhere the card leaves or moves, so say there that the tap counted.
    const done = onFold === null || onPage === null ? doneText(card, action, extra, now) : null;
    if (done) toast.show(done);
  });

  // He may have changed one here that went out from another device since.
  const canChange = (index: number) => isEditable(card) && card.messages.some((m) => m.index === index && isUnsent(m));
  const changes = new Map([...allChanges].filter(([index]) => canChange(index)));
  const typing = draft && canChange(draft.index) ? draft : undefined;
  const typingIn = card.messages.find((m) => m.index === typing?.index);
  const alone = card.messages.length === 1;
  const pull = usePullToFold(onFold);
  const [justOpened, setJustOpened] = useState(opened);
  useEffect(() => setJustOpened(false), []);
  // The words of an edit he leaves in any way stay as his change. An empty box is no wish to send nothing.
  const leaveEdit = useRef(() => {});
  leaveEdit.current = () => {
    // Of a message that is on its way too: if it fails, his words are there.
    const from = card.messages.find((m) => m.index === draft?.index);
    if (draft && from && !isEmpty(from, draft)) endDraft(card.id, draft, from.text);
    else if (draft) setDraft(card.id, undefined);
  };
  // One that went out or away meanwhile takes the text box with it, and so does another chat. While it counts down his
  // tap on the words has to stop it first.
  const orphan = draft !== undefined && !typing && card.state !== "holding";
  useEffect(() => {
    if (orphan) leaveEdit.current();
  }, [orphan]);
  useEffect(() => () => leaveEdit.current(), []);

  const forJob = waitsForJob(card);
  const terms = forJob && card.job ? (ownTerms ?? { waitMs: card.job.waitMs, anyHour: card.job.anyHour, validMs: card.job.validMs }) : null;
  const time = panel && !typing && !forJob && (card.state === "waiting" || card.state === "scheduled") ? (picked ?? pickedFrom(card.due ?? card.at, now)) : null;
  useHoldWhileChanging(card, (panel && !typing) || ownTerms !== null, draft !== undefined || changes.size > 0);

  const act = (action: Action, extra: Extra = {}) =>
    answer(action, {
      ...extra,
      changes: [...changes].map(([index, edit]) => (edit ? { index, text: edit.text, without: [...edit.without] } : { index, text: null })),
    });
  const [details, setDetails] = useState(false);
  // His saved edits too: "Undo edit" takes its own line away, and the buttons move up under his finger.
  const acts = `${card.digest} ${place} ${JSON.stringify([...allChanges])} ${panel}`;
  const question = confirm === "old" ? `Asked ${ageText(card.askedAt, now)}. Still send ${alone ? "it" : "them"}?` : againText(card);
  const line = planText(card, terms, ownTerms !== null, now);
  const strange = (typing ? [typing] : [...changes.values()]).flatMap((edit) => (edit ? strangeBlanks(card, edit.text) : []));
  const number = typingIn && !alone ? card.messages.indexOf(typingIn) + 1 : null;
  const strangeHint = strange.length > 0 ? `The agent does not know {${strange[0]}}. It fills only the parts that were there.` : null;
  if (typing && typingIn) {
    return (
      <Animated.View style={[styles.card, pull.style]} testID="send-card">
        <View {...pull.top}>
          <SlimHead card={card} number={number} styles={styles} onFold={onFold && pull.fold} />
        </View>
        <Problem text={problemText(card)} styles={styles} />
        <EditView
          label="Message text"
          text={typing.text}
          onChange={(text) => changeDraft(card.id, { text })}
          chips={chipsOf(card, typingIn, typing)}
          hint={strangeHint}
          onCancel={() => setDraft(card.id, undefined)}
          onRemove={alone ? null : () => removeMessage(card.id, typing)}
          onDone={() => leaveEdit.current()}
          blocked={isEmpty(typingIn, typing)}
          compact={compact}
          styles={styles}
        />
      </Animated.View>
    );
  }
  const only = alone ? card.messages[0] : undefined;
  const changed = only && changes.get(only.index);
  return (
    <Animated.View style={[styles.card, pull.style]} testID="send-card">
      <Head
        card={card}
        mark={changedText(changes)}
        off={[...changes.values()].reduce((sum, edit) => sum + (edit?.without.length ?? 0), 0)}
        now={now}
        styles={styles}
        details={details}
        onDetails={() => setDetails((shown) => !shown)}
        onFold={onFold}
        pull={pull}
      />
      {details ? <Details card={card} now={now} styles={styles} onPage={onPage} /> : null}
      <Body
        card={card}
        changes={changes}
        styles={styles}
        plan={plan}
        pull={pull}
        openFile={isOpen(card.state) ? openFile : null}
        onStopToEdit={() => answer("stop")}
      />
      {only && changed ? (
        <View style={styles.changedRow}>
          <ChangedLine cardId={card.id} message={only} change={changed} styles={styles} />
        </View>
      ) : null}
      {!panel && sentenceIn(card) ? <Text style={plan.hint}>{`${sentenceIn(card)}: the agent writes up to 200 characters here`}</Text> : null}
      {card.state === "waiting" && card.job?.done && !card.error && !panel ? (
        <Text style={plan.hint}>It does not go out by itself. Only when you tap Send.</Text>
      ) : null}
      {isOpen(card.state) ? null : <Text style={plan.ended}>{lineText(card, now)}</Text>}
      {strangeHint ? <Text style={plan.hint}>{strangeHint}</Text> : null}
      {confirm ? (
        <>
          <Text style={styles.question}>{question}</Text>
          <Buttons
            acts={acts}
            styles={styles}
            busy={busy}
            quiet={{ label: "Not now", onPress: dropConfirm }}
            main={{ label: "Yes, send", onPress: () => act("send", { confirm }) }}
          />
        </>
      ) : (
        <>
          {card.state === "holding" ? <Countdown card={card} skew={skew} plan={plan} /> : null}
          {line && !panel ? <PlanLine icon={forJob ? "Timer" : "Clock"} text={line} onPress={() => setPanel(true)} plan={plan} /> : null}
          {panel && terms && card.job ? <TermsPanel job={card.job} terms={terms} onTerms={setOwnTerms} plan={plan} /> : null}
          {time ? <TimePanel picked={time} onPick={setPicked} withNow={card.at !== null || card.state === "scheduled"} now={now} plan={plan} /> : null}
          <Choices
            acts={acts}
            card={card}
            changes={changes}
            styles={styles}
            plan={plan}
            now={now}
            busy={busy}
            blocked={strange.length > 0}
            time={time}
            terms={terms}
            newTerms={ownTerms !== null}
            opened={justOpened}
            onBack={panel ? () => setPanel(false) : null}
            onAnswer={act}
            onTime={() => {
              setPicked(null);
              setPanel(true);
            }}
            onUndo={
              changes.size > 0 || ownTerms
                ? () => {
                    forgetEdits(card.id);
                    setOwnTerms(null);
                  }
                : null
            }
          />
        </>
      )}
    </Animated.View>
  );
}

/** What stands beside the words while he changes them: what the agent still fills in, then the files. */
function chipsOf(card: SendCard, message: CardMessage, draft: Edit & { index: number }): EditChip[] {
  const { text, without } = draft;
  const inText = openBlanks(card, message, text);
  const blanks = card.job?.done ? [] : openBlanks(card, message);
  const setWithout = (next: number[]) => changeDraft(card.id, { without: next });
  return [
    ...message.attachments.map(({ index, name, kind }): EditChip => {
      const off = without.includes(index);
      return {
        key: index,
        icon: kind === "image" ? "Image" : "FileText",
        label: name,
        look: off ? "off" : "plain",
        action: off
          ? { icon: "Undo2", label: `Put ${name} back`, onPress: () => setWithout(without.filter((at) => at !== index)) }
          : { icon: "X", label: `Take ${name} off`, onPress: () => setWithout([...without, index]) },
      };
    }),
    ...[...new Set(blanks)].map((name): EditChip =>
      inText.includes(name)
        ? { key: `blank ${name}`, icon: "Hourglass", label: name, look: "blank" }
        : { key: `blank ${name}`, icon: "Plus", label: name, look: "off", insert: `{${name}}` },
    ),
  ];
}

/** What a toast says about a tap where the card itself goes away. */
function doneText(card: SendCard, action: Action, { at }: Extra, now: number): string | null {
  if (action === "send") return `On its way to ${chatName(card)}`;
  if (action === "later" && at !== undefined) return `It goes to ${chatName(card)} ${whenText(at, now)}`;
  return action === "when-done" ? `It goes to ${chatName(card)} when the job is done` : null;
}

/**
 * Tells the host that he is changing a send that goes out by itself, so it does not leave under his hands. Words he
 * left half changed on this device keep holding it: then the card asks him at its time.
 */
function useHoldWhileChanging(card: SendCard, picking: boolean, changed: boolean): void {
  const decide = useRpc(decideCard);
  const told = useRef(false);
  const byItself = card.state === "scheduled" || card.state === "armed";
  const holding = byItself && (picking || changed);
  const tell = useRef((_editing: boolean) => {});
  tell.current = (editing) => {
    told.current = editing;
    // Away from the host nothing is saved either, and the host sends what he said yes to.
    decide({ id: card.id, action: "edit", seen: card.digest, editing }).catch(() => {});
  };
  useEffect(() => {
    // A save, or its time, ended it on the host already.
    if (!byItself) told.current = false;
    else if (holding !== told.current) tell.current(holding);
  }, [byItself, holding]);
  useEffect(
    () => () => {
      // The edit he leaves has ended by now, maybe with nothing changed: the last draw does not know that.
      if (told.current && !hasEdits(card.id)) tell.current(false);
    },
    [],
  );
}

/** The agent was done while he wrote: what it filled in goes into his words too. */
const wordsWithValues = (card: SendCard, { index, text }: Edit & { index: number }): string => {
  const filled = card.messages.find((m) => m.index === index)?.filled;
  return filled ? fillIn(text, filled.values) : text;
};
const withValues = (card: SendCard, changes: Changes): Changes =>
  new Map([...changes].map(([index, edit]) => [index, edit && { ...edit, text: wordsWithValues(card, { ...edit, index }) }]));

/** His words and files can change until it goes out. While it counts down a tap stops it first. */
const isEditable = ({ state, messages }: SendCard): boolean =>
  state === "waiting" || state === "armed" || state === "scheduled" || (state === "failed" && !messages.some(isUnclear));

const isEmpty = (message: CardMessage, { text, without }: Edit): boolean =>
  text.trim() === "" && message.attachments.every(({ index }) => without.includes(index));

function againText(card: SendCard): string {
  if (card.messages.length === 1) return "Send it a second time?";
  const more = card.messages.some(isUnsent) ? " The rest goes out after it." : "";
  return `Send ${unclearName(card)} a second time?${more}`;
}

type Action = DecideInput["action"];
type Extra = Pick<DecideInput, "changes" | "confirm" | "at" | "terms">;

function useAnswer(card: SendCard, now: number, onDone: (action: Action, extra: Extra) => void) {
  const decide = useRpc(decideCard);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // His second yes is for what the card said when it asked, so the question goes when the card changes, also when
  // another device changed it.
  const [question, setQuestion] = useState<{ confirm: DecideInput["confirm"]; digest: string } | null>(null);
  const setConfirm = (confirm: DecideInput["confirm"]) => setQuestion({ confirm, digest: card.digest });

  const answer = async (action: Action, extra: Extra = {}) => {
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
        else onDone(action, extra);
      }
    } catch (err) {
      // The answer may have arrived all the same. The card shows what is true once the host is back.
      toast.error(err instanceof Error ? err.message : "Could not reach the host");
    } finally {
      setBusy(false);
    }
  };
  return {
    answer: (action: Action, extra?: Extra) => void answer(action, extra),
    busy,
    confirm: question?.digest === card.digest && card.state !== "sending" ? question.confirm : undefined,
    dropConfirm: () => setQuestion(null),
  };
}

export function AppIcon({ card, size, styles }: { card: SendCard; size: number; styles: CardStyles }) {
  const icon = APP_ICONS[card.platform];
  return icon ? (
    <Icon icon={icon} size={size} />
  ) : (
    <Icon name="MessageCircle" size={size} color={styles.muted.color} />
  );
}

/** The head while he changes the words: one line, the rest of the room is for them. */
function SlimHead({ card, number, styles, onFold }: { card: SendCard; number: number | null; styles: CardStyles; onFold: (() => void) | null }) {
  return (
    <View style={styles.headSlim}>
      {onFold ? <View style={styles.grip} /> : null}
      <AppIcon card={card} size={18} styles={styles} />
      <Text numberOfLines={1} style={styles.headSlimText}>
        <Text style={styles.headSlimName}>{chatTitle(card)}</Text>
        {number === null ? ` · ${appName(card)}` : ` · message ${number} of ${card.messages.length}`}
      </Text>
      {onFold ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Fold. Your words stay." onPress={onFold} style={styles.headSlimFold} testID="send-card-fold">
          <Icon name="ChevronDown" size={20} color={styles.muted.color} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** One he took out by a slip of the thumb must not go unseen. */
function changedText(changes: ReadonlyMap<number, Edit | null>): string | null {
  const removed = [...changes.values()].filter((edit) => edit === null).length;
  if (removed > 0) return `${removed} removed`;
  return changes.size > 0 ? "changed" : null;
}

function Head({
  card,
  mark,
  off,
  now,
  styles,
  details,
  onDetails,
  onFold,
  pull,
}: {
  card: SendCard;
  /** What he changed, maybe in a message out of sight. In the place of the age. */
  mark: string | null;
  /** How many files he took off here. */
  off: number;
  now: number;
  styles: CardStyles;
  details: boolean;
  onDetails: () => void;
  onFold: (() => void) | null;
  pull: Pull;
}) {
  return (
    <View style={onFold ? styles.head : [styles.head, styles.headAlone]} {...pull.top}>
      {onFold ? <View style={styles.grip} /> : null}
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
          {`${appName(card)} · ${summary(card, off, mark ?? shortAge(card.askedAt, now))}`}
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
/** What it holds, and one word more: a phone has one line here. */
function summary(card: SendCard, off: number, last: string): string {
  const count = card.messages.length;
  const files = card.messages.reduce((sum, m) => sum + m.attachments.length, 0) - off;
  const what = count > 1 ? `${count} messages · ` : files > 0 ? `${plural(files, "file")} · ` : "";
  return what + last;
}

function Details({ card, now, styles, onPage }: { card: SendCard; now: number; styles: CardStyles; onPage: (() => void) | null }) {
  return (
    <View style={styles.details}>
      <Text selectable style={styles.small}>{`Chat id: ${card.chatId}`}</Text>
      <Text selectable style={styles.small}>{`Profile: ${card.profile}`}</Text>
      <Text style={styles.small}>{`Asked: ${clockText(card.askedAt, now)}`}</Text>
      {onPage ? <Link icon="ArrowUpRight" label="All sends" onPress={onPage} styles={styles} /> : null}
    </View>
  );
}

function Body({
  card,
  changes,
  styles,
  plan,
  pull,
  openFile,
  onStopToEdit,
}: {
  card: SendCard;
  changes: Changes;
  styles: CardStyles;
  plan: PlanStyles;
  pull: Pull;
  openFile: OpenFile;
  onStopToEdit: () => void;
}) {
  return (
    <>
      <Problem text={problemText(card)} styles={styles} />
      <BubbleList
        styles={styles}
        pull={pull}
        items={card.messages.map((message, at) => ({
          key: message.index,
          node: (
            <Message
              card={card}
              message={message}
              number={card.messages.length > 1 ? at + 1 : null}
              change={changes.get(message.index)}
              openFile={openFile}
              onStopToEdit={onStopToEdit}
              styles={styles}
              plan={plan}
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
  onStopToEdit,
  styles,
  plan,
}: {
  card: SendCard;
  message: CardMessage;
  /** Its place among several. */
  number: number | null;
  change: Edit | null | undefined;
  openFile: OpenFile;
  onStopToEdit: () => void;
  styles: CardStyles;
  plan: PlanStyles;
}) {
  const { index, attachments } = message;
  if (change === null) {
    const what = (removedText(card.id, index) ?? message.text).trim() || (attachments[0]?.name ?? "");
    return <ChangeLine text={`Removed: ${what}`} undo="Put back" onUndo={() => putMessageBack(card.id, index, message.text)} styles={styles} testID="send-card-removed" />;
  }
  const { text, without } = change ?? { text: message.text, without: [] };
  const editable = isUnsent(message) && isEditable(card);
  const name = number === null ? "message" : `message ${number}`;
  const label = text === "" ? `Add text to ${name}` : `Edit ${name}`;
  const startTyping = () => setDraft(card.id, { index, text, without });
  const off = attachments.filter((file) => without.includes(file.index)).map((file) => file.name);
  let edit = editable ? { label, onPress: startTyping } : null;
  if (card.state === "holding") {
    edit = {
      label: `Stop and edit ${name}`,
      onPress: () => {
        onStopToEdit();
        startTyping();
      },
    };
  }
  return (
    <Bubble
      text={text}
      words={<Words card={card} message={message} edited={text === message.text ? undefined : text} plan={plan} />}
      edit={edit}
      mark={markOf(card, message)}
      note={
        // With one message this line stands over the buttons, where no scroll takes it away.
        editable && change && number !== null ? <ChangedLine cardId={card.id} message={message} change={change} styles={styles} /> : null
      }
      styles={styles}
    >
      {attachments.length > off.length ? (
        <Attachments cardId={card.id} jobDone={card.job?.done === true} message={message} without={without} openFile={openFile} styles={styles} plan={plan} />
      ) : null}
    </Bubble>
  );
}

/** His own change to one message, until it goes out or he takes it back. */
function ChangedLine({ cardId, message, change, styles }: { cardId: string; message: CardMessage; change: Edit; styles: CardStyles }) {
  const off = message.attachments.filter((file) => change.without.includes(file.index)).map((file) => file.name);
  return (
    <ChangeLine
      text={off.length === 0 ? "Changed" : `Changed, without ${off.join(", ")}`}
      undo="Undo"
      onUndo={() => setChange(cardId, message.index, undefined)}
      styles={styles}
      testID="send-card-edited"
    />
  );
}

/** What the agent still has to fill in, and what it filled in, stand out from the words he read before. */
function Words({ card, message, edited, plan }: { card: SendCard; message: CardMessage; edited?: string; plan: PlanStyles }) {
  return stretchesOf(card, message, edited).map(({ text, as }, at) =>
    as === "plain" ? (
      text
    ) : (
      <Text key={at} style={as === "blank" ? plan.blank : plan.filled} testID={`send-card-${as}`}>
        {as === "blank" ? `\u00a0${text}\u00a0` : text}
      </Text>
    ),
  );
}

interface ChoicesProps {
  acts: string;
  card: SendCard;
  changes: Changes;
  styles: CardStyles;
  plan: PlanStyles;
  now: number;
  busy: boolean;
  blocked: boolean;
  /** Set while the time panel is open. */
  time: PickedTime | null;
  /** Set for a send whose job is not done. */
  terms: JobTerms | null;
  /** He changed the terms of one he said yes to. */
  newTerms: boolean;
  onAnswer: (action: Action, extra?: Extra) => void;
  /** Closes the open panel. Null while there is none. */
  onBack: (() => void) | null;
  /** Opens the time panel. */
  onTime: () => void;
  /** Takes back what he changed here. Null while that is nothing. */
  onUndo: (() => void) | null;
  /** He just opened the card. */
  opened: boolean;
}

/** The buttons that fit what the card is. */
function Choices({ acts, card, changes, styles, plan, now, busy, blocked, time, terms, newTerms, onAnswer, onBack, onTime, onUndo, opened }: ChoicesProps) {
  if (!isOpen(card.state)) return null;
  if (card.state === "sending") return <BusyButton label="Sending…" styles={styles} />;
  const row = { acts, styles, busy, opened };
  if (card.messages.some(isUnclear)) {
    return (
      <Buttons
        {...row}
        quiet={{ label: "Send again", onPress: () => onAnswer("send") }}
        main={{ label: "It went out", onPress: () => onAnswer("sent-already") }}
      />
    );
  }
  // What is in the chat already must not go out twice, so a part send can only be put away.
  const unsent = card.messages.filter(isUnsent);
  if (unsent.length === 0) {
    return <Buttons {...row} quiet={null} main={{ label: "Close", onPress: () => onAnswer("close") }} />;
  }
  if (card.state === "holding") {
    return (
      <Buttons
        {...row}
        quiet={{ label: "Send now", onPress: () => onAnswer("send") }}
        main={{ label: "Stop", tone: "stop", onPress: () => onAnswer("stop") }}
      />
    );
  }
  const kept = unsent.filter((m) => changes.get(m.index) !== null);
  const editOf = (m: CardMessage): Edit => changes.get(m.index) ?? { text: m.text, without: [] };
  const nothing = kept.length === 0 || kept.some((m) => isEmpty(m, editOf(m)));
  const started = unsent.length < card.messages.length;
  const decline = { label: started ? "Stop here" : "Don't send", onPress: () => onAnswer("decline") };
  const back = onBack ? { label: "Back", onPress: onBack } : null;
  const undo = onUndo ? { label: "Undo", onPress: onUndo } : null;

  if (terms) {
    const changed = undo !== null && (newTerms || changes.size > 0);
    if (card.state === "armed" && !changed) {
      return <QuietRow {...row} choices={back ? [back] : [decline, { label: "Take back my yes", onPress: () => onAnswer("stop") }]} />;
    }
    return (
      <Buttons
        {...row}
        blocked={blocked || nothing}
        quiet={back ?? (card.state === "armed" ? undo : decline)}
        main={{ label: card.state === "armed" ? "Save" : "Send when done", onPress: () => onAnswer("when-done", { terms }) }}
      />
    );
  }

  const missing = kept.flatMap((m) => {
    const { text, without } = editOf(m);
    const files = m.attachments.filter((file) => file.path === null && !without.includes(file.index));
    return [...openBlanks(card, m, text === m.text ? undefined : text), ...files.map((file) => file.name)];
  });
  const off = blocked || nothing || missing.length > 0;
  const hint = missing.length > 0 ? <Text style={plan.hint}>{`Still missing: ${missing.join(", ")}. Tap the message to change it, or ask the agent.`}</Text> : null;

  if (time) {
    const at = time.at;
    return (
      <>
        {hint}
        <Buttons
          {...row}
          acts={`${acts} ${at === null || at === "now" ? at : "later"}`}
          blocked={off || at === null || (at !== "now" && at <= now)}
          quiet={back}
          main={
            typeof at === "number"
              ? { label: `Send ${whenText(at, now)}`, onPress: () => onAnswer("later", { at }) }
              : { label: at === null ? "Send later" : "Send now", onPress: () => onAnswer("send") }
          }
        />
      </>
    );
  }
  if (card.state === "scheduled") {
    if (!undo) return <QuietRow {...row} choices={[decline, { label: "Send now", onPress: () => onAnswer("send") }]} />;
    return <Buttons {...row} blocked={off} quiet={undo} main={{ label: "Save", onPress: () => onAnswer("later", { at: card.due ?? now }) }} />;
  }
  const { at, state } = card;
  if (state === "waiting" && at !== null && at > now) {
    return (
      <>
        {hint}
        <Buttons
          {...row}
          blocked={off}
          quiet={decline}
          main={{ label: `Send ${whenText(at, now)}`, onPress: () => onAnswer("later", { at }) }}
        />
      </>
    );
  }
  return (
    <>
      {hint}
      <Buttons
        {...row}
        blocked={off}
        quiet={decline}
        extra={state === "waiting" ? { label: "Later", onPress: onTime } : null}
        extraBlocked={off}
        main={{ label: sendLabel(card, kept.length, started), tone: checkSaidNo(card) ? "plain" : undefined, onPress: () => onAnswer("send") }}
      />
    </>
  );
}

/**
 * For a send that goes out by itself: nothing here is what he most likely wants, so no button is the big one. The first
 * stands at the other edge, so a slip does not do the opposite.
 */
function QuietRow({ acts, styles, busy, opened, choices }: { acts: string; styles: CardStyles; busy: boolean; opened: boolean; choices: readonly Choice[] }) {
  const { resting, finger, guard } = useRest([acts, ...choices.map(({ label }) => label)].join("\n"), opened);
  const off = busy || resting;
  return (
    <View style={styles.buttons} {...finger}>
      {choices.map(({ label, onPress }, at) => (
        <Pressable
          key={label}
          accessibilityRole="button"
          disabled={off}
          onPress={guard(onPress)}
          style={[styles.quiet, at === choices.length - 1 ? styles.outlined : styles.quietFirst, off && styles.faded]}
          testID={`send-card-${label}`}
        >
          <Text numberOfLines={1} style={styles.quietText}>
            {label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** That check runs again at the send, so a tap is a new try and not a way around it. */
const checkSaidNo = (card: SendCard): boolean => card.error?.includes(CHECK_SAID_NO) === true;

function sendLabel(card: SendCard, count: number, started: boolean): string {
  if (started) return count > 1 ? `Send the other ${count}` : "Send the other one";
  if (card.state === "failed" || checkSaidNo(card)) return "Try again";
  if (count > 1) return count === 2 ? "Send both" : `Send all ${count}`;
  return "Send";
}

export function FoldedLine({
  card,
  now,
  place,
  styles,
  onOpen,
}: {
  card: SendCard;
  now: number;
  /** Changes when the lines move. One can come up where his finger was when he tapped Send. */
  place: string;
  styles: CardStyles;
  onOpen: () => void;
}) {
  const { resting, finger, guard } = useRest(place);
  return (
    <Pressable accessibilityRole="button" disabled={resting} {...finger} onPress={guard(onOpen)} style={styles.line} testID="send-card-line">
      {card.state === "sending" ? <ActivityIndicator size="small" color={styles.muted.color} /> : <AppIcon card={card} size={20} styles={styles} />}
      <Text numberOfLines={2} style={styles.lineText}>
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

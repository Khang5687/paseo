import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import {
  CHECK_SAID_NO,
  OLD_AFTER_MS,
  decideCard,
  isOpen,
  isUnclear,
  isUnsent,
  titleOf,
  waitsForJob,
  type CardMessage,
  type DecideInput,
  type JobTerms,
  type Refusal,
  type SendCard,
} from "../shared/approval";
import { fillIn } from "../shared/blanks";
import { EMAIL, shortTo } from "../shared/mail";
import type { Note } from "../shared/notes";
import { APP_BUBBLES, APP_ICONS } from "./app-icons";
import { Attachments, type OpenFile } from "./attachments";
import {
  changeDraft,
  changesNow,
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
  type Draft,
  type Edit,
  type MailField,
} from "./card-memory";
import { EditView, type EditChip } from "./edit-view";
import { LearnSwitch } from "./learn-switch";
import { MailMessage, faultOf, fieldOf, isEmptyMail, peopleOf } from "./mail-parts";
import { makeMailStyles, type MailStyles } from "./mail-styles";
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
  asItIsText,
  appName,
  chatName,
  clockText,
  lineText,
  mailParts,
  markOf,
  notesOf,
  openBlanks,
  plural,
  problemText,
  sentenceIn,
  shortAge,
  shownWords,
  unclearName,
} from "./wording";

const REFUSALS: Record<Exclude<Refusal, "confirm-old" | "confirm-again">, string> = {
  gone: "Already answered",
  changed: "The message changed. Look at it again.",
  files: "Its files changed on that machine, so it was not sent now. The agent has been told.",
  empty: "There is nothing to send",
  mail: "An address or the subject is missing or wrong",
  gaps: "A part of it is still missing",
  notes: "A note to the agent is still in it",
  "no-agent": "No agent can edit it: it did not come from a chat",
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
  const mailStyles = useMemo(() => makeMailStyles(theme), [theme]);
  const allChanges = useChanges(card.id);
  const kept = useDraft(card.id);
  const draft = kept && { ...kept, text: wordsWithValues(card, kept) };
  const toast = useToast();
  const [panel, setPanel] = useState(false);
  const [picked, setPicked] = useState<PickedTime | null>(null);
  const [ownTerms, setOwnTerms] = useState<JobTerms | null>(null);
  const setLearn = useLearn(card);
  const { answer, ask, busy, asked, dropConfirm } = useAnswer(card, now, (action, extra) => {
    if (action === "stop") keepOpen(card.id);
    if (action === "stop" || action === "sent-already" || action === "close") return;
    forgetEdits(card.id);
    setPanel(false);
    setOwnTerms(null);
    // In the chat the pill says so. Elsewhere the card leaves or moves, so say there that the tap counted.
    const done = onFold === null || onPage === null ? doneText(card, action, extra, now) : null;
    if (done) toast.show(done);
  });

  // He may have changed one here that went out from another device since.
  const canChange = (index: number) => isEditable(card) && card.messages.some((m) => m.index === index && isUnsent(m));
  const changesIn = (all: Changes): Changes => new Map([...withValues(card, all)].filter(([index]) => canChange(index)));
  const changes = changesIn(allChanges);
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
    if (draft && from && !isEmpty(from, draft)) endDraft(card.id, draft, from);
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
  // Any of these and nothing goes out: the agent gets them first.
  const notes = isEditable(card) ? card.messages.flatMap((m) => (isUnsent(m) && changes.get(m.index) !== null ? notesOf(card, m, changes.get(m.index)?.text) : [])) : [];
  const isNoted = notes.length > 0;
  const isPanel = panel && !isNoted;
  const terms = forJob && card.job ? (ownTerms ?? { waitMs: card.job.waitMs, anyHour: card.job.anyHour, validMs: card.job.validMs }) : null;
  const time = isPanel && !typing && !forJob && (card.state === "waiting" || card.state === "scheduled") ? (picked ?? pickedFrom(card.due ?? card.at, now)) : null;
  useHoldWhileChanging(card, (isPanel && !typing) || ownTerms !== null, draft !== undefined || changes.size > 0);

  const act = (action: Action, extra: Extra = {}) =>
    answer(action, {
      ...extra,
      // Read now: the words of the box he just left are not drawn yet.
      changes: [...changesIn(changesNow(card.id))].map(([index, edit]) => {
        if (!edit) return { index, text: null };
        const { mail } = card.messages.find((m) => m.index === index) ?? {};
        return { index, text: edit.text, without: [...edit.without], ...(mail ? peopleOf(mail, edit) : {}) };
      }),
    });
  const [details, setDetails] = useState(false);
  // His saved edits too: "Undo edit" takes its own line away, and the buttons move up under his finger.
  const acts = `${card.digest} ${place} ${JSON.stringify([...allChanges])} ${isPanel}`;
  // Without a note in it any more there is nothing left to ask.
  const doubt = asked?.confirm === "braces" && !isNoted ? null : asked;
  const line = planText(card, terms, ownTerms !== null, now);
  const number = typingIn && !alone ? card.messages.indexOf(typingIn) + 1 : null;
  if (typing && typingIn) {
    const field = fieldOf(typingIn, typing, typing.field);
    const isNote = !field?.isAddresses && notesOf(card, typingIn, typing.text).length > 0;
    // Of several he may want to write a note in the next one too. Then the button is on the card.
    const goesNow = isNote && alone && card.agentId !== null;
    return (
      <Animated.View style={[styles.card, pull.style]} testID="send-card">
        <View {...pull.top}>
          <SlimHead card={card} what={field?.name ?? (number === null ? appName(card) : `message ${number} of ${card.messages.length}`)} styles={styles} onFold={onFold && pull.fold} />
        </View>
        <Problem text={problemText(card)} styles={styles} />
        <EditView
          // Another part is another box, with a cursor of its own.
          key={typing.field}
          label={field?.name ?? "Message text"}
          text={field?.text ?? typing.text}
          onChange={(text) => changeDraft(card.id, field ? field.put(text) : { text })}
          chips={chipsOf(card, typingIn, typing)}
          hint={isNote ? NOTE_HINT : field?.isAddresses ? "One address on each line" : null}
          isAddresses={field?.isAddresses}
          onCancel={() => setDraft(card.id, undefined)}
          onRemove={alone ? null : () => removeMessage(card.id, typing)}
          done={goesNow ? "Let agent edit" : undefined}
          onLeave={() => leaveEdit.current()}
          onDone={() => {
            leaveEdit.current();
            if (goesNow) act("rewrite");
          }}
          blocked={isEmpty(typingIn, typing)}
          compact={compact}
          styles={styles}
        />
      </Animated.View>
    );
  }
  const only = alone ? card.messages[0] : undefined;
  const changed = only && changes.get(only.index);
  const rewritten = only && !changed && isEditable(card) && only.beforeRewrite !== null;
  const fault = only && isEditable(card) ? faultOf(only, changed ?? undefined) : null;
  const learns = isOpen(card.state) && card.state !== "sending" && card.state !== "rewriting" && !isNoted && card.messages.some((m) => isRewritten(m, changes.get(m.index)));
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
        mailStyles={mailStyles}
        pull={pull}
        openFile={isOpen(card.state) ? openFile : null}
        onStopToEdit={() => answer("stop")}
      />
      {(only && changed) || rewritten || learns ? (
        <View style={styles.changedRow}>
          {only && changed ? <ChangedLine cardId={card.id} message={only} change={changed} styles={styles} /> : null}
          {rewritten ? <RewrittenLine cardId={card.id} message={only} styles={styles} /> : null}
          {learns ? <LearnSwitch value={card.learn} onChange={setLearn} styles={styles} /> : null}
        </View>
      ) : null}
      {fault ? <Text style={plan.hint}>{`${fault}. Tap it to change it.`}</Text> : null}
      {!isPanel && sentenceIn(card) && card.state !== "rewriting" ? <Text style={plan.hint}>{`${sentenceIn(card)}: the agent writes up to 200 characters here`}</Text> : null}
      {card.state === "waiting" && card.job?.done && !card.error && !isPanel && !isNoted ? (
        <Text style={plan.hint}>It does not go out by itself. Only when you tap Send.</Text>
      ) : null}
      {isOpen(card.state) ? null : <Text style={plan.ended}>{lineText(card, now)}</Text>}
      {card.state === "rewriting" ? <Text style={plan.hint}>The agent is editing it. It comes back here for your yes.</Text> : null}
      {isNoted && !doubt ? <Text style={plan.hint}>{card.agentId === null ? `${REFUSALS["no-agent"]}.` : NOTE_HINT}</Text> : null}
      {doubt ? (
        <>
          <Text style={styles.question}>{questionText(card, doubt, notes, now)}</Text>
          <Buttons
            acts={acts}
            styles={styles}
            busy={busy}
            quiet={{ label: "Not now", onPress: dropConfirm }}
            main={{ label: doubt.action === "send" ? "Yes, send" : `Yes, ${goesText(doubt, now)}`, onPress: () => act(doubt.action, { ...doubt.extra, confirm: doubt.confirm }) }}
          />
        </>
      ) : (
        <>
          {card.state === "holding" ? <Countdown card={card} skew={skew} plan={plan} /> : null}
          {line && !isPanel && !isNoted ? <PlanLine icon={forJob ? "Timer" : "Clock"} text={line} onPress={() => setPanel(true)} plan={plan} /> : null}
          {isPanel && terms && card.job ? <TermsPanel job={card.job} terms={terms} onTerms={setOwnTerms} plan={plan} /> : null}
          {time ? <TimePanel picked={time} onPick={setPicked} withNow={card.at !== null || card.state === "scheduled"} now={now} plan={plan} /> : null}
          <Choices
            acts={acts}
            card={card}
            changes={changes}
            styles={styles}
            plan={plan}
            now={now}
            busy={busy}
            isNoted={isNoted}
            time={time}
            terms={terms}
            newTerms={ownTerms !== null}
            opened={justOpened}
            onBack={isPanel ? () => setPanel(false) : null}
            onAnswer={act}
            onAsItIs={(action, extra) => ask("braces", action, extra)}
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
function chipsOf(card: SendCard, message: CardMessage, draft: Draft): EditChip[] {
  const { text, without, field } = draft;
  if (field === "to" || field === "cc") return [];
  const inText = openBlanks(card, message, text);
  const blanks = card.job?.done ? [] : openBlanks(card, message);
  const setWithout = (next: number[]) => changeDraft(card.id, { without: next });
  return [
    ...(card.agentId === null ? [] : [{ key: "note", icon: "Bot", label: "Note to agent", look: "plain", isNote: true } as const]),
    ...(field === "subject" ? [] : message.attachments).map(({ index, name, kind }): EditChip => {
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
function doneText(card: SendCard, action: Action, { at, changes }: Extra, now: number): string | null {
  const to = changes?.[0]?.to;
  const name = to ? shortTo(to) : chatName(card);
  if (action === "send") return `On its way to ${name}`;
  if (action === "rewrite") return "The agent edits it. It comes back here.";
  if (action === "later" && at !== undefined) return `It goes to ${name} ${whenText(at, now)}`;
  return action === "when-done" ? `It goes to ${name} when the job is done` : null;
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

/** Not out yet, and it says other words than the agent wrote, here or on the host. */
const isRewritten = (message: CardMessage, edit: Edit | null | undefined): boolean =>
  message.state !== "sent" && message.partsSent === 0 && edit !== null && (edit?.text ?? message.text).trimEnd() !== (message.agentText ?? message.text).trimEnd();

/** Turns the switch on the host, so it is the same on all his devices. False when that did not work. */
function useLearn(card: SendCard): (learn: boolean) => Promise<boolean> {
  const decide = useRpc(decideCard);
  const toast = useToast();
  return async (learn) => {
    try {
      const { reason } = await decide({ id: card.id, action: "learn", seen: card.digest, learn });
      if (reason) toast.show(REFUSALS[reason === "not-owner" ? reason : "gone"], { variant: "warning" });
      return reason === null;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reach the host");
      return false;
    }
  };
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

const isEmpty = (message: CardMessage, edit: Edit): boolean =>
  message.mail ? isEmptyMail(message, edit) : edit.text.trim() === "" && message.attachments.every(({ index }) => edit.without.includes(index));

const NOTE_HINT = "The {braces} are for the agent. Nothing goes out before your next yes.";

/** When it goes out with that yes, inside a sentence. */
const goesText = ({ action, extra }: Doubt, now: number): string =>
  action === "when-done" ? "when the job is done" : action === "later" && extra.at !== undefined ? whenText(extra.at, now) : "now";

/** Why he has to say yes once more. */
function questionText(card: SendCard, doubt: Doubt, notes: readonly Note[], now: number): string {
  if (doubt.confirm === "again") return againText(card);
  if (doubt.confirm === "braces") return asItIsText(card, notes, goesText(doubt, now), now);
  return `Asked ${ageText(card.askedAt, now)}. Still send ${card.messages.length === 1 ? "it" : "them"}?`;
}

function againText(card: SendCard): string {
  if (card.messages.length === 1) return "Send it a second time?";
  const more = card.messages.some(isUnsent) ? " The rest goes out after it." : "";
  return `Send ${unclearName(card)} a second time?${more}`;
}

type Action = DecideInput["action"];
type Extra = Pick<DecideInput, "changes" | "confirm" | "at" | "terms">;
type OnAnswer = (action: Action, extra?: Extra) => void;

/** A question before a send, and what his yes to it does. */
interface Doubt {
  confirm: NonNullable<DecideInput["confirm"]>;
  action: Action;
  extra: Extra;
  /** The card as it was when it asked. */
  digest: string;
}

export function useAnswer(card: SendCard, now: number, onDone: (action: Action, extra: Extra) => void) {
  const decide = useRpc(decideCard);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // His second yes is for what the card said when it asked, so the question goes when the card changes, also when
  // another device changed it.
  const [question, setQuestion] = useState<Doubt | null>(null);
  const ask = (confirm: Doubt["confirm"], action: Action, extra: Extra = {}) => setQuestion({ confirm, action, extra, digest: card.digest });

  const answer = async (action: Action, extra: Extra = {}) => {
    if (action === "send" && !extra.confirm) {
      if (card.messages.some(isUnclear)) return ask("again", action, extra);
      if (now - card.askedAt > OLD_AFTER_MS) return ask("old", action, extra);
    }
    setBusy(true);
    try {
      const { reason } = await decide({ id: card.id, action, seen: card.digest, ...(card.platform === EMAIL ? { knowsMail: true } : {}), ...extra });
      if (reason === "confirm-old") ask("old", action, extra);
      else if (reason === "confirm-again") ask("again", action, extra);
      else if (reason === "notes") ask("braces", action, extra);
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
    /** Asks first, and answers with his second yes. */
    ask,
    busy,
    asked: question?.digest === card.digest && card.state !== "sending" ? question : null,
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
function SlimHead({ card, what, styles, onFold }: { card: SendCard; what: string; styles: CardStyles; onFold: (() => void) | null }) {
  return (
    <View style={styles.headSlim}>
      {onFold ? <View style={styles.grip} /> : null}
      <AppIcon card={card} size={18} styles={styles} />
      <Text numberOfLines={1} style={styles.headSlimText}>
        <Text style={styles.headSlimName}>{headTitle(card)}</Text>
        {` · ${what}`}
      </Text>
      {onFold ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Fold. Your words stay." onPress={onFold} style={styles.headSlimFold} testID="send-card-fold">
          <Icon name="ChevronDown" size={20} color={styles.muted.color} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** An email says who it goes to in full, right below. */
const headTitle = (card: SendCard): string => {
  const mail = card.messages[0]?.mail;
  return mail ? (mail.thread ? "Reply by email" : "Email") : titleOf(card);
};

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
          {headTitle(card)}
        </Text>
        <Text numberOfLines={2} style={styles.small}>
          {`${card.messages[0]?.mail ? "" : `${appName(card)} · `}${summary(card, off, mark ?? shortAge(card.askedAt, now))}`}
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
      {card.messages[0]?.mail ? null : <Text selectable style={styles.small}>{`Chat id: ${card.chatId}`}</Text>}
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
  mailStyles,
  pull,
  openFile,
  onStopToEdit,
}: {
  card: SendCard;
  changes: Changes;
  styles: CardStyles;
  plan: PlanStyles;
  mailStyles: MailStyles;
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
              mailStyles={mailStyles}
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
  mailStyles,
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
  mailStyles: MailStyles;
}) {
  const { index, attachments, mail } = message;
  if (change === null) {
    const what = (removedText(card.id, index) ?? message.text).trim() || (attachments[0]?.name ?? "");
    return <ChangeLine text={`Removed: ${what}`} undo="Put back" onUndo={() => putMessageBack(card.id, index, message)} styles={styles} testID="send-card-removed" />;
  }
  const edits: Edit = change ?? { text: message.text, without: [] };
  const { text, without } = edits;
  const editable = isUnsent(message) && isEditable(card);
  const name = number === null ? "message" : `message ${number}`;
  const label = text === "" ? `Add text to ${name}` : `Edit ${name}`;
  const startTyping = (field?: MailField) => setDraft(card.id, { ...edits, index, field });
  const off = attachments.filter((file) => without.includes(file.index)).map((file) => file.name);
  const stops = card.state === "holding";
  const onEdit = (field?: MailField) => {
    if (stops) onStopToEdit();
    startTyping(field);
  };
  const edit = editable || stops ? { label: stops ? `Stop and edit ${name}` : label, onPress: () => onEdit() } : null;
  const files =
    attachments.length > off.length ? (
      <Attachments cardId={card.id} jobDone={card.job?.done === true} message={message} without={without} openFile={openFile} styles={styles} plan={plan} />
    ) : null;
  const words = { card, message, edited: text === message.text ? undefined : text, plan };
  if (mail) {
    return (
      <MailMessage
        mail={mail}
        edit={change}
        text={text}
        subject={<Words {...words} part="subject" />}
        body={<Words {...words} part="body" />}
        onEdit={edit && onEdit}
        styles={styles}
        mailStyles={mailStyles}
      >
        {files}
      </MailMessage>
    );
  }
  return (
    <Bubble
      text={text}
      words={<Words {...words} />}
      edit={edit}
      mark={markOf(card, message)}
      note={
        // With one message this line stands over the buttons, where no scroll takes it away.
        !editable || number === null ? null : change ? (
          <ChangedLine cardId={card.id} message={message} change={change} styles={styles} />
        ) : message.beforeRewrite !== null ? (
          <RewrittenLine cardId={card.id} message={message} styles={styles} />
        ) : null
      }
      styles={styles}
    >
      {files}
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

/** The agent's edit after his notes. Undo brings his words back, with the notes. */
function RewrittenLine({ cardId, message, styles }: { cardId: string; message: CardMessage; styles: CardStyles }) {
  return (
    <ChangeLine
      text="The agent edited it"
      undo="Undo"
      onUndo={() => setChange(cardId, message.index, { text: message.beforeRewrite ?? message.text, without: [] })}
      styles={styles}
      testID="send-card-rewritten"
    />
  );
}

/** His notes, what the agent still has to fill in, and what it filled in or changed, stand out from the words he read before. */
function Words({ card, message, edited, part, plan }: { card: SendCard; message: CardMessage; edited?: string; part?: "subject" | "body"; plan: PlanStyles }) {
  const looks = { blank: plan.blank, note: plan.note, filled: plan.filled, new: plan.filled };
  // The card draws again with every tick of its clock, and a long text takes its time to compare.
  const words = useMemo(() => {
    const all = shownWords(card, message, edited);
    return part ? mailParts(all)[part] : all;
  }, [card, message, edited, part]);
  return words.map(({ text, as }, at) =>
    as === "plain" ? (
      text
    ) : (
      <Text key={at} style={looks[as]} testID={`send-card-${as}`}>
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
  /** His words hold a note to the agent. */
  isNoted: boolean;
  /** Set while the time panel is open. */
  time: PickedTime | null;
  /** Set for a send whose job is not done. */
  terms: JobTerms | null;
  /** He changed the terms of one he said yes to. */
  newTerms: boolean;
  onAnswer: OnAnswer;
  /** Sends the braces as they stand, after one more question. */
  onAsItIs: OnAnswer;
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
function Choices({ acts, card, changes, styles, plan, now, busy, isNoted, time, terms, newTerms, onAnswer, onAsItIs, onBack, onTime, onUndo, opened }: ChoicesProps) {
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
  const nothing = kept.length === 0 || kept.some((m) => isEmpty(m, editOf(m)) || faultOf(m, editOf(m)) !== null);
  const started = unsent.length < card.messages.length;
  const decline = { label: started ? "Stop here" : "Don't send", onPress: () => onAnswer("decline") };
  if (card.state === "rewriting") return <QuietRow {...row} choices={[decline, { label: "Take it back", onPress: () => onAnswer("stop") }]} />;
  const back = onBack ? { label: "Back", onPress: onBack } : null;
  const undo = onUndo ? { label: "Undo", onPress: onUndo } : null;
  const { at, state } = card;

  if (isNoted) {
    const sendAsItIs = (): void => {
      if (terms) onAsItIs("when-done", { terms });
      else if (state === "scheduled") onAsItIs("later", { at: card.due ?? now });
      else if (state === "waiting" && at !== null && at > now) onAsItIs("later", { at });
      else onAsItIs("send");
    };
    const asItIs = { label: "Send as it is", onPress: sendAsItIs };
    if (card.agentId === null) return <Buttons {...row} blocked={nothing} quiet={decline} main={{ ...asItIs, tone: "plain" }} />;
    return <Buttons {...row} blocked={nothing} quiet={asItIs} main={{ label: "Let agent edit", onPress: () => onAnswer("rewrite") }} />;
  }

  if (terms) {
    const changed = undo !== null && (newTerms || changes.size > 0);
    if (card.state === "armed" && !changed) {
      return <QuietRow {...row} choices={back ? [back] : [decline, { label: "Take back my yes", onPress: () => onAnswer("stop") }]} />;
    }
    return (
      <Buttons
        {...row}
        blocked={nothing}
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
  const off = nothing || missing.length > 0;
  const hint = missing.length > 0 ? <Text style={plan.hint}>{`Still missing: ${missing.join(", ")}. Tap the message to change it, or ask the agent.`}</Text> : null;

  if (time) {
    const chosen = time.at;
    return (
      <>
        {hint}
        <Buttons
          {...row}
          acts={`${acts} ${chosen === null || chosen === "now" ? chosen : "later"}`}
          blocked={off || chosen === null || (chosen !== "now" && chosen <= now)}
          quiet={back}
          main={
            typeof chosen === "number"
              ? { label: `Send ${whenText(chosen, now)}`, onPress: () => onAnswer("later", { at: chosen }) }
              : { label: chosen === null ? "Send later" : "Send now", onPress: () => onAnswer("send") }
          }
        />
      </>
    );
  }
  if (card.state === "scheduled") {
    if (!undo) return <QuietRow {...row} choices={[decline, { label: "Send now", onPress: () => onAnswer("send") }]} />;
    return <Buttons {...row} blocked={off} quiet={undo} main={{ label: "Save", onPress: () => onAnswer("later", { at: card.due ?? now }) }} />;
  }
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

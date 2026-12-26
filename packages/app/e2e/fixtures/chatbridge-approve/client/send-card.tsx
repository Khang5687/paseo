import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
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
  forgetEdits,
  keepOpen,
  isChange,
  putMessageBack,
  removeMessage,
  setChange,
  setDraft,
  useChanges,
  useDraft,
  type Changes,
  type Edit,
} from "./card-memory";
import { Countdown, PlanLine, TermsPanel, TimePanel, pickedFrom, planText, type PickedTime } from "./plan";
import { makePlanStyles, type PlanStyles } from "./plan-styles";
import { Bubble, BubbleList, Buttons, BusyButton, ChangeLine, Link, Problem, useRest, type Choice } from "./review-parts";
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
  /** The way to all sends. Null on that page itself. */
  onPage: (() => void) | null;
  /** Changes when the card moves. */
  place?: string;
}

/** One ask that waits for the owner, or that he can still change. Its buttons are the only code that answers one. */
export function SendCardView({ card, now, skew, theme, compact, openFile, onFold, onPage, place = "" }: SendCardViewProps) {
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
  // With one message he sends straight from the text box; with several he goes back to see them all first.
  if (typing && alone) changes.set(typing.index, typing);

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
  const strange = typing ? strangeBlanks(card, typing.text) : [];
  const inOne = typing !== undefined && typingIn !== undefined && !alone;
  return (
    <View style={styles.card} testID="send-card">
      <Head
        card={card}
        what={inOne ? `message ${card.messages.indexOf(typingIn) + 1} of ${card.messages.length}` : null}
        off={[...changes.values()].reduce((sum, edit) => sum + (edit?.without.length ?? 0), 0)}
        now={now}
        styles={styles}
        details={details}
        onDetails={() => setDetails((shown) => !shown)}
        onFold={onFold}
      />
      {details ? <Details card={card} now={now} styles={styles} onPage={onPage} /> : null}
      {typing ? <Problem text={problemText(card)} styles={styles} /> : null}
      {typing && typingIn ? (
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
          <EditorFiles cardId={card.id} jobDone={card.job?.done === true} message={typingIn} draft={typing} styles={styles} plan={plan} />
        </View>
      ) : (
        <Body card={card} changes={changes} styles={styles} plan={plan} openFile={isOpen(card.state) ? openFile : null} onStopToEdit={() => answer("stop")} />
      )}
      {!panel && !typing && sentenceIn(card) ? <Text style={plan.hint}>{`${sentenceIn(card)}: the agent writes up to 200 characters here`}</Text> : null}
      {card.state === "waiting" && card.job?.done && !card.error && !typing && !panel ? (
        <Text style={plan.hint}>It does not go out by itself. Only when you tap Send.</Text>
      ) : null}
      {isOpen(card.state) ? null : <Text style={plan.ended}>{lineText(card, now)}</Text>}
      {strange.length > 0 ? <Text style={plan.hint}>{`The agent does not know {${strange[0]}}. It fills only the parts that were there.`}</Text> : null}
      {inOne ? (
        <Buttons
          acts={acts}
          styles={styles}
          busy={busy}
          blocked={isEmpty(typingIn, typing) || strange.length > 0}
          quiet={{ label: "Cancel", onPress: () => setDraft(card.id, undefined) }}
          extra={{
            label: "Remove",
            // An emptied one comes back as the agent wrote it: without words there is nothing to put back.
            onPress: () => removeMessage(card.id, isEmpty(typingIn, typing) ? { index: typing.index, text: typingIn.text, without: [] } : typing),
          }}
          main={{
            label: "Done",
            onPress: () => {
              setChange(card.id, typing.index, isChange(typing, typingIn.text) ? { text: typing.text, without: typing.without } : undefined);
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
            main={{ label: "Yes, send", onPress: () => act("send", { confirm }) }}
          />
        </>
      ) : (
        <>
          {card.state === "holding" ? <Countdown card={card} skew={skew} plan={plan} /> : null}
          {line && !panel && !typing ? <PlanLine icon={forJob ? "Timer" : "Clock"} text={line} onPress={() => setPanel(true)} plan={plan} /> : null}
          {panel && terms && card.job && !typing ? <TermsPanel job={card.job} terms={terms} onTerms={setOwnTerms} plan={plan} /> : null}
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
            onBack={panel && !typing ? () => setPanel(false) : null}
            onAnswer={act}
            onTime={() => {
              if (typing) {
                setChange(card.id, typing.index, typingIn && isChange(typing, typingIn.text) ? { text: typing.text, without: typing.without } : undefined);
                setDraft(card.id, undefined);
              }
              setPicked(null);
              setPanel(true);
            }}
            onUndo={
              typing || changes.size > 0 || ownTerms
                ? () => {
                    if (typing) return setDraft(card.id, undefined);
                    forgetEdits(card.id);
                    setOwnTerms(null);
                  }
                : null
            }
            typing={typing !== undefined}
          />
        </>
      )}
    </View>
  );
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
  const latest = useRef(changed);
  latest.current = changed;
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
      if (told.current && !latest.current) tell.current(false);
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

/** A web text box does not grow by itself, so guess the lines; past eight it scrolls. */
function editorRows(text: string, compact: boolean): number {
  const width = compact ? 38 : 80;
  const rows = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0);
  return Math.min(8, Math.max(2, rows));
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

function Head({
  card,
  what,
  off,
  now,
  styles,
  details,
  onDetails,
  onFold,
}: {
  card: SendCard;
  /** In place of what the card holds and how old it is. */
  what: string | null;
  /** How many files he took off here. */
  off: number;
  now: number;
  styles: CardStyles;
  details: boolean;
  onDetails: () => void;
  onFold: (() => void) | null;
}) {
  return (
    <View style={onFold ? styles.head : [styles.head, styles.headAlone]}>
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
          {`${appName(card)} · ${what ?? summary(card, off, now)}`}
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
function summary(card: SendCard, off: number, now: number): string {
  const count = card.messages.length;
  const files = card.messages.reduce((sum, m) => sum + m.attachments.length, 0) - off;
  const what = count > 1 ? `${count} messages · ` : files > 0 ? `${plural(files, "file")} · ` : "";
  return what + shortAge(card.askedAt, now);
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

/** The files of the message he is changing. */
function EditorFiles({
  cardId,
  jobDone,
  message,
  draft,
  styles,
  plan,
}: {
  cardId: string;
  jobDone: boolean;
  message: CardMessage;
  draft: Edit & { index: number };
  styles: CardStyles;
  plan: PlanStyles;
}) {
  const setWithout = (without: number[]) => setDraft(cardId, { ...draft, without });
  const off = message.attachments.filter(({ index }) => draft.without.includes(index));
  return (
    <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={plan.editorFiles}>
      {message.attachments.length > off.length ? (
        <View style={styles.filesRow}>
          <Attachments
            cardId={cardId}
            jobDone={jobDone}
            message={message}
            without={draft.without}
            onTakeOff={(index) => setWithout([...draft.without, index])}
            openFile={null}
            styles={styles}
            plan={plan}
          />
        </View>
      ) : null}
      {off.map(({ index, name }) => (
        <ChangeLine
          key={index}
          text={`Off: ${name}`}
          undo="Put back"
          onUndo={() => setWithout(draft.without.filter((at) => at !== index))}
          styles={styles}
          testID="send-card-off"
        />
      ))}
      <Text style={styles.small}>To add a file, ask the agent in its chat.</Text>
    </ScrollView>
  );
}

function Body({
  card,
  changes,
  styles,
  plan,
  openFile,
  onStopToEdit,
}: {
  card: SendCard;
  changes: Changes;
  styles: CardStyles;
  plan: PlanStyles;
  openFile: OpenFile;
  onStopToEdit: () => void;
}) {
  return (
    <>
      <Problem text={problemText(card)} styles={styles} />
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
    const what = message.text.trim() || (attachments[0]?.name ?? "");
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
        editable && change !== undefined ? (
          <ChangeLine
            text={off.length === 0 ? "Your words" : `${text === message.text ? "Without" : "Your words, without"} ${off.join(", ")}`}
            undo="Undo edit"
            onUndo={() => setChange(card.id, index, undefined)}
            styles={styles}
            testID="send-card-edited"
          />
        ) : null
      }
      styles={styles}
    >
      {attachments.length > off.length ? (
        <Attachments cardId={card.id} jobDone={card.job?.done === true} message={message} without={without} openFile={openFile} styles={styles} plan={plan} />
      ) : null}
    </Bubble>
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
  /** In the text box of a card with one message. */
  typing: boolean;
}

/** The buttons that fit what the card is. */
function Choices({ acts, card, changes, styles, plan, now, busy, blocked, time, terms, newTerms, onAnswer, onBack, onTime, onUndo, typing }: ChoicesProps) {
  if (!isOpen(card.state)) return null;
  if (card.state === "sending") return <BusyButton styles={styles} />;
  const row = { acts, styles, busy };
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
  const undo = onUndo ? { label: typing ? "Undo edit" : "Undo", onPress: onUndo } : null;

  if (terms) {
    const changed = undo !== null && (typing || newTerms || changes.size > 0);
    if (card.state === "armed" && !changed) {
      return <QuietRow {...row} choices={back ? [back] : [decline, { label: "Take back my yes", onPress: () => onAnswer("stop") }]} />;
    }
    return (
      <Buttons
        {...row}
        blocked={blocked || nothing}
        quiet={back ?? (card.state === "armed" || typing ? undo : decline)}
        main={{ label: card.state === "armed" ? "Save" : "Send when done", onPress: () => onAnswer("when-done", { terms }) }}
      />
    );
  }

  let noFile = false;
  const missing = kept.flatMap((m) => {
    const { text, without } = editOf(m);
    const files = m.attachments.filter((file) => file.path === null && !without.includes(file.index));
    noFile ||= files.length > 0;
    return [...openBlanks(card, m, text === m.text ? undefined : text), ...files.map((file) => file.name)];
  });
  const off = blocked || nothing || missing.length > 0;
  const hint = missing.length > 0 ? <Text style={plan.hint}>{`Still missing: ${missing.join(", ")}. Tap the message to change it.${noFile ? " For a file, ask the agent in its chat." : ""}`}</Text> : null;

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
          quiet={typing ? undo : decline}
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
        quiet={typing ? undo : decline}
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
function QuietRow({ acts, styles, busy, choices }: { acts: string; styles: CardStyles; busy: boolean; choices: readonly Choice[] }) {
  const { resting, finger, guard } = useRest([acts, ...choices.map(({ label }) => label)].join("\n"));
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

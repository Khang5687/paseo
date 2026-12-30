import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Pressable, Text, View } from "react-native";
import type { Note } from "../shared/copied/notes";
import { EditView, type EditChip } from "./copied/edit-view";
import { LearnSwitch } from "./copied/learn-switch";
import {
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
} from "./copied/review-parts";
import {
  OLD_AFTER_MS,
  agentPosts,
  decidePost,
  isKnownSite,
  openNotes,
  siteName,
  type DecideInput,
  type PostCard,
  type Refusal,
} from "../shared/post";
import { Files, type OpenFile } from "./files";
import { editKey, forget, isTyping, remember, typingIn, useOlderWords, usePostMemory } from "./memory";
import { makePostStyles, type PostStyles } from "./post-styles";
import { ageText, cardTitle, clockText, noteText, problemText, shortAge, shortHost } from "./wording";
import { PostText, Quote } from "./words";

const REFUSALS: Record<Exclude<Refusal, "confirm-old" | "confirm-again">, string> = {
  gone: "Already answered",
  changed: "The card changed. Look at it again.",
  files: "Its files changed on that machine, so it was not posted. The agent has been told.",
  empty: "There is nothing to send",
  notes: "A note to the agent is still in it",
  "no-agent": "No agent can edit it: it did not come from a chat",
  "not-owner": "Only you can answer this, from the Paseo app",
};

interface PostCardViewProps {
  card: PostCard;
  now: number;
  theme: PluginTheme;
  compact: boolean;
  openFile: OpenFile;
  /** Null where the card always shows in full. */
  onFold: (() => void) | null;
  /** He just opened it, so its buttons are there at once. */
  opened?: boolean;
  /** Changes when the card moves. */
  place?: string;
}

/** One post that waits for the owner. Its buttons and the lines below are the only code that answers one. */
export function PostCardView({ card, now, theme, compact, openFile, onFold, opened = false, place = "" }: PostCardViewProps) {
  const styles = useMemo(() => makePostStyles(theme, compact, card.site), [card.site, compact, theme]);
  const key = editKey(card);
  const editable = card.state === "waiting" || card.state === "failed";
  const kept = usePostMemory(key);
  const older = useOlderWords(card);
  const { typing, edit } = editable ? kept : { typing: undefined, edit: undefined };
  const text = edit ?? card.text;
  // Any of these and nothing goes out: the agent gets them first.
  const notes = editable ? openNotes(withText(card, typing?.what === "text" ? typing.text : text)) : [];
  const isNoted = notes.length > 0;
  const { answer, ask, busy, confirm: asked, dropConfirm } = useAnswer(card, now);
  // Without a note in it any more there is nothing left to ask.
  const confirm = asked === "braces" && !isNoted ? undefined : asked;
  const setLearn = useLearn(card);
  // One that he sent back for other words, or that is out, has nothing left to learn from.
  const learns = card.state !== "changing" && card.state !== "posted" && !isNoted && text.trimEnd() !== (card.agentText ?? card.text).trimEnd();
  // "Show less" or "Undo" makes the card shorter, and the buttons move up under his finger. Its first height is no change.
  const [height, setHeight] = useState<number | null>(null);
  const firstHeight = useRef<number | null>(null);
  firstHeight.current ??= height;
  const acts = [card.digest, place, edit, height === firstHeight.current ? null : height].join(" ");
  const pull = usePullToFold(onFold);
  const [justOpened, setJustOpened] = useState(opened);
  useEffect(() => setJustOpened(false), []);
  const [details, setDetails] = useState(false);

  const close = () => remember(key, { typing: undefined });
  // Answered from another device while he typed: the edit must not wait for him out of sight.
  const orphan = !editable && kept.typing !== undefined;
  useEffect(() => {
    if (!orphan) return;
    if (kept.typing?.what === "text") leaveTyping(card);
    else close();
  }, [orphan]);
  // Also when a new version comes: what he typed belongs to the text he saw.
  useEffect(() => () => leaveTyping(card), [key]);
  const copyAndOpen = async (sure?: Extra["confirm"]) => {
    // One after the other: a page that opens takes the focus the clipboard needs. The answer leaves before the page
    // opens too, as the phone may freeze this app then.
    const copyFailed = await copyText(text).then(() => false, () => true);
    remember(key, { copyFailed });
    answer("copied", { text, confirm: sure });
    openPage(card.page).catch(() => toast.error(`Could not open ${card.page}`));
    if (copyFailed) toast.error("Could not copy the text. Hold it on the card to copy it.");
  };
  const toast = useToast();
  const note = isNoted ? (card.agentId === null ? `${REFUSALS["no-agent"]}.` : NOTE_HINT) : noteText(card, now);
  const rewritten = editable && edit === undefined && card.rewritten === "done";
  if (typing) {
    const wish = typing.what === "wish";
    const empty = typing.text.trim() === "";
    const goesNow = isNoted && card.agentId !== null;
    const finish = () => {
      if (wish) return answer("change", { wish: typing.text, text });
      leaveTyping(card);
      if (goesNow) answer("change", { text: typing.text });
    };
    return (
      <Animated.View style={[styles.card, pull.style]} testID="post-card">
        <SlimHead card={card} wishing={wish} pull={pull} styles={styles} onFold={onFold && pull.fold} />
        <EditView
          key={typing.what}
          label={wish ? "What should be different?" : "Text of the post"}
          text={typing.text}
          // The last key can come after Cancel, and must not bring the edit back.
          onChange={(next) => isTyping(key) && remember(key, { typing: { ...typing, text: next } })}
          autoFocus={!wish || empty}
          onCancel={close}
          chips={wish || card.agentId === null ? [] : [NOTE_CHIP]}
          hint={isNoted ? NOTE_HINT : null}
          onDone={finish}
          // A wish goes out with its button only, so closing the keyboard keeps it open.
          onLeave={!wish ? () => leaveTyping(card) : empty ? close : null}
          done={wish ? "Ask for it" : goesNow ? "Let agent edit" : "Done"}
          blocked={busy || (empty && (wish || card.files.length === 0))}
          compact={compact}
          styles={styles}
        />
      </Animated.View>
    );
  }
  return (
    <Animated.View onLayout={(event) => setHeight(Math.round(event.nativeEvent.layout.height))} style={[styles.card, pull.style]} testID="post-card">
      <Head card={card} pull={pull} now={now} styles={styles} details={details} onDetails={() => setDetails((shown) => !shown)} onFold={onFold} />
      {details ? (
        <View style={styles.details}>
          <Text selectable style={styles.small}>{card.page}</Text>
          <Text style={styles.small}>{`Asked: ${clockText(card.askedAt, now)}. Version ${card.version}. Id: ${card.id}`}</Text>
          {card.tried && card.state === "waiting" ? <OutAlready acts={acts} busy={busy} onOut={() => answer("posted")} styles={styles} /> : null}
        </View>
      ) : null}
      <Problem text={problemText(card, kept.copyFailed === true, now)} styles={styles} />
      <Body card={card} text={text} notes={notes} editable={editable} compact={compact} openFile={openFile} pull={pull} styles={styles} />
      {older ? (
        <View style={styles.changedRow}>
          <ChangeLine
            text="Your words were for an older version"
            undo="Copy"
            icon="Copy"
            onUndo={() => copyText(older.words).then(older.drop, () => toast.error("Could not copy your words"))}
            styles={styles}
            testID="post-card-lost-words"
          />
        </View>
      ) : null}
      {edit !== undefined || rewritten || learns ? (
        <View style={styles.changedRow}>
          {edit === undefined ? null : (
            <ChangeLine text="Changed" undo="Undo" onUndo={() => remember(key, { edit: undefined })} styles={styles} testID="post-card-edited" />
          )}
          {rewritten ? (
            <ChangeLine text="The agent edited it" undo="Undo" onUndo={() => remember(key, { edit: card.against ?? undefined })} styles={styles} testID="post-card-rewritten" />
          ) : null}
          {learns ? <LearnSwitch value={card.learn} onChange={setLearn} styles={styles} /> : null}
        </View>
      ) : null}
      {confirm ? (
        <>
          <Text style={styles.question}>
            {confirm === "old" ? `Asked ${ageText(card.askedAt, now)}. Still post it?` : confirm === "braces" ? bracesText(notes) : "Post it a second time?"}
          </Text>
          <Buttons
            acts={acts}
            styles={styles}
            busy={busy}
            quiet={{ label: "Not now", onPress: dropConfirm }}
            main={
              agentPosts(card.site)
                ? { label: "Yes, post", onPress: () => answer("post", { text, confirm }) }
                : { label: "Yes, copy it", onPress: () => void copyAndOpen(confirm) }
            }
          />
        </>
      ) : (
        <>
          {note ? (
            <Text style={card.state === "copied" ? styles.question : styles.footNote} testID="post-card-note">
              {note}
            </Text>
          ) : null}
          <Choices
            acts={acts}
            card={card}
            blocked={text.trim() === "" && card.files.length === 0}
            busy={busy}
            styles={styles}
            onPost={() => answer("post", { text })}
            onCopy={() => void copyAndOpen()}
            notes={isNoted ? { asItIs: () => ask("braces"), edit: card.agentId === null ? null : () => answer("change", { text }) } : null}
            onChange={() => remember(key, { typing: { what: "wish", text: "" } })}
            onAnswer={answer}
            opened={justOpened}
          />
        </>
      )}
    </Animated.View>
  );
}

const NOTE_CHIP: EditChip = { key: "note", icon: "Bot", label: "Note to agent", look: "plain", isNote: true };
const NOTE_HINT = "The {braces} are for the agent. It edits the text, and nothing goes out before your next yes.";

/** The card as the host would have it after his tap. */
const withText = (card: PostCard, text: string): PostCard =>
  text === card.text ? card : { ...card, text, agentText: card.agentText ?? card.text, asIs: false };

function bracesText([first, ...more]: readonly Note[]): string {
  const words = first ? first.text.replace(/\s+/g, " ") : "";
  const shown = words.length > 60 ? `${words.slice(0, 40)}…${words.slice(-15)}` : words;
  return `Post it with ${shown}${more.length > 0 ? ` and ${more.length} more` : ""}, as it stands? The agent will not see ${more.length > 0 ? "them" : "it"}.`;
}

/** Keeps his words. Once the edit ended, a late call does nothing. */
function finishEdit(key: string, text: string, card: PostCard): void {
  if (!isTyping(key)) return;
  const empty = text.trim() === "" && card.files.length === 0;
  remember(key, { typing: undefined, ...(empty ? {} : { edit: text.trimEnd() === card.text.trimEnd() ? undefined : text }) });
}

/** His words for the post stay in whatever way he leaves them. */
function leaveTyping(card: PostCard): void {
  const key = editKey(card);
  const typing = typingIn(key);
  if (typing?.what === "text") finishEdit(key, typing.text, card);
  // Nothing asked yet, so the keyboard must not come up with the card next time.
  else if (typing?.text.trim() === "") remember(key, { typing: undefined });
}

/** The head while he types: one line, the rest of the room is for his words. */
function SlimHead({ card, wishing, pull, styles, onFold }: { card: PostCard; wishing: boolean; pull: Pull; styles: PostStyles; onFold: (() => void) | null }) {
  return (
    <View style={styles.headSlim} {...pull.top}>
      {onFold ? <View style={styles.grip} /> : null}
      <Text numberOfLines={1} style={styles.headSlimText}>
        <Text style={styles.headSlimName}>{wishing ? "What to change?" : cardTitle(card)}</Text>
        {` · ${wishing ? cardTitle(card) : siteName(card.site)}`}
      </Text>
      {onFold ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Fold. Your words stay." onPress={onFold} style={styles.headSlimFold} testID="post-card-ChevronDown">
          <Icon name="ChevronDown" size={20} color={styles.muted.color} />
        </Pressable>
      ) : null}
    </View>
  );
}

const openPage = async (page: string): Promise<void> => openExternalUrl(page);

type Action = DecideInput["action"];
type Extra = Pick<DecideInput, "text" | "wish" | "confirm">;

export function useAnswer(card: PostCard, now: number) {
  const decide = useRpc(decidePost);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // His second yes is for what the card said when it asked, so the question goes when the card changes.
  const [question, setQuestion] = useState<{ confirm: Extra["confirm"]; digest: string } | null>(null);
  const setConfirm = (confirm: Extra["confirm"]) => setQuestion({ confirm, digest: card.digest });

  const done = (action: Action, { wish }: Extra) => {
    if (action === "copied" || action === "close") return;
    // Folded again, so the pill shows how it goes on.
    forget(card.id, ...(action === "not-yet" ? [] : [editKey(card)]));
    // Needs you drops the card once he answered, so say there that the tap counted.
    if (action === "post") {
      const later = card.notBefore !== null && card.notBefore > now;
      toast.show(later ? `Goes out at ${clockText(card.notBefore ?? now, now)}` : `On its way to ${siteName(card.site)}`);
    } else if (action === "change") toast.show(wish ? "The agent writes a new version" : "The agent edits it. It comes back here.");
  };
  const answer = async (action: Action, extra: Extra) => {
    if (action === "post" && !extra.confirm) {
      if (card.state === "unclear") return setConfirm("again");
      if (now - card.askedAt > OLD_AFTER_MS) return setConfirm("old");
    }
    setBusy(true);
    try {
      const { reason } = await decide({ id: card.id, action, seen: card.digest, ...extra });
      if (reason === "confirm-old") setConfirm("old");
      else if (reason === "confirm-again") setConfirm("again");
      else if (reason === "notes") setConfirm("braces");
      else {
        setQuestion(null);
        if (reason) toast.show(REFUSALS[reason], { variant: "warning" });
        else done(action, extra);
      }
    } catch (err) {
      // The answer may have arrived all the same. The card shows what is true once the host is back.
      toast.error(err instanceof Error ? err.message : "Could not reach the host");
    } finally {
      setBusy(false);
    }
  };
  return {
    answer: (action: Action, extra: Extra = {}) => void answer(action, extra),
    /** Asks for his second yes. */
    ask: setConfirm,
    busy,
    confirm: question?.digest === card.digest ? question.confirm : undefined,
    dropConfirm: () => setQuestion(null),
  };
}

/** Turns the switch on the host, so it is the same on all his devices. False when that did not work. */
function useLearn(card: PostCard): (learn: boolean) => Promise<boolean> {
  const decide = useRpc(decidePost);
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

const BADGES: Record<string, string> = { xda: "XDA", github: "GH", x: "X", reddit: "r/", youtube: "YT", hn: "HN", linkedin: "in", facebook: "f" };

function Badge({ card, styles }: { card: PostCard; styles: PostStyles }) {
  const letters = BADGES[card.site] ?? siteName(card.site).charAt(0).toUpperCase();
  return (
    <View style={styles.badge}>
      <Text allowFontScaling={false} style={styles.badgeText}>
        {letters}
      </Text>
    </View>
  );
}

function IconButton({ icon, label, onPress, styles }: { icon: string; label: string; onPress: () => void; styles: PostStyles }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.iconButton} testID={`post-card-${icon}`}>
      <Icon name={icon} size={icon === "ChevronDown" ? 20 : 18} color={styles.muted.color} />
    </Pressable>
  );
}

export function useOpenPage(page: string): () => void {
  const toast = useToast();
  return () => void openPage(page).catch(() => toast.error(`Could not open ${page}`));
}

function Head({
  card,
  pull,
  now,
  styles,
  details,
  onDetails,
  onFold,
}: {
  card: PostCard;
  pull: Pull;
  now: number;
  styles: PostStyles;
  details: boolean;
  onDetails: () => void;
  onFold: (() => void) | null;
}) {
  const open = useOpenPage(card.link ?? card.page);
  // The badge names the site in letters; a phone has one line here.
  const under = [
    // A site without its own badge is named by its host.
    isKnownSite(card.site) ? null : shortHost(card.site),
    shortAge(card.askedAt, now),
    card.version > 1 ? `v${card.version}` : null,
    card.where ?? (isKnownSite(card.site) ? siteName(card.site) : null),
  ];
  return (
    <View style={styles.head} {...pull.top}>
      {onFold ? <View style={styles.grip} /> : null}
      <Badge card={card} styles={styles} />
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Shows the address of the page and when it was asked"
        accessibilityState={{ expanded: details }}
        onPress={onDetails}
        style={styles.headText}
        testID="post-card-details"
      >
        <Text numberOfLines={1} style={styles.name}>
          {cardTitle(card)}
        </Text>
        <Text accessibilityLabel={`${siteName(card.site)}, ${under.filter((part) => part !== null).join(", ")}`} numberOfLines={1} style={styles.small}>
          {under.filter((part) => part !== null).join(" · ")}
        </Text>
      </Pressable>
      <View style={styles.headIcons}>
        <IconButton icon="ExternalLink" label="Open the page" onPress={open} styles={styles} />
        {onFold ? <IconButton icon="ChevronDown" label="Fold. It keeps waiting." onPress={onFold} styles={styles} /> : null}
      </View>
    </View>
  );
}

function Body({
  card,
  text,
  notes,
  editable,
  compact,
  openFile,
  pull,
  styles,
}: {
  card: PostCard;
  text: string;
  notes: readonly Note[];
  editable: boolean;
  compact: boolean;
  openFile: OpenFile;
  pull: Pull;
  styles: PostStyles;
}) {
  const key = editKey(card);
  const wrong = card.onPage;
  // From the second version on he has read their words, and his own text needs the room.
  const lines = card.version > 1 ? 2 : 3;
  const label = card.liveText !== null ? "Your new text" : card.theirWords !== null ? "Your reply" : null;
  const parts =
    wrong !== null
      ? [
          <Quote label="You approved" text={text} compact={compact} styles={styles} />,
          <View>
            <Text style={styles.quoteLabel}>On the page, with what differs marked</Text>
            <PostText text={wrong} base={text} onEdit={null} showOld styles={styles} />
          </View>,
        ]
      : [
          card.theirWords === null ? null : (
            <Quote label={`${card.to ?? "They"} wrote`} text={card.theirWords} lines={lines} compact={compact} styles={styles} />
          ),
          card.liveText === null ? null : <Quote label="On the page now" text={card.liveText} lines={lines} compact={compact} styles={styles} />,
          card.wish !== null && editable ? <Text numberOfLines={2} style={styles.wish}>{`You asked: ${card.wish}`}</Text> : null,
          <View>
            {label === null ? null : <Text style={styles.quoteLabel}>{label}</Text>}
            {card.title === null ? null : <Text selectable style={styles.title}>{card.title}</Text>}
            <PostText
              key={key}
              text={text}
              notes={notes}
              base={card.against ?? card.liveText}
              onEdit={editable ? () => remember(key, { typing: { what: "text", text } }) : null}
              styles={styles}
            />
          </View>,
          card.files.length === 0 ? null : <Files card={card} openFile={openFile} styles={styles} />,
        ];
  return <BubbleList styles={styles} pull={pull} items={parts.flatMap((node, index) => (node ? [{ key: index, node }] : []))} />;
}

/** After a try and a Cancel he may find it on the page after all. Rare, so it stands with the details. */
function OutAlready({ acts, busy, onOut, styles }: { acts: string; busy: boolean; onOut: () => void; styles: PostStyles }) {
  const { resting, finger, guard } = useRest(acts);
  return (
    <View style={busy || resting ? styles.faded : null} {...finger}>
      <Link
        icon="Check"
        label="It is out already"
        onPress={guard(() => {
          if (!busy) onOut();
        })}
        styles={styles}
      />
    </View>
  );
}

function StopButton({ acts, busy, onStop, styles }: { acts: string; busy: boolean; onStop: () => void; styles: PostStyles }) {
  const { resting, finger, guard } = useRest(acts);
  const off = busy || resting;
  return (
    <View style={styles.buttons} {...finger}>
      <Pressable
        accessibilityRole="button"
        disabled={off}
        onPress={guard(onStop)}
        style={off ? [styles.stop, styles.faded] : styles.stop}
        testID="post-card-stop"
      >
        <Text style={styles.stopText}>Cancel the post</Text>
      </Pressable>
    </View>
  );
}

/** The buttons that fit what the card is. */
function Choices({
  acts,
  card,
  blocked,
  busy,
  styles,
  onPost,
  onCopy,
  notes,
  onChange,
  onAnswer,
  opened,
}: {
  acts: string;
  card: PostCard;
  blocked: boolean;
  busy: boolean;
  styles: PostStyles;
  onPost: () => void;
  onCopy: () => void;
  /** While his text holds notes: the ways on. `edit` is null where no agent asked. */
  notes: { asItIs: () => void; edit: (() => void) | null } | null;
  onChange: () => void;
  onAnswer: (action: Action) => void;
  /** He just opened the card. */
  opened: boolean;
}) {
  const does = (label: string, action: Action): Choice => ({ label, onPress: () => onAnswer(action) });
  const row = (quiet: Choice | null, main: Choice & { tone?: "plain" }) => <Buttons acts={acts} styles={styles} busy={busy} opened={opened} quiet={quiet} main={main} />;
  if (notes) {
    const asItIs = { label: agentPosts(card.site) ? "Post as it is" : "Copy as it is", onPress: notes.asItIs };
    if (notes.edit) return row(asItIs, { label: "Let agent edit", onPress: notes.edit });
    return row(does("Don't post", "decline"), { ...asItIs, tone: "plain" });
  }
  switch (card.state) {
    case "posting":
      return <BusyButton label="Posting…" styles={styles} />;
    case "changing":
      if (card.wish !== null) return row(does("Don't post", "decline"), does("Keep this one", "take-back"));
      return row(does("Don't post", "decline"), { ...does("Take it back", "take-back"), tone: "plain" });
    case "planned":
    case "ready":
      return <StopButton acts={acts} busy={busy} onStop={() => onAnswer("cancel")} styles={styles} />;
    case "copied":
      return row(does("Not yet", "not-yet"), does("I posted it", "posted"));
    case "unclear":
      return row(
        agentPosts(card.site) ? { label: "Post again", onPress: onPost } : null,
        does("It is out", "posted"),
      );
    case "posted":
      return row(null, does("Close", "close"));
    default:
      return (
        <Buttons
          acts={acts}
          styles={styles}
          busy={busy}
          opened={opened}
          blocked={blocked}
          quiet={does("Don't post", "decline")}
          // After a try the truth may be that it is there after all; a tap on the text still edits it.
          extra={card.state === "failed" && card.tried ? does("It is out", "posted") : { label: "Change", onPress: onChange }}
          main={
            agentPosts(card.site)
              ? { label: card.state === "failed" ? "Try again" : "Post", onPress: onPost }
              : { label: "Copy and open", onPress: onCopy }
          }
        />
      );
  }
}

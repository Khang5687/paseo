import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Pressable, Text, View } from "react-native";
import { EditView } from "./copied/edit-view";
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
  siteName,
  type DecideInput,
  type PostCard,
  type Refusal,
} from "../shared/post";
import { Files, type OpenFile } from "./files";
import { editKey, forget, isTyping, remember, usePostMemory } from "./memory";
import { makePostStyles, type PostStyles } from "./post-styles";
import { ageText, cardTitle, clockText, isDone, lineText, noteText, problemText, shortAge, shortHost } from "./wording";
import { PostText, Quote } from "./words";

const REFUSALS: Record<Exclude<Refusal, "confirm-old" | "confirm-again">, string> = {
  gone: "Already answered",
  changed: "The card changed. Look at it again.",
  files: "Its files changed on that machine, so it was not posted. The agent has been told.",
  empty: "There is nothing to send",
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
  // He may have answered from another device since.
  const older = card.version > 1 ? `${card.id}-${card.version - 1}` : "";
  const forOlder = usePostMemory(older);
  const lost = forOlder.typing?.text.trim() || forOlder.edit;
  const { typing, edit } = editable ? kept : { typing: undefined, edit: undefined };
  const text = edit ?? card.text;
  const { answer, busy, confirm, dropConfirm } = useAnswer(card, now);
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
  // His words for the post stay in whatever way he leaves them. An empty box is no wish to post nothing.
  const leaveEdit = useRef(() => {});
  leaveEdit.current = () => {
    if (typing?.what === "text") finishEdit(key, typing.text, card);
    // Nothing asked yet, so the keyboard must not come up with the card next time.
    else if (typing?.text.trim() === "") close();
  };
  // Answered from another device while he typed: the edit must not wait for him out of sight.
  const orphan = !editable && kept.typing !== undefined;
  useEffect(() => {
    if (!orphan) return;
    if (kept.typing?.what === "text") finishEdit(key, kept.typing.text, card);
    else close();
  }, [orphan]);
  useEffect(() => () => leaveEdit.current(), []);
  const copyAndOpen = async () => {
    // One after the other: a page that opens takes the focus the clipboard needs. The answer leaves before the page
    // opens too, as the phone may freeze this app then.
    const copyFailed = await copyText(text).then(() => false, () => true);
    remember(key, { copyFailed });
    answer("copied", { text });
    openPage(card.page).catch(() => toast.error(`Could not open ${card.page}`));
    if (copyFailed) toast.error("Could not copy the text. Hold it on the card to copy it.");
  };
  const toast = useToast();
  const note = noteText(card, now);
  if (typing) {
    const wish = typing.what === "wish";
    const empty = typing.text.trim() === "";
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
          onDone={wish ? () => answer("change", { wish: typing.text, text }) : () => leaveEdit.current()}
          // A wish goes out with its button only, so closing the keyboard keeps it open.
          onLeave={!wish ? () => leaveEdit.current() : empty ? close : null}
          done={wish ? "Ask for it" : "Done"}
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
      <Body card={card} text={text} editable={editable} compact={compact} openFile={openFile} pull={pull} styles={styles} />
      {lost ? (
        <View style={styles.changedRow}>
          <ChangeLine
            text="Your words were for the version before"
            undo="Copy"
            icon="Copy"
            onUndo={() => copyText(lost).then(() => forget(older), () => toast.error("Could not copy your words"))}
            styles={styles}
            testID="post-card-lost-words"
          />
        </View>
      ) : null}
      {edit !== undefined ? (
        <View style={styles.changedRow}>
          <ChangeLine text="Changed" undo="Undo" onUndo={() => remember(key, { edit: undefined })} styles={styles} testID="post-card-edited" />
        </View>
      ) : null}
      {confirm ? (
        <>
          <Text style={styles.question}>
            {confirm === "old" ? `Asked ${ageText(card.askedAt, now)}. Still post it?` : "Post it a second time?"}
          </Text>
          <Buttons
            acts={acts}
            styles={styles}
            busy={busy}
            quiet={{ label: "Not now", onPress: dropConfirm }}
            main={{ label: "Yes, post", onPress: () => answer("post", { text, confirm }) }}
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
            onChange={() => remember(key, { typing: { what: "wish", text: "" } })}
            onAnswer={answer}
            opened={justOpened}
          />
        </>
      )}
    </Animated.View>
  );
}

/** Keeps his words. Once the edit ended, a late call does nothing. */
function finishEdit(key: string, text: string, card: PostCard): void {
  if (!isTyping(key)) return;
  const empty = text.trim() === "" && card.files.length === 0;
  remember(key, { typing: undefined, ...(empty ? {} : { edit: text.trimEnd() === card.text.trimEnd() ? undefined : text }) });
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

function useAnswer(card: PostCard, now: number) {
  const decide = useRpc(decidePost);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // His second yes is for what the card said when it asked, so the question goes when the card changes.
  const [question, setQuestion] = useState<{ confirm: Extra["confirm"]; digest: string } | null>(null);
  const setConfirm = (confirm: Extra["confirm"]) => setQuestion({ confirm, digest: card.digest });

  const done = (action: Action) => {
    if (action === "copied" || action === "close") return;
    // Folded again, so the line shows how it goes on.
    forget(card.id, ...(action === "not-yet" ? [] : [editKey(card)]));
    // Needs you drops the card once he answered, so say there that the tap counted.
    if (action === "post") {
      const later = card.notBefore !== null && card.notBefore > now;
      toast.show(later ? `Goes out at ${clockText(card.notBefore ?? now, now)}` : `On its way to ${siteName(card.site)}`);
    } else if (action === "change") toast.show("The agent writes a new version");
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
      else {
        setQuestion(null);
        if (reason) toast.show(REFUSALS[reason], { variant: "warning" });
        else done(action);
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
    busy,
    confirm: question?.digest === card.digest ? question.confirm : undefined,
    dropConfirm: () => setQuestion(null),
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

function useOpenPage(page: string): () => void {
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
  editable,
  compact,
  openFile,
  pull,
  styles,
}: {
  card: PostCard;
  text: string;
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
  onChange: () => void;
  onAnswer: (action: Action) => void;
  /** He just opened the card. */
  opened: boolean;
}) {
  const does = (label: string, action: Action): Choice => ({ label, onPress: () => onAnswer(action) });
  const row = (quiet: Choice | null, main: Choice) => <Buttons acts={acts} styles={styles} busy={busy} opened={opened} quiet={quiet} main={main} />;
  switch (card.state) {
    case "posting":
      return <BusyButton label="Posting…" styles={styles} />;
    case "changing":
      return row(does("Don't post", "decline"), does("Keep this one", "take-back"));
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

/** A card in one line: folded, on its way, or done. */
export function PostLine({
  card,
  now,
  place,
  styles,
  onOpen,
}: {
  card: PostCard;
  now: number;
  /** Changes when the lines move. */
  place: string;
  styles: PostStyles;
  onOpen: () => void;
}) {
  const { answer, busy } = useAnswer(card, now);
  // It comes up where his finger was when he tapped Post.
  const { resting, finger, guard } = useRest(`${card.digest} ${place}`);
  const openLink = useOpenPage(card.link ?? card.page);
  const done = isDone(card);
  const moving = card.state === "ready" || card.state === "posting";
  return (
    <View style={styles.line} {...finger} testID={done ? "post-card-done" : "post-card-line"}>
      <Pressable accessibilityRole="button" disabled={resting} onPress={guard(done ? openLink : onOpen)} style={styles.linePress} testID="post-card-line-open">
        {done ? (
          <Icon name="Check" size={18} color={styles.success.color} />
        ) : moving ? (
          <ActivityIndicator size="small" color={styles.muted.color} />
        ) : (
          <Icon name={problemText(card, false, now) ? "TriangleAlert" : "MessageSquareQuote"} size={18} color={problemText(card, false, now) ? styles.danger.color : styles.muted.color} />
        )}
        <Text numberOfLines={1} style={styles.lineText}>
          {lineText(card, now)}
        </Text>
      </Pressable>
      {card.state === "planned" || card.state === "ready" ? (
        <Pressable accessibilityRole="button" disabled={busy || resting} onPress={guard(() => answer("cancel"))} style={resting ? [styles.lineButton, styles.faded] : styles.lineButton} testID="post-card-cancel">
          <Text style={styles.lineButtonText}>Cancel</Text>
        </Pressable>
      ) : done ? (
        <>
          <IconButton icon="ExternalLink" label="Open the post" onPress={openLink} styles={styles} />
          <IconButton icon="X" label="Close" onPress={() => (busy ? undefined : answer("close"))} styles={styles} />
        </>
      ) : (
        <IconButton icon="ChevronUp" label="Show the whole card" onPress={guard(onOpen)} styles={styles} />
      )}
    </View>
  );
}

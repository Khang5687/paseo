import type { PluginTheme } from "@getpaseo/plugin";
import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { BubbleList, Buttons, BusyButton, Problem, type Choice } from "./copied/review-parts";
import {
  OLD_AFTER_MS,
  agentPosts,
  decidePost,
  siteName,
  type DecideInput,
  type PostCard,
  type Refusal,
} from "../shared/post";
import { Files, type OpenFile } from "./files";
import { editKey, forget, remember, usePostMemory } from "./memory";
import { makePostStyles, type PostStyles } from "./post-styles";
import { ageText, cardTitle, clockText, isDone, lineText, noteText, problemText, shortAge } from "./wording";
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
  /** Where the card stands among others that can come and go above it. */
  place?: number;
}

/** A card this new under his finger takes no tap: he can't have read it. */
const SETTLE_MS = 1000;

/** Whether what the card shows, and where, has stood still long enough to be read. */
function useSettled(shown: string): boolean {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(shown), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return settled === shown;
}

/** One post that waits for the owner. Its buttons and the lines below are the only code that answers one. */
export function PostCardView({ card, now, theme, compact, openFile, onFold, place = 0 }: PostCardViewProps) {
  const styles = useMemo(() => makePostStyles(theme, compact, card.site), [card.site, compact, theme]);
  const key = editKey(card);
  const editable = card.state === "waiting" || card.state === "failed";
  const kept = usePostMemory(key);
  // He may have answered from another device since.
  const { typing, edit } = editable ? kept : { typing: undefined, edit: undefined };
  const text = edit ?? card.text;
  const { answer, busy: sending, confirm, dropConfirm, press } = useAnswer(card, now);
  const busy = !useSettled(`${card.digest} ${place}`) || sending;
  const [details, setDetails] = useState(false);

  const close = () => remember(key, { typing: undefined });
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
  return (
    <View style={styles.card} testID="post-card">
      <Head card={card} wishing={typing?.what === "wish"} now={now} styles={styles} details={details} onDetails={() => setDetails((shown) => !shown)} onFold={onFold} />
      {details ? (
        <View style={styles.details}>
          <Text selectable style={styles.small}>{card.page}</Text>
          <Text style={styles.small}>{`Asked: ${clockText(card.askedAt, now)}. Version ${card.version}. Id: ${card.id}`}</Text>
        </View>
      ) : null}
      {typing ? (
        <View style={styles.editor}>
          <TextInput
            accessibilityLabel={typing.what === "wish" ? "What should be different?" : "Text of the post"}
            autoFocus
            multiline
            onChangeText={(next) => remember(key, { typing: { ...typing, text: next } })}
            numberOfLines={editorRows(typing.text, compact)}
            style={styles.input}
            testID="post-card-input"
            value={typing.text}
          />
        </View>
      ) : (
        <>
          <Problem text={problemText(card, kept.copyFailed === true, now)} styles={styles} />
          <Body card={card} text={text} editable={editable} openFile={openFile} styles={styles} />
        </>
      )}
      {/* The finger goes down on what he read. A tap that ends on another version is refused by the host. */}
      <View onTouchStart={press} onPointerDown={press}>
      {typing ? (
        <Buttons
          styles={styles}
          busy={busy}
          blocked={typing.text.trim() === "" && (typing.what === "wish" || card.files.length === 0)}
          quiet={{ label: "Cancel", onPress: close }}
          main={
            typing.what === "wish"
              ? { label: "Ask for it", onPress: () => answer("change", { wish: typing.text, text }) }
              : {
                  label: "Done",
                  onPress: () =>
                    remember(key, { typing: undefined, edit: typing.text === card.text ? undefined : typing.text }),
                }
          }
        />
      ) : confirm ? (
        <>
          <Text style={styles.question}>
            {confirm === "old" ? `Asked ${ageText(card.askedAt, now)}. Still post it?` : "Post it a second time?"}
          </Text>
          <Buttons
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
            card={card}
            blocked={text.trim() === "" && card.files.length === 0}
            busy={busy}
            styles={styles}
            onPost={() => answer("post", { text })}
            onCopy={() => void copyAndOpen()}
            onChange={() => remember(key, { typing: { what: "wish", text: "" } })}
            onAnswer={answer}
          />
        </>
      )}
      </View>
    </View>
  );
}

const openPage = async (page: string): Promise<void> => openExternalUrl(page);

/** A web text box does not grow by itself, so guess the lines; past eight it scrolls. */
function editorRows(text: string, compact: boolean): number {
  const width = compact ? 38 : 80;
  const rows = text.split("\n").reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / width)), 0);
  return Math.min(8, Math.max(2, rows));
}

type Action = DecideInput["action"];
type Extra = Pick<DecideInput, "text" | "wish" | "confirm">;

function useAnswer(card: PostCard, now: number) {
  const decide = useRpc(decidePost);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // His second yes is for what the card said when it asked, so the question goes when the card changes.
  const [question, setQuestion] = useState<{ confirm: Extra["confirm"]; digest: string } | null>(null);
  const pressed = useRef<string | null>(null);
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
    const seen = pressed.current ?? card.digest;
    pressed.current = null;
    setBusy(true);
    try {
      const { reason } = await decide({ id: card.id, action, seen, ...extra });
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
    press: () => {
      pressed.current = card.digest;
    },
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
  wishing,
  now,
  styles,
  details,
  onDetails,
  onFold,
}: {
  card: PostCard;
  /** He says what should be different. */
  wishing: boolean;
  now: number;
  styles: PostStyles;
  details: boolean;
  onDetails: () => void;
  onFold: (() => void) | null;
}) {
  const open = useOpenPage(card.link ?? card.page);
  // The badge names the site in letters; a phone has one line here.
  const under = wishing
    ? [cardTitle(card)]
    : [card.where ?? siteName(card.site), card.version > 1 ? `v${card.version}` : null, shortAge(card.askedAt, now)];
  return (
    <View style={styles.head}>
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
          {wishing ? "What should be different?" : cardTitle(card)}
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
  openFile,
  styles,
}: {
  card: PostCard;
  text: string;
  editable: boolean;
  openFile: OpenFile;
  styles: PostStyles;
}) {
  const key = editKey(card);
  const edited = text !== card.text;
  const wrong = card.onPage;
  // From the second version on he has read their words, and his own text needs the room.
  const lines = card.version > 1 ? 2 : 4;
  const parts =
    wrong !== null
      ? [
          <Quote label="You approved" text={text} styles={styles} />,
          <View>
            <Text style={styles.quoteLabel}>On the page, with what differs marked</Text>
            <PostText text={wrong} base={text} onEdit={null} showOld styles={styles} />
          </View>,
        ]
      : [
          card.theirWords === null ? null : (
            <Quote label={`${card.to ?? "They"} wrote`} text={card.theirWords} lines={lines} styles={styles} />
          ),
          card.liveText === null ? null : <Quote label="On the page now" text={card.liveText} lines={lines} styles={styles} />,
          card.wish !== null && editable ? <Text numberOfLines={2} style={styles.wish}>{`You asked: ${card.wish}`}</Text> : null,
          <View>
            {card.title === null ? null : <Text selectable style={styles.title}>{card.title}</Text>}
            <PostText
              key={key}
              text={text}
              base={card.against ?? card.liveText}
              onEdit={editable ? () => remember(key, { typing: { what: "text", text } }) : null}
              onUndo={edited ? () => remember(key, { edit: undefined }) : null}
              styles={styles}
            />
          </View>,
          card.files.length === 0 ? null : <Files card={card} openFile={openFile} styles={styles} />,
        ];
  return <BubbleList styles={styles} items={parts.flatMap((node, index) => (node ? [{ key: index, node }] : []))} />;
}

/** The buttons that fit what the card is. */
function Choices({
  card,
  blocked,
  busy,
  styles,
  onPost,
  onCopy,
  onChange,
  onAnswer,
}: {
  card: PostCard;
  blocked: boolean;
  busy: boolean;
  styles: PostStyles;
  onPost: () => void;
  onCopy: () => void;
  onChange: () => void;
  onAnswer: (action: Action) => void;
}) {
  const does = (label: string, action: Action): Choice => ({ label, onPress: () => onAnswer(action) });
  const row = (quiet: Choice | null, main: Choice) => <Buttons styles={styles} busy={busy} quiet={quiet} main={main} />;
  switch (card.state) {
    case "posting":
      return <BusyButton styles={styles} />;
    case "changing":
      return row(does("Don't post", "decline"), does("Keep this one", "take-back"));
    case "planned":
    case "ready":
      return row(null, does("Cancel the post", "cancel"));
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
          styles={styles}
          busy={busy}
          blocked={blocked}
          quiet={does("Don't post", "decline")}
          // After a try the truth may be that it is there after all; a tap on the text still edits it.
          extra={card.tried ? does("It is out", "posted") : { label: "Change", onPress: onChange }}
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
export function PostLine({ card, now, styles, onOpen }: { card: PostCard; now: number; styles: PostStyles; onOpen: () => void }) {
  const { answer, busy } = useAnswer(card, now);
  const openLink = useOpenPage(card.link ?? card.page);
  const done = isDone(card);
  const moving = card.state === "ready" || card.state === "posting";
  return (
    <View style={styles.line} testID={done ? "post-card-done" : "post-card-line"}>
      <Pressable accessibilityRole="button" onPress={done ? openLink : onOpen} style={styles.linePress} testID="post-card-line-open">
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
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => answer("cancel")} style={styles.lineButton} testID="post-card-cancel">
          <Text style={styles.lineButtonText}>Cancel</Text>
        </Pressable>
      ) : done ? (
        <>
          <IconButton icon="ExternalLink" label="Open the post" onPress={openLink} styles={styles} />
          <IconButton icon="X" label="Close" onPress={() => answer("close")} styles={styles} />
        </>
      ) : (
        <IconButton icon="ChevronUp" label="Show the whole card" onPress={onOpen} styles={styles} />
      )}
    </View>
  );
}

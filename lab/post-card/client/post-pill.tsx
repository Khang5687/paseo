import type { PluginComposerPillItemProps, PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import type { PostCard } from "../shared/post";
import { pillOf, shortWhen, useJustNow, WorkList, WorkRow } from "./copied/work-list";
import { useAnswer, useOpenPage } from "./post-card";
import { makePostStyles, type PostStyles } from "./post-styles";
import { useChatPosts } from "./use-chat-posts";
import { aboutText, isDone, lineText, needsHim } from "./wording";

const isTrouble = (card: PostCard): boolean => needsHim(card) && card.state !== "waiting" && card.state !== "copied";
const waitsForHim = (card: PostCard): boolean => card.state === "waiting" || card.state === "copied";

/** This chat's posts that are not open as a card, in the line above the message box. */
export function PostPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { mine, rest, now, open } = useChatPosts(agentId);
  const lastOut = Math.max(0, ...mine.filter(isDone).map(({ stateAt }) => stateAt)) || null;
  const fresh = useJustNow(lastOut, now);
  const inState = (is: (card: PostCard) => boolean) => rest.filter(is);
  const trouble = inState(isTrouble);
  const waiting = inState(waitsForHim);
  const posting = inState(({ state }) => state === "posting");
  const ready = inState(({ state }) => state === "ready");
  const planned = inState(({ state }) => state === "planned");
  const changing = inState(({ state }) => state === "changing");
  const [bad] = trouble;
  const [only, ...others] = rest.filter((card) => !isDone(card));
  const pill = pillOf([
    { count: trouble.length, one: bad?.state === "unclear" ? "Is it out?" : bad?.state === "posted" ? "Other words out" : "Not posted", many: `${trouble.length} posts to check`, icon: "TriangleAlert" },
    { count: waiting.length, one: "Post waits", many: `${waiting.length} posts wait`, icon: "MessageSquareQuote" },
    { count: posting.length, one: "Posting…", many: `Posting ${posting.length}`, icon: "MessageSquareQuote" },
    // Approved, but no agent took it yet: "posting" would not be true.
    { count: ready.length, one: "Agent posts it", many: `Agent posts ${ready.length}`, icon: "MessageSquareQuote" },
    { count: planned.length, one: `Post ${shortWhen(planned[0]?.notBefore ?? now, now)}`, many: `${planned.length} post later`, icon: "Clock" },
    { count: changing.length, one: "New version comes", many: `${changing.length} new versions`, icon: "MessageSquareQuote" },
    { count: fresh && !only ? 1 : 0, one: "Posted", many: "", icon: "Check" },
  ]);
  if (!pill) return null;
  // A list of one would be a tap for nothing.
  if (only && others.length === 0 && needsHim(only)) {
    return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Opens the post of this chat.`} onPress={() => open(only)} />;
  }
  return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Shows the posts of this chat.`} onPress={() => openPopover(PostList)} />;
}

function PostList({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
  const { mine, now, open } = useChatPosts(agentId);
  const styles = makePostStyles(theme, layout.compact);
  const rows = [...mine].sort((a, b) => weight(a) - weight(b));
  return (
    <WorkList title={layout.compact ? null : "Posts"} styles={styles}>
      {rows.map((card) => (
        <PostRow
          key={card.id}
          card={card}
          rows={rows.map(({ id, state }) => `${id} ${state}`).join()}
          now={now}
          styles={styles}
          onOpen={() => {
            open(card);
            close();
          }}
        />
      ))}
    </WorkList>
  );
}

const ORDER: readonly PostCard["state"][] = ["posting", "ready", "planned", "changing", "posted"];
/** As the pill counts them. */
const weight = (card: PostCard): number => (isTrouble(card) ? -2 : waitsForHim(card) ? -1 : ORDER.indexOf(card.state));

function PostRow({ card, rows, now, styles, onOpen }: { card: PostCard; rows: string; now: number; styles: PostStyles; onOpen: () => void }) {
  const { answer, busy } = useAnswer(card, now);
  const openPage = useOpenPage(card.link ?? card.page);
  const done = isDone(card);
  return (
    <WorkRow
      rows={rows}
      icon={done ? "Check" : isTrouble(card) ? "TriangleAlert" : card.state === "planned" ? "Clock" : "MessageSquareQuote"}
      tone={done ? "good" : isTrouble(card) ? "bad" : card.state === "posting" ? "busy" : "quiet"}
      text={lineText(card, now)}
      about={aboutText(card)}
      hint={done ? "Opens the page" : "Opens it as a card"}
      onPress={done ? openPage : onOpen}
      action={card.state === "planned" || card.state === "ready" ? { label: "Cancel", onPress: () => answer("cancel") } : null}
      busy={busy}
      styles={styles}
    />
  );
}

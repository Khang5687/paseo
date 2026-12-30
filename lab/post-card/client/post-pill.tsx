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

/** This chat's posts that wait for him and are not open as a card. It stands first in the line above the message box. */
export function WaitingPosts({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { rest, open } = useChatPosts(agentId);
  const trouble = rest.filter(isTrouble);
  const waiting = rest.filter(waitsForHim);
  const [bad] = trouble;
  const pill = pillOf([
    { count: trouble.length, one: bad?.state === "unclear" ? "Is it out?" : bad?.state === "posted" ? "Other words out" : "Not posted", many: `${trouble.length} posts to check`, icon: "TriangleAlert" },
    { count: waiting.length, one: "Post waits", many: `${waiting.length} posts wait`, icon: "MessageSquareQuote" },
  ]);
  if (!pill) return null;
  const [first, ...others] = [...trouble, ...waiting];
  // A list of one would be a tap for nothing.
  if (first && others.length === 0) {
    return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Opens the post of this chat.`} onPress={() => open(first)} />;
  }
  return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Shows the posts of this chat.`} onPress={() => openPopover(PostList)} />;
}

/** This chat's posts that go on without him, after his queue and what runs. */
export function PostsUnderWay({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { mine, rest, now } = useChatPosts(agentId);
  const lastOut = Math.max(0, ...mine.filter(isDone).map(({ stateAt }) => stateAt)) || null;
  const fresh = useJustNow(lastOut, now);
  const inState = (is: PostCard["state"]) => rest.filter(({ state }) => state === is);
  const [posting, ready, planned, changing] = [inState("posting"), inState("ready"), inState("planned"), inState("changing")];
  const isIdle = posting.length + ready.length + planned.length + changing.length === 0;
  const pill = pillOf([
    { count: posting.length, one: "Posting…", many: `Posting ${posting.length}`, icon: "MessageSquareQuote" },
    // Approved, but no agent took it yet: "posting" would not be true.
    { count: ready.length, one: "Agent posts it", many: `Agent posts ${ready.length}`, icon: "MessageSquareQuote" },
    { count: planned.length, one: `Post ${shortWhen(planned[0]?.notBefore ?? now, now)}`, many: `${planned.length} post later`, icon: "Clock" },
    { count: changing.length, one: changing[0]?.wish === null ? "Agent edits" : "New version comes", many: `${changing.length} new versions`, icon: "MessageSquareQuote" },
    { count: fresh && isIdle ? 1 : 0, one: "Posted", many: "", icon: "Check" },
  ]);
  if (!pill) return null;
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
      action={
        card.state === "planned" || card.state === "ready"
          ? { label: "Cancel", onPress: () => answer("cancel") }
          : card.state === "changing" && card.wish === null
            ? { label: "Take back", onPress: () => answer("take-back") }
            : null
      }
      busy={busy}
      styles={styles}
    />
  );
}

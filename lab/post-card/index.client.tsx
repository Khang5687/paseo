import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ChatCards, NeedsYouCards } from "./client/chat-cards";
import { PostsUnderWay, WaitingPosts } from "./client/post-pill";
import { useOpenCount } from "./client/use-cards";

export default function contribute(client: PluginClientContext) {
  // An app without the pinned place shows the same card at the end of the chat.
  if (typeof client.addComposerCard === "function") {
    client.addComposerCard({ id: "post-card", Component: ChatCards });
  } else {
    client.addChatFooterItem({ id: "post-card", Component: ChatCards });
  }
  // `asksUser` puts it at the start of the row. An older app does not know it, nor do the types of one.
  const waiting = { id: "waiting-posts", title: "Posts", asksUser: true, Component: WaitingPosts };
  client.addComposerPillItem(waiting);
  client.addComposerPillItem({ id: "posts-under-way", title: "Posts", Component: PostsUnderWay });
  client.addNeedsYouItem({
    id: "posts",
    title: "Posts to check",
    icon: "MessageSquareQuote",
    everyHost: true, // each host keeps its own posts
    useCount: useOpenCount,
    Component: NeedsYouCards,
  });
  return () => {};
}

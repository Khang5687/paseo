import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ChatCards, NeedsYouCards } from "./client/chat-cards";
import { PostPill } from "./client/post-pill";
import { useOpenCount } from "./client/use-cards";

export default function contribute(client: PluginClientContext) {
  // An app without the pinned place shows the same card at the end of the chat.
  if (typeof client.addComposerCard === "function") {
    client.addComposerCard({ id: "post-card", Component: ChatCards });
  } else {
    client.addChatFooterItem({ id: "post-card", Component: ChatCards });
  }
  client.addComposerPillItem({ id: "posts", title: "Posts", Component: PostPill });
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

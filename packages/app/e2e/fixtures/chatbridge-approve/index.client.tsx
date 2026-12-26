import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ChatCards, NeedsYouCards } from "./client/chat-cards";
import { useOpenCount } from "./client/use-cards";

export default function contribute(client: PluginClientContext) {
  // An app without the pinned place shows the same card at the end of the chat.
  if (typeof client.addComposerCard === "function") {
    client.addComposerCard({ id: "send-card", Component: ChatCards });
  } else {
    client.addChatFooterItem({ id: "send-card", Component: ChatCards });
  }
  client.addNeedsYouItem({
    id: "sends",
    title: "Messages to send",
    icon: "Send",
    everyHost: true, // each host keeps its own sends
    useCount: useOpenCount,
    Component: NeedsYouCards,
  });
  return () => {};
}

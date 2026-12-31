import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ChatCards, NeedsYouCards, SENDS_SCREEN } from "./client/chat-cards";
import { SendsPage } from "./client/sends-page";
import { SendsUnderWay, WaitingSends } from "./client/send-pill";
import { SendSettings } from "./client/send-settings";
import { useOpenCount, useSendsNote } from "./client/use-cards";

/** The row at the top of Needs you, which an app from before it does not have. */
interface NeedsYouLinks {
  addNeedsYouLink?(link: {
    id: string;
    title: string;
    icon: string;
    screenId: string;
    everyHost: boolean;
    useNote: () => string | null;
  }): void;
}

export default function contribute(client: PluginClientContext & NeedsYouLinks) {
  // An app without the pinned place shows the same card at the end of the chat.
  if (typeof client.addComposerCard === "function") {
    client.addComposerCard({ id: "send-card", Component: ChatCards });
  } else {
    client.addChatFooterItem({ id: "send-card", Component: ChatCards });
  }
  // `asksUser` puts it at the start of the row. An older app does not know it, nor do the types of one.
  const waiting = { id: "waiting-sends", title: "Messages to send", asksUser: true, Component: WaitingSends };
  client.addComposerPillItem(waiting);
  client.addComposerPillItem({ id: "sends-under-way", title: "Messages to send", Component: SendsUnderWay });
  client.addNeedsYouItem({
    id: "sends",
    title: "Messages to send",
    icon: "Send",
    everyHost: true, // each host keeps its own sends
    useCount: useOpenCount,
    Component: NeedsYouCards,
  });
  client.addScreen({ id: SENDS_SCREEN, title: "Sends", Component: SendsPage });
  client.addNeedsYouLink?.({ id: "sends", title: "Sends", icon: "Send", screenId: SENDS_SCREEN, everyHost: true, useNote: useSendsNote });
  client.addCommandCenterItem({
    id: "sends",
    title: "Sends",
    icon: "Send",
    keywords: ["messages", "scheduled", "WhatsApp", "Zalo", "email"],
    context: "global",
    onSelect: ({ openScreen }) => openScreen({ screenId: SENDS_SCREEN }),
  });
  client.addSettingsScreen({ id: "sends", title: "Sends", icon: "Send", Component: SendSettings });
  return () => {};
}

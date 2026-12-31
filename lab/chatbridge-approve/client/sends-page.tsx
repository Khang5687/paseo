import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useRef, useState, type ComponentRef } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { titleOf, type SendCard } from "../shared/approval";
import { headline } from "../shared/mail";
import { CardWithChat } from "./chat-cards";
import { makePlanStyles, type PlanStyles } from "./plan-styles";
import { AppIcon } from "./send-card";
import { makeStyles, type CardStyles } from "./styles";
import { whenText } from "./times";
import { useCards } from "./use-cards";
import { clockText, needsHim, plural, problemText } from "./wording";

const byTime = (time: (card: SendCard) => number) => (a: SendCard, b: SendCard) => time(a) - time(b);

/** Every message to send on this host: what needs him, what goes out by itself, and what is over. */
export function SendsPage({ theme, layout, navigation, params }: PluginScreenProps) {
  const { cards, now, skew, ready } = useCards(true);
  const plan = makePlanStyles(theme);
  const styles = makeStyles(theme, layout.compact);
  // A notification names its send. That one is open, whatever part of the page it is in.
  const [open, setOpen] = useState<string | null>(params.id ?? null);
  const asked = useRef(params.id);
  if (asked.current !== params.id) {
    asked.current = params.id;
    setOpen(params.id ?? null);
  }
  const page = useRef<ComponentRef<typeof ScrollView>>(null);
  const tops = useRef<{ section: Record<string, number>; card: Record<string, number> }>({ section: {}, card: {} });
  const shown = useRef<string | undefined>(undefined);
  /** Brings the send of a notification into view, once. */
  const reveal = (title: string, id: string) => {
    if (id !== params.id || shown.current === id) return;
    const [section, card] = [tops.current.section[title], tops.current.card[id]];
    if (section === undefined || card === undefined) return;
    shown.current = id;
    page.current?.scrollTo({ y: Math.max(0, section + card - 8), animated: false });
  };

  const over = cards.filter(({ state }) => state === "sent" || state === "declined" || state === "withdrawn");
  const sections: { title: string; cards: SendCard[] }[] = [
    {
      title: "Needs you",
      // What goes out soon comes first: that one has the least time.
      cards: cards.filter(needsHim).sort(byTime((card) => (card.state === "holding" ? (card.due ?? 0) : Number.MAX_SAFE_INTEGER))),
    },
    { title: "With the agent", cards: cards.filter(({ state }) => state === "rewriting") },
    { title: "Waits for a job", cards: cards.filter(({ state }) => state === "armed") },
    { title: "Scheduled", cards: cards.filter(({ state }) => state === "scheduled").sort(byTime((card) => card.due ?? 0)) },
    { title: "Last 7 days", cards: over },
  ];
  const draw = (card: SendCard, above: string) => {
    if (!needsHim(card) && card.id !== open) {
      return <Row card={card} now={now} plan={plan} styles={styles} onPress={() => setOpen(card.id)} />;
    }
    return (
      <View style={plan.cardRoom}>
        <CardWithChat card={card} above={above} now={now} skew={skew} theme={theme} layout={layout} navigation={navigation} onFold={needsHim(card) ? null : () => setOpen(null)} onPage={null} />
      </View>
    );
  };
  return (
    <ScrollView ref={page} keyboardShouldPersistTaps="handled" style={plan.screen} contentContainerStyle={plan.screenContent} testID="sends-page">
      {!ready ? <ActivityIndicator color={styles.muted.color} /> : null}
      {ready && cards.length === 0 ? <Empty plan={plan} /> : null}
      <View style={plan.column}>
        {sections
          .filter((section) => section.cards.length > 0)
          .map((section) => (
            <View
              key={section.title}
              onLayout={(event) => {
                tops.current.section[section.title] = event.nativeEvent.layout.y;
                if (params.id) reveal(section.title, params.id);
              }}
              style={plan.section}
              testID={`sends-${section.title}`}
            >
              <Text accessibilityRole="header" style={plan.sectionTitle}>
                {section.title}
              </Text>
              {section.cards.map((card, index) => (
                <View
                  key={card.id}
                  onLayout={(event) => {
                    tops.current.card[card.id] = event.nativeEvent.layout.y;
                    reveal(section.title, card.id);
                  }}
                >
                  {draw(card, section.cards.slice(0, index).map(({ digest }) => digest).join())}
                </View>
              ))}
            </View>
          ))}
      </View>
    </ScrollView>
  );
}

function Row({
  card,
  now,
  plan,
  styles,
  onPress,
}: {
  card: SendCard;
  now: number;
  plan: PlanStyles;
  styles: CardStyles;
  onPress: () => void;
}) {
  const problem = card.state === "withdrawn" ? card.error : problemText(card);
  return (
    <Pressable accessibilityRole="button" accessibilityHint="Shows all of it" onPress={onPress} style={plan.row} testID="sends-row">
      <AppIcon card={card} size={28} styles={styles} />
      <View style={plan.rowText}>
        <View style={plan.rowTop}>
          <Text numberOfLines={1} style={plan.rowName}>
            {titleOf(card)}
          </Text>
          <Text numberOfLines={1} style={plan.rowWhen}>
            {rowWhen(card, now)}
          </Text>
        </View>
        <Text numberOfLines={1} style={problem ? plan.rowBad : plan.rowWords}>
          {problem ?? contents(card)}
        </Text>
      </View>
      <Icon name="ChevronDown" size={18} color={styles.muted.color} />
    </Pressable>
  );
}

function rowWhen(card: SendCard, now: number): string {
  switch (card.state) {
    case "scheduled":
      return capital(whenText(card.due ?? now, now).replace(/^at /, "Today "));
    case "rewriting":
      return "The agent edits it";
    case "armed":
      return "When done";
    case "declined":
      return `You said no, ${clockText(card.stateAt, now)}`;
    case "withdrawn":
      return `Not sent, ${clockText(card.stateAt, now)}`;
    default:
      return `Sent ${clockText(card.stateAt, now)}`;
  }
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "2 messages · 1 file · First words". */
function contents(card: SendCard): string {
  const files = card.messages.reduce((sum, m) => sum + m.attachments.length, 0);
  const words = card.messages.map((m) => headline(m).replace(/\s+/g, " ").trim()).find((text) => text !== "");
  return [
    ...(card.messages.length > 1 ? [plural(card.messages.length, "message")] : []),
    ...(files > 0 ? [plural(files, "file")] : []),
    ...(words ? [words] : []),
  ].join(" · ");
}

function Empty({ plan }: { plan: PlanStyles }) {
  return (
    <View style={plan.empty} testID="sends-empty">
      <Icon name="Send" size={28} color={plan.emptyText.color} />
      <Text style={plan.emptyTitle}>No messages to send</Text>
      <Text style={plan.emptyText}>
        Ask an agent to write to someone on WhatsApp, on Zalo or by email. The message shows here first, and goes out when you say so: now, at a time, or when a job is done.
      </Text>
    </View>
  );
}

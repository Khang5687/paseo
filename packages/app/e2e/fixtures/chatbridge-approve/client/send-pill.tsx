import type { PluginComposerPillItemProps, PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { isUnclear, type SendCard } from "../shared/approval";
import { useAnswer } from "./send-card";
import { makeStyles, type CardStyles } from "./styles";
import { useChatSends } from "./use-chat-sends";
import { chatName, lineText, needsHim, problemText } from "./wording";
import { pillOf, shortWhen, useJustNow, WorkList, WorkRow } from "./work-list";

const isTrouble = ({ state }: SendCard): boolean => state === "failed" || state === "unknown";
const goesLater = ({ state }: SendCard): boolean => state === "holding" || state === "scheduled" || state === "armed";

/** This chat's sends that are not open as a card, in the line above the message box. */
export function SendPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { mine, rest, now, open } = useChatSends(agentId);
  const lastOut = mine.reduce<SendCard | null>((last, card) => (card.state === "sent" && (!last || card.stateAt > last.stateAt) ? card : last), null);
  const fresh = useJustNow(lastOut?.stateAt ?? null, now);
  const inState = (is: (card: SendCard) => boolean) => rest.filter(is);
  const trouble = inState(isTrouble);
  const waiting = inState(({ state }) => state === "waiting");
  const sending = inState(({ state }) => state === "sending");
  const later = inState(goesLater);
  const unclear = trouble[0]?.messages.some(isUnclear) ?? false;
  const pill = pillOf([
    { count: trouble.length, one: unclear ? "Is it out?" : "Not sent", many: `${trouble.length} not sent`, icon: "TriangleAlert" },
    { count: waiting.length, one: "Send waits", many: `${waiting.length} to send`, icon: "Send" },
    { count: sending.length, one: "Sending…", many: `Sending ${sending.length}`, icon: "Send" },
    { count: later.length, one: later[0] ? laterText(later[0], now) : "", many: `${later.length} go out later`, icon: "Clock" },
    { count: fresh && lastOut ? 1 : 0, one: `Sent to ${lastOut ? chatName(lastOut) : ""}`, many: "", icon: "Check" },
  ]);
  if (!pill) return null;
  // A list of one would be a tap for nothing.
  const [only, ...others] = rest.filter(({ state }) => state !== "sent");
  if (only && others.length === 0 && needsHim(only)) {
    return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Opens the message of this chat.`} onPress={() => open(only)} />;
  }
  return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Shows the messages of this chat.`} onPress={() => openPopover(SendList)} />;
}

const laterText = (card: SendCard, now: number): string =>
  card.due === null ? (card.state === "armed" ? "Send after job" : "Send soon") : `Send ${shortWhen(card.due, now)}`;

function SendList({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
  const { mine, now, open } = useChatSends(agentId);
  const styles = makeStyles(theme, layout.compact);
  return (
    <WorkList title={layout.compact ? null : "Messages to send"} styles={styles}>
      {[...mine].sort((a, b) => weight(a) - weight(b)).map((card) => (
        <SendRow
          key={card.id}
          card={card}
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

/** As the pill counts them. */
const weight = (card: SendCard): number =>
  isTrouble(card) ? 0 : card.state === "waiting" ? 1 : card.state === "sending" ? 2 : goesLater(card) ? 3 : 4;

function SendRow({ card, now, styles, onOpen }: { card: SendCard; now: number; styles: CardStyles; onOpen: () => void }) {
  const { answer, busy } = useAnswer(card, now, () => {});
  const out = card.state === "sent";
  return (
    <WorkRow
      row={`${card.id} ${card.state}`}
      icon={out ? "Check" : problemText(card) ? "TriangleAlert" : goesLater(card) ? "Clock" : "Send"}
      tone={out ? "good" : card.state === "sending" ? "busy" : isTrouble(card) ? "bad" : "quiet"}
      text={lineText(card, now)}
      about={aboutOf(card)}
      hint="Opens it as a card"
      onPress={out ? null : onOpen}
      action={goesLater(card) ? { label: "Cancel", onPress: () => answer("stop") } : null}
      busy={busy}
      styles={styles}
    />
  );
}

/** The first words, or the first file of one that has none. */
function aboutOf({ messages }: SendCard): string {
  const words = messages.map(({ text }) => text.trim()).find(Boolean);
  return (words ?? messages[0]?.attachments[0]?.name ?? "").replace(/\s+/g, " ");
}

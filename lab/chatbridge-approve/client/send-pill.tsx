import type { PluginComposerPillItemProps, PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { isUnclear, type SendCard } from "../shared/approval";
import { headline } from "../shared/mail";
import { askAnew } from "./card-memory";
import { useAnswer } from "./send-card";
import { makeStyles, type CardStyles } from "./styles";
import { useChatSends } from "./use-chat-sends";
import { chatName, isTrouble, lineText, problemText } from "./wording";
import { pillOf, shortWhen, useJustNow, WorkList, WorkRow } from "./work-list";

const goesLater = ({ state }: SendCard): boolean => state === "scheduled" || state === "armed";
const withAgent = ({ state }: SendCard): boolean => state === "rewriting";
const countsDown = ({ state }: SendCard): boolean => state === "holding";

/** This chat's sends that wait for him and are not open as a card. It stands first in the line above the message box. */
export function WaitingSends({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { rest, now, open } = useChatSends(agentId);
  const trouble = rest.filter(isTrouble);
  const counting = rest.filter(countsDown);
  const waiting = rest.filter((card) => card.state === "waiting" && !isTrouble(card));
  const unclear = trouble[0]?.messages.some(isUnclear) ?? false;
  const pill = pillOf([
    { count: trouble.length, one: unclear ? "Is it out?" : "Not sent", many: `${trouble.length} not sent`, icon: "TriangleAlert" },
    { count: counting.length, one: counting[0] ? laterText(counting[0], now) : "", many: `${counting.length} go out soon`, icon: "Clock" },
    { count: waiting.length, one: "Send waits", many: `${waiting.length} to send`, icon: "Send" },
  ]);
  if (!pill) return null;
  const [first, ...others] = [...trouble, ...counting, ...waiting];
  // A list of one would be a tap for nothing.
  if (first && others.length === 0) {
    return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Opens the message of this chat.`} onPress={() => open(first)} />;
  }
  return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Shows the messages of this chat.`} onPress={() => openPopover(SendList)} />;
}

/** This chat's sends that go on without him, after his queue and what runs. */
export function SendsUnderWay({ agentId, openPopover }: PluginComposerPillItemProps) {
  const { mine, rest, now } = useChatSends(agentId);
  const lastOut = mine.reduce<SendCard | null>((last, card) => (card.state === "sent" && (!last || card.stateAt > last.stateAt) ? card : last), null);
  const fresh = useJustNow(lastOut?.stateAt ?? null, now);
  const sending = rest.filter(({ state }) => state === "sending");
  const later = rest.filter(goesLater);
  const edits = rest.filter(withAgent);
  const isIdle = sending.length + later.length + edits.length === 0;
  const pill = pillOf([
    { count: sending.length, one: "Sending…", many: `Sending ${sending.length}`, icon: "Send" },
    { count: edits.length, one: "Agent edits", many: `${edits.length} with the agent`, icon: "Bot" },
    { count: later.length, one: later[0] ? laterText(later[0], now) : "", many: `${later.length} go out later`, icon: "Clock" },
    { count: fresh && isIdle ? 1 : 0, one: `Sent to ${lastOut ? chatName(lastOut) : ""}`, many: "", icon: "Check" },
  ]);
  if (!pill) return null;
  return <ComposerPill icon={pill.icon} label={pill.label} title={`${pill.label}. Shows the messages of this chat.`} onPress={() => openPopover(SendList)} />;
}

const laterText = (card: SendCard, now: number): string =>
  card.due === null ? (card.state === "armed" ? "Send after job" : "Send soon") : `Send ${shortWhen(card.due, now)}`;

function SendList({ agentId, theme, layout, close }: PluginComposerPillPopoverProps) {
  const { mine, now, open } = useChatSends(agentId);
  const styles = makeStyles(theme, layout.compact);
  const rows = [...mine].sort((a, b) => weight(a) - weight(b));
  return (
    <WorkList title={layout.compact ? null : "Messages to send"} styles={styles}>
      {rows.map((card) => (
        <SendRow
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

/** As the pill counts them. */
const weight = (card: SendCard): number =>
  isTrouble(card) ? 0 : countsDown(card) ? 1 : card.state === "waiting" ? 2 : card.state === "sending" ? 3 : withAgent(card) ? 4 : goesLater(card) ? 5 : 6;

function SendRow({ card, rows, now, styles, onOpen }: { card: SendCard; rows: string; now: number; styles: CardStyles; onOpen: () => void }) {
  const { answer, busy } = useAnswer(card, now, () => askAnew(card.id));
  const out = card.state === "sent";
  const canStop = goesLater(card) || countsDown(card);
  return (
    <WorkRow
      rows={rows}
      icon={out ? "Check" : problemText(card) ? "TriangleAlert" : canStop ? "Clock" : withAgent(card) ? "Bot" : "Send"}
      tone={out ? "good" : card.state === "sending" ? "busy" : isTrouble(card) ? "bad" : "quiet"}
      text={lineText(card, now)}
      about={aboutOf(card)}
      hint="Opens it as a card"
      onPress={out ? null : onOpen}
      action={canStop || withAgent(card) ? { label: canStop ? "Cancel" : "Take back", onPress: () => answer("stop") } : null}
      busy={busy}
      styles={styles}
    />
  );
}

/** The first words, or the first file of one that has none. */
function aboutOf({ messages }: SendCard): string {
  const words = messages.map((message) => headline(message).trim()).find(Boolean);
  return (words ?? messages[0]?.attachments[0]?.name ?? "").replace(/\s+/g, " ");
}

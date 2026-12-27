// When a send goes out: the line that says it, and the two panels that change it.
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import type { CardJob, JobTerms, SendCard } from "../shared/approval";
import type { PlanStyles } from "./plan-styles";
import { atMinutes, countdownText, dayAhead, dayName, quickTimes, readTime, spanText, timeOf, waitText, whenText } from "./times";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WAITS = [0, 10 * MINUTE, 30 * MINUTE, HOUR];
const LASTS = [4 * HOUR, DAY, 3 * DAY, 7 * DAY];
/** Days to choose from. */
const DAYS = 14;

/** When it goes out. A tap opens the panel that changes it. */
export function PlanLine({ icon, text, onPress, plan }: { icon: string; text: string; onPress: () => void; plan: PlanStyles }) {
  return (
    <Pressable accessibilityRole="button" accessibilityHint="Changes when it goes out" onPress={onPress} style={plan.plan} testID="send-card-plan">
      <Icon name={icon} size={18} color={plan.timeText.color} />
      <Text style={plan.planText}>{text}</Text>
      <Icon name="ChevronDown" size={18} color={plan.timeText.color} />
    </Pressable>
  );
}

/**
 * "Goes out in 9:41", or "Goes out at 07:00" for one that the night holds. Runs on its own, so the card around it does
 * not draw again every second.
 */
export function Countdown({ card, skew, plan }: { card: SendCard; skew: number; plan: PlanStyles }) {
  const { due, stateAt, job } = card;
  // The wait began at `stateAt`.
  const held = due !== null && job !== null && due - stateAt > job.waitMs + 1000;
  const [now, setNow] = useState(() => Date.now() + skew);
  useEffect(() => {
    if (due === null) return;
    const tick = () => setNow(Date.now() + skew);
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [due, skew]);
  const left = due === null ? null : due - now;
  let text = "Goes out as soon as you were told";
  if (left !== null && left > 0 && (held || left > HOUR)) text = `Goes out ${whenText(due ?? now, now)}`;
  else if (left !== null) text = left > 0 ? `Goes out in ${countdownText(left)}` : "Goes out now";
  return (
    <View style={plan.plan} testID="send-card-countdown">
      <Icon name="Timer" size={18} color={plan.timeText.color} />
      <Text style={plan.countdown}>{text}</Text>
    </View>
  );
}

interface Chip {
  key: string;
  label: string;
  on: boolean;
  onPress: () => void;
}

/** All of them in sight, on more lines where one is too short. */
function Chips({ label, chips, plan }: { label: string; chips: readonly Chip[]; plan: PlanStyles }) {
  return (
    <View accessibilityLabel={label} accessibilityRole="radiogroup" style={plan.chips}>
      {chips.map((chip) => (
        <ChipButton key={chip.key} chip={chip} plan={plan} />
      ))}
    </View>
  );
}

function ChipButton({ chip, plan, onLayout }: { chip: Chip; plan: PlanStyles; onLayout?: (event: LayoutChangeEvent) => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: chip.on }}
      onPress={chip.onPress}
      onLayout={onLayout}
      style={chip.on ? plan.chipOn : plan.chip}
      testID={`send-card-chip-${chip.key}`}
    >
      <Text numberOfLines={1} style={chip.on ? plan.chipTextOn : plan.chipText}>
        {chip.label}
      </Text>
    </Pressable>
  );
}

/** Two weeks of them, in one line that scrolls. */
function Days({ chips, plan }: { chips: readonly Chip[]; plan: PlanStyles }) {
  const row = useRef<ComponentRef<typeof ScrollView>>(null);
  const shown = useRef(false);
  return (
    <ScrollView
      ref={row}
      horizontal
      keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}
      accessibilityLabel="Day"
      style={plan.days}
      contentContainerStyle={plan.daysContent}
    >
      {chips.map((chip) => (
        <ChipButton
          key={chip.key}
          chip={chip}
          plan={plan}
          onLayout={(event) => {
            // What is on when the row opens can stand past the edge of a phone.
            if (!chip.on || shown.current) return;
            shown.current = true;
            row.current?.scrollTo({ x: Math.max(0, event.nativeEvent.layout.x - 48), animated: false });
          }}
        />
      ))}
    </ScrollView>
  );
}

function Panel({ children, plan, testID }: { children: ReactNode; plan: PlanStyles; testID: string }) {
  return (
    <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={plan.panel} contentContainerStyle={plan.panelContent} testID={testID}>
      {children}
    </ScrollView>
  );
}

/** What he picked in the time panel. `at` null while the typed time is no time, "now" for no later at all. */
export interface PickedTime {
  at: number | "now" | null;
  /** The day and time he puts together himself. Null while a ready-made time is on. */
  own: { day: number; typed: string } | null;
}

export function pickedFrom(at: number | null, now: number): PickedTime {
  const quick = quickTimes(now);
  if (at === null || at <= now) return { at: quick.find(({ label }) => label.startsWith("Tomorrow"))?.at ?? now + HOUR, own: null };
  if (quick.some((time) => time.at === at)) return { at, own: null };
  return { at, own: { day: new Date(at).setHours(0, 0, 0, 0), typed: timeOf(at) } };
}

export function TimePanel({
  picked,
  onPick,
  withNow,
  now,
  plan,
}: {
  picked: PickedTime;
  onPick: (picked: PickedTime) => void;
  /** Also offers to send it now. */
  withNow: boolean;
  now: number;
  plan: PlanStyles;
}) {
  const { own } = picked;
  const setOwn = (day: number, typed: string) => {
    const minutes = readTime(typed);
    onPick({ at: minutes === null ? null : atMinutes(day, minutes), own: { day, typed } });
  };
  const start = typeof picked.at === "number" ? picked.at : now + HOUR;
  const bad = own !== null && (picked.at === null || (typeof picked.at === "number" && picked.at <= now));
  return (
    <Panel plan={plan} testID="send-card-time-panel">
      {/* Alone, so the keyboard leaves the time and the day in sight. */}
      {own ? (
        <>
          <View style={plan.timeRow}>
            <TextInput
              accessibilityLabel="Time, as hours and minutes"
              keyboardType="number-pad"
              maxLength={5}
              onChangeText={(typed) => setOwn(own.day, typed)}
              selectTextOnFocus
              style={bad ? [plan.time, plan.timeBad] : plan.time}
              testID="send-card-time"
              value={own.typed}
            />
            <Text style={plan.timeText}>{bad ? (picked.at === null ? "Type it like 0830" : "That time is over") : null}</Text>
            <Pressable accessibilityRole="button" onPress={() => onPick(pickedFrom(null, now))} style={plan.ready} testID="send-card-ready-times">
              <Text style={plan.readyText}>Ready times</Text>
            </Pressable>
          </View>
          <Days
            plan={plan}
            chips={Array.from({ length: DAYS }, (_, ahead) => dayAhead(now, ahead)).map((day, ahead) => ({
              key: `day-${ahead}`,
              label: dayName(day, now),
              on: day === own.day,
              onPress: () => setOwn(day, own.typed),
            }))}
          />
        </>
      ) : (
        <Chips
          label="When it goes out"
          plan={plan}
          chips={[
            ...(withNow ? [{ key: "now", label: "Now", on: picked.at === "now", onPress: () => onPick({ at: "now", own: null }) }] : []),
            ...quickTimes(now).map(({ label, at }) => ({
              key: label.replace(/ \d.*| /g, "").toLowerCase(),
              label,
              on: picked.at === at,
              onPress: () => onPick({ at, own: null }),
            })),
            {
              key: "own",
              label: "Other time",
              on: false,
              onPress: () => setOwn(new Date(start).setHours(0, 0, 0, 0), timeOf(start)),
            },
          ]}
        />
      )}
    </Panel>
  );
}

/** The three choices behind "Goes out 10 min after the job". */
export function TermsPanel({ job, terms, onTerms, plan }: { job: CardJob; terms: JobTerms; onTerms: (terms: JobTerms) => void; plan: PlanStyles }) {
  const waits = [...new Set([...WAITS, job.suggestedWait ?? job.waitMs, job.waitMs, terms.waitMs])].sort((a, b) => a - b);
  const lasts = [...new Set([...LASTS, terms.validMs])].sort((a, b) => a - b);
  return (
    <Panel plan={plan} testID="send-card-terms-panel">
      <Text style={plan.label}>Time to stop it, after the job</Text>
      <Chips
        label="Time to stop it, after the job"
        plan={plan}
        chips={waits.map((waitMs) => ({
          key: `wait-${waitMs / MINUTE}`,
          label: `${waitMs === 0 ? "At once" : spanText(waitMs)}${waitMs === job.suggestedWait ? " (agent's idea)" : ""}`,
          on: waitMs === terms.waitMs,
          onPress: () => onTerms({ ...terms, waitMs }),
        }))}
      />
      <Text style={plan.label}>Done between 22:00 and 07:00</Text>
      <Chips
        label="Done between 22:00 and 07:00"
        plan={plan}
        chips={[
          { key: "night-hold", label: "Wait until 07:00", on: !terms.anyHour, onPress: () => onTerms({ ...terms, anyHour: false }) },
          { key: "night-send", label: "Send it anyway", on: terms.anyHour, onPress: () => onTerms({ ...terms, anyHour: true }) },
        ]}
      />
      <Text style={plan.label}>Your yes lasts</Text>
      <Chips
        label="Your yes lasts"
        plan={plan}
        chips={lasts.map((validMs) => ({
          key: `lasts-${validMs / HOUR}`,
          label: spanText(validMs),
          on: validMs === terms.validMs,
          onPress: () => onTerms({ ...terms, validMs }),
        }))}
      />
    </Panel>
  );
}

/** What the line over the buttons says for a card that has a time or a job. */
export function planText(card: SendCard, terms: JobTerms | null, changed: boolean, now: number): string | null {
  if (card.state === "armed" && card.job && !changed) {
    const until = whenText(card.job.validUntil ?? now, now).replace(/^at /, "");
    return `Goes out ${waitText(card.job, null)} You said yes until ${until}.`;
  }
  if (card.state === "scheduled" && card.due !== null) return `Goes out ${whenText(card.due, now)}`;
  if (terms && (card.state === "waiting" || card.state === "armed")) return `With your yes: ${waitText(terms, card.job?.suggestedWait ?? null)} Your yes lasts ${spanText(terms.validMs)}.`;
  if (card.state === "waiting" && card.at !== null && !card.job) return card.at > now ? `With your yes: ${whenText(card.at, now)}` : `It was for ${whenText(card.at, now).replace(/^at /, "")}`;
  return null;
}

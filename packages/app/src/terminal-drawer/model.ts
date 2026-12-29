import type { ListTerminalsResponse } from "@getpaseo/protocol/messages";
import { terminalNameLabel } from "@getpaseo/protocol/command-run";

export type DrawerTerminal = ListTerminalsResponse["payload"]["terminals"][number];

/** Where the phone sheet rests. `chat` is the full-screen terminal sent behind the chat. */
export type PhoneDrawerSnap = "bar" | "half" | "full" | "chat";

export function buildChatDrawerKey(serverId: string, agentId: string): string {
  return `agent:${serverId}:${agentId}`;
}

/** The terminals in one chat's drawer, oldest first, so tabs keep their places. */
export function selectChatTerminals(
  terminals: readonly DrawerTerminal[],
  agentId: string,
): DrawerTerminal[] {
  return terminals
    .filter((terminal) => terminal.ownerAgentId === agentId)
    .sort((left, right) => {
      const byCreated = (left.createdAt ?? "").localeCompare(right.createdAt ?? "");
      return byCreated !== 0 ? byCreated : left.id.localeCompare(right.id);
    });
}

/** What a shell at its prompt calls itself: its folder, with the user and machine or without. */
const IDLE_TITLE = /^(?:[^\s/@]+@[^\s/:]+:\s*)?(~|~?\/.*)$/;
/** The host's own name for a terminal opened with +. */
const HOST_NAME = /^Terminal \d+$/;

function drawerTabLabel(terminal: DrawerTerminal, fallback: string): string {
  const title = terminal.title?.trim() ?? "";
  const folder = IDLE_TITLE.exec(title)?.[1];
  // A running program names itself.
  if (title && !folder) return title;
  const name = terminalNameLabel(terminal.name).trim();
  if (name && !(folder && HOST_NAME.test(name))) return name;
  return folder ? (folder.split("/").findLast(Boolean) ?? folder) : fallback;
}

/**
 * The tabs' names, in order and no two the same. A terminal that waits at its prompt is called by
 * the command it was opened for, else by its folder: the full path is the same for every terminal
 * of a chat, and a tab cuts off its end.
 */
export function drawerTabLabels(
  terminals: readonly DrawerTerminal[],
  fallback: (index: number) => string,
): string[] {
  const taken = new Set<string>();
  return terminals.map((terminal, index) => {
    const base = drawerTabLabel(terminal, fallback(index));
    let label = base;
    for (let count = 2; taken.has(label); count += 1) label = `${base} ${count}`;
    taken.add(label);
    return label;
  });
}

/** The remembered terminal while it lives, else the newest one. */
export function resolveActiveDrawerTerminalId(
  terminals: readonly DrawerTerminal[],
  rememberedId: string | null,
): string | null {
  if (rememberedId && terminals.some((terminal) => terminal.id === rememberedId)) {
    return rememberedId;
  }
  return terminals.at(-1)?.id ?? null;
}

/** The tab a sideways swipe or a closed tab lands on. */
export function neighborDrawerTerminalId(
  terminals: readonly DrawerTerminal[],
  currentId: string | null,
  delta: 1 | -1,
): string | null {
  const index = terminals.findIndex((terminal) => terminal.id === currentId);
  if (index < 0) return terminals[0]?.id ?? null;
  return terminals[index + delta]?.id ?? null;
}

export type DrawerToggleStep = "open" | "focus" | "close";

/**
 * VS Code's terminal toggle: a hidden drawer opens with focus, an open drawer without focus takes
 * it, and a focused drawer closes and hands focus back to the composer.
 */
export function resolveDrawerToggle(input: { open: boolean; focused: boolean }): DrawerToggleStep {
  if (!input.open) return "open";
  return input.focused ? "close" : "focus";
}

export const DESKTOP_DRAWER_DEFAULT_HEIGHT = 280;
export const DESKTOP_DRAWER_MIN_HEIGHT = 120;
/** The chat keeps this much height above a docked drawer. */
export const DESKTOP_CHAT_MIN_HEIGHT = 160;

export function clampDesktopDrawerHeight(height: number, containerHeight: number): number {
  const max = Math.max(DESKTOP_DRAWER_MIN_HEIGHT, containerHeight - DESKTOP_CHAT_MIN_HEIGHT);
  return Math.round(Math.min(max, Math.max(DESKTOP_DRAWER_MIN_HEIGHT, height)));
}

export const PHONE_DRAWER_BAR_HEIGHT = 44;
export const PHONE_DRAWER_HALF_SHARE = 0.5;

/**
 * The room the phone sheet can fill. On native the workspace header floats over the chat, so the
 * pane starts under it; `topInset` is the header's height, and the sheet stops below it.
 */
export interface PhoneDrawerSpace {
  containerHeight: number;
  topInset: number;
}

/** The sheet's height in each snap; `chat` and `full` fill the room under the header. */
export function phoneDrawerSnapHeight(snap: PhoneDrawerSnap, space: PhoneDrawerSpace): number {
  "worklet";
  const room = Math.max(0, space.containerHeight - space.topInset);
  switch (snap) {
    case "bar":
      return PHONE_DRAWER_BAR_HEIGHT;
    case "half":
      return Math.round(room * PHONE_DRAWER_HALF_SHARE);
    case "full":
    case "chat":
      return room;
  }
}

/**
 * The snap the sheet shows. Half leaves no room for the chat, the terminal and the soft keyboard
 * at once, so while the keyboard is up a half sheet shows as the side the person touched last:
 * the terminal fills the screen, or the chat gets it and the terminal folds to its bar. The
 * stored snap stays `half`, so closing the keyboard brings the split back.
 */
export function resolveShownPhoneDrawerSnap(input: {
  snap: PhoneDrawerSnap;
  keyboardOpen: boolean;
  drawerFocused: boolean;
}): PhoneDrawerSnap {
  if (input.snap !== "half" || !input.keyboardOpen) return input.snap;
  return input.drawerFocused ? "full" : "bar";
}

/** A flick past this speed (points per second) moves one snap in its direction. */
const PHONE_DRAWER_FLICK_VELOCITY = 600;

/**
 * The snap a released drag settles on. `height` is the sheet's height at release and `velocityY`
 * the finger's speed, positive downward. A flick moves one snap from where the drag started; a
 * slow release settles on the nearest snap. With the keyboard up there is no half snap (see
 * `resolveShownPhoneDrawerSnap`), so the drag picks between the bar and full screen.
 */
export function settlePhoneDrawerDrag(input: {
  from: Exclude<PhoneDrawerSnap, "chat">;
  height: number;
  velocityY: number;
  space: PhoneDrawerSpace;
  keyboardOpen: boolean;
}): Exclude<PhoneDrawerSnap, "chat"> {
  "worklet";
  const order: Exclude<PhoneDrawerSnap, "chat">[] = input.keyboardOpen
    ? ["bar", "full"]
    : ["bar", "half", "full"];
  const fromIndex = Math.max(0, order.indexOf(input.from));
  if (input.velocityY > PHONE_DRAWER_FLICK_VELOCITY) {
    return order[Math.max(0, fromIndex - 1)]!;
  }
  if (input.velocityY < -PHONE_DRAWER_FLICK_VELOCITY) {
    return order[Math.min(order.length - 1, fromIndex + 1)]!;
  }
  let nearest = order[0]!;
  for (const snap of order) {
    const distance = Math.abs(phoneDrawerSnapHeight(snap, input.space) - input.height);
    if (distance < Math.abs(phoneDrawerSnapHeight(nearest, input.space) - input.height)) {
      nearest = snap;
    }
  }
  return nearest;
}

/** The line the thin bar shows: the last one with text, since rows below the cursor are blank. */
export function lastPrintedLine(lines: readonly string[]): string {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!.trim();
    if (line.length > 0) return line;
  }
  return "";
}

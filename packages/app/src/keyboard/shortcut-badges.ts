import type { KeyboardInputEvent } from "./internal/overlays";

/** The modifier keys a number-badge group needs held, resolved for one runtime. */
export interface ShortcutBadgeModifiers {
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

/** The digit jumps whose 1-9 targets show number badges while their modifiers are held. */
export type ShortcutBadgeTarget = "project" | "workspace";

/** Each badge group's modifiers on this runtime; `null` when that group shows no badges. */
export type ShortcutBadgeGroups = Record<ShortcutBadgeTarget, ShortcutBadgeModifiers | null>;

const MODIFIER_FLAG_BY_KEY: Record<string, keyof ShortcutBadgeModifiers> = {
  Meta: "meta",
  Control: "ctrl",
  Alt: "alt",
  Shift: "shift",
};

export function isBadgeModifierKey(event: KeyboardInputEvent): boolean {
  return MODIFIER_FLAG_BY_KEY[event.key ?? ""] !== undefined;
}

/**
 * The modifiers held after this key event. The event's own flags can lag for
 * the modifier being pressed or released, so that key's flag is set from the
 * event type instead.
 */
export function heldModifiersAfter(
  event: KeyboardInputEvent,
  down: boolean,
): ShortcutBadgeModifiers {
  const held = {
    meta: Boolean(event.metaKey),
    ctrl: Boolean(event.ctrlKey),
    alt: Boolean(event.altKey),
    shift: Boolean(event.shiftKey),
  };
  const flag = MODIFIER_FLAG_BY_KEY[event.key ?? ""];
  if (flag) held[flag] = down;
  return held;
}

/**
 * Which number badges the held modifiers reveal. The held set must equal a
 * group's modifiers exactly: Cmd alone shows the project strip's numbers, and
 * adding Alt switches to the workspace rows' numbers.
 */
export function resolveShortcutBadgeTarget(
  held: ShortcutBadgeModifiers,
  groups: ShortcutBadgeGroups,
): ShortcutBadgeTarget | null {
  for (const target of ["project", "workspace"] as const) {
    const modifiers = groups[target];
    if (
      modifiers &&
      modifiers.meta === held.meta &&
      modifiers.ctrl === held.ctrl &&
      modifiers.alt === held.alt &&
      modifiers.shift === held.shift
    ) {
      return target;
    }
  }
  return null;
}

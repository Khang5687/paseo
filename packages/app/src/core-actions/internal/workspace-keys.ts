import { whenMatchesPlatform, type DisplayPlatform, type EffectiveKeybinding } from "@/keyboard";
import type {
  ShortcutBadgeGroups,
  ShortcutBadgeModifiers,
  ShortcutBadgeTarget,
} from "@/keyboard/shortcut-badges";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { chordStringToShortcutKeys } from "@/keyboard/shortcut-string";

type ModifierKey = "Alt" | "Meta" | "Control";

function firstBinding(
  bindings: readonly EffectiveKeybinding[],
  actionId: string,
  platform: DisplayPlatform,
): EffectiveKeybinding | null {
  return (
    bindings.find(
      (binding) => binding.actionId === actionId && whenMatchesPlatform(binding.when, platform),
    ) ?? null
  );
}

const BADGE_TARGET_ACTIONS: Record<ShortcutBadgeTarget, string> = {
  project: "paseo/sidebar.project.navigate.index",
  workspace: "paseo/workspace.navigate.index",
};

/**
 * The modifiers whose hold reveals the number badges for one digit jump, or
 * `null` when no badges should appear.
 *
 * They must match the jump's binding on this platform, otherwise the badges
 * appear for keys that do not jump. Anything but a single combo on the `Digit`
 * wildcard (unassigned, rebound to one digit, a chord) yields `null`, because
 * the 1-9 badges would advertise more than the shortcut delivers.
 */
export function getIndexJumpBadgeModifiers(
  target: ShortcutBadgeTarget,
  platform: DisplayPlatform,
  bindings: readonly EffectiveKeybinding[],
): ShortcutBadgeModifiers | null {
  const binding = firstBinding(bindings, BADGE_TARGET_ACTIONS[target], platform);
  if (!binding || binding.parsedChord.length !== 1) {
    return null;
  }
  const combo = binding.parsedChord[0];
  if (!combo || combo.code !== "Digit") {
    return null;
  }
  const modifiers = {
    meta: Boolean(combo.meta || (combo.mod && platform.isMac)),
    ctrl: Boolean(combo.ctrl || (combo.mod && !platform.isMac)),
    alt: Boolean(combo.alt),
    shift: Boolean(combo.shift),
  };
  // A bare digit has nothing to hold, so nothing could reveal its badges.
  if (!modifiers.meta && !modifiers.ctrl && !modifiers.alt && !modifiers.shift) {
    return null;
  }
  return modifiers;
}

/** Both badge groups for this platform: the project strip's and the sidebar rows'. */
export function getIndexJumpBadgeGroups(
  platform: DisplayPlatform,
  bindings: readonly EffectiveKeybinding[],
): ShortcutBadgeGroups {
  return {
    project: getIndexJumpBadgeModifiers("project", platform, bindings),
    workspace: getIndexJumpBadgeModifiers("workspace", platform, bindings),
  };
}

function switcherActionId(delta: 1 | -1): string {
  return delta === 1 ? "paseo/workspace.switcher.next" : "paseo/workspace.switcher.previous";
}

/**
 * The modifier whose release commits the workspace switcher's highlight, or
 * `null` (an unmodified key or a chord), which makes the HUD sticky.
 */
export function getWorkspaceSwitcherReleaseModifier(input: {
  delta: 1 | -1;
  platform: DisplayPlatform;
  bindings: readonly EffectiveKeybinding[];
}): ModifierKey | null {
  const binding = firstBinding(input.bindings, switcherActionId(input.delta), input.platform);
  if (!binding || binding.parsedChord.length !== 1) {
    return null;
  }
  const combo = binding.parsedChord[0];
  if (!combo) return null;
  const { isMac } = input.platform;
  if (combo.ctrl || (combo.mod && !isMac)) return "Control";
  if (combo.alt) return "Alt";
  if (combo.meta || (combo.mod && isMac)) return "Meta";
  return null;
}

const MODIFIER_SHORTCUT_KEYS = new Set<ShortcutKey>(["ctrl", "alt", "shift", "mod", "meta"]);

/**
 * The non-modifier key of the forward switcher binding (`Tab` on desktop, `` ` ``
 * on web), so the HUD's hints name what actually cycles.
 */
export function getWorkspaceSwitcherCycleKey(input: {
  platform: DisplayPlatform;
  bindings: readonly EffectiveKeybinding[];
}): ShortcutKey | null {
  const binding = firstBinding(input.bindings, switcherActionId(1), input.platform);
  if (!binding || binding.parsedChord.length !== 1) {
    return null;
  }
  const keys = chordStringToShortcutKeys(binding.combo)[0];
  return keys?.find((token) => !MODIFIER_SHORTCUT_KEYS.has(token)) ?? null;
}

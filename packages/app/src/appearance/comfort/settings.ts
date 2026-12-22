/** The parts of the Comfort switch, in the order the settings page lists them. */
export const COMFORT_PARTS = [
  "biggerButtons",
  "lineSpace",
  "softerDark",
  "warmTint",
  "lessMotion",
] as const;

export type ComfortPart = (typeof COMFORT_PARTS)[number];

export type ComfortParts = Record<ComfortPart, boolean>;

/** Saved per device. A part keeps its own choice while the switch is off. */
export interface ComfortSettings extends ComfortParts {
  enabled: boolean;
}

export const DEFAULT_COMFORT_SETTINGS: ComfortSettings = {
  enabled: false,
  biggerButtons: true,
  lineSpace: true,
  softerDark: true,
  warmTint: true,
  lessMotion: true,
};

export const NO_COMFORT_PARTS: ComfortParts = {
  biggerButtons: false,
  lineSpace: false,
  softerDark: false,
  warmTint: false,
  lessMotion: false,
};

/** What each part does right now: nothing while the switch is off. */
export function resolveComfortParts({ enabled, ...parts }: ComfortSettings): ComfortParts {
  return enabled ? parts : NO_COMFORT_PARTS;
}

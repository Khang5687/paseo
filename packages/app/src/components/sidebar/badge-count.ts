/** Counts past this show as "99+". */
const MAX_COUNT = 99;

/** A count as a badge shows it: the real number while it fits, so a change shows. */
export function badgeCountText(count: number): string {
  return count > MAX_COUNT ? `${MAX_COUNT}+` : String(count);
}

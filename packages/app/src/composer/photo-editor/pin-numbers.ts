/**
 * The number the next pin gets when a photo is edited again, by the edited photo's attachment id.
 * Kept for the app's run: the composer and the mark-up of an agent's picture both open the editor
 * on photos in a draft, and the numbers an earlier edit drew must not repeat.
 */
const nextNumbers = new Map<string, number>();

export function firstPinNumber(photoId: string): number {
  return nextNumbers.get(photoId) ?? 1;
}

/** Moves the count from the photo that was edited to the photo the edit made. */
export function carryPinNumber(input: { from?: string; to: string; next: number }): void {
  if (input.from) nextNumbers.delete(input.from);
  nextNumbers.set(input.to, input.next);
}

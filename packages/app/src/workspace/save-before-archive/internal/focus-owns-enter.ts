/** Native moves no focus to buttons from a hardware keyboard, so Enter always reaches the page. */
export function focusOwnsEnter(): boolean {
  return false;
}

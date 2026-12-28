/** A focused button, such as Back or a row you tabbed to, takes Enter itself. */
export function focusOwnsEnter(): boolean {
  return document.activeElement?.matches('button, [role="button"]') === true;
}

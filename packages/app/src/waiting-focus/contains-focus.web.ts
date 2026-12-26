export function containsFocus(element: unknown): boolean {
  return element instanceof HTMLElement && element.contains(document.activeElement);
}

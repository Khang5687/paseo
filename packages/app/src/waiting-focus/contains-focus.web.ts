import { hasFinePointer } from "@/hooks/pointer-capabilities";

export function containsFocus(element: unknown): boolean {
  return element instanceof HTMLElement && element.contains(document.activeElement);
}

/** Whether his typing goes nowhere. By touch it always looks so, and no keyboard should come up. */
export function isFocusNowhere(): boolean {
  const active = document.activeElement;
  return hasFinePointer() && (!active || active === document.body);
}

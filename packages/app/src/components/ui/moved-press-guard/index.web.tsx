import { useEffect, useRef } from "react";
import { View, type ViewProps } from "react-native";
import { MovedPressGuard as Guard, type PressedView } from "./guard";

const PRESSABLE = 'button, a, input, textarea, [role="button"], [tabindex]';

/** A `View` whose content ignores a press meant for what was under the finger before. */
export function MovedPressGuard(props: ViewProps) {
  const ref = useRef<View>(null);
  useEffect(() => guardPresses(ref.current as unknown as HTMLElement), []);
  return <View {...props} ref={ref} />;
}

function guardPresses(page: HTMLElement): () => void {
  const guard = new Guard();
  const listening = new AbortController();
  const options = { capture: true, passive: false, signal: listening.signal };
  let isIgnored = false;
  const ignore = (event: Event) => {
    if (!isIgnored) return;
    event.stopPropagation();
    if (event.type !== "pointerdown") event.preventDefault();
  };
  page.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target as Element;
      const view = target.closest(PRESSABLE) ?? target;
      isIgnored = guard.pressed(view as unknown as PressedView, event);
      ignore(event);
    },
    options,
  );
  page.addEventListener("mousedown", ignore, options);
  page.addEventListener(
    "click",
    (event) => {
      // A key on a button makes a click too, with no press before it.
      if (event.detail > 0) ignore(event);
    },
    options,
  );
  // The browser takes the finger over for a scroll with this event.
  page.addEventListener("pointercancel", () => guard.forget(), options);
  page.addEventListener("wheel", () => guard.forget(), { ...options, passive: true });
  return () => {
    listening.abort();
    guard.forget();
  };
}

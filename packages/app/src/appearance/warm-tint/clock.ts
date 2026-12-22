import { useEffect } from "react";
import { useAppVisible } from "@/hooks/use-app-visible";
import { isWarmHour, msUntilWarmChange } from "./hours";
import { setWarmTintWarm } from "./store";

/** Mounted while the Comfort switch's warm part is on: brings the tint at 19:00, ends it at 07:00. */
export function WarmTintClock(): null {
  const appVisible = useAppVisible();

  useEffect(() => () => setWarmTintWarm(false), []);

  // A timer stands still while the app sleeps, so read the clock again when it is seen.
  useEffect(() => {
    if (!appVisible) return;
    let timer: ReturnType<typeof setTimeout>;
    const readClock = () => {
      const now = new Date();
      setWarmTintWarm(isWarmHour(now));
      timer = setTimeout(readClock, msUntilWarmChange(now));
    };
    readClock();
    return () => clearTimeout(timer);
  }, [appVisible]);

  return null;
}

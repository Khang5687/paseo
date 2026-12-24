import { router, usePathname, type Href } from "expo-router";
import { useEffect } from "react";
import { isNative } from "@/constants/platform";
import { whenLaunchDone } from "@/native-splash";
import { buildBoardRoute, buildNeedsYouRoute } from "@/utils/host-routes";

const PAGES = [buildNeedsYouRoute(), buildBoardRoute()];

/** Trial: builds the Board and Needs you while a chat is on the screen, so a tap only shows them. */
export function PagesAhead() {
  const pathname = usePathname();
  const isInChat = pathname.startsWith("/h/");
  useEffect(() => {
    if (!isNative || !isInChat) return;
    let isOver = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    void whenLaunchDone().then(() => {
      if (isOver) return;
      PAGES.forEach((page, index) =>
        timers.push(setTimeout(() => router.prefetch(page as Href), 800 + index * 700)),
      );
      return;
    });
    return () => {
      isOver = true;
      timers.forEach(clearTimeout);
    };
  }, [isInChat]);
  return null;
}

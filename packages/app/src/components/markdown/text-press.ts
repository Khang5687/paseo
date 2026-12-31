import { createContext } from "react";
import type { TextPressEvent } from "react-native-enriched-markdown";

/** Takes a tap on the plain text of the Markdown below it. Native only: the Web text has the DOM's events. */
export const MarkdownTextPressContext = createContext<
  ((event: TextPressEvent) => void) | undefined
>(undefined);

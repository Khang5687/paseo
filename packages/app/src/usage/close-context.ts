import { createContext } from "react";

/**
 * Closes the Usage modal around the cards. A card button that opens another screen calls it, so the
 * modal does not stay on top of that screen. Null where the cards sit on a page of their own.
 */
export const UsageCloseContext = createContext<(() => void) | null>(null);

/** Shared geometry for menu rows and controls that align with them. */
import { density } from "@/styles/density";

/**
 * Height of the filled part of a row, which is also its hit target.
 *
 * A pointer aims; a thumb lands, so the row is sized by what is driving it. The split is on
 * breakpoint rather than on `presentation`, because the compact popover — what `compactMode`
 * defaults to — is worked with a thumb just as a sheet is, and would keep the desktop height if
 * the sheet were the thing being asked about. `md` is where `useIsCompactFormFactor` divides, so
 * this and the popover/sheet choice always turn over together.
 *
 * On desktop the number is exactly the content: 18 line + 8 padding + 2 border. Leave the text's
 * `lineHeight` to the platform and the content outgrows `minHeight`, which then does nothing and
 * the rows drift taller again. On compact, `minHeight` leads instead and the label centres in it.
 *
 * A menu row is a tight row: touch-sized wherever controls are (see `resolveControlSizing`).
 */
export const MENU_ITEM_HEIGHT = density.tightRowHeight;

/** The line of a row at the default text size on a computer. */
const MENU_ITEM_LINE_HEIGHT = 18;

/** A text line cuts what does not fit, so bigger text needs a taller one: g, p and y hang low. */
export function menuItemLineHeight(fontSize: number): number {
  return Math.max(MENU_ITEM_LINE_HEIGHT, Math.round(fontSize * 1.3));
}

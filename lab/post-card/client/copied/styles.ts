import type { PluginTheme } from "@getpaseo/plugin";
import { StyleSheet } from "react-native";

/** The color of the owner's own bubbles where the words will stand. */
export interface BubbleColor {
  light: string;
  dark: string;
}
const INK = { light: "#111b21", dark: "#f1f5f7" };

/** Whether a "#rgb" or "#rrggbb" background is a dark one. */
function isDark(color: string): boolean {
  const hex = color.replace("#", "");
  const wide = hex.length < 6 ? [...hex].map((digit) => digit + digit).join("") : hex;
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => Number.parseInt(wide.slice(at, at + 2), 16) || 0);
  return 0.3 * r + 0.59 * g + 0.11 * b < 128;
}

/** From the card's edge to what is in it. */
const PAD = 12;
export const FADE = 24;
/** The row of the "3 more" pill under the bubbles. */
export const MORE = 32;

export type CardStyles = ReturnType<typeof makeStyles>;

export function makeStyles(theme: PluginTheme, compact: boolean, own?: BubbleColor) {
  const c = theme.colors;
  const shade = isDark(c.surface0) ? "dark" : "light";
  const base = theme.fontSize?.base ?? 15;
  const small = theme.fontSize?.sm ?? 13;
  const ink = own ? INK[shade] : c.foreground;
  const bubble = {
    backgroundColor: own?.[shade] ?? c.surface2,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  } as const;
  // The size of the chat itself: one size up, a normal sentence takes two lines on his phone.
  const bubbleText = { color: ink, fontSize: base, lineHeight: Math.round(base * 1.4) } as const;
  const button = {
    minHeight: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  } as const;
  return StyleSheet.create({
    stack: { gap: 8, flexShrink: 1, minHeight: 0, paddingBottom: 8 },
    card: {
      flexShrink: 1,
      minHeight: 0,
      borderWidth: 1,
      borderRadius: 16,
      borderColor: c.border,
      backgroundColor: c.surface1,
      overflow: "hidden",
    },
    head: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: PAD, paddingRight: 2, paddingTop: 4 },
    headAlone: { paddingRight: PAD },
    // Over the head: a card that folds with a pull shows where to take it.
    grip: { display: compact ? "flex" : "none", position: "absolute", top: 5, left: "50%", marginLeft: -18, width: 36, height: 4, borderRadius: 2, backgroundColor: c.border },
    // With the keyboard up every line counts: the name and what it is stand in one.
    headSlim: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36, paddingLeft: PAD, paddingRight: 2, paddingTop: 6 },
    headSlimText: { flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: small + 1 },
    headSlimName: { color: c.foreground, fontWeight: "600" },
    headSlimFold: { width: 44, height: 44, marginVertical: -6, alignItems: "center", justifyContent: "center" },
    headText: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: "center" },
    name: { color: c.foreground, fontSize: base + 1, fontWeight: "600" },
    small: { color: c.foregroundMuted, fontSize: small },
    iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    // Gives way before the reason above it does, down to the row of the pill.
    body: { flexShrink: 1000, minHeight: MORE + FADE },
    list: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
    listContent: { paddingHorizontal: PAD, paddingVertical: 2 },
    fade: { position: "absolute", left: 0, right: 0, height: FADE },
    fadeTop: { top: 0 },
    // Over the row of the pill, which is plain card, so the pill lies on no word and no pencil.
    fadeBottom: { bottom: MORE, transform: [{ scaleY: -1 }] },
    fadeStrip: { flex: 1, backgroundColor: c.surface1 },
    moreRow: { position: "absolute", left: 0, right: 0, bottom: 0, height: MORE, alignItems: "center", backgroundColor: c.surface1 },
    // Hardly two lines of room: a whole row for the pill would leave none to read, or to tap for an edit.
    moreRowLow: { alignItems: "flex-end", paddingRight: PAD, backgroundColor: "transparent" },
    fadeBottomLow: { bottom: 0, height: FADE / 2 },
    moreTouch: { position: "absolute", bottom: 0, minHeight: 44, minWidth: 120, alignItems: "center", justifyContent: "flex-end" },
    more: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingLeft: 12,
      paddingRight: 8,
      paddingVertical: 4,
      borderRadius: 999,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface2,
    },
    moreTouchLow: { right: PAD, minWidth: 0 },
    moreText: { color: c.foreground, fontSize: small, fontWeight: "500" },
    // The row is the touch area; the bubble in it is a little lower, so two rows look 7 apart.
    bubbleRow: { flexDirection: "row", alignItems: "center", minHeight: 44, paddingVertical: 3, maxWidth: "100%" },
    bubble: { ...bubble, flexShrink: 1 },
    pencil: { width: 24, alignItems: "flex-end" },
    filesRow: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", paddingBottom: 4 },
    bubbleText,
    message: { alignItems: "flex-start" },
    mark: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 18, paddingLeft: 4, marginTop: -1, paddingBottom: 6 },
    past: { opacity: 0.6 },
    changed: { flexDirection: "row", alignItems: "center", gap: 12, alignSelf: "stretch", flexShrink: 1, maxWidth: "100%", paddingLeft: 4 },
    changedText: { flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: small, fontStyle: "italic" },
    // The only thing here that gives way and scrolls: the files and the buttons stay whole.
    editor: { flexShrink: 1, minHeight: 0, paddingTop: 4 },
    input: { ...bubble, ...bubbleText, flexShrink: 1, minHeight: Math.round(base * 1.4) + 18, marginHorizontal: PAD, textAlignVertical: "top" },
    // Two rows, and the edge of a third when there is more.
    chips: { flexGrow: 0, flexShrink: 0, maxHeight: 124, marginTop: 8 },
    chipsContent: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: PAD },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      height: 44,
      maxWidth: "100%",
      paddingHorizontal: 12,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface0,
    },
    chipWithAction: { paddingRight: 0 },
    chipOff: { borderStyle: "dashed", backgroundColor: "transparent" },
    chipBlank: { borderColor: "rgba(255, 176, 0, 0.7)", backgroundColor: "rgba(255, 176, 0, 0.16)" },
    chipText: { flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: small + 1 },
    chipTextOff: { color: c.foregroundMuted, textDecorationLine: "line-through" },
    chipAction: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    editHint: { flexShrink: 0, color: c.foregroundMuted, fontSize: small, paddingHorizontal: PAD, paddingTop: 6 },
    editButtons: { flexDirection: "row", flexShrink: 0, gap: 12, paddingLeft: 4, paddingRight: PAD, paddingVertical: 8 },
    // As wide as its word: a slip from Remove must not land on it.
    done: { flexGrow: 0, flexShrink: 0, flexBasis: "auto", minWidth: 104, marginLeft: "auto" },
    /** His change, over the buttons, where no scroll hides it. The switch goes under it when both do not fit in one line. */
    // Gives way only when the words are at their least already: the buttons must stay in the card.
    changedRow: { flexShrink: 1, minHeight: 0, overflow: "hidden", flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, paddingHorizontal: PAD },
    // The kit's row has 16 around it, for a page. Here its switch is as high as the line, 44, and the words set the width.
    learn: { width: Math.round(base * 7.4) + 88, marginHorizontal: -16, marginVertical: -7 },
    tiles: { flexShrink: 1, minWidth: 0, flexDirection: "row", flexWrap: "wrap", gap: 8 },
    picture: { width: 84, height: 84, borderRadius: 10, overflow: "hidden", backgroundColor: c.surface2 },
    pictureAlone: { width: 200, height: 150, borderRadius: 12, overflow: "hidden", backgroundColor: c.surface2 },
    pictureImage: { width: "100%", height: "100%" },
    file: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      minHeight: 48,
      maxWidth: "100%",
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface0,
    },
    fileIcon: { flexShrink: 0 },
    fileText: { flexShrink: 1, minWidth: 0 },
    fileName: { color: c.foreground, fontSize: small + 1 },
    link: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
    linkText: { color: c.foregroundMuted, fontSize: small + 1, fontWeight: "500" },
    details: { gap: 2, paddingHorizontal: PAD, paddingBottom: 6 },
    muted: { color: c.foregroundMuted },
    danger: { color: c.statusDanger },
    success: { color: c.statusSuccess },
    page: { gap: 16 },
    pageCard: { gap: 2, maxHeight: 520 },
    note: { color: c.foreground, fontSize: base, lineHeight: Math.round(base * 1.4), paddingHorizontal: PAD, paddingBottom: 4 },
    // Six lines and a half: the cut line shows that a longer one scrolls.
    // Gives way after the bubbles do, so a long reason never pushes the buttons out.
    problem: { flexGrow: 0, flexShrink: 1, maxHeight: Math.round((small + 1) * 1.4 * 6.5) },
    problemLeast: { height: Math.round((small + 1) * 1.4 * 2) + 8 },
    problemContent: { flexDirection: "row", gap: 8, paddingHorizontal: PAD, paddingVertical: 4 },
    problemText: { flex: 1, color: c.foreground, fontSize: small + 1, lineHeight: Math.round((small + 1) * 1.4) },
    question: { paddingHorizontal: PAD, paddingTop: 8, color: c.foreground, fontSize: base, fontWeight: "600" },
    buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingHorizontal: PAD, paddingTop: 8, paddingBottom: PAD },
    // Never wraps: the big one gives way first.
    quiet: { ...button, flexShrink: 0, paddingHorizontal: 10 },
    quietFirst: { marginRight: "auto" },
    outlined: { borderWidth: 1, borderColor: c.border, paddingHorizontal: 14 },
    quietText: { color: c.foregroundMuted, fontSize: base, fontWeight: "500" },
    main: {
      ...button,
      flexShrink: 1,
      paddingHorizontal: 12,
      backgroundColor: c.accent,
      ...(compact ? { flexGrow: 1, flexBasis: 0, minWidth: 0 } : { minWidth: 140 }),
    },
    // Not green: green is for what goes out.
    mainStop: { flexDirection: "row", gap: 8, backgroundColor: c.surface2, borderWidth: 1, borderColor: c.statusDanger },
    mainPlain: { backgroundColor: c.surface2, borderWidth: 1, borderColor: c.foregroundMuted },
    mainTextPlain: { color: c.foreground },
    busy: { flexDirection: "row", gap: 8 },
    mainText: { color: c.accentForeground, fontSize: base, fontWeight: "600", textAlign: "center" },
    faded: { opacity: 0.5 },
    // The sheet of a phone takes its height from a scroll area that fills it; a popover from its rows.
    workList: compact ? { flex: 1 } : { flexGrow: 0, flexShrink: 1 },
    workListContent: { paddingHorizontal: PAD, paddingTop: 10, paddingBottom: 14 },
    workListTitle: { color: c.foreground, fontSize: base + 1, fontWeight: "600", paddingBottom: 6 },
    workRow: { flexDirection: "row", alignItems: "center", minHeight: 56, borderTopWidth: 1, borderTopColor: c.border },
    workRowPress: { flex: 1, minWidth: 0, minHeight: 56, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 12 },
    workRowWords: { flex: 1, minWidth: 0, gap: 2 },
    workRowText: { color: c.foreground, fontSize: base },
    workRowButton: { minHeight: 44, minWidth: 44, justifyContent: "center", paddingLeft: 14, paddingRight: 4 },
    workRowButtonText: { color: c.foreground, fontSize: small + 1, fontWeight: "600" },
  });
}

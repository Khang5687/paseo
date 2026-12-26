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
    paddingHorizontal: 14,
    paddingVertical: 10,
  } as const;
  const bubbleText = { color: ink, fontSize: base + 1, lineHeight: Math.round((base + 1) * 1.4) } as const;
  const button = {
    minHeight: 48,
    borderRadius: 12,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    ...(compact ? { flexGrow: 1, flexBasis: 0 } : {}),
  } as const;
  return StyleSheet.create({
    stack: { gap: 8, flexShrink: 1, minHeight: 0, paddingBottom: 8 },
    // One line of the other sends stays in view however little room there is; the rest scroll.
    lines: { flexGrow: 0, flexShrink: 1000, minHeight: 44, maxHeight: 148 },
    linesContent: { gap: 8 },
    card: {
      flexShrink: 1,
      minHeight: 0,
      borderWidth: 1,
      borderRadius: 16,
      borderColor: c.border,
      backgroundColor: c.surface1,
      overflow: "hidden",
    },
    head: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 14, paddingRight: 4, paddingTop: 6 },
    headText: { flex: 1, minWidth: 0 },
    name: { color: c.foreground, fontSize: base + 1, fontWeight: "600" },
    small: { color: c.foregroundMuted, fontSize: small },
    iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
    body: { flexShrink: 1, minHeight: 0 },
    bodyContent: { paddingHorizontal: 14, paddingTop: 8, gap: 10 },
    several: { gap: 16 },
    more: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      minHeight: 36,
      borderTopWidth: 1,
      borderColor: c.border,
    },
    bubble: { ...bubble, alignSelf: "flex-start", maxWidth: "100%" },
    bubbleText,
    message: { gap: 8 },
    past: { opacity: 0.6 },
    removed: { flexDirection: "row", alignItems: "center", gap: 12 },
    removedText: { flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: small + 1, fontStyle: "italic" },
    input: { ...bubble, ...bubbleText, flexShrink: 1, minHeight: 64, textAlignVertical: "top" },
    editor: { flexShrink: 1, minHeight: 64, paddingHorizontal: 14, paddingTop: 8 },
    which: { flexShrink: 0, color: c.foregroundMuted, fontSize: small, paddingBottom: 8 },
    tiles: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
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
    fileText: { flexShrink: 1, minWidth: 0 },
    fileName: { color: c.foreground, fontSize: small + 1 },
    links: { flexDirection: "row", flexWrap: "wrap", columnGap: 20 },
    link: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36 },
    linkText: { color: c.foregroundMuted, fontSize: small + 1, fontWeight: "500" },
    details: { gap: 2, paddingBottom: 4 },
    muted: { color: c.foregroundMuted },
    danger: { color: c.statusDanger },
    success: { color: c.statusSuccess },
    page: { gap: 16 },
    pageCard: { gap: 2, maxHeight: 520 },
    note: { color: c.foreground, fontSize: base, lineHeight: Math.round(base * 1.4) },
    problem: { flexDirection: "row", gap: 8 },
    problemText: { flex: 1, color: c.foreground, fontSize: small + 1, lineHeight: Math.round((small + 1) * 1.4) },
    question: { paddingHorizontal: 14, paddingTop: 10, color: c.foreground, fontSize: base, fontWeight: "600" },
    buttons: { flexDirection: "row", justifyContent: "flex-end", gap: 8, padding: 14, paddingTop: 12 },
    quiet: button,
    quietText: { color: c.foregroundMuted, fontSize: base, fontWeight: "500" },
    main: { ...button, backgroundColor: c.accent, minWidth: 140, ...(compact ? { flexGrow: 2 } : {}) },
    mainText: { color: c.accentForeground, fontSize: base + 1, fontWeight: "600" },
    faded: { opacity: 0.5 },
    line: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      minHeight: 44,
      paddingLeft: 14,
      borderWidth: 1,
      borderRadius: 14,
      borderColor: c.border,
      backgroundColor: c.surface1,
    },
    lineText: { flex: 1, minWidth: 0, color: c.foreground, fontSize: small + 1 },
  });
}

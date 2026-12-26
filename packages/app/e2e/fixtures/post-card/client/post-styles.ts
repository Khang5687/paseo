import type { PluginTheme } from "@getpaseo/plugin";
import { StyleSheet } from "react-native";
import { makeStyles } from "./copied/styles";

const SITE_COLORS: Record<string, string> = {
  xda: "#c4620a",
  github: "#24292f",
  x: "#000000",
  reddit: "#c93a00",
  youtube: "#c4141b",
  hn: "#c24e00",
  linkedin: "#0a66c2",
  facebook: "#0b5fcc",
};
const OTHER_SITE = "#4b5563";

/** The send card's look, and what only a post has. */
export function makePostStyles(theme: PluginTheme, compact: boolean, site?: string) {
  const c = theme.colors;
  const small = theme.fontSize?.sm ?? 13;
  const base = theme.fontSize?.base ?? 15;
  return {
    // His own words are tinted, the other person's are muted.
    ...makeStyles(theme, compact, { light: `${c.accent}22`, dark: `${c.accent}3d` }),
    ...StyleSheet.create({
      badge: {
        width: 32,
        height: 32,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: SITE_COLORS[site ?? ""] ?? OTHER_SITE,
      },
      badgeText: { color: "#ffffff", fontSize: 11, fontWeight: "700" },
      headIcons: { flexDirection: "row" },
      quote: {
        minHeight: 44,
        justifyContent: "center",
        borderLeftWidth: 3,
        borderLeftColor: c.border,
        paddingLeft: 10,
        paddingVertical: 2,
        marginBottom: 6,
      },
      quoteLabel: { color: c.foregroundMuted, fontSize: small, fontWeight: "600" },
      quoteText: { color: c.foregroundMuted, fontSize: base, lineHeight: Math.round(base * 1.4) },
      wish: { color: c.foregroundMuted, fontSize: small + 1, fontStyle: "italic", paddingBottom: 4 },
      showAll: { color: c.foregroundMuted, fontSize: small, fontWeight: "600", paddingTop: 2 },
      title: { color: c.foreground, fontSize: base, fontWeight: "700", paddingBottom: 4 },
      // Not by color alone.
      newWords: { backgroundColor: `${c.statusSuccess}40`, textDecorationLine: "underline" },
      oldWords: { color: c.foregroundMuted, textDecorationLine: "line-through" },
      footNote: { color: c.foregroundMuted, fontSize: small + 1, paddingHorizontal: 12, paddingTop: 6 },
      // Stopping never looks like the go button.
      stop: {
        flexGrow: 1,
        minHeight: 44,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: c.border,
        alignItems: "center",
        justifyContent: "center",
      },
      stopText: { color: c.foreground, fontSize: base, fontWeight: "500" },
      linePress: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10 },
      lineButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: 14 },
      lineButtonText: { color: c.foreground, fontSize: small + 1, fontWeight: "600" },
    }),
  };
}
export type PostStyles = ReturnType<typeof makePostStyles>;

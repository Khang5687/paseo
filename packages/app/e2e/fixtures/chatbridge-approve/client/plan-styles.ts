import type { PluginTheme } from "@getpaseo/plugin";
import { StyleSheet } from "react-native";

export type PlanStyles = ReturnType<typeof makePlanStyles>;

/** When a send goes out: the line, its panels, and the Sends page. The card itself is in `styles.ts`. */
export function makePlanStyles(theme: PluginTheme) {
  const c = theme.colors;
  const base = theme.fontSize?.base ?? 15;
  const small = theme.fontSize?.sm ?? 13;
  const chip = {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  } as const;
  return StyleSheet.create({
    plan: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      minHeight: 44,
      marginHorizontal: 12,
      marginTop: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 12,
      backgroundColor: c.surface2,
    },
    planText: { flex: 1, minWidth: 0, color: c.foreground, fontSize: small + 1, lineHeight: Math.round((small + 1) * 1.35) },
    countdown: { flex: 1, minWidth: 0, color: c.foreground, fontSize: base, fontWeight: "600", fontVariant: ["tabular-nums"] },
    hint: { color: c.foregroundMuted, fontSize: small, paddingHorizontal: 12, paddingTop: 8 },
    ended: { color: c.foregroundMuted, fontSize: small, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12 },
    // Gives way before the buttons do, and scrolls then.
    panel: { flexGrow: 0, flexShrink: 100 },
    panelContent: { gap: 8, paddingTop: 8 },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 12 },
    days: { flexGrow: 0 },
    daysContent: { gap: 8, paddingHorizontal: 12 },
    ready: { minHeight: 44, justifyContent: "center" },
    readyText: { color: c.foreground, fontSize: small + 1, fontWeight: "500" },
    chip: { ...chip, borderColor: c.border, backgroundColor: c.surface1 },
    chipOn: { ...chip, borderColor: c.accent, backgroundColor: c.surface2 },
    chipText: { color: c.foreground, fontSize: small + 1 },
    chipTextOn: { color: c.foreground, fontSize: small + 1, fontWeight: "600" },
    label: { color: c.foregroundMuted, fontSize: small, paddingHorizontal: 12, marginBottom: -2 },
    timeRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12 },
    time: {
      width: 92,
      minHeight: 44,
      paddingHorizontal: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface0,
      color: c.foreground,
      fontSize: base + 1,
      textAlign: "center",
      fontVariant: ["tabular-nums"],
    },
    timeBad: { borderColor: c.statusDanger },
    timeText: { flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: small + 1 },
    // Words of the message, on the app's own bubble colors.
    blank: { fontWeight: "600", backgroundColor: "rgba(255, 176, 0, 0.32)" },
    filled: { fontWeight: "600", backgroundColor: "rgba(20, 140, 255, 0.2)" },
    later: { borderStyle: "dashed", borderColor: c.foregroundMuted, backgroundColor: "transparent" },
    // With the keyboard up there is little room: the files scroll, the words and the buttons stay.
    editorFiles: { flexGrow: 0, flexShrink: 100, minHeight: 0, marginTop: 6 },
    fileOff: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },

    screen: { flex: 1 },
    screenContent: { alignItems: "center", paddingHorizontal: 12, paddingTop: 12, paddingBottom: 40 },
    column: { width: "100%", maxWidth: 720, gap: 24 },
    section: { gap: 8 },
    sectionTitle: { color: c.foreground, fontSize: base, fontWeight: "600" },
    cardRoom: { maxHeight: 620 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 64,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderWidth: 1,
      borderRadius: 14,
      borderColor: c.border,
      backgroundColor: c.surface1,
    },
    rowText: { flex: 1, minWidth: 0, gap: 2 },
    rowTop: { flexDirection: "row", alignItems: "baseline", gap: 8 },
    rowName: { flex: 1, minWidth: 0, color: c.foreground, fontSize: base, fontWeight: "600" },
    rowWhen: { flexShrink: 0, color: c.foregroundMuted, fontSize: small },
    rowWords: { color: c.foregroundMuted, fontSize: small + 1 },
    rowBad: { color: c.statusDanger, fontSize: small + 1 },
    empty: { alignItems: "center", gap: 8, paddingVertical: 48, paddingHorizontal: 24 },
    emptyTitle: { color: c.foreground, fontSize: base + 1, fontWeight: "600", textAlign: "center" },
    emptyText: { color: c.foregroundMuted, fontSize: small + 1, lineHeight: Math.round((small + 1) * 1.45), textAlign: "center" },
  });
}

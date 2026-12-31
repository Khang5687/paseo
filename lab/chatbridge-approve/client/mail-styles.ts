import type { PluginTheme } from "@getpaseo/plugin";
import { StyleSheet } from "react-native";

export type MailStyles = ReturnType<typeof makeMailStyles>;

/** The rows over the words of an email. The card itself is in `styles.ts`. */
export function makeMailStyles(theme: PluginTheme) {
  const c = theme.colors;
  const base = theme.fontSize?.base ?? 15;
  const small = theme.fontSize?.sm ?? 13;
  const line = Math.round(base * 1.4);
  return StyleSheet.create({
    line: { flexDirection: "row", alignItems: "center" },
    // The words of both columns stand on one line, whatever their size.
    row: { flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 4, flexGrow: 1, flexShrink: 1, minWidth: 0 },
    touch: { minHeight: 44, paddingVertical: Math.round((44 - line) / 2) },
    label: { width: Math.round(small * 3.7), color: c.foregroundMuted, fontSize: small, lineHeight: line },
    value: { flex: 1, minWidth: 0, color: c.foreground, fontSize: base, lineHeight: line },
    address: { fontSize: small + 1 },
    strong: { fontWeight: "600" },
    wrong: { color: c.statusDanger, textDecorationLine: "underline" },
    addCc: { minWidth: 44, minHeight: 44, alignItems: "flex-end", justifyContent: "center" },
    quote: { minHeight: 44, justifyContent: "center", gap: 2, marginVertical: 4, paddingLeft: 10, borderLeftWidth: 3, borderLeftColor: c.border },
    quoteText: { color: c.foregroundMuted, fontSize: small + 1, lineHeight: Math.round((small + 1) * 1.4) },
    signature: { color: c.foregroundMuted },
    aside: { color: c.foregroundMuted, fontStyle: "italic" },
  });
}

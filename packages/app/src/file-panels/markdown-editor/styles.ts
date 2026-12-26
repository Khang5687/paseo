import { EditorView } from "@codemirror/view";

/** Cell boxes, the table's add buttons, the "/" menu and the link button. Colors come from `--ome-*`. */
export const ADDON_THEME = EditorView.theme({
  ".pmd-cell-box": {
    display: "inline-block",
    position: "relative",
    width: "1.05em",
    height: "1.05em",
    verticalAlign: "-0.15em",
    border: "1.5px solid var(--ome-muted-fg)",
    borderRadius: "3px",
    cursor: "pointer",
    boxSizing: "border-box",
  },
  '.pmd-cell-box[data-state="checked"]': {
    background: "var(--ome-accent)",
    borderColor: "var(--ome-accent)",
  },
  '.pmd-cell-box[data-state="checked"]::after': {
    content: '""',
    position: "absolute",
    left: "0.28em",
    top: "0.08em",
    width: "0.25em",
    height: "0.5em",
    border: "solid var(--ome-bg)",
    borderWidth: "0 2px 2px 0",
    transform: "rotate(45deg)",
  },
  ".pmd-table-actions": {
    display: "none",
    gap: "6px",
    paddingTop: "6px",
    position: "sticky",
    left: "0",
    width: "max-content",
  },
  ".om-table-wrap:hover .pmd-table-actions, .om-table-wrap[data-pmd-active] .pmd-table-actions": {
    display: "flex",
  },
  ".pmd-table-actions button": {
    font: "inherit",
    fontSize: "0.8em",
    color: "var(--ome-muted-fg)",
    background: "transparent",
    border: "1px dashed var(--ome-border)",
    borderRadius: "var(--ome-radius, 6px)",
    padding: "2px 8px",
    cursor: "pointer",
  },
  ".pmd-table-actions button:hover": {
    color: "var(--ome-fg)",
    background: "var(--ome-state-hover)",
  },
  ".cm-tooltip:has(> .pmd-slash-menu), .cm-tooltip:has(> .pmd-link-button)": {
    border: "none",
    background: "transparent",
  },
  ".pmd-slash-menu": {
    minWidth: "220px",
    padding: "4px",
    background: "var(--ome-bg)",
    color: "var(--ome-fg)",
    border: "1px solid var(--ome-border)",
    borderRadius: "8px",
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.18)",
    font: "13px/1.3 var(--ome-font, system-ui)",
  },
  ".pmd-slash-item": {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "7px 8px",
    borderRadius: "6px",
    cursor: "pointer",
  },
  '.pmd-slash-item[aria-selected="true"], .pmd-slash-item:hover': {
    background: "var(--ome-state-selected)",
  },
  ".pmd-slash-icon": { width: "1.4em", textAlign: "center", color: "var(--ome-muted-fg)" },
  ".pmd-slash-label": { flex: "1" },
  ".pmd-slash-hint": {
    color: "var(--ome-muted-fg)",
    fontFamily: "var(--ome-font-mono, monospace)",
    fontSize: "0.9em",
  },
  ".pmd-link-button": {
    font: "12px/1 var(--ome-font, system-ui)",
    color: "var(--ome-fg)",
    background: "var(--ome-bg)",
    border: "1px solid var(--ome-border)",
    borderRadius: "999px",
    padding: "6px 10px",
    boxShadow: "0 4px 12px rgba(0, 0, 0, 0.15)",
    cursor: "pointer",
  },
});

/** Phone width: a table fits the screen and its cells wrap, instead of scrolling sideways. */
export const COMPACT_THEME = EditorView.theme({
  ".om-table-wrap .om-table": { width: "100%" },
  ".om-table-wrap .om-table th, .om-table-wrap .om-table td": {
    maxWidth: "none",
    minWidth: "3ch",
    overflowWrap: "anywhere",
  },
});

export const KEYBOARD_BAR_STYLE = [
  "flex:none",
  "align-items:center",
  "justify-content:space-between",
  "gap:2px",
  "padding:4px 6px",
  "border-top:1px solid var(--ome-border, rgba(127,127,127,0.25))",
  "background:var(--ome-bg, Canvas)",
  "position:relative",
  "z-index:2",
].join(";");

export const KEYBOARD_BUTTON_STYLE = [
  "flex:1",
  "min-width:0",
  "height:36px",
  "border:none",
  "border-radius:8px",
  "background:transparent",
  "color:var(--ome-fg, CanvasText)",
  "font:16px/1 system-ui, sans-serif",
  "cursor:pointer",
].join(";");

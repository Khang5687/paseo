// The control board's own colours (docs/control-board.md). The board is a dark cockpit in both
// app themes, so it does not read the theme's surfaces; only the asking colour follows the
// theme's signature colour. Values come from the approved mock-up (control-board-try-2.html).

export const BOARD = {
  background: "#0b0b0d",
  text: "#ececf1",
  muted: "#8d8d97",
  engraved: "#80818c",
  askInk: "#170d33",
  green: "#34d399",
  greenText: "#a7f3d0",
  amber: "#fbbf24",
  red: "#f87171",

  panelFace: "#1b1c21",
  panelBorder: "#060607",
  panelShadow:
    "inset 0 1px 0 rgba(255,255,255,0.08), inset 0 0 0 1px #2a2b32, inset 0 -2px 0 rgba(0,0,0,0.35), 0 3px 10px rgba(0,0,0,0.55)",
  screw: "#4a4b52",
  screwRim: "#09090b",

  keyFace: "#33343c",
  keyFaceDark: "#1e1e23",
  keyFaceOk: "#27694e",
  keyWall: "#0d0d10",
  keyWallOk: "#0b2a1e",
  keyInk: "#ececf1",
  keyInkQuiet: "#a5a5b0",
  /** Only on a key that cannot be pressed. */
  keyInkDead: "#6c6c76",
  keyInkOk: "#e6fff4",
  collarLight: "#33343b",
  collarDark: "#1b1b20",

  lampOff: "#26262c",
  lampOffRim: "rgba(0,0,0,0.65)",

  window: "#08080a",
  windowShadow:
    "inset 0 2px 7px rgba(0,0,0,0.95), inset 0 0 0 1px #24242a, 0 1px 0 rgba(255,255,255,0.07)",
  lcd: "#e9e1ff",
  lcdGlow: "rgba(196,180,255,0.55)",
  lcdGreen: "#c9f7e3",
  lcdGreenGlow: "rgba(110,231,183,0.45)",

  card: "#121216",
  cardBorder: "#2a2a31",
  cardTitle: "#f4f0ff",
  cardBody: "#bdbdc6",
  tagText: "#d9ccff",
  tagBorder: "#4a3d85",
  tagFace: "#1b1633",
  pickFace: "#17132a",
  pickLabel: "#a99be0",
  answeredFace: "#11201a",
  answeredBorder: "#1f6b4c",
  answeredTitle: "#e6fff4",
  field: "#0c0c0f",
  fieldBorder: "#303038",

  row: "#0f0f12",
  rowBorder: "#222228",
  chip: "#24242b",
  chipText: "#d4d4dc",
  chipRim: "#3a3a44",

  annunciatorCase: "#050506",
  annunciatorLens: "#151517",
  annunciatorDark: "#2e2e34",
  annunciatorLabelDark: "#393940",
  greenLens: "#1d9a6f",
  greenLensEdge: "#0b4231",
  greenLensText: "#e8fff5",
  amberLens: "#b7791f",
  amberLensEdge: "#5a3a08",
  amberLensText: "#fff8e1",
} as const;

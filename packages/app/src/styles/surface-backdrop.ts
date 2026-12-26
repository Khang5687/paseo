import { isWeb } from "@/constants/platform";

/**
 * The surface something is drawn on top of.
 *
 * A knockout — an element that punches a hole in whatever it overlaps, like the status badge on
 * the corner of a project icon — has to be filled with the colour *behind* it, or the hole reads
 * as a bright halo instead of a gap. It cannot work that colour out for itself: it lives inside a
 * row whose background changes on hover, on selection, while dragging. So the row names its
 * surface and anything knocking out of it matches.
 *
 * A token name rather than a colour because theme colours are only legible inside
 * `StyleSheet.create` — see docs/unistyles.md. Each knockout maps the name to a style of its own.
 * Add a token here when a knockout lands on a surface that isn't listed.
 *
 * `canvas` and `canvasSidebar` are the page and the sidebar themselves, for anything that stands
 * straight on them. With a background picture on they are transparent, and so is the knockout:
 * the picture has no one colour a hole could be filled with.
 */
export type SurfaceBackdrop =
  | "canvas"
  | "canvasSidebar"
  | "surface0"
  | "surface1"
  | "surface2"
  | "surfaceHover"
  | "surfaceSelected"
  | "surfaceSidebar"
  | "surfaceSidebarHover"
  | "surfaceSidebarSelected";

export type SidebarSurfaceBackdrop = Extract<
  SurfaceBackdrop,
  "canvasSidebar" | "surfaceSidebar" | "surfaceSidebarHover" | "surfaceSidebarSelected" | "surface2"
>;

/**
 * The ring a dot or a count carries to stand clear of what it overlaps: `width` wide, inside the
 * `size` box. Under a transparent border the mark's own fill would show and make the mark bigger.
 * So on the web the ring is a shadow around a smaller mark; the color cannot tell whether to leave
 * it out, as theme colors are CSS variables there. On native it is a border, or empty room. Both
 * name the same keys: a native view that is on screen when the art loads keeps a key it had.
 */
export function knockoutRing(surface: string, { size, width }: { size: number; width: number }) {
  const mark = size - 2 * width;
  const alone = { minWidth: mark, height: mark, margin: width };
  if (isWeb) return { ...alone, boxShadow: `0 0 0 ${width}px ${surface}` };
  if (surface === "transparent") return { ...alone, borderWidth: 0, borderColor: surface };
  return { minWidth: size, height: size, margin: 0, borderWidth: width, borderColor: surface };
}

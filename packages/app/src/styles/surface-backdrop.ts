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
  "canvasSidebar" | "surfaceSidebarHover" | "surfaceSidebarSelected" | "surface2"
>;

/**
 * The ring a dot or a count carries to stand clear of what it overlaps: `width` wide, drawn inside
 * the `size` box. A transparent border would show the mark's own fill underneath and make the mark
 * bigger, so where the surface is transparent the ring becomes empty room around it instead.
 */
export function knockoutRing(surface: string, { size, width }: { size: number; width: number }) {
  if (surface !== "transparent") {
    return { minWidth: size, height: size, margin: 0, borderWidth: width, borderColor: surface };
  }
  const mark = size - 2 * width;
  return { minWidth: mark, height: mark, margin: width, borderWidth: 0, borderColor: surface };
}

export interface PencilDoubleTapProps {
  onDoubleTap: () => void;
}

/** The Apple Pencil double-tap exists on iPad only; elsewhere nothing listens. */
export function PencilDoubleTap(_props: PencilDoubleTapProps): null {
  return null;
}

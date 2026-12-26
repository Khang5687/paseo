import type { MutableRefObject } from "react";
import type { SceneHostMessage, SceneRuntimeMessage } from "./runtime/messages";

export interface SceneViewProps {
  /** The view fills this with its way to reach the page; null until the page can be reached. */
  sendRef: MutableRefObject<((message: SceneHostMessage) => void) | null>;
  onMessage: (message: SceneRuntimeMessage) => void;
  /** The system killed the page (native only); the host loads it again. */
  onGone: () => void;
}

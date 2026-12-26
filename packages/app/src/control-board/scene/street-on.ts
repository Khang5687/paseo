import { useAppSettings } from "@/hooks/use-settings";
import { gpuProblem } from "./gpu";
import { useSceneStore } from "./scene-store";

/** The street is switched on and this device can draw it. */
export function useStreetOn(): boolean {
  const { settings } = useAppSettings();
  const { graphics } = settings.controlBoard;
  const blocked = useSceneStore((state) => state.blocked);
  return graphics !== "off" && !blocked && gpuProblem(graphics) === null;
}

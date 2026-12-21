import { getIsElectron } from "@/constants/platform";

/** The device line in the scene test's copied numbers. */
export function describeSceneDevice(): string {
  const shell = getIsElectron() ? "Desktop app" : "Browser";
  const ratio = typeof window === "undefined" ? 1 : window.devicePixelRatio;
  const agent = typeof navigator === "undefined" ? "unknown" : navigator.userAgent;
  return `${shell}, pixel ratio ${ratio}, ${agent}`;
}

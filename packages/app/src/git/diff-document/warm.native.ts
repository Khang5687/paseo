import { createNativeTextMeasurer } from "./text.native";

/** Load the text engine a diff is drawn with, so the first diff does not wait for it. */
export function warmDiffText(): void {
  createNativeTextMeasurer({ configuredFamily: "monospace", fontSize: 12 }).measure("a");
}

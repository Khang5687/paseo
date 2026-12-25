import { z } from "zod";
import { buildNewWorkspaceDraftKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { buildSubmissionSlot, isSlotSubmissionInFlight } from "./in-flight-submissions";

/**
 * The project picked in the New workspace form. It lives in the form's address, so the form shows
 * the same project and words again after a reload or a change of layout.
 */
const PickedProjectSchema = z.object({
  serverId: z.string(),
  sourceDirectory: z.string().optional(),
  projectId: z.string().optional(),
  displayName: z.string().optional(),
  /** Picked to start with no project. */
  noProject: z.boolean().optional(),
});
export type PickedProject = z.infer<typeof PickedProjectSchema>;

export function parsePickedProject(param: unknown): PickedProject | null {
  if (typeof param !== "string") return null;
  try {
    return PickedProjectSchema.parse(JSON.parse(param));
  } catch {
    return null;
  }
}

export function encodePickedProject(picked: PickedProject): string {
  return JSON.stringify(picked);
}

/**
 * Takes the unsent words of the draft `from` along to `project`, above what was saved there, and
 * says whether it did. A draft that is being submitted stays put: its words are on their way.
 */
export function moveDraftToProject(input: { from: string; project: PickedProject }): boolean {
  const { from, project } = input;
  const to = buildNewWorkspaceDraftKey(project);
  const isSubmitting = [from, to].some((draftKey) =>
    isSlotSubmissionInFlight(buildSubmissionSlot({ serverId: project.serverId, draftKey })),
  );
  if (isSubmitting) return false;
  useDraftStore.getState().moveDraftInput({ from, to });
  return true;
}

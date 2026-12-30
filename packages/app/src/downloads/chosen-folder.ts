import type { FolderState } from "../../modules/paseo-files";
import type { FolderProblem } from "./types";

const FOLDER_NO_ANSWER = "ERR_FOLDER_NO_ANSWER";

interface ChosenFolder<Saved> {
  find: () => Promise<FolderState>;
  save: () => Promise<Saved>;
  /** Saves to the default place, which has to tell the owner why. */
  saveElsewhere: (problem: FolderProblem) => Promise<Saved>;
  /** Takes the folder out of the settings. */
  forget: () => void;
}

/**
 * Saves to the folder the owner picked, or elsewhere when it cannot be had. Only a folder that is
 * gone for good is forgotten: one that does not answer may be back for the next file.
 */
export async function saveToChosenFolder<Saved>(folder: ChosenFolder<Saved>): Promise<Saved> {
  const state = await folder.find();
  if (state === "there") {
    try {
      return await folder.save();
    } catch (error) {
      if (!tookNoFile(error)) throw error;
      return folder.saveElsewhere("silent");
    }
  }
  const saved = await folder.saveElsewhere(state);
  if (state === "gone") folder.forget();
  return saved;
}

/** Whether the folder refused before a byte was written, so nothing of the file is in it. */
function tookNoFile(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : null;
  return cause instanceof Error && "code" in cause && cause.code === FOLDER_NO_ANSWER;
}

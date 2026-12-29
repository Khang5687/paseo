import { describe, expect, it, vi } from "vitest";
import type { FolderState } from "../../modules/paseo-files";
import { saveToChosenFolder } from "./chosen-folder";

function failure(code: string): Error {
  return new Error("Paseo could not write to that folder.", {
    cause: Object.assign(new Error("native"), { code }),
  });
}

function chosen(state: FolderState, save = async () => "in the folder") {
  const forget = vi.fn();
  const saved = saveToChosenFolder({
    find: async () => state,
    save,
    saveElsewhere: async (problem) => `in Downloads, ${problem}`,
    forget,
  });
  return { saved, forget };
}

describe("saveToChosenFolder", () => {
  it("saves elsewhere and keeps the folder when it does not answer", async () => {
    const { saved, forget } = chosen("silent");
    expect(await saved).toBe("in Downloads, silent");
    expect(forget).not.toHaveBeenCalled();
  });

  it("saves elsewhere and forgets a folder that is gone", async () => {
    const { saved, forget } = chosen("gone");
    expect(await saved).toBe("in Downloads, gone");
    expect(forget).toHaveBeenCalledOnce();
  });

  it("does the same for a folder that is listed but takes no file", async () => {
    const { saved, forget } = chosen("there", () =>
      Promise.reject(failure("ERR_FOLDER_NO_ANSWER")),
    );
    expect(await saved).toBe("in Downloads, silent");
    expect(forget).not.toHaveBeenCalled();
  });

  it("reports a file that failed halfway, so a full folder is not called unreachable", async () => {
    const { saved, forget } = chosen("there", () => Promise.reject(failure("ERR_UNEXPECTED")));
    await expect(saved).rejects.toThrow("could not write");
    expect(forget).not.toHaveBeenCalled();
  });
});

import { create } from "zustand";
import type { CommitChanges } from "./changes";

interface NewFilesQuestion {
  id: number;
  changes: CommitChanges;
  /** The new files that go in, or null when the user does not want the commit. */
  answer: (newFiles: string[] | null) => void;
}

const useQuestions = create<{ waiting: readonly NewFilesQuestion[] }>(() => ({ waiting: [] }));

let nextId = 1;

/** Resolves once `CommitNewFilesSheet` has the user's answer. One question shows at a time. */
export function askWhichNewFiles(changes: CommitChanges): Promise<string[] | null> {
  return new Promise((resolve) => {
    const id = nextId++;
    const question: NewFilesQuestion = {
      id,
      changes,
      answer: (newFiles) => {
        useQuestions.setState(({ waiting }) => ({
          waiting: waiting.filter((other) => other.id !== id),
        }));
        resolve(newFiles);
      },
    };
    useQuestions.setState(({ waiting }) => ({ waiting: [...waiting, question] }));
  });
}

export function useNewFilesQuestion(): NewFilesQuestion | undefined {
  return useQuestions((state) => state.waiting[0]);
}

export function getNewFilesQuestion(): NewFilesQuestion | undefined {
  return useQuestions.getState().waiting[0];
}

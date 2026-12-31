import { DictationStreamError } from "@getpaseo/client";
import {
  __setKeptDictationBackendForTests,
  deleteKeptDictation,
  keepDictation,
  listKeptDictationKeys,
  loadKeptDictation,
} from "@/dictation/kept/store";
import { MemoryKeptDictationBackend } from "@/dictation/kept/test-backend";
import type { DictationNotice, DictationStatus } from "@/dictation/session";
import { createDictationStore, selectDictation } from "@/dictation/store";
import { createFakeDictationAudioSource } from "@/test-utils/fake-dictation-audio-source";
import { createFakeDictationDaemon } from "@/test-utils/fake-dictation-daemon";

/**
 * The app's one dictation store, with a microphone and a speech engine the test drives. Put it in
 * the app's place:
 *
 *   vi.mock("@/dictation/app-store", async () => ({
 *     dictationStore: (await import("@/test-utils/spoken-dictation")).spoken.store,
 *   }));
 */
function createSpokenDictation() {
  const microphone = createFakeDictationAudioSource();
  const backend = new MemoryKeptDictationBackend();
  __setKeptDictationBackendForTests(backend);
  const heard: { words: string | null } = { words: null };
  const daemon = createFakeDictationDaemon({
    finishDictationStream: async (dictationId) => {
      if (heard.words === null) throw new DictationStreamError("engine down", { retryable: false });
      return { dictationId, text: heard.words };
    },
  });
  const drafts = new Map<string, string>();
  const notices: DictationNotice["kind"][] = [];
  const store = createDictationStore({
    createAudioSource: microphone.factory,
    outputMute: {
      isSupported: false,
      acquire: () => ({ release: async () => undefined }),
    },
    saveLocalFile: async () => undefined,
    subscribeHostClient: (_serverId, listener) => {
      listener(daemon.client);
      return () => {};
    },
    appendToDraft: ({ draftKey, text }) => {
      drafts.set(draftKey, `${drafts.get(draftKey) ?? ""}${text}`);
    },
    keptDictations: {
      load: loadKeptDictation,
      save: keepDictation,
      remove: deleteKeptDictation,
    },
  });
  store.subscribeNotices(({ kind }) => notices.push(kind));

  const status = (targetKey: string) => selectDictation(store.getState(), targetKey).status.kind;
  function whenStatus(targetKey: string, kind: DictationStatus["kind"]): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const check = () => {
      if (status(targetKey) !== kind) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = store.subscribe(check);
    check();
    return promise;
  }

  return {
    store,
    backend,
    drafts,
    notices,
    status,
    whenStatus,
    listKept: listKeptDictationKeys,
    /** He says something: one piece of sound the microphone hands over. */
    talk: () => microphone.emitPcm(new Uint8Array([1, 2, 3, 4])),
    /** What the speech engine makes of the next recordings; null when it fails. */
    hear: (words: string | null) => {
      heard.words = words;
    },
    async reset() {
      const targetKeys = Object.keys(store.getState().sessionsByTargetKey);
      await Promise.all(targetKeys.map((targetKey) => store.cancel(targetKey)));
      backend.records.clear();
      drafts.clear();
      notices.length = 0;
      heard.words = null;
    },
  };
}

export const spoken = createSpokenDictation();

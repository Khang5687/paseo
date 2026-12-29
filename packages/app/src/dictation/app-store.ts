import { outputMute } from "@/audio/output-mute";
import { saveLocalFile } from "@/utils/save-local-file";
import { appendTranscriptToDraft, subscribeHostClient } from "./app-bindings";
import { createDictationAudioSource } from "./audio-source";
import { deleteKeptDictation, keepDictation, loadKeptDictation } from "./kept/store";
import { createDictationStore } from "./store";

/** The dictations of this app. */
export const dictationStore = createDictationStore({
  createAudioSource: (config) => createDictationAudioSource(config),
  outputMute,
  saveLocalFile: (file) => saveLocalFile(file),
  subscribeHostClient,
  appendToDraft: appendTranscriptToDraft,
  keptDictations: {
    load: loadKeptDictation,
    save: keepDictation,
    remove: deleteKeptDictation,
  },
});

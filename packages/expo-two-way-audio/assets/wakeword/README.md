# "Hey Jarvis" wake word models

openWakeWord 0.6.0 models, unchanged, from the v0.5.1 release assets that openWakeWord 0.6.0 downloads
(https://github.com/dscripka/openWakeWord/releases/tag/v0.5.1):

| File                   | sha256                                                             |
| ---------------------- | ------------------------------------------------------------------ |
| `melspectrogram.onnx`  | `ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f` |
| `embedding_model.onnx` | `70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f` |
| `hey_jarvis_v0.1.onnx` | `94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb` |

License: the pre-trained models are CC BY-NC-SA 4.0 (non-commercial; openWakeWord README, "License"). The
openWakeWord code is Apache-2.0. `melspectrogram.onnx` and `embedding_model.onnx` derive from Google's
`speech_embedding` model (Apache-2.0).

Android loads them as assets (`android/build.gradle` adds this folder); the web app loads the same files
through Metro (`packages/app/src/voice/wake-word/wake-word-detector.web.ts`).

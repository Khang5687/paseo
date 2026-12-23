import type { Logger } from "pino";

import type { PaseoSpeechConfig } from "../../../bootstrap.js";
import type { SpeechToTextProvider, TextToSpeechProvider } from "../../speech-provider.js";
import type { RequestedSpeechProviders } from "../../speech-types.js";
import { usesLocalStt, usesLocalVoiceTts } from "./config.js";
import type { TurnDetectionProvider } from "../../turn-detection-provider.js";
import {
  DEFAULT_LOCAL_STT_MODEL,
  DEFAULT_LOCAL_TTS_MODEL,
  LocalSttModelIdSchema,
  LocalTtsModelIdSchema,
  type LocalSpeechModelId,
  type LocalSttModelId,
  type LocalTtsModelId,
} from "./models.js";
import {
  LocalSpeechWorkerClient,
  WorkerBackedSpeechToTextProvider,
  WorkerBackedTextToSpeechProvider,
  WorkerBackedTurnDetectionProvider,
} from "./worker-client.js";

interface ResolvedLocalModels {
  dictationLocalSttModel: LocalSttModelId;
  voiceLocalSttModel: LocalSttModelId;
  voiceLocalTtsModel: LocalTtsModelId;
}

interface LocalSpeechAvailability {
  configured: boolean;
  modelsDir: string | null;
}

export interface InitializedLocalSpeech {
  turnDetectionService: TurnDetectionProvider | null;
  sttService: SpeechToTextProvider | null;
  ttsService: TextToSpeechProvider | null;
  dictationSttService: SpeechToTextProvider | null;
  localVoiceTtsProvider: TextToSpeechProvider | null;
  // The local models behind a cloud speech-to-text, or serving directly when local is selected.
  localVoiceSttProvider: SpeechToTextProvider | null;
  localDictationSttProvider: SpeechToTextProvider | null;
  localModelConfig: {
    modelsDir: string;
    defaultModelIds: LocalSpeechModelId[];
  } | null;
  availability: LocalSpeechAvailability;
  cleanup: () => void;
}

function resolveConfiguredLocalModels(speechConfig: PaseoSpeechConfig | null): ResolvedLocalModels {
  return {
    dictationLocalSttModel: LocalSttModelIdSchema.parse(
      speechConfig?.local?.models.dictationStt ?? DEFAULT_LOCAL_STT_MODEL,
    ),
    voiceLocalSttModel: LocalSttModelIdSchema.parse(
      speechConfig?.local?.models.voiceStt ?? DEFAULT_LOCAL_STT_MODEL,
    ),
    voiceLocalTtsModel: LocalTtsModelIdSchema.parse(
      speechConfig?.local?.models.voiceTts ?? DEFAULT_LOCAL_TTS_MODEL,
    ),
  };
}

export function getLocalSpeechAvailability(
  speechConfig: PaseoSpeechConfig | null,
): LocalSpeechAvailability {
  const localConfig = speechConfig?.local ?? null;
  return {
    configured: Boolean(localConfig),
    modelsDir: localConfig?.modelsDir ?? null,
  };
}

function computeRequiredLocalModelIds(params: {
  providers: RequestedSpeechProviders;
  models: ResolvedLocalModels;
}): LocalSpeechModelId[] {
  const ids = new Set<LocalSpeechModelId>();
  if (usesLocalStt(params.providers.dictationStt)) {
    ids.add(params.models.dictationLocalSttModel);
  }
  if (usesLocalStt(params.providers.voiceStt)) {
    ids.add(params.models.voiceLocalSttModel);
  }
  if (usesLocalVoiceTts(params.providers)) {
    ids.add(params.models.voiceLocalTtsModel);
  }
  return Array.from(ids);
}

function isLocalProviderEnabled(provider: { enabled?: boolean; provider: string }): boolean {
  return provider.enabled !== false && provider.provider === "local";
}

function warnLocalConfigMissing(logger: Logger, feature: string): void {
  logger.warn(
    { configured: false },
    `Local ${feature} selected but local provider config is missing; ${feature} will be unavailable`,
  );
}

function initializeLocalTurnDetection(params: {
  client: LocalSpeechWorkerClient;
}): TurnDetectionProvider {
  const { client } = params;
  return new WorkerBackedTurnDetectionProvider(client);
}

function initializeLocalVoiceStt(params: {
  client: LocalSpeechWorkerClient;
}): SpeechToTextProvider {
  const { client } = params;
  return new WorkerBackedSpeechToTextProvider(client, "voiceStt");
}

function initializeLocalDictationStt(params: {
  client: LocalSpeechWorkerClient;
}): SpeechToTextProvider {
  const { client } = params;
  return new WorkerBackedSpeechToTextProvider(client, "dictationStt");
}

function initializeLocalVoiceTts(params: {
  client: LocalSpeechWorkerClient;
}): TextToSpeechProvider {
  const { client } = params;
  return new WorkerBackedTextToSpeechProvider(client);
}

/**
 * The local model of one speech-to-text site. With a cloud provider selected it only stands behind
 * it (see that provider's runtime), so it is not the site's service.
 */
function initializeLocalSttSite(params: {
  requested: RequestedSpeechProviders["voiceStt"];
  workerClient: LocalSpeechWorkerClient | null;
  logger: Logger;
  label: string;
  initialize: (params: { client: LocalSpeechWorkerClient }) => SpeechToTextProvider;
}): { local: SpeechToTextProvider | null; service: SpeechToTextProvider | null } {
  const { requested, workerClient, logger, label, initialize } = params;
  if (!usesLocalStt(requested)) return { local: null, service: null };
  if (!workerClient) {
    warnLocalConfigMissing(logger, label);
    return { local: null, service: null };
  }
  const local = initialize({ client: workerClient });
  return { local, service: requested.provider === "local" ? local : null };
}

export async function initializeLocalSpeechServices(params: {
  providers: RequestedSpeechProviders;
  speechConfig: PaseoSpeechConfig | null;
  logger: Logger;
}): Promise<InitializedLocalSpeech> {
  const { providers, logger, speechConfig } = params;
  const localConfig = speechConfig?.local ?? null;
  const localModels = resolveConfiguredLocalModels(speechConfig);

  let ttsService: TextToSpeechProvider | null = null;
  let turnDetectionService: TurnDetectionProvider | null = null;
  let localVoiceTtsProvider: TextToSpeechProvider | null = null;

  const requiredLocalModelIds = computeRequiredLocalModelIds({
    providers,
    models: localModels,
  });

  const workerClient = localConfig
    ? new LocalSpeechWorkerClient({
        logger,
        config: {
          modelsDir: localConfig.modelsDir,
          voiceSttModel: localModels.voiceLocalSttModel,
          dictationSttModel: localModels.dictationLocalSttModel,
          voiceTtsModel: localModels.voiceLocalTtsModel,
          voiceTtsSpeakerId: speechConfig?.local?.models.voiceTtsSpeakerId,
          voiceTtsThreads: speechConfig?.local?.models.voiceTtsThreads,
        },
      })
    : null;

  if (isLocalProviderEnabled(providers.voiceTurnDetection)) {
    if (workerClient) {
      turnDetectionService = initializeLocalTurnDetection({ client: workerClient });
    } else {
      warnLocalConfigMissing(logger, "turn detection");
    }
  }

  const voiceStt = initializeLocalSttSite({
    requested: providers.voiceStt,
    workerClient,
    logger,
    label: "voice STT",
    initialize: initializeLocalVoiceStt,
  });
  const dictationStt = initializeLocalSttSite({
    requested: providers.dictationStt,
    workerClient,
    logger,
    label: "dictation STT",
    initialize: initializeLocalDictationStt,
  });

  if (usesLocalVoiceTts(providers)) {
    if (workerClient) {
      localVoiceTtsProvider = initializeLocalVoiceTts({ client: workerClient });
    } else {
      warnLocalConfigMissing(logger, "voice TTS");
    }
    // With ElevenLabs selected the local voice only stands behind it (see the ElevenLabs runtime).
    if (localVoiceTtsProvider && providers.voiceTts.provider === "local") {
      ttsService = localVoiceTtsProvider;
    }
  }

  const cleanup = () => {
    workerClient?.shutdown();
  };

  return {
    turnDetectionService,
    sttService: voiceStt.service,
    ttsService,
    dictationSttService: dictationStt.service,
    localVoiceTtsProvider,
    localVoiceSttProvider: voiceStt.local,
    localDictationSttProvider: dictationStt.local,
    localModelConfig: localConfig
      ? {
          modelsDir: localConfig.modelsDir,
          defaultModelIds: requiredLocalModelIds,
        }
      : null,
    availability: getLocalSpeechAvailability(speechConfig),
    cleanup,
  };
}

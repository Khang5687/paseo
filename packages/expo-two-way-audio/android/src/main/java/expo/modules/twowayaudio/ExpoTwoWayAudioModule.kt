package expo.modules.twowayaudio

import AudioEngine
import CaptureEffectInfo
import androidx.core.os.bundleOf
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.Promise
import expo.modules.interfaces.permissions.Permissions

class ExpoTwoWayAudioModule : Module() {
    companion object {
        private const val ON_MIC_DATA_EVENT = "onMicrophoneData"
        private const val ON_INPUT_VOLUME_LEVEL_EVENT = "onInputVolumeLevelData"
        private const val ON_OUTPUT_VOLUME_LEVEL_EVENT = "onOutputVolumeLevelData"
        private const val ON_RECORDING_CHANGE_EVENT = "onRecordingChange"
        private const val ON_RECORDING_DRAIN_COMPLETE_EVENT = "onRecordingDrainComplete"
        private const val ON_AUDIO_INTERRUPTION_EVENT = "onAudioInterruption"
        private const val ON_MICROPHONE_ROUTES_CHANGE_EVENT = "onMicrophoneRoutesChange"
        private const val ON_WAKE_WORD_EVENT = "onWakeWord"
        private const val ON_WAKE_WORD_ERROR_EVENT = "onWakeWordError"
        var audioEngine: AudioEngine? = null
    }

    override fun definition() = ModuleDefinition {
        Name("ExpoTwoWayAudio")
        AsyncFunction("initialize") { promise: Promise ->
            try {
                if (audioEngine != null) {
                    promise.resolve(true)
                    return@AsyncFunction
                }
                audioEngine = appContext.reactContext?.let { AudioEngine(it) }
                setupCallbacks()
                promise.resolve(true)
            } catch (e: Exception) {
                promise.resolve(false)
            }
        }

         // Null until initialize() creates the engine.
         Function("getMicrophoneRoutes") {
             audioEngine?.getMicrophoneRoutes()?.let { state ->
                 mapOf(
                     "routes" to state.routes.map {
                         mapOf("key" to it.key, "kind" to it.kind, "name" to it.name)
                     },
                     "preferredKey" to state.preferredKey,
                     "preferredName" to state.preferredName,
                     "activeKey" to state.activeKey
                 )
             }
         }

         Function("setPreferredMicrophone") { key: String? ->
             audioEngine?.setPreferredMicrophone(key) ?: false
         }

         // Stored per phone and read at each voice start, so these work before initialize().
         Function("getCaptureSettings") {
             appContext.reactContext?.let { context ->
                 val settings = AudioEngine.readCaptureSettings(context)
                 mapOf("noiseFilter" to settings.noiseFilter, "callMic" to settings.callMic)
             }
         }

         Function("setCaptureSettings") { noiseFilter: Boolean?, callMic: Boolean? ->
             val context = appContext.reactContext ?: return@Function false
             AudioEngine.writeCaptureSettings(context, noiseFilter, callMic)
             true
         }

         // What the running voice capture used; null while dictating, idle, or before initialize().
         Function("getCaptureInfo") {
             audioEngine?.getCaptureInfo()?.let { info ->
                 mapOf(
                     "source" to info.source,
                     "route" to info.route,
                     "echoCanceler" to effectMap(info.echoCanceler),
                     "noiseSuppressor" to effectMap(info.noiseSuppressor),
                     "gainControl" to effectMap(info.gainControl)
                 )
             }
         }

         // "Hey Jarvis" on the voice capture. False when the models cannot load or before initialize().
         Function("setWakeWord") { enabled: Boolean, threshold: Double ->
             val detector = audioEngine?.wakeWord ?: return@Function false
             if (enabled) detector.start(threshold.toFloat()) else {
                 detector.stop()
                 true
             }
         }

         // Why the last start or scoring run failed (setWakeWord returned false, or onWakeWordError).
         Function("getWakeWordError") {
             audioEngine?.wakeWord?.lastError
         }

         Function("getWakeWordStats") {
             audioEngine?.wakeWord?.stats()?.let {
                 mapOf(
                     "frames" to it.frames,
                     "averageMs" to it.averageMs,
                     "maxMs" to it.maxMs,
                     "dropped" to it.dropped
                 )
             }
         }

         Function("releaseAudioSession") {
             audioEngine?.releaseAudioSession()
             null
         }

         Function("isRecording") {
             audioEngine?.isRecording ?: false
         }

         Function("startDictation") {
             val isRecording = audioEngine?.startDictation() ?: false
             sendEvent(ON_RECORDING_CHANGE_EVENT, mapOf("data" to isRecording))
             isRecording
         }

         Function("toggleRecording") { value: Boolean ->
             audioEngine?.let { engine ->
                 val isRecording = engine.toggleRecording(value)
                 sendEvent(ON_RECORDING_CHANGE_EVENT, mapOf("data" to isRecording))
                 isRecording
             } ?: false
         }

         Function("beginStopRecording") { requestId: Int ->
             val engine = audioEngine ?: return@Function false
             engine.stopRecordingAsync {
                 sendEvent(ON_RECORDING_CHANGE_EVENT, bundleOf("data" to false))
                 sendEvent(ON_RECORDING_DRAIN_COMPLETE_EVENT, bundleOf("requestId" to requestId))
             }
         }

         Function("tearDown") {
             audioEngine?.tearDown()
             audioEngine = null
             null
         }

         Function("restart") {
             audioEngine?.resumeRecordingAndPlayer()
             sendEvent(ON_RECORDING_CHANGE_EVENT, mapOf(
                 "data" to (audioEngine?.isRecording ?: false)
             ))
         }

         Function("playPCMData") { data: kotlin.ByteArray ->
             audioEngine?.playPCMData(data)
         }

         Function("bypassVoiceProcessing") { bypass: Boolean ->
             audioEngine?.bypassVoiceProcessing(bypass)
         }

         Function("isPlaying") {
             audioEngine?.isPlaying ?: false
         }

         Function("stopPlayback") {
             audioEngine?.stopPlayback()
         }

         Function("pausePlayback") {
             audioEngine?.pausePlayback()
         }

         Function("resumePlayback") {
             audioEngine?.resumePlayback()
         }

        Function("getMicrophoneModeIOS") {
            throw UnsupportedOperationException("getMicrophoneModeIOS is only supported on iOS")
        }

        Function ("setMicrophoneModeIOS") {
            throw UnsupportedOperationException("setMicrophoneModeIOS is only supported on iOS")
        }

         AsyncFunction("getMicrophonePermissionsAsync") { promise: Promise ->
             Permissions.getPermissionsWithPermissionsManager(
                 appContext.permissions,
                 promise,
                 android.Manifest.permission.RECORD_AUDIO
             )
         }

         AsyncFunction("requestMicrophonePermissionsAsync") { promise: Promise ->
             Permissions.askForPermissionsWithPermissionsManager(
                 appContext.permissions,
                 promise,
                 android.Manifest.permission.RECORD_AUDIO
             )
         }

        // Register events
        Events(
            ON_MIC_DATA_EVENT,
            ON_INPUT_VOLUME_LEVEL_EVENT,
            ON_OUTPUT_VOLUME_LEVEL_EVENT,
            ON_RECORDING_CHANGE_EVENT,
            ON_RECORDING_DRAIN_COMPLETE_EVENT,
            ON_AUDIO_INTERRUPTION_EVENT,
            ON_MICROPHONE_ROUTES_CHANGE_EVENT,
            ON_WAKE_WORD_EVENT,
            ON_WAKE_WORD_ERROR_EVENT
        )
    }

    private fun effectMap(effect: CaptureEffectInfo): Map<String, Any?> =
        mapOf(
            "state" to effect.state,
            "implementor" to effect.implementor,
            "wasOn" to effect.wasOn,
            "control" to effect.control
        ).filterValues { it != null }

    private fun setupCallbacks() {
        audioEngine?.apply {
            onMicDataCallback = { data ->
                sendEvent(ON_MIC_DATA_EVENT, bundleOf("data" to data))
            }
            onInputVolumeCallback = { level ->
                sendEvent(ON_INPUT_VOLUME_LEVEL_EVENT, bundleOf("data" to level))
            }
            onOutputVolumeCallback = { level ->
                sendEvent(ON_OUTPUT_VOLUME_LEVEL_EVENT, bundleOf("data" to level))
            }
            wakeWord.onHit = { hit ->
                sendEvent(ON_WAKE_WORD_EVENT, bundleOf("score" to hit.score.toDouble(), "lagMs" to hit.lagMs))
            }
            wakeWord.onError = { message ->
                sendEvent(ON_WAKE_WORD_ERROR_EVENT, bundleOf("message" to message))
            }
            onMicrophoneRoutesChangeCallback = {
                sendEvent(ON_MICROPHONE_ROUTES_CHANGE_EVENT, bundleOf())
            }
            onAudioInterruptionCallback = { data ->
                sendEvent(ON_AUDIO_INTERRUPTION_EVENT, bundleOf("data" to data))
                sendEvent(ON_RECORDING_CHANGE_EVENT, bundleOf(
                    "data" to (audioEngine?.isRecording ?: false)
                ))
            }
        }
    }
}
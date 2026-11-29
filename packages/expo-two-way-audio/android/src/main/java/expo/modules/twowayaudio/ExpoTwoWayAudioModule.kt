package expo.modules.twowayaudio

import AudioEngine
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
        private const val ON_AUDIO_INTERRUPTION_EVENT = "onAudioInterruption"
        private const val ON_MICROPHONE_ROUTES_CHANGE_EVENT = "onMicrophoneRoutesChange"
        private const val ON_WAKE_WORD_EVENT = "onWakeWord"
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

         // "Hey Jarvis" on the voice capture. False when the models cannot load or before initialize().
         Function("setWakeWord") { enabled: Boolean, threshold: Double ->
             val detector = audioEngine?.wakeWord ?: return@Function false
             if (enabled) detector.start(threshold.toFloat()) else {
                 detector.stop()
                 true
             }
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
            ON_AUDIO_INTERRUPTION_EVENT,
            ON_MICROPHONE_ROUTES_CHANGE_EVENT,
            ON_WAKE_WORD_EVENT
        )
    }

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
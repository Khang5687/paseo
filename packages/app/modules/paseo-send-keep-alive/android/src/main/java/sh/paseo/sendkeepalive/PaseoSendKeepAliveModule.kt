package sh.paseo.sendkeepalive

import android.content.Context
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Keeps the app sending photos after it leaves the screen: starts [PaseoSendService], which shows
 * the "Sending 4 photos to <chat>" notice and keeps the JS thread's timers running. See
 * docs/send-in-background.md.
 */
class PaseoSendKeepAliveModule : Module() {
  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  override fun definition() = ModuleDefinition {
    Name("PaseoSendKeepAlive")

    // Starts the service, or updates its notice when it runs. False when Android refuses, as it
    // does for an app already in the background; the send then resumes when the app is back.
    Function("start") { title: String, channelName: String ->
      val context = context ?: return@Function false
      try {
        PaseoSendService.start(context, title, channelName)
        true
      } catch (error: Exception) {
        Log.w(TAG, "Could not start the sending service", error)
        false
      }
    }

    Function("stop") {
      context?.let(PaseoSendService::stop)
      Unit
    }
  }

  private companion object {
    const val TAG = "PaseoSendKeepAlive"
  }
}

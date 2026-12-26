package sh.paseo.readyatpush

import android.content.Context
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ReadyAtPushModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("PaseoReadyAtPush")

    // The chat to build, or null when this is a start like any other.
    Function("chat") {
      ReadyAtPush.hostOf(context)?.builtChat?.let {
        mapOf("serverId" to it.serverId, "agentId" to it.agentId)
      }
    }

    Function("opening") { ReadyAtPush.opening }

    Function("workEnded") { outcome: String -> ReadyJob.workEnded(outcome) }

    Function("setEnabled") { enabled: Boolean -> ReadyAtPush.setEnabled(context, enabled) }

    Function("unsentLog") { ReadyLog.unsent(context) }

    Function("logSent") { entries: String -> ReadyLog.sent(context, entries) }
  }
}

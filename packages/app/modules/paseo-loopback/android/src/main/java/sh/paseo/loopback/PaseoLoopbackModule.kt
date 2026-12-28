package sh.paseo.loopback

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PaseoLoopbackModule : Module() {
  @Volatile private var server: LoopbackServer? = null

  override fun definition() = ModuleDefinition {
    Name("PaseoLoopback")

    Events("onRequest")

    // Android keeps the socket of an app in the background, so there is nothing to restart.
    AsyncFunction("start") { _: Boolean ->
      val running = server ?: LoopbackServer { id, head ->
        sendEvent("onRequest", mapOf("id" to id, "head" to head))
      }.also { server = it }
      running.port
    }

    AsyncFunction("send") { id: Int, bytes: ByteArray, promise: Promise ->
      server?.send(id, bytes) { sent -> promise.resolve(sent) } ?: promise.resolve(false)
    }

    Function("end") { id: Int ->
      server?.end(id)
    }

    Function("stop") {
      stop()
    }

    OnDestroy {
      stop()
    }
  }

  private fun stop() {
    server?.close()
    server = null
  }
}

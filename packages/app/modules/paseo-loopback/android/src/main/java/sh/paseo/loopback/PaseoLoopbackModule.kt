package sh.paseo.loopback

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicInteger

class PaseoLoopbackModule : Module() {
  private val connectionIds = AtomicInteger()
  @Volatile private var server: LoopbackServer? = null

  override fun definition() = ModuleDefinition {
    Name("PaseoLoopback")

    Events("onRequest")

    // Android keeps the socket of an app in the background, so there is nothing to check.
    AsyncFunction("start") { _: Boolean ->
      DirectLoopback.install()
      val running = server ?: LoopbackServer(connectionIds) { id, head ->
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

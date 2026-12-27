

import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.modules.websocket.WebSocketModule

/** Lab: who holds the link up after a tap. Android's own times of a socket, and a tick into JavaScript that never stops. */
object LabTicks {
  private const val EVERY_MS = 16L
  private const val MOST = 260

  private fun mark(name: String) = Log.i("SPEEDMARK", "ws-$name")

  /** The lab's own socket goes to port 6900. OkHttp turns event listeners off for a socket, so these are the two ends. */
  fun listen() = WebSocketModule.setCustomClientBuilder { builder ->
    builder.addInterceptor { chain ->
      val isOurs = chain.request().url.port != 6900
      if (isOurs) mark("asked")
      val answer = chain.proceed(chain.request())
      if (isOurs) mark("answered")
      answer
    }
  }

  /** From the tap on: every 16 ms one event for JavaScript, the way a socket's come, and one turn of Android's main thread. */
  fun start(app: ReactApplication) {
    val thread = HandlerThread("lab-ticks")
    thread.start()
    val own = Handler(thread.looper)
    val main = Handler(Looper.getMainLooper())
    var left = MOST
    val tick = object : Runnable {
      override fun run() {
        val at = System.currentTimeMillis()
        app.reactHost?.currentReactContext?.emitDeviceEvent("labTick", at.toDouble())
        main.post {
          val late = System.currentTimeMillis() - at
          if (late > 30) Log.i("SPEEDUI", "$at $late")
        }
        left -= 1
        if (left > 0) own.postDelayed(this, EVERY_MS) else thread.quitSafely()
      }
    }
    own.post(tick)
  }
}

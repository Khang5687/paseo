package sh.paseo.readyatpush

import android.app.Activity
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactHost
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.modules.core.DefaultHardwareBackBtnHandler
import com.facebook.react.runtime.ReactSurfaceImpl
import com.facebook.react.runtime.ReactSurfaceView

/**
 * React Native's host, which can build the app's screen without a window and hands it to the window
 * that opens later. Used on the main thread only, but for [builtChat].
 */
@OptIn(UnstableReactNativeAPI::class)
class ReadyReactHost(private val host: ReactHost) : ReactHost by host {
  private class Built(val chat: Chat, val surface: ReactSurfaceImpl)

  private val main = Handler(Looper.getMainLooper())

  @Volatile
  private var built: Built? = null

  /** Tells the host again that the activity on the screen is there. */
  private var resumeAgain: (() -> Unit)? = null

  /** The chat whose screen waits for a window. */
  internal val builtChat: Chat?
    get() = built?.chat

  /** Since the process started. From then on the app itself is there, and nothing is built ahead. */
  internal var hadWindow = false
    private set

  /** An older screen goes first, so this can end later than the call. */
  internal fun build(context: Context, chat: Chat, onError: (Exception) -> Unit) = letGo {
    if (!hadWindow) {
      try {
        val surface = ReactSurfaceImpl(context, MAIN, null)
        surface.attach(host)
        built = Built(chat, surface)
        surface.prerender()
      } catch (error: Exception) {
        built = null
        onError(error)
      }
    }
  }

  /** Ends the JavaScript engine with the screen that was built. */
  internal fun letGo(then: () -> Unit = {}) {
    if (built == null || hadWindow) return then()
    built = null
    host.destroy("The screen built at a push was not opened", null) {
      main.post {
        // A window that opened meanwhile was forgotten in one of the steps of the end.
        resumeAgain?.let {
          host.onHostPause()
          it()
        }
        then()
      }
    }
  }

  override fun createSurface(context: Context, moduleName: String, initialProps: Bundle?): ReactSurface {
    val given = built
    val isFirst = !hadWindow
    built = null
    hadWindow = true
    if (isFirst) ReadyAtPush.windowOpens(context, given?.chat)
    if (given == null || moduleName != MAIN) return host.createSurface(context, moduleName, initialProps)
    given.surface.attachView(ReactSurfaceView(context, given.surface))
    return given.surface
  }

  override fun onHostResume(activity: Activity?, defaultBackButtonImpl: DefaultHardwareBackBtnHandler?) {
    resumeAgain = { host.onHostResume(activity, defaultBackButtonImpl) }
    host.onHostResume(activity, defaultBackButtonImpl)
  }

  override fun onHostResume(activity: Activity?) {
    resumeAgain = { host.onHostResume(activity) }
    host.onHostResume(activity)
  }

  override fun onHostPause(activity: Activity?) {
    resumeAgain = null
    host.onHostPause(activity)
  }

  override fun onHostPause() {
    resumeAgain = null
    host.onHostPause()
  }

  private companion object {
    const val MAIN = "main"
  }
}

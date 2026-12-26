package sh.paseo.readyatpush

import android.content.Context
import android.os.Bundle
import com.facebook.react.ReactHost
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.interfaces.fabric.ReactSurface
import com.facebook.react.runtime.ReactSurfaceImpl
import com.facebook.react.runtime.ReactSurfaceView

/**
 * React Native's host, which can build the app's screen without a window and hands it to the window
 * that opens later. Used on the main thread only.
 */
@OptIn(UnstableReactNativeAPI::class)
class ReadyReactHost(private val host: ReactHost) : ReactHost by host {
  private var built: ReactSurfaceImpl? = null

  /** Since the process started. From then on the app itself is there, and nothing is built ahead. */
  @Volatile
  internal var hadWindow = false
    private set

  internal fun build(context: Context) {
    letGo()
    val surface = ReactSurfaceImpl(context, MAIN, null)
    surface.attach(host)
    built = surface
    surface.prerender()
  }

  /** Ends the JavaScript engine with the screen. A build or a window right after waits for the end. */
  internal fun letGo() {
    if (built == null || hadWindow) return
    built = null
    host.destroy("The screen built at a push was not opened", null)
  }

  override fun createSurface(context: Context, moduleName: String, initialProps: Bundle?): ReactSurface {
    val surface = built
    if (!hadWindow) ReadyAtPush.windowOpens(context, surface != null)
    hadWindow = true
    built = null
    if (surface == null || moduleName != MAIN) return host.createSurface(context, moduleName, initialProps)
    surface.attachView(ReactSurfaceView(context, surface))
    return surface
  }

  private companion object {
    const val MAIN = "main"
  }
}

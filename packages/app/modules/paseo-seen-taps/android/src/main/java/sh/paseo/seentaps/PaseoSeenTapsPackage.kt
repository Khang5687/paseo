package sh.paseo.seentaps

import android.content.Context
import android.content.Intent
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityHandler
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class PaseoSeenTapsPackage : Package {
  /** Expo calls these before any module's `onCreate`, so before the one that reads the tap. */
  override fun createReactActivityHandlers(activityContext: Context): List<ReactActivityHandler> = listOf(
    object : ReactActivityHandler {
      override fun onDidCreateReactActivityDelegateNotification(activity: ReactActivity, delegate: ReactActivityDelegate?) {
        SeenTaps.takeOldTapOut(activity)
      }
    }
  )

  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> = listOf(
    object : ReactActivityLifecycleListener {
      override fun onNewIntent(intent: Intent): Boolean {
        SeenTaps.add(activityContext, intent)
        return false
      }
    }
  )
}

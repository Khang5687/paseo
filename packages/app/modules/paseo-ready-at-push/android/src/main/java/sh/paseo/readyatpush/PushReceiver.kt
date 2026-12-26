package sh.paseo.readyatpush

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** Runs after Firebase has shown the notification, and never stands in its way. */
class PushReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    try {
      ReadyAtPush.heard(context, intent.getStringExtra("body"))
    } catch (error: Exception) {
      Log.w("PaseoReadyAtPush", "Could not get the chat ready", error)
    }
  }
}

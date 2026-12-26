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
    } catch (error: Throwable) {
      // Firebase may still be busy with the notification in this process.
      Log.w(ReadyAtPush.TAG, "Could not get the chat ready", error)
    }
  }
}

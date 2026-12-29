package sh.paseo.readyatpush

import android.content.Context
import android.os.BatteryManager
import android.os.Build
import android.os.Process
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * What each piece of work cost and whether he opened the app after it, for the battery watch. No
 * text of a chat. The app sends it to the host that sent the push (docs/ready-at-push.md).
 */
internal object ReadyLog {
  private const val KEY = "log"
  private const val MOST = 200
  private const val DAY_MS = 24 * 60 * 60_000L
  private val OPENING = listOf("opened", "openedAfterMs", "used")

  /** An app that was open worked and was not in front since. */
  @Volatile
  var awaitsReturn = false
    private set

  /**
   * One piece of work. It is written down at its start as cut off, which is what stays when Android
   * ends the process.
   */
  class Entry(private val context: Context, work: Work, chat: Chat) {
    private val startedAt = System.currentTimeMillis()
    private val cpuAt = Process.getElapsedCpuTime()
    private val entry =
      JSONObject().apply {
        put("id", UUID.randomUUID().toString())
        put("serverId", chat.serverId)
        put("agentId", chat.agentId)
        put("device", Build.MODEL)
        put("at", startedAt)
        put("outcome", "cut off")
        if (work == Work.LOAD) put("alive", true)
        putBattery("Before")
      }

    init {
      awaitsReturn = work == Work.LOAD
      change(context) {
        it.put(entry)
        true
      }
    }

    fun ends(outcome: String) {
      entry.put("outcome", outcome)
      entry.put("workedMs", System.currentTimeMillis() - startedAt)
      entry.put("cpuMs", Process.getElapsedCpuTime() - cpuAt)
      entry.putBattery("After")
      change(context) { list ->
        val index = list.indices().lastOrNull { list.getJSONObject(it).optString("id") == entry.getString("id") }
        val isThere = index != null
        if (index != null) {
          // The window can open before the work ends.
          val saved = list.getJSONObject(index)
          for (key in OPENING) if (saved.has(key)) entry.put(key, saved.get(key))
          list.put(index, entry)
        }
        isThere
      }
    }

    private fun JSONObject.putBattery(at: String) {
      val battery = context.getSystemService(BatteryManager::class.java)
      put("charging", battery.isCharging)
      put("battery$at", battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))
      // In millionths of an ampere hour, where the phone can tell.
      val charge = battery.getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
      if (charge > 0) put("charge$at", charge)
    }
  }

  /**
   * The first window after a piece of work, also when its screen was gone by then. `isUsed` says
   * whether it got that screen: null for an app that was open and has its own.
   */
  fun opened(context: Context, isUsed: Boolean?, how: (Chat) -> String) {
    awaitsReturn = false
    val now = System.currentTimeMillis()
    change(context) { list ->
      val last = list.optJSONObject(list.length() - 1)
      val isFirst = last != null && !last.has("opened") && now - last.getLong("at") in 0..DAY_MS
      if (isFirst) {
        last.put("opened", how(Chat(last.getString("serverId"), last.getString("agentId"))))
        last.put("openedAfterMs", now - last.getLong("at"))
        if (isUsed != null) last.put("used", isUsed)
        last.remove("sent")
      }
      isFirst
    }
  }

  fun unsent(context: Context): String {
    val list = read(context)
    val unsent = list.indices().map { list.getJSONObject(it) }.filter { !it.optBoolean("sent") }
    return JSONArray(unsent).toString()
  }

  /** `entries` as [unsent] gave them. One that changed since is sent again. */
  fun sent(context: Context, entries: String) {
    val given = JSONArray(entries)
    val same = given.indices().map { given.getJSONObject(it).toString() }.toSet()
    change(context) { list ->
      for (index in list.indices()) {
        val entry = list.getJSONObject(index)
        if (entry.toString() in same) entry.put("sent", true)
      }
      // The last one stays: he can still open the app after it.
      for (index in list.length() - 2 downTo 0) if (list.getJSONObject(index).optBoolean("sent")) list.remove(index)
      true
    }
  }

  private fun JSONArray.indices() = 0 until length()

  private fun read(context: Context) =
    JSONArray(ReadyAtPush.preferences(context).getString(KEY, null) ?: "[]")

  /** `how` says whether it changed anything. */
  @Synchronized
  private fun change(context: Context, how: (JSONArray) -> Boolean) {
    val list = read(context)
    if (!how(list)) return
    while (list.length() > MOST) list.remove(0)
    ReadyAtPush.preferences(context).edit().putString(KEY, list.toString()).apply()
  }
}

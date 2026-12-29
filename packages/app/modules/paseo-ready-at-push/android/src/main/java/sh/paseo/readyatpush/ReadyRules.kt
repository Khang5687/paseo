package sh.paseo.readyatpush

/** What a push can do for a chat. */
internal enum class Work {
  /** The app is closed: its screen is built with the chat in it. */
  BUILD,

  /** The app is open in the background: it loads the chat's news. */
  LOAD,
}

/** When a push may do work, apart from Android so that it can be tested. */
internal object ReadyRules {
  const val PAUSE_MS = 10 * 60_000L

  /**
   * A permission (also a question of the agent's own tool), a failure, or a question in the reply:
   * the host sends that one as a chat that is done, with `question` set. Done alone calls nobody.
   */
  fun needsHim(reason: String, isQuestion: Boolean) =
    reason == "permission" || reason == "error" || isQuestion

  /**
   * Null when there is nothing to do: he has the app in front, or something else runs in it without
   * a window, such as photos being sent.
   */
  fun work(hadWindow: Boolean, isInFront: Boolean, hasEngine: Boolean, hasBuilt: Boolean): Work? =
    when {
      hadWindow -> if (hasEngine && !isInFront) Work.LOAD else null
      hasEngine && !hasBuilt -> null
      else -> Work.BUILD
    }

  /** A clock that was set back counts as a pause that is over. */
  fun isPauseOver(lastAt: Long, now: Long) = now < lastAt || now - lastAt >= PAUSE_MS
}

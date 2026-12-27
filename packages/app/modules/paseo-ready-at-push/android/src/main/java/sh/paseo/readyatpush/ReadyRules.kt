package sh.paseo.readyatpush

/** When a push may do work, apart from Android so that it can be tested. */
internal object ReadyRules {
  const val PAUSE_MS = 10 * 60_000L

  /**
   * A permission (also a question of the agent's own tool), a failure, or a question in the reply:
   * the host sends that one as a chat that is done, with `question` set. Done alone calls nobody.
   */
  fun needsHim(reason: String, isQuestion: Boolean) =
    reason == "permission" || reason == "error" || isQuestion

  /** A clock that was set back counts as a pause that is over. */
  fun isPauseOver(lastAt: Long, now: Long) = now < lastAt || now - lastAt >= PAUSE_MS
}

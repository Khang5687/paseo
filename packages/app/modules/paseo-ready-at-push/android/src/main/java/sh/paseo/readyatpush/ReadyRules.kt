package sh.paseo.readyatpush

/** When a push may do work, apart from Android so that it can be tested. */
internal object ReadyRules {
  const val PAUSE_MS = 10 * 60_000L

  /** What the host calls a question, a permission and a failure. A chat that is done calls nobody. */
  fun needsHim(reason: String?) = reason == "permission" || reason == "error"

  /** A clock that was set back counts as a pause that is over. */
  fun isPauseOver(lastAt: Long, now: Long) = now < lastAt || now - lastAt >= PAUSE_MS
}

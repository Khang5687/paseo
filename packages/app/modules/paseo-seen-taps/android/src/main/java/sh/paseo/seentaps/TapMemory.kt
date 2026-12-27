package sh.paseo.seentaps

/**
 * The ids of the notifications he tapped. The tap that made the window can come back after any number
 * of later taps, so it has its own place beside the last ones.
 */
internal data class TapMemory(val last: List<String>, val madeWindow: String?) {
  fun isOld(id: String) = id == madeWindow || id in last

  fun plus(id: String) = copy(last = (last - id + id).takeLast(MOST))

  companion object {
    const val MOST = 20
  }
}

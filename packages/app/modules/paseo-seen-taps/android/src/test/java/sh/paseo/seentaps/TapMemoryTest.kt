package sh.paseo.seentaps

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TapMemoryTest {
  private val empty = TapMemory(emptyList(), null)

  @Test
  fun aTapIsOldOnceItCame() {
    assertFalse(empty.isOld("a"))
    assertTrue(empty.plus("a").isOld("a"))
    assertFalse(empty.plus("a").isOld("b"))
  }

  @Test
  fun theTapThatMadeTheWindowStaysKnownAfterAnyNumberOfTaps() {
    val first = empty.plus("a").copy(madeWindow = "a")
    val memory = (1..50).fold(first) { before, tap -> before.plus("$tap") }
    assertTrue(memory.isOld("a"))
    assertTrue(memory.isOld("50"))
    assertEquals(TapMemory.MOST, memory.last.size)
  }
}

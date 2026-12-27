package sh.paseo.readyatpush

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReadyRulesTest {
  @Test
  fun `only a chat that needs him`() {
    assertTrue(ReadyRules.needsHim("permission", isQuestion = false))
    assertTrue(ReadyRules.needsHim("error", isQuestion = false))
    assertTrue(ReadyRules.needsHim("finished", isQuestion = true))
    assertFalse(ReadyRules.needsHim("finished", isQuestion = false))
    assertFalse(ReadyRules.needsHim("", isQuestion = false))
  }

  @Test
  fun `once in ten minutes, and again after the clock was set back`() {
    val at = 1_800_000_000_000
    assertTrue(ReadyRules.isPauseOver(0, at))
    assertFalse(ReadyRules.isPauseOver(at, at))
    assertFalse(ReadyRules.isPauseOver(at, at + 599_999))
    assertTrue(ReadyRules.isPauseOver(at, at + 600_000))
    assertTrue(ReadyRules.isPauseOver(at, at - 1))
  }

  @Test
  fun `a closed app builds, one in the background loads, and one in use is left alone`() {
    fun work(hadWindow: Boolean, isInFront: Boolean, hasEngine: Boolean, hasBuilt: Boolean) =
      ReadyRules.work(hadWindow, isInFront, hasEngine, hasBuilt)
    assertEquals(Work.BUILD, work(hadWindow = false, isInFront = false, hasEngine = false, hasBuilt = false))
    assertEquals(Work.BUILD, work(hadWindow = false, isInFront = false, hasEngine = true, hasBuilt = true))
    assertEquals(Work.LOAD, work(hadWindow = true, isInFront = false, hasEngine = true, hasBuilt = false))
    assertEquals(null, work(hadWindow = true, isInFront = true, hasEngine = true, hasBuilt = false))
    // Its engine ended with an error.
    assertEquals(null, work(hadWindow = true, isInFront = false, hasEngine = false, hasBuilt = false))
    // Photos are being sent.
    assertEquals(null, work(hadWindow = false, isInFront = false, hasEngine = true, hasBuilt = false))
  }
}

package sh.paseo.readyatpush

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
}

package sh.paseo.readyatpush

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReadyRulesTest {
  @Test
  fun `only a chat that needs him`() {
    assertTrue(ReadyRules.needsHim("permission"))
    assertTrue(ReadyRules.needsHim("error"))
    assertFalse(ReadyRules.needsHim("finished"))
    assertFalse(ReadyRules.needsHim(""))
    assertFalse(ReadyRules.needsHim(null))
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

package sh.paseo.apkdownload

import org.junit.Assert.assertEquals
import org.junit.Test

class LeftoverUpdatesTest {
  private val old = "Paseo-android-arm64-2026-12-15T000000Z.apk"
  private val wanted = "Paseo-android-arm64-2026-12-29T000000Z.apk"

  private fun url(name: String) =
    "https://github.com/Khang5687/paseo/releases/download/android-updates/$name"

  @Test
  fun removesAFileNoDownloadNamesAndKeepsTheWantedOne() {
    val copy = "Paseo-android-arm64-2026-12-15T000000Z-1.apk"
    assertEquals(
      listOf(old, copy),
      LeftoverUpdates.pick(listOf(old, wanted, copy), listOf(url(wanted))),
    )
  }

  @Test
  fun removesEveryUpdateFileOnceNoneIsWanted() {
    assertEquals(listOf(old, wanted), LeftoverUpdates.pick(listOf(old, wanted), emptyList()))
  }

  @Test
  fun keepsTheFileOfADownloadThatIsStillListed() {
    // A waiting download has only its URL; a running one may write under another name.
    val waiting = "Paseo-android-arm64-2026-12-20T000000Z.apk"
    val renamed = "Paseo-android-arm64-2026-12-29T000000Z-1.apk"
    assertEquals(
      listOf(old),
      LeftoverUpdates.pick(listOf(old, waiting, renamed), listOf(url(waiting), renamed)),
    )
  }

  @Test
  fun keepsFilesThatAreNotUpdateApks() {
    val others =
      listOf(
        "report.pdf",
        "other-app.apk",
        "Paseo-android-arm64-notes.txt",
        "My Paseo-android-arm64-2026-12-15T000000Z.apk",
        "Paseo-ios-2026-12-15T000000Z.ipa",
      )
    assertEquals(emptyList<String>(), LeftoverUpdates.pick(others, emptyList()))
  }
}

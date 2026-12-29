package sh.paseo.loopback

import java.io.IOException
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI

/**
 * Keeps requests to 127.0.0.1 on the phone. Android sends them to the Wi-Fi's proxy too, which
 * cannot reach the phone's listener and would learn the key of the address.
 */
internal class DirectLoopback(private val others: ProxySelector?) : ProxySelector() {
  override fun select(uri: URI?): List<Proxy> =
    if (uri?.host == "127.0.0.1") DIRECT else others?.select(uri) ?: DIRECT

  override fun connectFailed(uri: URI?, address: SocketAddress?, error: IOException?) {
    others?.connectFailed(uri, address, error)
  }

  companion object {
    private val DIRECT = listOf(Proxy.NO_PROXY)

    /** Call before every player: Android puts its own selector back when the network changes. */
    fun install() {
      val current = getDefault()
      if (current !is DirectLoopback) setDefault(DirectLoopback(current))
    }
  }
}

package sh.paseo.loopback

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.SocketAddress
import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Test

class DirectLoopbackTest {
  @Test
  fun `only requests to the phone itself skip the proxy`() {
    val proxy = Proxy(Proxy.Type.HTTP, InetSocketAddress.createUnresolved("wifi.proxy", 8080))
    val wifi = object : ProxySelector() {
      override fun select(uri: URI?) = listOf(proxy)
      override fun connectFailed(uri: URI?, address: SocketAddress?, error: IOException?) = Unit
    }
    val selector = DirectLoopback(wifi)
    assertEquals(listOf(Proxy.NO_PROXY), selector.select(URI("http://127.0.0.1:4242/key/a.mp4")))
    for (other in listOf("https://relay.example/ws", "http://127.0.0.1.example.com/")) {
      assertEquals(listOf(proxy), selector.select(URI(other)))
    }
  }
}

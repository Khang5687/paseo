package sh.paseo.loopback

import java.net.Socket
import java.util.concurrent.CompletableFuture
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit.SECONDS
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LoopbackServerTest {
  private val ids = AtomicInteger()
  private val requests = LinkedBlockingQueue<Pair<Int, String>>()

  private fun start() = LoopbackServer(ids) { id, head -> requests.add(id to head) }

  private fun LoopbackServer.connect() = Socket("127.0.0.1", port)

  private fun Socket.ask(path: String) = apply {
    getOutputStream().write("GET $path HTTP/1.1\r\nHost: x\r\n\r\n".toByteArray())
  }

  private fun LoopbackServer.sendNow(id: Int, text: String): Boolean {
    val sent = CompletableFuture<Boolean>()
    send(id, text.toByteArray()) { sent.complete(it) }
    return sent.get(5, SECONDS)
  }

  @Test
  fun `bytes for a connection of an earlier server reach no connection of the next one`() {
    val first = start()
    first.connect().ask("/first")
    val (oldId) = requests.poll(5, SECONDS)!!
    first.close()

    val second = start()
    val player = second.connect().ask("/second")
    val (newId, head) = requests.poll(5, SECONDS)!!
    assertTrue(head.startsWith("GET /second "))
    assertNotEquals(oldId, newId)
    assertFalse(second.sendNow(oldId, "old"))
    second.end(oldId)
    assertTrue(second.sendNow(newId, "new"))
    second.end(newId)
    assertEquals("new", player.getInputStream().readBytes().decodeToString())
    second.close()
  }

  @Test
  fun `connections that ask for nothing do not keep a player out`() {
    val server = start()
    val idle = List(20) { server.connect() }
    server.connect().ask("/player")
    assertNotNull(requests.poll(5, SECONDS))
    idle.forEach(Socket::close)
    server.close()
  }
}

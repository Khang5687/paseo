package sh.paseo.loopback

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger

/**
 * Listens on 127.0.0.1, on a port the system picks, and hands each connection's request to
 * [onRequest]. Any app on the phone can connect, so this gives nothing away by itself: JavaScript
 * answers only an address that holds the key.
 */
internal class LoopbackServer(private val onRequest: (id: Int, head: String) -> Unit) {
  private val listener =
    ServerSocket(0, MAX_CONNECTIONS, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)))
  private val threads = Executors.newCachedThreadPool()
  private val connections = ConcurrentHashMap<Int, Socket>()
  private val nextId = AtomicInteger()

  val port: Int = listener.localPort

  init {
    threads.execute { accept() }
  }

  /** Answers through [done] when the socket took the bytes: a full one means the player is ahead. */
  fun send(id: Int, bytes: ByteArray, done: (Boolean) -> Unit) {
    val socket = connections[id] ?: return done(false)
    try {
      threads.execute {
        val sent = try {
          socket.getOutputStream().write(bytes)
          true
        } catch (_: IOException) {
          end(id)
          false
        }
        done(sent)
      }
    } catch (_: RejectedExecutionException) {
      done(false)
    }
  }

  fun end(id: Int) {
    connections.remove(id)?.closeQuietly()
  }

  fun close() {
    try {
      listener.close()
    } catch (_: IOException) {
      // Already closed.
    }
    connections.keys.forEach(::end)
    threads.shutdown()
  }

  private fun accept() {
    while (true) {
      val socket = try {
        listener.accept()
      } catch (_: IOException) {
        return
      }
      if (connections.size >= MAX_CONNECTIONS) {
        socket.closeQuietly()
        continue
      }
      val id = nextId.incrementAndGet()
      connections[id] = socket
      try {
        threads.execute { readRequest(id, socket) }
      } catch (_: RejectedExecutionException) {
        end(id)
        return
      }
    }
  }

  private fun readRequest(id: Int, socket: Socket) {
    val head = try {
      socket.soTimeout = REQUEST_TIMEOUT_MS
      socket.sendBufferSize = SEND_BUFFER_BYTES
      readHead(socket)
    } catch (_: IOException) {
      null
    }
    if (head == null) end(id) else onRequest(id, head)
  }

  /** The request up to its empty line. A player sends no body. */
  private fun readHead(socket: Socket): String? {
    val input = socket.getInputStream().buffered()
    val head = ByteArrayOutputStream()
    var matched = 0
    while (head.size() < MAX_HEAD_BYTES) {
      val byte = input.read()
      if (byte < 0) return null
      head.write(byte)
      matched = when {
        byte == END_OF_HEAD[matched].code -> matched + 1
        byte == END_OF_HEAD[0].code -> 1
        else -> 0
      }
      if (matched == END_OF_HEAD.length) {
        return head.toString(Charsets.ISO_8859_1.name()).removeSuffix(END_OF_HEAD)
      }
    }
    return null
  }

  private fun Socket.closeQuietly() {
    try {
      close()
    } catch (_: IOException) {
      // Already closed.
    }
  }

  private companion object {
    const val MAX_CONNECTIONS = 16
    const val MAX_HEAD_BYTES = 16 * 1024
    const val REQUEST_TIMEOUT_MS = 10_000

    // Small, so little is wasted when the player jumps.
    const val SEND_BUFFER_BYTES = 256 * 1024
    const val END_OF_HEAD = "\r\n\r\n"
  }
}

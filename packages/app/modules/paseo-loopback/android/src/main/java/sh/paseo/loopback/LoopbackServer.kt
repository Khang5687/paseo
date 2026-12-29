package sh.paseo.loopback

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentSkipListSet
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger

/**
 * Listens on 127.0.0.1, on a port the system picks, and hands each connection's request to
 * [onRequest]. Any app on the phone can connect, so this gives nothing away by itself: JavaScript
 * answers only an address that holds the key. [ids] outlives the server, so bytes on their way to
 * a connection of an earlier one never reach a connection of this one.
 */
internal class LoopbackServer(
  private val ids: AtomicInteger,
  private val onRequest: (id: Int, head: String) -> Unit,
) {
  private val listener =
    ServerSocket(0, MAX_CONNECTIONS, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)))
  private val threads = Executors.newCachedThreadPool()
  private val connections = ConcurrentHashMap<Int, Socket>()
  /** Connections whose request has not come in whole yet, oldest first. */
  private val unread = ConcurrentSkipListSet<Int>()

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
    unread.remove(id)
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
        // Another app that asks for nothing must not keep the player out.
        val oldest = unread.pollFirst()
        if (oldest == null) {
          socket.closeQuietly()
          continue
        }
        end(oldest)
      }
      val id = ids.incrementAndGet()
      connections[id] = socket
      unread.add(id)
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
      socket.sendBufferSize = SEND_BUFFER_BYTES
      readHead(socket)
    } catch (_: IOException) {
      null
    }
    if (head != null && unread.remove(id)) onRequest(id, head) else end(id)
  }

  /** The request up to its empty line. A player sends no body. */
  private fun readHead(socket: Socket): String? {
    val input = socket.getInputStream()
    val deadline = System.nanoTime() + REQUEST_TIMEOUT_MS * 1_000_000L
    val head = ByteArrayOutputStream()
    val part = ByteArray(2048)
    while (head.size() < MAX_HEAD_BYTES) {
      // For the whole request: a timeout per read lets one byte now and then hold a place for hours.
      val left = (deadline - System.nanoTime()) / 1_000_000L
      if (left <= 0) return null
      socket.soTimeout = left.toInt()
      val count = input.read(part)
      if (count < 0) return null
      head.write(part, 0, count)
      val text = head.toString(Charsets.ISO_8859_1.name())
      val end = text.indexOf(END_OF_HEAD)
      if (end >= 0) return text.substring(0, end)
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

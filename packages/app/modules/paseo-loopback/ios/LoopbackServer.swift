import Foundation
import Network

/// Listens on 127.0.0.1, on a port the system picks, and hands each connection's request to
/// `onRequest`. Any app on the device can connect, so this gives nothing away by itself:
/// JavaScript answers only an address that holds the key. All state lives on `queue`.
final class LoopbackServer {
  private static let maxConnections = 16
  private static let maxHeadBytes = 16 * 1024
  private static let requestTimeout: TimeInterval = 10
  private static let endOfHead = Data("\r\n\r\n".utf8)

  private let queue = DispatchQueue(label: "sh.paseo.loopback")
  private let onRequest: (Int, String) -> Void
  private var listener: NWListener?
  private var port: NWEndpoint.Port?
  private var starting: [(Result<Int, Error>) -> Void] = []
  private var connections: [Int: NWConnection] = [:]
  /// Connections whose request has not come in whole yet.
  private var unread: Set<Int> = []
  private var nextId = 0

  init(onRequest: @escaping (Int, String) -> Void) {
    self.onRequest = onRequest
  }

  func start(restart: Bool, completion: @escaping (Result<Int, Error>) -> Void) {
    queue.async {
      if !self.starting.isEmpty {
        self.starting.append(completion)
        return
      }
      if !restart, self.listener != nil, let port = self.port {
        completion(.success(Int(port.rawValue)))
        return
      }
      self.starting.append(completion)
      self.closeAll()
      self.listen(on: self.port ?? .any)
    }
  }

  /// Answers when the connection took the bytes: it waits while the player is ahead.
  func send(_ id: Int, _ bytes: Data, completion: @escaping (Bool) -> Void) {
    queue.async {
      guard let connection = self.connections[id] else {
        completion(false)
        return
      }
      connection.send(
        content: bytes,
        completion: .contentProcessed { error in completion(error == nil) }
      )
    }
  }

  func end(_ id: Int) {
    queue.async {
      guard let connection = self.connections.removeValue(forKey: id) else { return }
      connection.send(
        content: nil,
        contentContext: .finalMessage,
        isComplete: true,
        completion: .contentProcessed { _ in connection.cancel() }
      )
    }
  }

  func stop() {
    queue.async {
      self.closeAll()
      self.port = nil
      self.finishStart(.failure(CancellationError()))
    }
  }

  private func closeAll() {
    listener?.stateUpdateHandler = nil
    listener?.newConnectionHandler = nil
    listener?.cancel()
    listener = nil
    connections.values.forEach { $0.cancel() }
    connections.removeAll()
    unread.removeAll()
  }

  private func finishStart(_ result: Result<Int, Error>) {
    let waiting = starting
    starting.removeAll()
    waiting.forEach { $0(result) }
  }

  private func listen(on wanted: NWEndpoint.Port) {
    let parameters = NWParameters.tcp
    parameters.allowLocalEndpointReuse = true
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: wanted)
    do {
      let listener = try NWListener(using: parameters)
      listener.newConnectionHandler = { [weak self] in self?.accept($0) }
      listener.stateUpdateHandler = { [weak self, weak listener] state in
        guard let self, let listener, listener === self.listener else { return }
        switch state {
        case .ready:
          self.port = listener.port
          self.finishStart(.success(Int(listener.port?.rawValue ?? 0)))
        case .failed(let error), .waiting(let error):
          self.closeAll()
          self.port = nil
          // Somebody else has the old port: take a new one, and the player opens a new address.
          if wanted != .any, !self.starting.isEmpty {
            self.listen(on: .any)
          } else {
            self.finishStart(.failure(error))
          }
        default:
          break
        }
      }
      self.listener = listener
      listener.start(queue: queue)
    } catch {
      port = nil
      finishStart(.failure(error))
    }
  }

  private func accept(_ connection: NWConnection) {
    guard connections.count < Self.maxConnections else {
      connection.cancel()
      return
    }
    nextId += 1
    let id = nextId
    connections[id] = connection
    connection.stateUpdateHandler = { [weak self] state in
      if case .failed = state { self?.drop(id) }
    }
    unread.insert(id)
    connection.start(queue: queue)
    readHead(id, connection, Data())
    queue.asyncAfter(deadline: .now() + Self.requestTimeout) { [weak self] in
      guard let self, self.unread.contains(id) else { return }
      self.drop(id)
    }
  }

  private func drop(_ id: Int) {
    unread.remove(id)
    connections.removeValue(forKey: id)?.cancel()
  }

  /// Reads the request up to its empty line. A player sends no body.
  private func readHead(_ id: Int, _ connection: NWConnection, _ read: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: Self.maxHeadBytes) {
      [weak self] data, _, isComplete, error in
      guard let self, self.connections[id] != nil else { return }
      let head = read + (data ?? Data())
      if let end = head.range(of: Self.endOfHead) {
        self.unread.remove(id)
        self.onRequest(id, String(decoding: head[..<end.lowerBound], as: UTF8.self))
      } else if isComplete || error != nil || head.count > Self.maxHeadBytes {
        self.drop(id)
      } else {
        self.readHead(id, connection, head)
      }
    }
  }
}

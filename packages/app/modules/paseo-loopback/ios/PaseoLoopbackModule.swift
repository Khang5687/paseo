import ExpoModulesCore

public final class PaseoLoopbackModule: Module {
  private lazy var server = LoopbackServer { [weak self] id, head in
    self?.sendEvent("onRequest", ["id": id, "head": head])
  }

  public func definition() -> ModuleDefinition {
    Name("PaseoLoopback")

    Events("onRequest")

    AsyncFunction("start") { (restart: Bool, promise: Promise) in
      self.server.start(restart: restart) { result in
        switch result {
        case .success(let port): promise.resolve(port)
        case .failure(let error): promise.reject(error)
        }
      }
    }

    AsyncFunction("send") { (id: Int, bytes: Data, promise: Promise) in
      self.server.send(id, bytes) { promise.resolve($0) }
    }

    Function("end") { (id: Int) in
      self.server.end(id)
    }

    Function("stop") {
      self.server.stop()
    }

    OnDestroy {
      self.server.stop()
    }
  }
}

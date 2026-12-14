import ExpoModulesCore
import UIKit

/// Asks iOS for its short background grace (about 30 seconds) while photos upload, so a send
/// started just before the app leaves the screen can finish. A send that takes longer resumes
/// when the app is back. See docs/send-in-background.md.
public class PaseoSendKeepAliveModule: Module {
  private var task: UIBackgroundTaskIdentifier = .invalid

  public func definition() -> ModuleDefinition {
    Name("PaseoSendKeepAlive")

    Function("start") { (title: String, _: String) -> Bool in
      DispatchQueue.main.async { self.begin(title) }
      return true
    }

    Function("stop") {
      DispatchQueue.main.async { self.end() }
    }
  }

  private func begin(_ title: String) {
    guard task == .invalid else { return }
    task = UIApplication.shared.beginBackgroundTask(withName: title) { [weak self] in
      self?.end()
    }
  }

  private func end() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }
}

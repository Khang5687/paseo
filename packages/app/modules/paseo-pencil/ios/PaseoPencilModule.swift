import ExpoModulesCore
import UIKit

public final class PaseoPencilModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PaseoPencil")
    View(PencilDoubleTapView.self) {
      Events("onPencilDoubleTap")
    }
  }
}

/// Reports an Apple Pencil double-tap while the view is on screen. The tap is not tied to a
/// place, so the view can be zero-sized.
final class PencilDoubleTapView: ExpoView, UIPencilInteractionDelegate {
  let onPencilDoubleTap = EventDispatcher()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    let interaction = UIPencilInteraction()
    interaction.delegate = self
    addInteraction(interaction)
  }

  // iOS 16.4 to 17.4. On 17.5 and later UIKit calls the method below instead.
  func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
    if #available(iOS 17.5, *) { return }
    report()
  }

  @available(iOS 17.5, *)
  func pencilInteraction(
    _ interaction: UIPencilInteraction,
    didReceiveTap tap: UIPencilInteraction.Tap
  ) {
    report()
  }

  private func report() {
    // Settings > Apple Pencil > Double-tap "Off": the person turned the gesture off.
    guard UIPencilInteraction.preferredTapAction != .ignore else { return }
    onPencilDoubleTap([:])
  }
}

import AppKit

let kind = CommandLine.arguments.last ?? ""
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let screen = NSScreen.main!.frame
// Top-left rectangles, as Electron counts them.
let huge = NSRect(x: -20, y: 11, width: 1064, height: 737)
let top = kind == "native-huge" ? huge : kind == "native-same-size" ? NSRect(x: 100, y: 60, width: 800, height: 560) : NSRect(x: 60, y: 32, width: 900, height: 640)
let rect = NSRect(x: top.minX, y: screen.height - top.maxY, width: top.width, height: top.height)
let window = NSWindow(contentRect: rect, styleMask: kind == "native-titled" ? [.titled, .closable] : [.borderless], backing: .buffered, defer: false)
window.setFrame(rect, display: true)
window.isOpaque = true
window.backgroundColor = .systemTeal
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
app.run()

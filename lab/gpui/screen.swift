// Lab tool: watches the screen and presses the mouse, the same way for both apps.
//   swiftc -O screen.swift -o screen
// One command per line on stdin, one JSON line back per command:
//   info | modes | mode <width> <height>   (points; takes the sharpest one)
//   run <quietMs> <maxMs> <name> <x> <y> <w> <h> <action...>
//       records the screen area from just before the action until nothing changed for quietMs.
//       actions: none | click X Y | wheel X Y pixelsPerEvent events intervalMs | open <args for /usr/bin/open...>
//   act <action...>      the action alone
//   shot <file.png>
//   window <pid>         the biggest window of a process
import AppKit
import CoreGraphics
import CoreMedia
import Foundation
import Metal
import ScreenCaptureKit

setvbuf(stdout, nil, _IOLBF, 0)
func reply(_ value: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
}

var timebase = mach_timebase_info_data_t()
mach_timebase_info(&timebase)
func ms(_ ticks: UInt64) -> Double {
  Double(ticks) * Double(timebase.numer) / Double(timebase.denom) / 1e6
}

struct Frame {
  let at: Double
  let width: Int
  let height: Int
  let grey: [UInt8]
}

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
  let lock = NSLock()
  var frames: [Frame] = []
  var recording = false
  var changedAt = 0.0
  var area = CGRect.zero
  var stream: SCStream?
  var failure: String?

  func start() async throws {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first else { throw NSError(domain: "no display", code: 1) }
    let config = SCStreamConfiguration()
    config.width = display.width
    config.height = display.height
    config.minimumFrameInterval = CMTime(value: 1, timescale: 60)
    config.pixelFormat = kCVPixelFormatType_32BGRA
    config.showsCursor = false
    config.queueDepth = 8
    let stream = SCStream(
      filter: SCContentFilter(display: display, excludingWindows: []), configuration: config, delegate: self)
    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "frames", qos: .userInteractive))
    try await stream.startCapture()
    self.stream = stream
  }

  func stop() async {
    try? await stream?.stopCapture()
    stream = nil
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) { failure = "\(error)" }

  func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen,
      let list = CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
      let info = list.first, let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
      let image = buffer.imageBuffer
    else { return }
    let at = (info[.displayTime] as? UInt64).map(ms) ?? ms(mach_absolute_time())
    lock.lock()
    let wanted = recording
    let area = self.area
    lock.unlock()
    if !wanted { return }
    CVPixelBufferLockBaseAddress(image, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    let base = CVPixelBufferGetBaseAddress(image)!.assumingMemoryBound(to: UInt8.self)
    let stride = CVPixelBufferGetBytesPerRow(image)
    let x0 = max(0, Int(area.minX)), y0 = max(0, Int(area.minY))
    let x1 = min(CVPixelBufferGetWidth(image), Int(area.maxX)), y1 = min(CVPixelBufferGetHeight(image), Int(area.maxY))
    // Every second pixel both ways: enough to see text appear.
    let w = max(0, (x1 - x0) / 2), h = max(0, (y1 - y0) / 2)
    var grey = [UInt8](repeating: 0, count: w * h)
    grey.withUnsafeMutableBufferPointer { out in
      for y in 0..<h {
        let row = base + (y0 + y * 2) * stride + x0 * 4
        for x in 0..<w { out[y * w + x] = row[x * 8 + 1] }
      }
    }
    let frame = Frame(at: at, width: w, height: h, grey: grey)
    lock.lock()
    let last = frames.last
    lock.unlock()
    // The screen may send frames in which nothing here moved.
    if let last, last.grey == grey { return }
    // A blinking caret is no reason to wait longer.
    let moved = last.map { difference($0, frame) > 0.0005 } ?? true
    lock.lock()
    frames.append(frame)
    if moved { changedAt = at }
    lock.unlock()
  }
}

/// Share of pixels that differ visibly.
func difference(_ a: Frame, _ b: Frame) -> Double {
  if a.grey.count != b.grey.count || a.grey.isEmpty { return 1 }
  var changed = 0
  a.grey.withUnsafeBufferPointer { p in
    b.grey.withUnsafeBufferPointer { q in
      for i in 0..<p.count where abs(Int(p[i]) - Int(q[i])) > 12 { changed += 1 }
    }
  }
  return Double(changed) / Double(a.grey.count)
}

func save(_ frame: Frame, _ file: String) {
  var grey = frame.grey
  let provider = CGDataProvider(data: Data(bytes: &grey, count: grey.count) as CFData)!
  let image = CGImage(
    width: frame.width, height: frame.height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: frame.width,
    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: [], provider: provider, decode: nil,
    shouldInterpolate: false, intent: .defaultIntent)!
  let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])!
  try? png.write(to: URL(fileURLWithPath: file))
}

func post(_ type: CGEventType, _ point: CGPoint) {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
}

/// Does the action and returns when it was sent.
func act(_ words: [String]) -> Double {
  switch words.first ?? "none" {
  case "click":
    let point = CGPoint(x: Double(words[1])!, y: Double(words[2])!)
    post(.mouseMoved, point)
    usleep(60_000)
    let at = ms(mach_absolute_time())
    post(.leftMouseDown, point)
    usleep(20_000)
    post(.leftMouseUp, point)
    return at
  case "move":
    post(.mouseMoved, CGPoint(x: Double(words[1])!, y: Double(words[2])!))
    return ms(mach_absolute_time())
  case "wheel":
    post(.mouseMoved, CGPoint(x: Double(words[1])!, y: Double(words[2])!))
    usleep(60_000)
    let at = ms(mach_absolute_time())
    let step = Int32(words[3])!, count = Int(words[4])!, interval = Double(words[5])!
    for i in 0..<count {
      let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: step, wheel2: 0, wheel3: 0)!
      event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
      event.post(tap: .cghidEventTap)
      let next = at + Double(i + 1) * interval
      let left = next - ms(mach_absolute_time())
      if left > 0 { usleep(UInt32(left * 1000)) }
    }
    return at
  case "open":
    let at = ms(mach_absolute_time())
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/open")
    process.arguments = Array(words.dropFirst())
    try? process.run()
    return at
  default:
    return ms(mach_absolute_time())
  }
}

func windows() -> [[String: Any]] {
  (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
}

let recorder = Recorder()

func handle(_ words: [String]) async {
  switch words[0] {
  case "info":
    let mode = CGDisplayCopyDisplayMode(CGMainDisplayID())
    let gpu = MTLCreateSystemDefaultDevice()
    var hidIdle = false
    hidIdle = CGPreflightPostEventAccess()
    reply([
      "points": [mode?.width ?? 0, mode?.height ?? 0], "pixels": [mode?.pixelWidth ?? 0, mode?.pixelHeight ?? 0],
      "hz": mode?.refreshRate ?? 0, "gpu": gpu?.name ?? "none", "gpuMemoryMB": (gpu?.recommendedMaxWorkingSetSize ?? 0) / 1_048_576,
      "screenCapture": CGPreflightScreenCaptureAccess(), "postEvents": hidIdle, "accessibility": AXIsProcessTrusted(),
      "windows": windows().map {
        "\($0[kCGWindowOwnerName as String] ?? "") | \($0[kCGWindowName as String] ?? "") | \($0[kCGWindowBounds as String] ?? "")"
      },
    ])
  case "modes":
    let all = CGDisplayCopyAllDisplayModes(CGMainDisplayID(), [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as! [CGDisplayMode]
    reply(["modes": all.map { "\($0.width)x\($0.height) pixels \($0.pixelWidth)x\($0.pixelHeight) \($0.refreshRate)" }])
  case "mode":
    let all = CGDisplayCopyAllDisplayModes(CGMainDisplayID(), [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary) as! [CGDisplayMode]
    let mode = all.filter { $0.width == Int(words[1])! && $0.height == Int(words[2])! }.max { $0.pixelWidth < $1.pixelWidth }
    let status = mode.map { CGDisplaySetDisplayMode(CGMainDisplayID(), $0, nil) }
    try? await Task.sleep(nanoseconds: 3_000_000_000)
    reply(["set": status == .success, "pixels": [mode?.pixelWidth ?? 0, mode?.pixelHeight ?? 0]])
  case "window":
    let pid = Int(words[1])!
    let own = windows().filter { ($0[kCGWindowOwnerPID as String] as? Int) == pid }
      .compactMap { CGRect(dictionaryRepresentation: $0[kCGWindowBounds as String] as! CFDictionary) }
      .max { $0.width * $0.height < $1.width * $1.height }
    reply(own.map { ["x": $0.minX, "y": $0.minY, "w": $0.width, "h": $0.height] } ?? ["none": true])
  case "act":
    reply(["at": act(Array(words.dropFirst()))])
  case "shot":
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    process.arguments = ["-x", "-t", "png", words[1]]
    try? process.run()
    process.waitUntilExit()
    reply(["ok": process.terminationStatus == 0])
  case "run":
    let quiet = Double(words[1])!, most = Double(words[2])!, name = words[3]
    let area = CGRect(x: Double(words[4])!, y: Double(words[5])!, width: Double(words[6])!, height: Double(words[7])!)
    do { try await recorder.start() } catch {
      reply(["error": "\(error)"])
      return
    }
    recorder.lock.lock()
    recorder.frames = []
    recorder.changedAt = 0
    recorder.area = area
    recorder.recording = true
    recorder.lock.unlock()
    try? await Task.sleep(nanoseconds: 300_000_000)
    let at = act(Array(words.dropFirst(8)))
    let actionEnd = ms(mach_absolute_time())
    while true {
      try? await Task.sleep(nanoseconds: 50_000_000)
      let now = ms(mach_absolute_time())
      recorder.lock.lock()
      let last = recorder.changedAt
      recorder.lock.unlock()
      if now - at > most || now - max(last, actionEnd) > quiet { break }
    }
    recorder.lock.lock()
    recorder.recording = false
    let frames = recorder.frames
    recorder.frames = []
    recorder.lock.unlock()
    await recorder.stop()
    guard let final = frames.last else {
      reply(["at": at, "frames": [], "error": recorder.failure ?? "nothing changed"])
      return
    }
    // [ms after the action, share changed since the frame before, share that differs from the last frame]
    var rows: [[Double]] = []
    for (i, frame) in frames.enumerated() {
      let since = i == 0 ? 0 : difference(frames[i - 1], frame)
      rows.append([
        ((frame.at - at) * 10).rounded() / 10, (since * 1e5).rounded() / 1e5, (difference(frame, final) * 1e5).rounded() / 1e5,
      ])
    }
    let after = frames.indices.filter { frames[$0].at > at }
    if name != "-" {
      for limit in [0.02] {
        if let i = after.first(where: { rows[$0][2] <= limit }) { save(frames[i], "\(name)-ready.png") }
      }
      if let first = after.first(where: { rows[$0][1] > 0.02 }) { save(frames[first], "\(name)-first.png") }
      save(final, "\(name)-last.png")
    }
    reply(["at": at, "actionMs": actionEnd - at, "frames": rows])
  default:
    reply(["error": "unknown command \(words[0])"])
  }
}

while let line = readLine() {
  let words = line.split(separator: "\t").map(String.init)
  if words.isEmpty { continue }
  let done = DispatchSemaphore(value: 0)
  Task.detached {
    await handle(words)
    done.signal()
  }
  done.wait()
}

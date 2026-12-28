// Lab tool: chooses a macOS keyboard and presses real keys, so an input method sees them.
//   swiftc -O keys.swift -o keys
//   keys sources [part of the id]     every keyboard this Mac has
//   keys select <id>                  turns it on and chooses it
//   keys current
//   keys type <ms between keys> <text>
//   keys press <key|cmd-key|ctrl-key|cmd-shift-key> ...
// A CGEvent with only a key code goes through the chosen input method, as a hardware key does.
import AppKit
import Carbon

let codes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14,
  "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
  "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "enter": 36, "l": 37, "j": 38, "k": 40, ",": 43, "/": 44,
  "n": 45, "m": 46, ".": 47, "tab": 48, " ": 49, "`": 50, "backspace": 51, "escape": 53, "left": 123, "right": 124,
  "down": 125, "up": 126,
]

func press(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
  for down in [true, false] {
    let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!
    event.flags = flags
    event.post(tap: .cghidEventTap)
    usleep(8_000)
  }
}

func modifier(_ code: CGKeyCode, _ down: Bool, _ flags: CGEventFlags) {
  let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down)!
  event.type = .flagsChanged
  event.flags = flags
  event.post(tap: .cghidEventTap)
  usleep(20_000)
}

func text(_ source: TISInputSource, _ key: CFString) -> String {
  guard let value = TISGetInputSourceProperty(source, key) else { return "" }
  return Unmanaged<CFString>.fromOpaque(value).takeUnretainedValue() as String
}

func sources() -> [TISInputSource] {
  TISCreateInputSourceList(nil, true).takeRetainedValue() as! [TISInputSource]
}

let words = Array(CommandLine.arguments.dropFirst())
switch words.first ?? "" {
case "sources":
  let part = words.count > 1 ? words[1].lowercased() : ""
  for source in sources() {
    let id = text(source, kTISPropertyInputSourceID)
    if part.isEmpty || id.lowercased().contains(part) { print(id, "|", text(source, kTISPropertyLocalizedName)) }
  }
case "select":
  guard let source = sources().first(where: { text($0, kTISPropertyInputSourceID) == words[1] }) else {
    print("no such keyboard: \(words[1])")
    exit(1)
  }
  // An input method has a parent that must be on before its modes can be.
  for parent in sources() where words[1].hasPrefix(text(parent, kTISPropertyInputSourceID) + ".") {
    print("parent", text(parent, kTISPropertyInputSourceID), TISEnableInputSource(parent))
  }
  print("enable", TISEnableInputSource(source), "select", TISSelectInputSource(source))
  RunLoop.current.run(until: Date().addingTimeInterval(1))
  print("now", text(TISCopyCurrentKeyboardInputSource().takeRetainedValue(), kTISPropertyInputSourceID))
case "current":
  print(text(TISCopyCurrentKeyboardInputSource().takeRetainedValue(), kTISPropertyInputSourceID))
case "type":
  for letter in words[2] {
    let upper = letter.isUppercase
    guard let code = codes[letter.lowercased()] else { continue }
    press(code, upper ? .maskShift : [])
    usleep(UInt32(words[1])! * 1000)
  }
case "press":
  for word in words.dropFirst() {
    var flags: CGEventFlags = []
    var key = word
    var held: [CGKeyCode] = []
    for (name, flag, code) in [("cmd-", CGEventFlags.maskCommand, CGKeyCode(55)), ("ctrl-", .maskControl, 59), ("shift-", .maskShift, 56), ("alt-", .maskAlternate, 58)]
    where key.hasPrefix(name) && key.count > name.count {
      flags.insert(flag)
      held.append(code)
      key.removeFirst(name.count)
    }
    // A real arrow key carries these two; without them an input method takes it for something else.
    if ["left", "right", "up", "down"].contains(key) { flags.formUnion([.maskNumericPad, .maskSecondaryFn]) }
    // The held keys go down and up too: the chat switcher acts when Control is let go.
    for code in held { modifier(code, true, flags) }
    press(codes[key]!, flags)
    for code in held { modifier(code, false, []) }
    usleep(80_000)
  }
default:
  print("sources | select | current | type | press")
  exit(1)
}

// A hand-run study of the free-pointer mode (PROTOCOL.md, "Free pointer"): does an application act on events
// posted to its process with CGEventPostToPid, in front or behind another application? Never part of the
// automated tests, never shipped: it types and clicks for real.
//
//   swiftc -O -o /tmp/virtual-input-probe desktop/native/macos-computer-use/probe/virtual-input-probe.swift
//   /tmp/virtual-input-probe list
//   /tmp/virtual-input-probe matrix com.apple.TextEdit
//
// The terminal that runs it needs the Accessibility grant (System Settings › Privacy & Security ›
// Accessibility), or the system drops the events without a word. Before `matrix`, open a window of the
// application with a text field focused (a new TextEdit document, a new note, a Discord message box, the
// address bar of a browser): the probe types "timonprobe" there, then erases it with Backspace.
//
// For each case it prints whether the application took the event (the focused value changed), whether the
// real pointer moved and whether the application in front changed. The person's pointer must not move.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

let windowUnderPointer = CGEventField(rawValue: 91)!
let windowThatCanHandle = CGEventField(rawValue: 92)!

struct Target { let app: NSRunningApplication; let window: Int; let bounds: CGRect }

func fail(_ text: String) -> Never { FileHandle.standardError.write((text + "\n").data(using: .utf8)!); exit(1) }

func frontWindow(of pid: pid_t) -> (Int, CGRect)? {
  let infos = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
  for info in infos where (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid && (info[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 {
    guard let number = (info[kCGWindowNumber as String] as? NSNumber)?.intValue,
          let raw = info[kCGWindowBounds as String] as? NSDictionary, let bounds = CGRect(dictionaryRepresentation: raw) else { continue }
    return (number, bounds)
  }
  return nil
}

func target(_ bundle: String) -> Target {
  guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else { fail("\(bundle) is not running.") }
  guard let (window, bounds) = frontWindow(of: app.processIdentifier) else { fail("\(bundle) has no window on screen.") }
  return Target(app: app, window: window, bounds: bounds)
}

/// The focused element's value length and role: what typing changes. A password field is never read.
func focused(_ pid: pid_t) -> (role: String, length: Int?) {
  let app = AXUIElementCreateApplication(pid)
  var ref: CFTypeRef?
  guard AXUIElementCopyAttributeValue(app, "AXFocusedUIElement" as CFString, &ref) == .success, let ref, CFGetTypeID(ref) == AXUIElementGetTypeID() else { return ("none", nil) }
  let element = ref as! AXUIElement
  var role: CFTypeRef?, subrole: CFTypeRef?, value: CFTypeRef?
  AXUIElementCopyAttributeValue(element, "AXRole" as CFString, &role)
  AXUIElementCopyAttributeValue(element, "AXSubrole" as CFString, &subrole)
  if (subrole as? String) == "AXSecureTextField" { return ("AXSecureTextField", nil) }
  AXUIElementCopyAttributeValue(element, "AXValue" as CFString, &value)
  return ((role as? String) ?? "?", (value as? String)?.count)
}

func pointer() -> CGPoint { CGEvent(source: nil)?.location ?? .zero }
func frontBundle() -> String { NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "?" }

let source = CGEventSource(stateID: .privateState)

func postKey(_ pid: pid_t, code: CGKeyCode) {
  for down in [true, false] { CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)?.postToPid(pid); usleep(3000) }
}

func postText(_ pid: pid_t, _ text: String) {
  for character in text {
    let units = Array(String(character).utf16)
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
      event?.flags = []
      units.withUnsafeBufferPointer { event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
      event?.postToPid(pid)
    }
    usleep(3000)
  }
}

func postClick(_ target: Target, at point: CGPoint) {
  for type in [CGEventType.leftMouseDown, .leftMouseUp] {
    let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: point, mouseButton: .left)
    event?.setIntegerValueField(.mouseEventClickState, value: 1)
    event?.setIntegerValueField(windowUnderPointer, value: Int64(target.window))
    event?.setIntegerValueField(windowThatCanHandle, value: Int64(target.window))
    event?.postToPid(target.app.processIdentifier)
    usleep(20_000)
  }
}

func postScroll(_ target: Target, at point: CGPoint, lines: Int32) {
  let event = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 1, wheel1: lines, wheel2: 0, wheel3: 0)
  event?.location = point
  event?.setIntegerValueField(windowUnderPointer, value: Int64(target.window))
  event?.postToPid(target.app.processIdentifier)
}

/// Puts the application in front, or behind Finder, and waits for the switch.
func place(_ target: Target, front: Bool) {
  if front { target.app.activate(options: []) }
  else { NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first?.activate(options: []) }
  usleep(600_000)
}

func report(_ name: String, took: String, startPointer: CGPoint, startFront: String) {
  let moved = pointer() != startPointer
  let switched = frontBundle() != startFront
  print("\(name.padding(toLength: 28, withPad: " ", startingAt: 0)) took=\(took.padding(toLength: 9, withPad: " ", startingAt: 0)) pointerMoved=\(moved) frontChanged=\(switched)")
}

let args = CommandLine.arguments
if !AXIsProcessTrusted() { fail("This terminal does not hold the Accessibility grant: the system would drop every event.") }
switch args.count > 1 ? args[1] : "" {
case "list":
  for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
    if let bundle = app.bundleIdentifier, frontWindow(of: app.processIdentifier) != nil { print(bundle) }
  }
case "matrix":
  guard args.count > 2 else { fail("usage: virtual-input-probe matrix <bundle id>") }
  let t = target(args[2])
  let pid = t.app.processIdentifier
  print("\(args[2]) window \(t.window) — keep the text field focused, do not touch the mouse")
  for front in [true, false] {
    place(t, front: front)
    print(front ? "— application in front" : "— application behind Finder")
    var start = pointer(), startFront = frontBundle()
    let before = focused(pid)
    postText(pid, "timonprobe")
    usleep(250_000)
    let typed = focused(pid)
    let took: String = before.length == nil || typed.length == nil ? "unknown(\(typed.role))" : (typed.length! - before.length! == 10 ? "yes" : "no")
    report("type unicode", took: took, startPointer: start, startFront: startFront)
    start = pointer(); startFront = frontBundle()
    for _ in 0..<10 { postKey(pid, code: 51) }
    usleep(250_000)
    let erased = focused(pid)
    report("key backspace x10", took: erased.length == nil || typed.length == nil ? "unknown" : (typed.length! - erased.length! == 10 ? "yes" : "no"), startPointer: start, startFront: startFront)
    start = pointer(); startFront = frontBundle()
    let centre = CGPoint(x: t.bounds.midX, y: t.bounds.midY)
    postClick(t, at: centre)
    usleep(250_000)
    // A click shows only on screen: the person reads it (a caret moved, a button pressed), the probe tells whether the app came forward.
    report("click centre (look)", took: "see", startPointer: start, startFront: startFront)
    start = pointer(); startFront = frontBundle()
    postScroll(t, at: centre, lines: -5)
    usleep(250_000)
    report("scroll down 5 (look)", took: "see", startPointer: start, startFront: startFront)
  }
default:
  fail("usage: virtual-input-probe list | matrix <bundle id>")
}

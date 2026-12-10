// Synthetic input through CGEvent: the steps of MAC_INPUT_SCRIPT and the actions of macSteps()
// (desktop/src/computer-use-input.ts), the glide of computer-use-pointer.ts.
import ApplicationServices
import CoreGraphics
import Foundation

enum MouseButton: String {
  case left, right, middle

  var downType: CGEventType { self == .left ? .leftMouseDown : self == .right ? .rightMouseDown : .otherMouseDown }
  var upType: CGEventType { self == .left ? .leftMouseUp : self == .right ? .rightMouseUp : .otherMouseUp }
  var dragType: CGEventType { self == .left ? .leftMouseDragged : self == .right ? .rightMouseDragged : .otherMouseDragged }
  var cgButton: CGMouseButton { self == .left ? .left : self == .right ? .right : .center }
}

enum Step {
  case move(Double, Double)
  case drag(Double, Double)
  case down(MouseButton, Int)
  case up(MouseButton, Int)
  case wheel(dx: Int, dy: Int)
  case key(code: CGKeyCode, flags: CGEventFlags, down: Bool)
  /// A key pressed and released by its virtual code (Enter, Tab).
  case keyCode(CGKeyCode)
  /// Typed as Unicode, whatever the keyboard layout: no key code, no modifier.
  case text(String)
  case sleep(Int)
}

// Bounds: an agent's input is bounded work, whatever the caller sends.
private let maxSteps = 20_000
private let maxSleepMs = 5_000
private let maxTotalSleepMs = 60_000
private let maxTextLength = 100_000

// ── The glide (computer-use-pointer.ts) ────────────────────────────────────

private let glideStepMs = 16.0
private let glideMaxSteps = 60.0
private let glideMinDistance = 3.0
let maxPointerMotionMs = 2000.0

struct Glide {
  var points: [(x: Double, y: Double)] = []
  var stepMs = 0
}

private func easeOut(_ t: Double) -> Double {
  let clamped = min(max(t, 0), 1)
  return 1 - pow(1 - clamped, 3)
}

/// Empty when there is nothing to animate (no duration, or a target next to the start).
func pointerPath(fromX: Double, fromY: Double, toX: Double, toY: Double, durationMs: Double) -> Glide {
  let finite = [fromX, fromY, toX, toY, durationMs].allSatisfy { $0.isFinite }
  if !finite || durationMs <= 0 || hypot(toX - fromX, toY - fromY) < glideMinDistance { return Glide() }
  let duration = min(durationMs, maxPointerMotionMs)
  let steps = min(glideMaxSteps, max(2, Double(jsRound(duration / glideStepMs))))
  var glide = Glide()
  var i = 1.0
  while i < steps {
    let k = easeOut(i / steps)
    glide.points.append((fromX + (toX - fromX) * k, fromY + (toY - fromY) * k))
    i += 1
  }
  glide.stepMs = jsRound(duration / steps)
  return glide
}

// ── Actions → steps ────────────────────────────────────────────────────────

/// Pieces of text are typed; line breaks and tabs are real key presses.
private func textSteps(_ text: String) -> [Step] {
  var steps: [Step] = []
  var pending = ""
  func flush() { if !pending.isEmpty { steps.append(.text(pending)); pending = "" } }
  for character in text {
    switch character {
    case "\t": flush(); steps.append(.keyCode(macKeyCodes["tab"]!))
    case "\n", "\r", "\r\n": flush(); steps.append(.keyCode(macKeyCodes["enter"]!))
    default: pending.append(character)
    }
  }
  flush()
  return steps
}

private func keySteps(_ keys: String) throws -> [Step] {
  let parsed = try parseKeys(keys)
  var held = parsed.modifiers
  let code: CGKeyCode
  if parsed.key.count == 1 {
    // A character goes by the character, through the layout in use.
    guard let resolved = resolveCharacter(parsed.key) else { throw HelperError("invalid_key", "Unsupported key \"\(parsed.key)\".") }
    code = resolved.code
    if resolved.needsShift && !held.contains(.shift) { held.append(.shift) }
  } else {
    guard let named = macKeyCodes[parsed.key] else { throw HelperError("invalid_key", "Unsupported key \"\(parsed.key)\".") }
    code = named
  }
  // A flag alone is not a pressed key: Spotlight and Chromium ignore ⌘A unless ⌘ itself goes down first.
  var steps: [Step] = []
  var flags: CGEventFlags = []
  for modifier in held {
    flags.insert(modifierFlags[modifier]!)
    steps.append(.key(code: modifierKeyCodes[modifier]!, flags: flags, down: true))
  }
  steps.append(.key(code: code, flags: flags, down: true))
  steps.append(.key(code: code, flags: flags, down: false))
  for modifier in held.reversed() {
    flags.remove(modifierFlags[modifier]!)
    steps.append(.key(code: modifierKeyCodes[modifier]!, flags: flags, down: false))
  }
  return steps
}

/// The steps of one action, from a JSON object `{ kind, … }` (see PROTOCOL.md). `motion` is the glide
/// of a move or a click: where the pointer is now and how long it takes to reach the target.
func stepsOf(action: JSON, motion: JSON?) throws -> [Step] {
  let kind = try action.string("kind")
  var steps: [Step] = []
  if let motion, kind == "move" || kind == "click" {
    let glide = pointerPath(
      fromX: try motion.number("fromX"), fromY: try motion.number("fromY"),
      toX: try action.number("x"), toY: try action.number("y"), durationMs: try motion.number("durationMs"))
    for point in glide.points { steps += [.move(point.x, point.y), .sleep(glide.stepMs)] }
  }
  switch kind {
  case "move":
    steps.append(.move(try action.number("x"), try action.number("y")))
  case "click":
    let x = try action.number("x"), y = try action.number("y")
    guard let button = MouseButton(rawValue: (action["button"] as? String) ?? "left") else { throw HelperError("invalid_args", "\"button\" must be left, right or middle.") }
    let count = try action.integer("count", default: 1)
    guard count == 1 || count == 2 else { throw HelperError("invalid_args", "\"count\" must be 1 or 2.") }
    steps.append(.move(x, y))
    for n in 1...count {
      steps += [.down(button, n), .up(button, n)]
      if n < count { steps.append(.sleep(40)) }
    }
  case "drag":
    let fromX = try action.number("fromX"), fromY = try action.number("fromY")
    let toX = try action.number("toX"), toY = try action.number("toY")
    steps += [.move(fromX, fromY), .down(.left, 1), .sleep(60)]
    for i in 1...8 {
      steps += [.drag(fromX + (toX - fromX) * Double(i) / 8, fromY + (toY - fromY) * Double(i) / 8), .sleep(15)]
    }
    steps.append(.up(.left, 1))
  case "type":
    let text = try action.string("text")
    if text.utf16.count > maxTextLength { throw HelperError("invalid_args", "\"text\" is longer than \(maxTextLength) characters.") }
    steps += textSteps(text)
  case "key":
    steps += try keySteps(try action.string("keys"))
  case "scroll":
    // DOM convention (positive = down) in, wheel convention (positive = up) out.
    steps += [
      .move(try action.number("x"), try action.number("y")),
      .wheel(dx: -jsRound(try action.number("deltaX", default: 0)), dy: -jsRound(try action.number("deltaY", default: 0))),
    ]
  default:
    throw HelperError("invalid_args", "Unknown input kind \"\(kind.prefix(20))\".")
  }
  return steps
}

/// The raw steps of the JXA script, one JSON object each: `{t: "move"|"drag", x, y}`, `{t: "down"|"up", b, n}`,
/// `{t: "wheel", dx, dy}`, `{t: "key", code, flags, down}`, `{t: "keycode", code}`, `{t: "text", s}`, `{t: "sleep", ms}`.
func stepsOf(raw: [Any]) throws -> [Step] {
  if raw.count > maxSteps { throw HelperError("invalid_args", "Too many steps.") }
  var steps: [Step] = []
  for item in raw {
    guard let step = item as? JSON else { throw HelperError("invalid_args", "A step must be an object.") }
    switch try step.string("t") {
    case "move": steps.append(.move(try step.number("x"), try step.number("y")))
    case "drag": steps.append(.drag(try step.number("x"), try step.number("y")))
    case "down", "up":
      guard let button = MouseButton(rawValue: try step.string("b")) else { throw HelperError("invalid_args", "\"b\" must be left, right or middle.") }
      let n = try step.integer("n", default: 0)
      steps.append(try step.string("t") == "down" ? .down(button, n) : .up(button, n))
    case "wheel": steps.append(.wheel(dx: try step.integer("dx"), dy: try step.integer("dy")))
    case "key":
      let code = try step.number("code"), flags = try step.number("flags")
      guard code >= 0, code < 256, flags >= 0, flags < 4_294_967_296 else { throw HelperError("invalid_args", "A key step is out of range.") }
      steps.append(.key(code: CGKeyCode(code), flags: CGEventFlags(rawValue: UInt64(flags)), down: (step["down"] as? Bool) ?? true))
    case "keycode":
      let code = try step.number("code")
      guard code >= 0, code < 256 else { throw HelperError("invalid_args", "A key code is out of range.") }
      steps.append(.keyCode(CGKeyCode(code)))
    case "text":
      let s = try step.string("s")
      if s.utf16.count > maxTextLength { throw HelperError("invalid_args", "\"s\" is too long.") }
      steps.append(.text(s))
    case "sleep": steps.append(.sleep(try step.integer("ms")))
    default: throw HelperError("invalid_args", "Unknown step type.")
    }
  }
  return steps
}

// ── Execution ──────────────────────────────────────────────────────────────

/**
 * Where the events of the free-pointer mode go: one process and one of its windows, through
 * `CGEventPostToPid`. They never pass through the system's event stream, so the real pointer does not move
 * and the person's keyboard focus stays where it is. Whether the application acts on them is its own
 * choice (PROTOCOL.md, "Free pointer").
 */
struct VirtualTarget {
  var pid: pid_t
  var window: Int
}

/// `target: {"windowId": "<pid>:<CGWindowID>"}`: the window must exist.
func parseTarget(_ args: JSON) throws -> VirtualTarget? {
  guard let raw = args["target"] else { return nil }
  guard let target = raw as? JSON else { throw HelperError("invalid_args", "\"target\" must be an object {windowId}.") }
  let (pid, number) = try parseWindowId(try target.string("windowId"))
  guard windowInfos(.optionAll).contains(where: { ownerPid($0) == pid && intOf($0[kCGWindowNumber as String]) == number }) else {
    throw HelperError("window_not_found", "No open window has this id.")
  }
  return VirtualTarget(pid: pid_t(pid), window: number)
}

/// The two fields a mouse event names its window with; set for an event posted to a process, which the
/// window server never routed.
private let windowUnderPointerField = CGEventField(rawValue: 91)!
private let windowThatCanHandleField = CGEventField(rawValue: 92)!

private struct Poster {
  let target: VirtualTarget?
  /// A private source for a target: the modifiers the person holds on their own keyboard do not leak in.
  let source: CGEventSource?

  init(target: VirtualTarget?) {
    self.target = target
    source = target == nil ? nil : CGEventSource(stateID: .privateState)
  }

  func post(_ event: CGEvent?) {
    guard let event else { return }
    if let target { event.postToPid(target.pid) } else { event.post(tap: .cghidEventTap) }
  }

  func mouse(_ type: CGEventType, _ x: Double, _ y: Double, _ button: CGMouseButton, clickState: Int) {
    let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: button)
    if clickState != 0 { event?.setIntegerValueField(.mouseEventClickState, value: Int64(clickState)) }
    if let target {
      event?.setIntegerValueField(windowUnderPointerField, value: Int64(target.window))
      event?.setIntegerValueField(windowThatCanHandleField, value: Int64(target.window))
    }
    post(event)
  }

  func wheel(dx: Int, dy: Int, x: Double, y: Double) {
    let event = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: Int32(clamping: dy), wheel2: Int32(clamping: dx), wheel3: 0)
    // Posted to a process, the wheel names where it turns: the system would otherwise take the real pointer.
    if let target {
      event?.location = CGPoint(x: x, y: y)
      event?.setIntegerValueField(windowUnderPointerField, value: Int64(target.window))
      event?.setIntegerValueField(windowThatCanHandleField, value: Int64(target.window))
    }
    post(event)
  }

  func key(_ code: CGKeyCode, _ down: Bool, flags: CGEventFlags) {
    let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
    event?.flags = flags
    post(event)
  }

  func text(_ text: String) {
    for character in text {
      let units = Array(String(character).utf16)
      for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
        // Explicitly no flags: a modifier still held by the person must not turn the text into shortcuts.
        event?.flags = []
        units.withUnsafeBufferPointer { event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
        post(event)
      }
      usleep(2000)
    }
  }
}

private func pause(_ ms: Int) { if ms > 0 { usleep(UInt32(min(ms, maxSleepMs)) * 1000) } }

/// One input command at a time, so two clients never interleave their events.
private let inputLock = NSLock()

func run(steps: [Step], target: VirtualTarget? = nil) throws {
  let totalSleep = steps.reduce(0) { total, step in if case .sleep(let ms) = step { return total + min(max(ms, 0), maxSleepMs) } else { return total } }
  if totalSleep > maxTotalSleepMs { throw HelperError("invalid_args", "The steps sleep for too long.") }
  inputLock.lock()
  defer { inputLock.unlock() }
  let poster = Poster(target: target)
  var x = 0.0, y = 0.0
  for step in steps {
    switch step {
    case .move(let toX, let toY): x = toX; y = toY; poster.mouse(.mouseMoved, x, y, .left, clickState: 0)
    case .drag(let toX, let toY): x = toX; y = toY; poster.mouse(.leftMouseDragged, x, y, .left, clickState: 0)
    case .down(let button, let n): poster.mouse(button.downType, x, y, button.cgButton, clickState: n)
    case .up(let button, let n): poster.mouse(button.upType, x, y, button.cgButton, clickState: n)
    case .wheel(let dx, let dy): poster.wheel(dx: dx, dy: dy, x: x, y: y)
    case .key(let code, let flags, let down): poster.key(code, down, flags: flags)
    case .keyCode(let code): poster.key(code, true, flags: []); poster.key(code, false, flags: [])
    case .text(let text): poster.text(text)
    case .sleep(let ms): pause(ms)
    }
  }
}

// ── Did the application take it? ───────────────────────────────────────────

/// How long the application gets to show what it did before the second look.
private let effectSettleMs = 180
/// A cell of the window's fingerprint that moved by this much on a 0 to 255 scale is a visible change.
private let effectCellTolerance = 8

/// What the effect check compares: the focused element's value (never a password field's) and a coarse
/// picture of the window. Either may be missing. Both stay in this process: never logged, never answered.
private struct Look {
  var value: String?
  var print: [UInt8]?
}

private func look(_ target: VirtualTarget) -> Look {
  var out = Look()
  let app = axApp(target.pid)
  if let focused = axGet(app, "AXFocusedUIElement"), CFGetTypeID(focused) == AXUIElementGetTypeID() {
    let element = focused as! AXUIElement
    if axText(element, "AXSubrole") != "AXSecureTextField" { out.value = axGet(element, "AXValue") as? String }
  }
  out.print = try? captureFingerprint(windowId: "\(target.pid):\(target.window)", hidden: Exclusions(), windowOnly: true)
  return out
}

/// `changed` when the value or the picture moved, `unchanged` when what could be compared did not, `unknown`
/// when nothing could be read (no grant, no focused element, a window that cannot be captured).
private func effect(before: Look, after: Look) -> String {
  var compared = false
  if let a = before.value, let b = after.value {
    if a != b { return "changed" }
    compared = true
  }
  if let a = before.print, let b = after.print {
    if a.count != b.count { return "changed" }
    for i in 0..<a.count where abs(Int(a[i]) - Int(b[i])) >= effectCellTolerance { return "changed" }
    compared = true
  }
  return compared ? "unchanged" : "unknown"
}

/// `input`: a high-level `action` (with an optional `motion`) or the raw `steps`. Returns the number of steps run.
/// With `target`, the events go to that window's process only (`motion` is ignored: there is no pointer to glide);
/// with `verify` as well, the answer says whether the window or its focused value changed (`effect`).
func handleInput(_ args: JSON) throws -> JSON {
  let target = try parseTarget(args)
  let steps: [Step]
  if let action = args.object("action") {
    steps = try stepsOf(action: action, motion: target == nil ? args.object("motion") : nil)
    log("input kind=\((action["kind"] as? String) ?? "?") steps=\(steps.count)" + ((action["text"] as? String).map { " length=\($0.count)" } ?? "") + (target == nil ? "" : " target"))
  } else if let raw = args["steps"] as? [Any] {
    steps = try stepsOf(raw: raw)
    log("input raw steps=\(steps.count)" + (target == nil ? "" : " target"))
  } else {
    throw HelperError("invalid_args", "\"input\" needs an \"action\" or \"steps\".")
  }
  // Checked after the arguments, so a bad request is named as such; without the Accessibility grant the
  // system drops posted events without a word.
  guard Permissions.accessibilityTrusted() else { throw HelperError("accessibility_denied", "Accessibility is not granted to Timon Computer Use.") }
  let verify = target != nil && ((args["verify"] as? Bool) ?? false)
  let before = verify ? look(target!) : nil
  try run(steps: steps, target: target)
  var out: JSON = ["steps": steps.count]
  if let before, let target {
    pause(effectSettleMs)
    let result = effect(before: before, after: look(target))
    log("input effect=\(result)")
    out["effect"] = result
  }
  return out
}

// The window system: MAC_FOREGROUND_SCRIPT, MAC_LIST_SCRIPT, MAC_WINDOW_AT_SCRIPT, MAC_FOCUS_SCRIPT and
// MAC_PICK_WINDOW_JS of desktop/src/computer-use-windows.ts, with the same outputs. No Apple Events
// (no Automation grant): the window server, AppKit and the Accessibility API only. Window ids are
// `<unix pid>:<CGWindowID>`.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

private let maxWindows = 60
/// A busy application must not hold a connection for the 6 s default of the Accessibility API.
private let axTimeout: Float = 2

// ── Accessibility helpers ──────────────────────────────────────────────────

struct Box {
  var x: Double, y: Double, w: Double, h: Double

  func same(as other: Box?) -> Bool {
    guard let other else { return false }
    return abs(x - other.x) <= 2 && abs(y - other.y) <= 2 && abs(w - other.w) <= 2 && abs(h - other.h) <= 2
  }
}

func axApp(_ pid: pid_t) -> AXUIElement {
  let element = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(element, axTimeout)
  return element
}

func axGet(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var ref: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, name as CFString, &ref) == .success else { return nil }
  return ref
}

func axText(_ element: AXUIElement, _ name: String) -> String {
  (axGet(element, name) as? String) ?? ""
}

func axBox(_ element: AXUIElement) -> Box? {
  guard let position = axGet(element, "AXPosition"), let size = axGet(element, "AXSize"),
        CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
  var point = CGPoint.zero, extent = CGSize.zero
  guard AXValueGetValue(position as! AXValue, .cgPoint, &point), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
  return Box(x: Double(point.x), y: Double(point.y), w: Double(extent.width), h: Double(extent.height))
}

func axWindows(_ app: AXUIElement) -> [AXUIElement] {
  (axGet(app, "AXWindows") as? [AXUIElement]) ?? []
}

// ── Window server ──────────────────────────────────────────────────────────

func windowInfos(_ option: CGWindowListOption) -> [JSON] {
  (CGWindowListCopyWindowInfo(option, kCGNullWindowID) as? [JSON]) ?? []
}

func intOf(_ value: Any?) -> Int? { (value as? NSNumber)?.intValue }

func boxOf(_ info: JSON) -> Box? {
  guard let dictionary = info[kCGWindowBounds as String] as? NSDictionary, let rect = CGRect(dictionaryRepresentation: dictionary as CFDictionary) else { return nil }
  return Box(x: Double(rect.origin.x), y: Double(rect.origin.y), w: Double(rect.size.width), h: Double(rect.size.height))
}

func ownerPid(_ info: JSON) -> Int { intOf(info[kCGWindowOwnerPID as String]) ?? -1 }
func layer(_ info: JSON) -> Int { intOf(info[kCGWindowLayer as String]) ?? 0 }
func windowName(_ info: JSON) -> String { (info[kCGWindowName as String] as? String) ?? "" }

/// The Accessibility window for a CGWindowNumber. The window server tells which windows of the
/// application float (a layer above 0: banners, tooltips, palettes); those are never a target. The wanted
/// window is found by its bounds, then its title; without a match the focused window, the main window and
/// only then the first one are used.
func pickWindow(app: AXUIElement, pid: Int, number: Int) -> AXUIElement? {
  let infos = windowInfos(.optionAll)
  let floating = infos.filter { ownerPid($0) == pid && layer($0) != 0 }.map(boxOf)
  let targets = axWindows(app).filter { window in
    let box = axBox(window)
    return !floating.contains { $0?.same(as: box) == true }
  }
  if targets.isEmpty { return nil }
  if let mine = infos.first(where: { intOf($0[kCGWindowNumber as String]) == number }) {
    if let wanted = boxOf(mine), let byBox = targets.first(where: { axBox($0)?.same(as: wanted) == true }) { return byBox }
    let name = windowName(mine)
    if !name.isEmpty, let byTitle = targets.first(where: { axText($0, "AXTitle") == name }) { return byTitle }
  }
  func sameAs(_ candidate: Any?) -> AXUIElement? {
    guard let candidate, CFGetTypeID(candidate as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
    let element = candidate as! AXUIElement
    let box = axBox(element), title = axText(element, "AXTitle")
    return targets.first { axBox($0)?.same(as: box) == true && axText($0, "AXTitle") == title }
  }
  return sameAs(axGet(app, "AXFocusedWindow")) ?? sameAs(axGet(app, "AXMainWindow")) ?? targets.first
}

func parseId(_ args: JSON, key: String = "id") throws -> (pid: Int, number: Int) {
  try parseWindowId(try args.string(key))
}

/// `<pid>:<window number>`. Bounded so that `pid_t(pid)` and `CGWindowID(number)` can never trap.
func parseWindowId(_ id: String) throws -> (pid: Int, number: Int) {
  let parts = id.split(separator: ":", omittingEmptySubsequences: false)
  guard parts.count == 2, let pid = Int(parts[0]), let number = Int(parts[1]), pid > 0, pid <= Int(Int32.max), number >= 0, number <= Int(UInt32.max) else {
    throw HelperError("invalid_args", "\"id\" must be \"<pid>:<window number>\".")
  }
  return (pid, number)
}

// ── Commands ───────────────────────────────────────────────────────────────

/// The application in front: `{ bundle, name, exe, title, pid }`. The title of its focused window comes
/// from the Accessibility API: the window server only gives titles under Screen Recording, and a
/// browser's AXTitle is its page's title.
func handleForeground() throws -> JSON {
  let front: (bundle: String, name: String, exe: String, pid: Int)? = onMain {
    guard let app = NSWorkspace.shared.frontmostApplication else { return nil }
    return (app.bundleIdentifier ?? "", app.localizedName ?? "", app.executableURL?.lastPathComponent ?? "", Int(app.processIdentifier))
  }
  guard let front else { throw HelperError("no_foreground", "No application is in front.") }
  var title = ""
  if AXIsProcessTrusted(), let window = axGet(axApp(pid_t(front.pid)), "AXFocusedWindow"), CFGetTypeID(window) == AXUIElementGetTypeID() {
    title = axText(window as! AXUIElement, "AXTitle")
  }
  return ["bundle": front.bundle, "name": front.name, "exe": front.exe, "title": title, "pid": front.pid]
}

/// The open windows, front to back: `[{ id, title, app, bundle, focused, bounds: {x,y,width,height}|null, pid }]`.
func handleListWindows() -> JSON {
  // On-screen first; some systems report none there for a window another Space or a runner shows.
  var infos = windowInfos([.optionOnScreenOnly, .excludeDesktopElements])
  if !infos.contains(where: { layer($0) == 0 }) { infos = windowInfos(.optionAll) }
  let frontPid: Int = onMain { Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1) }
  var out: [JSON] = []
  var frontSeen = false
  for info in infos {
    if layer(info) != 0 { continue }
    let pid = ownerPid(info)
    let bundle = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier ?? ""
    // The list is ordered front to back: the first window of the front application is the focused one.
    let focused = pid == frontPid && !frontSeen
    if focused { frontSeen = true }
    var bounds: Any = NSNull()
    if let box = boxOf(info) { bounds = ["x": box.x, "y": box.y, "width": box.w, "height": box.h] }
    out.append([
      "id": "\(pid):\(intOf(info[kCGWindowNumber as String]) ?? 0)", "title": windowName(info),
      "app": (info[kCGWindowOwnerName as String] as? String) ?? "", "bundle": bundle, "focused": focused, "bounds": bounds, "pid": pid,
    ])
    if out.count >= maxWindows { break }
  }
  return ["windows": out]
}

/// The window a click at a point reaches: `{ title, pid? }`. The window server lists the on-screen
/// windows front to back; those above the normal level (menu bar, Dock, Timon's click-through sheet) are
/// skipped. The title is the window's AXTitle, the window server's name otherwise.
func handleWindowAt(_ args: JSON) throws -> JSON {
  let x = try args.number("x"), y = try args.number("y")
  for info in windowInfos([.optionOnScreenOnly, .excludeDesktopElements]) {
    if layer(info) != 0 || (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue == 0 { continue }
    guard let box = boxOf(info), x >= box.x, y >= box.y, x < box.x + box.w, y < box.y + box.h else { continue }
    var title = ""
    if AXIsProcessTrusted() {
      for window in axWindows(axApp(pid_t(ownerPid(info)))) where title.isEmpty && axBox(window)?.same(as: box) == true {
        title = axText(window, "AXTitle")
      }
    }
    return ["title": title.isEmpty ? windowName(info) : title, "pid": ownerPid(info)]
  }
  return ["title": ""]
}

/// Brings a window forward: `{ state: "gone" | "activated" | "raised" }`. "gone" is the only failure.
func handleFocusWindow(_ args: JSON) throws -> JSON {
  let (pid, number) = try parseId(args)
  let state: String = onMain {
    guard let app = NSRunningApplication(processIdentifier: pid_t(pid)) else { return "gone" }
    app.activate(options: [.activateIgnoringOtherApps])
    return "activated"
  }
  if state == "gone" { return ["state": state] }
  guard AXIsProcessTrusted(), let window = pickWindow(app: axApp(pid_t(pid)), pid: pid, number: number) else { return ["state": "activated"] }
  AXUIElementPerformAction(window, "AXRaise" as CFString)
  return ["state": "raised"]
}

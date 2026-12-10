// The accessibility tree and its actions: the MAC_A11Y_SCRIPT of desktop/src/computer-use-a11y-darwin.ts,
// live through the AXUIElement API, with the same nodes, the same index paths and the same action list.
// A node's `role` and `sub` are the raw AX ones: the contract's roles are mapped on the Node side
// (`macRole`), in one place. Nothing read from a window is logged, and the value written by set_value
// only ever appears as its length.
import AppKit
import ApplicationServices
import Foundation

/// The reading stops here and answers what it has: a window that big is read through a query or a smaller window.
private let treeDeadline = 6.0
private let defaultMaxDepth = 15
private let defaultMaxNodes = 400
/// The limits of a complete reading: the one the cache keeps, and every request is a cut of.
let hardMaxDepth = 15, hardMaxNodes = 1500
private let maxValueLength = 2000
private let maxPathSteps = 15

let a11yActions = ["press", "focus", "set_value", "select", "expand", "collapse", "show_menu", "scroll_into_view"]

// ── Applications that build their tree only when asked ─────────────────────

private let primedLock = NSLock()
private var primed = Set<pid_t>()
private var chromiumKnown: [pid_t: Bool] = [:]

/// Electron and Chromium (and the browsers built on it) only build their tree when an assistive client
/// says it is there. AXManualAccessibility is what Electron documents; AXEnhancedUserInterface is what
/// Chromium itself listens to. The second is left alone for other applications: some of them change
/// how they animate or tile their windows when it is on.
private func isChromiumBased(_ pid: pid_t) -> Bool {
  primedLock.lock()
  defer { primedLock.unlock() }
  if let known = chromiumKnown[pid] { return known }
  var found = false
  if let url = NSRunningApplication(processIdentifier: pid)?.bundleURL {
    let frameworks = url.appendingPathComponent("Contents/Frameworks", isDirectory: true)
    let names = (try? FileManager.default.contentsOfDirectory(atPath: frameworks.path)) ?? []
    found = names.contains { name in
      ["Electron Framework", "Chromium Embedded Framework", "Chromium Framework", "Google Chrome Framework", "Microsoft Edge Framework", "Brave Browser Framework"]
        .contains { name.hasPrefix($0) }
    }
  }
  chromiumKnown[pid] = found
  return found
}

private func preparedApp(_ pid: pid_t) -> AXUIElement {
  let app = axApp(pid)
  AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  if isChromiumBased(pid) { AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue) }
  primedLock.lock()
  let first = primed.insert(pid).inserted
  primedLock.unlock()
  // The tree is built after the request: the first read of an application would see almost nothing.
  if first { usleep(300_000) }
  return app
}

// ── Reading an element ─────────────────────────────────────────────────────

private func axString(_ element: AXUIElement, _ name: String) -> String {
  guard let ref = axGet(element, name) else { return "" }
  if let text = ref as? String { return text }
  if let number = ref as? NSNumber {
    if CFGetTypeID(number) == CFBooleanGetTypeID() { return number.boolValue ? "true" : "false" }
    return number.stringValue
  }
  return ""
}

private func axBool(_ element: AXUIElement, _ name: String) -> Bool? {
  guard let number = axGet(element, name) as? NSNumber else { return nil }
  return number.boolValue
}

private func settable(_ element: AXUIElement, _ name: String) -> Bool {
  var result = DarwinBoolean(false)
  return AXUIElementIsAttributeSettable(element, name as CFString, &result) == .success && result.boolValue
}

private func children(_ element: AXUIElement) -> [AXUIElement] {
  (axGet(element, "AXChildren") as? [AXUIElement]) ?? []
}

private func actionNames(_ element: AXUIElement) -> [String] {
  var names: CFArray?
  guard AXUIElementCopyActionNames(element, &names) == .success, let list = names as? [String] else { return [] }
  return list
}

private let textualRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSlider", "AXStaticText", "AXCheckBox", "AXRadioButton", "AXPopUpButton"]

/// The actions of the contract an element accepts, in the order of the JXA script.
private func possibleActions(_ element: AXUIElement, role: String) -> [String] {
  let names = actionNames(element)
  var actions: [String] = []
  if names.contains("AXPress") { actions.append("press") }
  if names.contains("AXShowMenu") { actions.append("show_menu") }
  if names.contains("AXScrollToVisible") { actions.append("scroll_into_view") }
  if settable(element, "AXFocused") { actions.append("focus") }
  if textualRoles.contains(role) && role != "AXStaticText" && settable(element, "AXValue") { actions.append("set_value") }
  if axGet(element, "AXExpanded") != nil { actions.append("expand"); actions.append("collapse") }
  if settable(element, "AXSelected") { actions.append("select") }
  return actions
}

private func describe(_ element: AXUIElement, path: String, windowId: String) -> JSON {
  let role = axString(element, "AXRole")
  var name = axString(element, "AXTitle")
  if name.isEmpty { name = axString(element, "AXDescription") }
  if name.isEmpty { name = axString(element, "AXPlaceholderValue") }
  if name.isEmpty && role != "AXStaticText" { name = axString(element, "AXLabel") }
  let sub = axString(element, "AXSubrole")
  // A password field is named, never read: its value does not leave the helper, even as bullets.
  let value = textualRoles.contains(role) && sub != "AXSecureTextField" ? axString(element, "AXValue") : ""
  var node: JSON = [
    "id": "\(windowId)#\(path)", "path": path, "role": role, "sub": sub, "name": name, "value": value,
    "enabled": axBool(element, "AXEnabled") ?? true, "actions": possibleActions(element, role: role),
  ]
  if axBool(element, "AXFocused") == true { node["focused"] = true }
  if let box = axBox(element) { node["bounds"] = ["x": box.x, "y": box.y, "width": box.w, "height": box.h] }
  return node
}

// ── Commands ───────────────────────────────────────────────────────────────

/// Keeps the nodes whose name, value or role contains the query, and all their ancestors (filterByQuery).
private func filtered(_ nodes: [JSON], query: String) -> [JSON] {
  var keep = Set<String>()
  for node in nodes {
    let haystack = ["name", "value", "role"].map { ((node[$0] as? String) ?? "").lowercased() }
    guard haystack.contains(where: { $0.contains(query) }), var path = node["path"] as? String else { continue }
    while true {
      keep.insert(path)
      guard let dot = path.lastIndex(of: ".") else { break }
      path = String(path[path.startIndex..<dot])
    }
  }
  return nodes.filter { keep.contains(($0["path"] as? String) ?? "") }
}

/// `a11y_tree`: `{ windowId, maxDepth?, maxNodes?, query? }` → `{ windowId, truncated, timedOut?, nodes }`.
/// Nodes come parents first; a node's path is the dot-joined index path from the window ("0", "0.1", "0.1.0").
func handleA11yTree(_ args: JSON) throws -> JSON {
  guard AXIsProcessTrusted() else { throw HelperError("accessibility_denied", "Accessibility is not granted to Timon Computer Use.") }
  let windowId = try args.string("windowId")
  let (pid, number) = try parseWindowId(windowId)
  let maxDepth = try args.clampedInteger("maxDepth", default: defaultMaxDepth, 1...hardMaxDepth)
  let maxNodes = try args.clampedInteger("maxNodes", default: defaultMaxNodes, 1...hardMaxNodes)
  let query = ((args["query"] as? String) ?? "").trimmingCharacters(in: .whitespaces).lowercased()
  guard query.count <= 200 else { throw HelperError("invalid_args", "\"query\" is too long.") }
  // A query is applied to the whole tree: the nodes it keeps are counted against maxNodes afterwards.
  let readLimit = query.isEmpty ? maxNodes : hardMaxNodes
  let started = Date()

  var read: TreeRead
  var source = "cache"
  if let cached = TreeCache.shared.lookup(windowId) {
    read = cached.cut(maxDepth: maxDepth)
  } else {
    source = "read"
    let generation = TreeCache.shared.generation
    read = try readTree(windowId: windowId, pid: pid, number: number, maxDepth: maxDepth, readLimit: readLimit)
    // Only a complete reading is kept: a smaller one would answer a later, larger request short.
    if maxDepth == hardMaxDepth && readLimit == hardMaxNodes { TreeCache.shared.store(windowId, pid: pid_t(pid), read, generation: generation) }
  }
  var nodes = read.nodes
  var truncated = read.truncated
  if !query.isEmpty { nodes = filtered(nodes, query: query) }
  if nodes.count > maxNodes { nodes = Array(nodes.prefix(maxNodes)); truncated = true }
  log("a11y_tree nodes=\(nodes.count) truncated=\(truncated) source=\(source) ms=\(Int(Date().timeIntervalSince(started) * 1000))")
  var result: JSON = ["windowId": windowId, "truncated": truncated, "nodes": nodes]
  if read.timedOut { result["timedOut"] = true }
  return result
}

/// What one reading of a window gave: the nodes parents first, and whether a limit or the deadline cut it.
struct TreeRead {
  var nodes: [JSON]
  var truncated: Bool
  var timedOut: Bool

  /// The same reading with a lower depth limit, as if it had been read with it: a node of depth `d` is kept
  /// when `d < maxDepth`, and a deeper one means the shallower reading would have been cut there.
  func cut(maxDepth: Int) -> TreeRead {
    var kept: [JSON] = []
    var cutHere = truncated
    for node in nodes {
      let depth = ((node["path"] as? String) ?? "").split(separator: ".").count - 1
      if depth < maxDepth { kept.append(node) } else { cutHere = true }
    }
    return TreeRead(nodes: kept, truncated: cutHere, timedOut: timedOut)
  }
}

/// Reads the tree of window `<pid>:<number>`, parents first, up to `maxDepth` and `readLimit` nodes or the deadline.
func readTree(windowId: String, pid: Int, number: Int, maxDepth: Int, readLimit: Int) throws -> TreeRead {
  guard let window = pickWindow(app: preparedApp(pid_t(pid)), pid: pid, number: number) else {
    throw HelperError("a11y_element_stale", "That window is gone.")
  }
  var nodes: [JSON] = []
  var truncated = false, timedOut = false
  let started = Date()
  func visit(_ element: AXUIElement, path: String, depth: Int) {
    if nodes.count >= readLimit { truncated = true; return }
    if Date().timeIntervalSince(started) > treeDeadline { truncated = true; timedOut = true; return }
    nodes.append(describe(element, path: path, windowId: windowId))
    let kids = children(element)
    if depth + 1 >= maxDepth { if !kids.isEmpty { truncated = true }; return }
    for (index, kid) in kids.enumerated() { visit(kid, path: "\(path).\(index)", depth: depth + 1) }
  }
  visit(window, path: "0", depth: 0)
  // Nothing but the root read before the deadline: an answer would only look like an empty window.
  if timedOut && nodes.count < 2 {
    throw HelperError("a11y_tree_too_large", "The accessibility tree of this window is too large to read in time.")
  }
  return TreeRead(nodes: nodes, truncated: truncated, timedOut: timedOut)
}

/// An element id is `<window id>#<index path>`: the window as in list_windows, then at most 15 indexes.
private func parseElementId(_ id: String) throws -> (windowId: String, pid: Int, number: Int, steps: [Int]) {
  let bad = HelperError("invalid_args", "\"id\" must be an element id returned by a11y_tree.")
  let halves = id.split(separator: "#", omittingEmptySubsequences: false)
  guard halves.count == 2 else { throw bad }
  let (pid, number) = try parseWindowId(String(halves[0]))
  let parts = halves[1].split(separator: ".", omittingEmptySubsequences: false)
  guard parts.first == "0", parts.count <= maxPathSteps else { throw bad }
  var steps: [Int] = []
  for part in parts.dropFirst() {
    guard part.count <= 4, let index = Int(part), index >= 0 else { throw bad }
    steps.append(index)
  }
  return (String(halves[0]), pid, number, steps)
}

/// `a11y_action`: `{ id, action, value? }` → `{}`. Errors: `a11y_element_stale` (window or element gone),
/// `a11y_action_unsupported` (with `error.actions`, what the element accepts), `a11y_failed` (with `error.axCode`).
func handleA11yAction(_ args: JSON) throws -> JSON {
  let target = try parseElementId(try args.string("id"))
  let action = try args.string("action")
  guard a11yActions.contains(action) else { throw HelperError("invalid_args", "\"action\" must be one of \(a11yActions.joined(separator: ", ")).") }
  var value = ""
  if action == "set_value" {
    value = try args.string("value")
    if value.utf16.count > maxValueLength { throw HelperError("invalid_args", "\"value\" is longer than \(maxValueLength) characters.") }
  }
  guard AXIsProcessTrusted() else { throw HelperError("accessibility_denied", "Accessibility is not granted to Timon Computer Use.") }

  guard let window = pickWindow(app: preparedApp(pid_t(target.pid)), pid: target.pid, number: target.number) else {
    throw HelperError("a11y_element_stale", "That window is gone.")
  }
  var element = window
  for index in target.steps {
    let kids = children(element)
    guard index < kids.count else { throw HelperError("a11y_element_stale", "That element is gone.") }
    element = kids[index]
  }
  let possible = possibleActions(element, role: axString(element, "AXRole"))
  guard possible.contains(action) else {
    throw HelperError("a11y_action_unsupported", "The element cannot \(action).", extra: ["actions": possible])
  }
  let code: AXError
  switch action {
  case "press": code = AXUIElementPerformAction(element, "AXPress" as CFString)
  case "show_menu": code = AXUIElementPerformAction(element, "AXShowMenu" as CFString)
  case "scroll_into_view": code = AXUIElementPerformAction(element, "AXScrollToVisible" as CFString)
  case "focus": code = AXUIElementSetAttributeValue(element, "AXFocused" as CFString, kCFBooleanTrue)
  case "set_value": code = AXUIElementSetAttributeValue(element, "AXValue" as CFString, value as CFString)
  case "select": code = AXUIElementSetAttributeValue(element, "AXSelected" as CFString, kCFBooleanTrue)
  case "expand": code = AXUIElementSetAttributeValue(element, "AXExpanded" as CFString, kCFBooleanTrue)
  default: code = AXUIElementSetAttributeValue(element, "AXExpanded" as CFString, kCFBooleanFalse)
  }
  // Only the length of a written value is ever logged.
  log("a11y_action action=\(action)" + (action == "set_value" ? " length=\(value.utf16.count)" : "") + " result=\(code.rawValue)")
  guard code == .success else { throw HelperError("a11y_failed", "The element refused \(action).", extra: ["axCode": Int(code.rawValue)]) }
  return [:]
}

/// `a11y_probe`: the `probe()` of the darwin backend: `{ check: "ok" | "missing" }`.
func handleA11yProbe() -> JSON {
  ["check": AXIsProcessTrusted() ? "ok" : "missing"]
}

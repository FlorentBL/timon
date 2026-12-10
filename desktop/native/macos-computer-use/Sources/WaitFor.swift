// `wait_for`: holds the request until something changes (a window, the application in front, an element
// of a window, the screen going still), then answers once. Short polling inside the helper (50 to 500 ms)
// replaces the fixed pauses an agent used to chain after each action. Reads only: no input, and what is
// compared (titles, a picture of the screen) never leaves the helper or reaches a log.
import AppKit
import ApplicationServices
import Foundation

private let maxTimeoutMs = 15_000
private let defaultTimeoutMs = 15_000
private let defaultQuietMs = 300
private let maxQuietMs = 10_000
/// Reading a window's tree takes longer than listing windows: it is not repeated faster than this.
private let elementPollMs = 250
/// Mean gray-level difference (0 to 255) under which two fingerprints are the same screen: a blinking caret
/// or a clock's second hand stays below it, a menu opening or a page loading does not.
private let stableTolerance = 1.0

private func milliseconds(since start: Date) -> Int { Int((Date().timeIntervalSince(start) * 1000).rounded()) }

private func contains(_ haystack: String, _ needle: String) -> Bool {
  !needle.isEmpty && haystack.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) != nil
}

/// `{ kind, timeoutMs?, pollMs?, … }` → `{ met, waitedMs, … }`. A timeout is `met: false`, not an error.
/// - `window`: `match` (part of a title or of the application's name), `gone?` → `windowId` of the first match.
/// - `foreground`: `app` (name, executable or bundle identifier) → `app`, `bundle`, `pid` of the application in front.
/// - `element`: `windowId`, `query` → `elementId` of the first element whose name, value or role holds the query.
/// - `stable`: `windowId?`, `quietMs?`, `excludePids?`, `excludeWindows?` → met once the picture has not changed for `quietMs`.
func handleWaitFor(_ args: JSON) throws -> JSON {
  let kind = try args.string("kind")
  let timeoutMs = try args.clampedInteger("timeoutMs", default: defaultTimeoutMs, 0...maxTimeoutMs)
  let pollMs = try args.clampedInteger("pollMs", default: 80, 50...500)
  let started = Date()
  let deadline = started.addingTimeInterval(Double(timeoutMs) / 1000)

  /// Runs `probe` until it returns a value or the time is up. The probe runs at least once, so a timeout of 0 is a plain check.
  func poll(every interval: Int, _ probe: () throws -> JSON?) throws -> JSON {
    while true {
      if let found = try probe() {
        var out = found
        out["met"] = true
        out["waitedMs"] = milliseconds(since: started)
        return out
      }
      if Date() >= deadline { return ["met": false, "waitedMs": milliseconds(since: started)] }
      let remaining = deadline.timeIntervalSinceNow
      Thread.sleep(forTimeInterval: min(Double(interval) / 1000, max(remaining, 0)))
    }
  }

  switch kind {
  case "window":
    let match = try args.string("match")
    guard !match.isEmpty, match.count <= 200 else { throw HelperError("invalid_args", "\"match\" must be 1 to 200 characters.") }
    let gone = (args["gone"] as? Bool) ?? false
    log("wait_for window gone=\(gone) timeoutMs=\(timeoutMs)")
    return try poll(every: pollMs) {
      let windows = (handleListWindows()["windows"] as? [JSON]) ?? []
      let hit = windows.first { contains(($0["title"] as? String) ?? "", match) || contains(($0["app"] as? String) ?? "", match) }
      if gone { return hit == nil ? JSON() : nil }
      guard let hit else { return nil }
      return ["windowId": (hit["id"] as? String) ?? ""]
    }

  case "foreground":
    let wanted = try args.string("app")
    guard !wanted.isEmpty, wanted.count <= 1024 else { throw HelperError("invalid_args", "\"app\" must be 1 to 1024 characters.") }
    log("wait_for foreground timeoutMs=\(timeoutMs)")
    return try poll(every: pollMs) {
      guard let front = try? handleForeground() else { return nil }
      let names = [front["name"], front["exe"], front["bundle"]].compactMap { $0 as? String }.filter { !$0.isEmpty }
      let normalized = wanted.hasSuffix(".app") ? String(wanted.dropLast(4)) : wanted
      guard names.contains(where: { $0.caseInsensitiveCompare(normalized) == .orderedSame }) else { return nil }
      return ["app": front["name"] ?? "", "bundle": front["bundle"] ?? "", "pid": front["pid"] ?? 0]
    }

  case "element":
    let windowId = try args.string("windowId")
    _ = try parseWindowId(windowId)
    let query = try args.string("query").trimmingCharacters(in: .whitespaces).lowercased()
    guard !query.isEmpty, query.count <= 200 else { throw HelperError("invalid_args", "\"query\" must be 1 to 200 characters.") }
    log("wait_for element timeoutMs=\(timeoutMs)")
    return try poll(every: max(pollMs, elementPollMs)) {
      let tree: JSON
      do { tree = try handleA11yTree(["windowId": windowId, "query": query, "maxNodes": 50]) }
      catch let error as HelperError where error.code == "accessibility_denied" || error.code == "invalid_args" { throw error }
      // A window that is not there yet, or a tree too slow to read this time: try again until the time is up.
      catch { return nil }
      let nodes = (tree["nodes"] as? [JSON]) ?? []
      // The tree also holds the ancestors of a match: only a node that carries the query itself counts.
      let hit = nodes.first { node in
        [node["name"], node["value"], node["role"]].contains { contains(($0 as? String) ?? "", query) }
      }
      guard let hit, let id = hit["id"] as? String else { return nil }
      return ["elementId": id]
    }

  case "stable":
    let quietMs = try args.clampedInteger("quietMs", default: defaultQuietMs, 50...maxQuietMs)
    var hidden = Exclusions()
    for value in (args["excludePids"] as? [Any]) ?? [] { if let n = value as? NSNumber, abs(n.doubleValue) <= maxIntegerArgument { hidden.pids.insert(n.intValue) } }
    for value in (args["excludeWindows"] as? [Any]) ?? [] { if let n = value as? NSNumber, abs(n.doubleValue) <= maxIntegerArgument { hidden.windows.insert(n.intValue) } }
    log("wait_for stable quietMs=\(quietMs) timeoutMs=\(timeoutMs)")
    var last: [UInt8]?
    var quietSince = Date()
    return try poll(every: pollMs) {
      let now = try captureFingerprint(windowId: args["windowId"], hidden: hidden, windowOnly: (args["windowOnly"] as? Bool) ?? false)
      if let previous = last, fingerprintDistance(previous, now) <= stableTolerance {
        // The reference stays the first quiet picture: slow drift must not look still.
        return Date().timeIntervalSince(quietSince) * 1000 >= Double(quietMs) ? ["quietMs": quietMs] : nil
      }
      last = now
      quietSince = Date()
      return nil
    }

  default:
    throw HelperError("invalid_args", "\"kind\" must be window, foreground, element or stable.")
  }
}

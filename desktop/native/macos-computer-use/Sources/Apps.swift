// Applications: which bundle a name, a bundle identifier or a path designates (`resolve_app`), and
// launching or bringing it forward (`open_app`). An agent's mission cannot reach LaunchServices
// (`open -a` fails with -54 inside its fence): the helper, a process of its own, does it instead.
// The caller judges the resolved application against its allowed list before asking to open it.
import AppKit
import Foundation

/// Longest application argument: a name, a bundle id or a path to an `.app`.
private let maxAppArgument = 1024
/// How long `open_app` waits for the launch itself, then for a window of the application.
private let launchTimeout: Double = 10
private let windowTimeout: Double = 4

struct ResolvedApp {
  let url: URL
  let name: String
  let bundleId: String
  let exe: String
}

/// The folders searched for an application given by name, as a person would find it in the Finder.
private func applicationFolders() -> [URL] {
  var folders = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities",
                 "/System/Library/CoreServices/Applications", "/System/Library/CoreServices"].map { URL(fileURLWithPath: $0, isDirectory: true) }
  folders.append(FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications", isDirectory: true))
  return folders
}

private func describe(_ url: URL) -> ResolvedApp? {
  guard url.pathExtension.lowercased() == "app", let bundle = Bundle(url: url) else { return nil }
  let fileName = url.deletingPathExtension().lastPathComponent
  // The name a person sees, as the Dock and list_windows show it: the localized display name, else the file's.
  var name = FileManager.default.displayName(atPath: url.path)
  if name.lowercased().hasSuffix(".app") { name = String(name.dropLast(4)) }
  if name.isEmpty { name = fileName }
  let exe = (bundle.object(forInfoDictionaryKey: "CFBundleExecutable") as? String) ?? ""
  return ResolvedApp(url: url, name: name, bundleId: bundle.bundleIdentifier ?? "", exe: exe)
}

/// `com.apple.TextEdit`: two parts or more, letters, digits and hyphens. A name with a dot ("draw.io")
/// can look like one: it is looked up as a name when no application has that identifier.
private func looksLikeBundleId(_ value: String) -> Bool {
  value.range(of: #"^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$"#, options: .regularExpression) != nil
}

private func sameName(_ a: String, _ b: String) -> Bool {
  a.compare(b, options: [.caseInsensitive, .diacriticInsensitive]) == .orderedSame
}

/// The application `spec` designates: a path when it holds a slash (or starts with `~`), a bundle
/// identifier when it looks like one and one is installed, else a name (with or without `.app`): a running
/// application of that name first, then the application folders. `app_not_found` otherwise.
func resolveApp(_ spec: String) throws -> ResolvedApp {
  let trimmed = spec.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty, trimmed.utf16.count <= maxAppArgument, !trimmed.contains("\0") else {
    throw HelperError("invalid_args", "\"app\" must be an application name, a bundle identifier or the path of an .app, of 1 to \(maxAppArgument) characters.")
  }
  let notFound = HelperError("app_not_found", "No application matches \"\(trimmed.prefix(80))\".")
  if trimmed.contains("/") || trimmed.hasPrefix("~") {
    let url = URL(fileURLWithPath: (trimmed as NSString).expandingTildeInPath).standardizedFileURL
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory), isDirectory.boolValue, let app = describe(url) else { throw notFound }
    return app
  }
  if looksLikeBundleId(trimmed) {
    let url: URL? = onMain { NSWorkspace.shared.urlForApplication(withBundleIdentifier: trimmed) }
    if let url, let app = describe(url) { return app }
  }
  let name = trimmed.lowercased().hasSuffix(".app") ? String(trimmed.dropLast(4)) : trimmed
  let running: URL? = onMain {
    NSWorkspace.shared.runningApplications.first { app in
      guard app.activationPolicy == .regular, let url = app.bundleURL else { return false }
      return sameName(app.localizedName ?? "", name) || sameName(url.deletingPathExtension().lastPathComponent, name)
    }?.bundleURL
  }
  if let running, let app = describe(running) { return app }
  for folder in applicationFolders() {
    guard let entries = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else { continue }
    for url in entries where url.pathExtension.lowercased() == "app" {
      if sameName(url.deletingPathExtension().lastPathComponent, name), let app = describe(url) { return app }
    }
    // The localized name ("Calculette" for Calculator) is the second chance, per folder.
    for url in entries where url.pathExtension.lowercased() == "app" {
      var shown = FileManager.default.displayName(atPath: url.path)
      if shown.lowercased().hasSuffix(".app") { shown = String(shown.dropLast(4)) }
      if sameName(shown, name), let app = describe(url) { return app }
    }
  }
  throw notFound
}

/// A running instance of `app`: by bundle id when it has one, by bundle location otherwise.
private func runningInstance(_ app: ResolvedApp) -> NSRunningApplication? {
  onMain {
    if !app.bundleId.isEmpty { return NSRunningApplication.runningApplications(withBundleIdentifier: app.bundleId).first }
    return NSWorkspace.shared.runningApplications.first { $0.bundleURL?.standardizedFileURL == app.url.standardizedFileURL }
  }
}

/// `resolve_app {app}` → `{name, bundleId, exe, running, pid?}`. Nothing is launched.
func handleResolveApp(_ args: JSON) throws -> JSON {
  let app = try resolveApp(try args.string("app"))
  var out: JSON = ["name": app.name, "bundleId": app.bundleId, "exe": app.exe, "running": false]
  if let instance = runningInstance(app) {
    out["running"] = true
    out["pid"] = Int(instance.processIdentifier)
  }
  return out
}

/// The first normal window (layer 0) of `pid` the window server lists, front to back, as list_windows names it.
private func firstWindowId(pid: Int) -> String? {
  for info in windowInfos([.optionOnScreenOnly, .excludeDesktopElements]) where ownerPid(info) == pid && layer(info) == 0 {
    if let number = intOf(info[kCGWindowNumber as String]) { return "\(pid):\(number)" }
  }
  return nil
}

/// `open_app {app}` → `{name, bundleId, pid, launched, windowId?}`. A running application is only
/// activated (`launched: false`); otherwise it is launched and activated. The answer waits a few seconds
/// for a window of the application and names it with a list_windows id when one appears.
func handleOpenApp(_ args: JSON) throws -> JSON {
  let app = try resolveApp(try args.string("app"))
  // `activate: false` (the free-pointer mode): launched or found, the application is not brought in front.
  let activate = (args["activate"] as? Bool) ?? true
  // Only the name is logged: a path can carry the user's folders.
  log("open_app \(app.bundleId.isEmpty ? app.name : app.bundleId)" + (activate ? "" : " inactive"))
  var pid: pid_t
  var launched = false
  if let instance = runningInstance(app) {
    pid = instance.processIdentifier
    if activate { _ = onMain { instance.activate(options: [.activateIgnoringOtherApps]) } }
  } else {
    let done = DispatchSemaphore(value: 0)
    var opened: NSRunningApplication?
    var failure: Error?
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = activate
    onMain {
      NSWorkspace.shared.openApplication(at: app.url, configuration: configuration) { running, error in
        opened = running
        failure = error
        done.signal()
      }
    }
    guard done.wait(timeout: .now() + launchTimeout) == .success else {
      throw HelperError("launch_failed", "\(app.name) did not start in time.", extra: ["launchCode": -1])
    }
    if let failure {
      let code = (failure as NSError).code
      throw HelperError("launch_failed", "\(app.name) could not be started (code \(code)).", extra: ["launchCode": code])
    }
    guard let opened else { throw HelperError("launch_failed", "\(app.name) could not be started.", extra: ["launchCode": -1]) }
    pid = opened.processIdentifier
    launched = true
  }
  var out: JSON = ["name": app.name, "bundleId": app.bundleId, "pid": Int(pid), "launched": launched]
  let deadline = Date().addingTimeInterval(windowTimeout)
  repeat {
    if let id = firstWindowId(pid: Int(pid)) { out["windowId"] = id; break }
    usleep(150_000)
  } while Date() < deadline
  return out
}

// Screen captures: the main display, or the part of it a window covers, as a JPEG. ScreenCaptureKit
// (SCScreenshotManager) where the system has it (macOS 14), the window server's own capture before that.
// The size and the cropping follow desktop/src/computer-use-geometry.ts, so the Node side converts the
// agent's coordinates with the same rules. Timon's ghost-pointer sheet is left out of the picture.
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit

private let defaultMaxWidth = 1024
private let hardMaxWidth = 16_384
private let jpegQuality = 0.75
private let captureTimeoutSeconds = 15.0
/// NSScreenSaverWindowLevel: the level Timon's overlay window asks for (computer-use-overlay.ts).
private let overlayLevel = 1000

struct Region {
  var x: Double, y: Double, width: Double, height: Double
}

struct DisplayGeometry {
  var id: CGDirectDisplayID
  var width: Double
  var height: Double
  var scale: Double
}

func primaryDisplay() -> DisplayGeometry {
  let id = CGMainDisplayID()
  let bounds = CGDisplayBounds(id)
  var scale = 1.0
  if let mode = CGDisplayCopyDisplayMode(id), bounds.width > 0 { scale = max(1, Double(mode.pixelWidth) / Double(bounds.width)) }
  return DisplayGeometry(id: id, width: Double(bounds.width), height: Double(bounds.height), scale: scale)
}

/// `screenshotSize`: never upscaled beyond the physical resolution, ratio kept.
func screenshotSize(_ display: DisplayGeometry, maxWidth: Int, region: Region?) -> (width: Int, height: Int) {
  let area = region ?? Region(x: 0, y: 0, width: display.width, height: display.height)
  let physical = max(1, jsRound(area.width * display.scale))
  let width = max(1, min(maxWidth, physical))
  return (width, max(1, jsRound(area.height * Double(width) / area.width)))
}

/// `clipToDisplay`: whole points only, so the crop of the capture and the conversion of the clicks agree.
/// Under 8 points on a side is a minimised or hidden window, not something to look at.
func clipToDisplay(_ display: DisplayGeometry, _ bounds: Box) -> Region? {
  let left = max(0, bounds.x.rounded(.down))
  let top = max(0, bounds.y.rounded(.down))
  let right = min(display.width, (bounds.x + bounds.w).rounded(.up))
  let bottom = min(display.height, (bounds.y + bounds.h).rounded(.up))
  if right - left < 8 || bottom - top < 8 { return nil }
  return Region(x: left, y: top, width: right - left, height: bottom - top)
}

// ── What stays out of the picture ──────────────────────────────────────────

struct Exclusions {
  var pids: Set<Int> = []
  var windows: Set<Int> = []

  /// Timon's overlay is a titleless window of the screen-saver level (computer-use-overlay.ts), and the
  /// caller may name its own process or window ids. A system window (menu bar, Dock, a dialog) stays.
  func hides(pid: Int, number: Int, layer: Int, title: String, bundle: @autoclosure () -> String) -> Bool {
    if windows.contains(number) { return true }
    guard layer > 0, title.isEmpty else { return false }
    if pids.contains(pid) { return true }
    return layer == overlayLevel && (bundle() == "com.timon.desktop" || bundle().hasPrefix("com.timon.desktop."))
  }
}

private func bundleOf(_ pid: Int) -> String {
  pid > 0 && pid <= Int(Int32.max) ? (NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier ?? "") : ""
}

private func exclusions(_ args: JSON) throws -> Exclusions {
  var out = Exclusions()
  for value in (args["excludePids"] as? [Any]) ?? [] {
    guard let number = value as? NSNumber, abs(number.doubleValue) <= maxIntegerArgument else { throw HelperError("bad_request", "\"excludePids\" holds integers.") }
    out.pids.insert(number.intValue)
  }
  for value in (args["excludeWindows"] as? [Any]) ?? [] {
    guard let number = value as? NSNumber, abs(number.doubleValue) <= maxIntegerArgument else { throw HelperError("bad_request", "\"excludeWindows\" holds integers.") }
    out.windows.insert(number.intValue)
  }
  return out
}

// ── Waiting for an async API from a server thread ──────────────────────────

private final class Outcome<T>: @unchecked Sendable {
  private let lock = NSLock()
  private var result: Result<T, Error>?
  let done = DispatchSemaphore(value: 0)
  func set(_ value: Result<T, Error>) { lock.lock(); result = value; lock.unlock(); done.signal() }
  func get() -> Result<T, Error>? { lock.lock(); defer { lock.unlock() }; return result }
}

private func blocking<T>(timeout: Double, _ work: @escaping @Sendable () async throws -> T) throws -> T {
  let outcome = Outcome<T>()
  Task {
    do { outcome.set(.success(try await work())) } catch { outcome.set(.failure(error)) }
  }
  guard outcome.done.wait(timeout: .now() + timeout) == .success, let result = outcome.get() else {
    throw HelperError("capture_failed", "The capture took too long.")
  }
  return try result.get()
}

// ── Capturing ──────────────────────────────────────────────────────────────

@available(macOS 14.0, *)
private func captureWithScreenCaptureKit(_ display: DisplayGeometry, region: Region?, pixels: (width: Int, height: Int), hidden: Exclusions) async throws -> CGImage {
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
  guard let target = content.displays.first(where: { $0.displayID == display.id }) ?? content.displays.first else {
    throw HelperError("capture_failed", "No display is available to capture.")
  }
  let covered = content.windows.filter { window in
    let pid = Int(window.owningApplication?.processID ?? 0)
    return hidden.hides(pid: pid, number: Int(window.windowID), layer: window.windowLayer, title: window.title ?? "", bundle: window.owningApplication?.bundleIdentifier ?? bundleOf(pid))
  }
  let filter = SCContentFilter(display: target, excludingWindows: covered)
  let configuration = SCStreamConfiguration()
  configuration.width = pixels.width
  configuration.height = pixels.height
  configuration.showsCursor = false
  if let region { configuration.sourceRect = CGRect(x: region.x, y: region.y, width: region.width, height: region.height) }
  return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
}

/// Before macOS 14: the window server's capture of the windows that are not hidden. Its availability
/// is looked up at run time, as macOS 15 marks the function obsolete for the compiler.
private func captureWithWindowServer(_ display: DisplayGeometry, region: Region?, hidden: Exclusions) throws -> CGImage {
  typealias FromArray = @convention(c) (CGRect, CFArray, CGWindowImageOption) -> Unmanaged<CGImage>?
  guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImageFromArray") else {
    throw HelperError("capture_failed", "No capture API is available on this system.")
  }
  let function = unsafeBitCast(symbol, to: FromArray.self)
  var ids: [UnsafeRawPointer?] = []
  for info in windowInfos([.optionOnScreenOnly]) {
    let number = intOf(info[kCGWindowNumber as String]) ?? 0
    let pid = ownerPid(info)
    if number <= 0 || hidden.hides(pid: pid, number: number, layer: layer(info), title: windowName(info), bundle: bundleOf(pid)) { continue }
    ids.append(UnsafeRawPointer(bitPattern: number))
  }
  guard let list = CFArrayCreate(nil, &ids, ids.count, nil) else { throw HelperError("capture_failed", "The capture failed.") }
  let area = region.map { CGRect(x: $0.x, y: $0.y, width: $0.width, height: $0.height) } ?? CGRect(x: 0, y: 0, width: display.width, height: display.height)
  guard let image = function(area, list, [.bestResolution, .boundsIgnoreFraming])?.takeRetainedValue() else {
    throw HelperError("capture_failed", "The capture failed.")
  }
  return image
}

/// The image at the wanted size, drawn once with the best filter (the capture API may answer another size).
private func resized(_ image: CGImage, to size: (width: Int, height: Int)) -> CGImage? {
  if image.width == size.width && image.height == size.height { return image }
  guard let context = CGContext(
    data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
  context.interpolationQuality = .high
  context.draw(image, in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
  return context.makeImage()
}

private func jpeg(_ image: CGImage, quality: Double) -> Data? {
  let data = NSMutableData()
  guard let destination = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
  CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  return CGImageDestinationFinalize(destination) ? data as Data : nil
}

/// The capture of the display, or of the part a window covers, at the answered size's geometry: shared by
/// `screenshot` and by the fingerprint `wait_for` compares. Returns the raw image (to be resized by the caller).
func captureRaw(maxWidth: Int, windowId windowIdArg: Any?, hidden: Exclusions) throws -> (raw: CGImage, size: (width: Int, height: Int), region: Region?, window: JSON?) {
  guard CGPreflightScreenCaptureAccess() else { throw HelperError("screen_recording_denied", "Screen Recording is not granted to Timon Computer Use.") }
  let display = primaryDisplay()

  var region: Region?
  var window: JSON?
  if let windowId = windowIdArg as? String {
    let (pid, number) = try parseWindowId(windowId)
    guard let info = windowInfos(.optionAll).first(where: { ownerPid($0) == pid && intOf($0[kCGWindowNumber as String]) == number }) else {
      throw HelperError("window_not_found", "No open window has this id.")
    }
    let onScreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
    guard onScreen, let box = boxOf(info), let clipped = clipToDisplay(display, box) else {
      throw HelperError("window_not_visible", "That window is minimised or not on the main screen: bring it forward with focus_window, or capture the whole screen.")
    }
    region = clipped
    window = ["id": windowId, "title": windowName(info), "app": (info[kCGWindowOwnerName as String] as? String) ?? ""]
  } else if windowIdArg != nil {
    throw HelperError("invalid_args", "\"windowId\" must be a string.")
  }

  let size = screenshotSize(display, maxWidth: maxWidth, region: region)
  let physical = (width: max(1, jsRound((region?.width ?? display.width) * display.scale)), height: max(1, jsRound((region?.height ?? display.height) * display.scale)))
  let raw: CGImage
  let captured = region
  if #available(macOS 14.0, *) {
    raw = try blocking(timeout: captureTimeoutSeconds) { try await captureWithScreenCaptureKit(display, region: captured, pixels: physical, hidden: hidden) }
  } else {
    raw = try captureWithWindowServer(display, region: region, hidden: hidden)
  }
  return (raw, size, region, window)
}

/// `screenshot`: `{ maxWidth?, windowId?, excludePids?, excludeWindows? }` →
/// `{ mimeType: "image/jpeg", data (base64), width, height, region?, window? }`.
/// Without `windowId` the main display; with it, the part of the display that window covers (`region`,
/// in points, which is what a later click is converted with), or `window_not_visible` when it has none.
func handleScreenshot(_ args: JSON) throws -> JSON {
  let maxWidth = try args.clampedInteger("maxWidth", default: defaultMaxWidth, 1...hardMaxWidth)
  let hidden = try exclusions(args)
  let (raw, size, region, window) = try captureRaw(maxWidth: maxWidth, windowId: args["windowId"], hidden: hidden)
  guard let image = resized(raw, to: size), let data = jpeg(image, quality: jpegQuality) else { throw HelperError("capture_failed", "The capture could not be encoded.") }
  log("screenshot \(size.width)x\(size.height) bytes=\(data.count)")
  var result: JSON = ["mimeType": "image/jpeg", "data": data.base64EncodedString(), "width": size.width, "height": size.height]
  if let region { result["region"] = ["x": region.x, "y": region.y, "width": region.width, "height": region.height] }
  if let window { result["window"] = window }
  return result
}

/// A coarse picture of the screen (or of one window) for `wait_for` `stable`: 32 columns of at most 18 rows
/// of gray levels, read from a capture drawn at that size. Never sent to the model; two of them are compared
/// with `fingerprintDistance`. `excludePids` / `excludeWindows` are those of a screenshot.
func captureFingerprint(windowId: Any?, hidden: Exclusions) throws -> [UInt8] {
  let (raw, _, _, _) = try captureRaw(maxWidth: fingerprintColumns, windowId: windowId, hidden: hidden)
  let rows = max(1, min(fingerprintColumns, Int((Double(fingerprintColumns) * Double(raw.height) / Double(max(raw.width, 1))).rounded())))
  guard let context = CGContext(
    data: nil, width: fingerprintColumns, height: rows, bitsPerComponent: 8, bytesPerRow: fingerprintColumns,
    space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { throw HelperError("capture_failed", "The capture could not be read.") }
  context.interpolationQuality = .medium
  context.draw(raw, in: CGRect(x: 0, y: 0, width: fingerprintColumns, height: rows))
  guard let pixels = context.data else { throw HelperError("capture_failed", "The capture could not be read.") }
  return Array(UnsafeBufferPointer(start: pixels.assumingMemoryBound(to: UInt8.self), count: fingerprintColumns * rows))
}

private let fingerprintColumns = 32

/// The mean difference of two fingerprints on a 0 to 255 scale; a different size (the window resized) is a full change.
func fingerprintDistance(_ a: [UInt8], _ b: [UInt8]) -> Double {
  guard a.count == b.count, !a.isEmpty else { return 255 }
  var total = 0
  for i in 0..<a.count { total += abs(Int(a[i]) - Int(b[i])) }
  return Double(total) / Double(a.count)
}

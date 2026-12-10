// Screen captures: the main display, or the part of it a window covers, as a JPEG. ScreenCaptureKit
// (SCScreenshotManager) where the system has it (macOS 14), the window server's own capture before that.
// The size and the cropping follow desktop/src/computer-use-geometry.ts, so the Node side converts the
// agent's coordinates with the same rules. Timon's ghost-pointer sheet is left out of the picture.
import AppKit
import CoreGraphics
import CoreText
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

/// One window alone, whatever covers it: what a capture for the free-pointer mode shows, so that the person's own
/// windows in front of it never reach the model. `source` is the part of the window to keep, in points relative
/// to the window's top left (the window cut to the display).
@available(macOS 14.0, *)
private func captureWindowWithScreenCaptureKit(number: Int, source: CGRect, pixels: (width: Int, height: Int)) async throws -> CGImage {
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
  guard let window = content.windows.first(where: { Int($0.windowID) == number }) else {
    throw HelperError("window_not_found", "No open window has this id.")
  }
  let filter = SCContentFilter(desktopIndependentWindow: window)
  let configuration = SCStreamConfiguration()
  configuration.width = pixels.width
  configuration.height = pixels.height
  configuration.showsCursor = false
  configuration.sourceRect = source
  return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
}

/// Before macOS 14: the window server's picture of that one window (`optionIncludingWindow`), looked up at run time.
private func captureWindowWithWindowServer(number: Int, region: Region) throws -> CGImage {
  typealias Single = @convention(c) (CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption) -> Unmanaged<CGImage>?
  guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else {
    throw HelperError("capture_failed", "No capture API is available on this system.")
  }
  let function = unsafeBitCast(symbol, to: Single.self)
  let area = CGRect(x: region.x, y: region.y, width: region.width, height: region.height)
  guard let image = function(area, .optionIncludingWindow, CGWindowID(number), [.bestResolution, .boundsIgnoreFraming])?.takeRetainedValue() else {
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
/// With `windowOnly`, the window alone (what covers it left out); it needs a `windowId`.
func captureRaw(maxWidth: Int, windowId windowIdArg: Any?, hidden: Exclusions, windowOnly: Bool = false) throws -> (raw: CGImage, size: (width: Int, height: Int), region: Region?, window: JSON?) {
  guard CGPreflightScreenCaptureAccess() else { throw HelperError("screen_recording_denied", "Screen Recording is not granted to Timon Computer Use.") }
  let display = primaryDisplay()
  if windowOnly && !(windowIdArg is String) { throw HelperError("invalid_args", "\"windowOnly\" needs a \"windowId\".") }

  var region: Region?
  var window: JSON?
  var single: (number: Int, box: Box)?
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
    if windowOnly { single = (number, box) }
    window = ["id": windowId, "title": windowName(info), "app": (info[kCGWindowOwnerName as String] as? String) ?? ""]
  } else if windowIdArg != nil {
    throw HelperError("invalid_args", "\"windowId\" must be a string.")
  }

  let size = screenshotSize(display, maxWidth: maxWidth, region: region)
  let physical = (width: max(1, jsRound((region?.width ?? display.width) * display.scale)), height: max(1, jsRound((region?.height ?? display.height) * display.scale)))
  let raw: CGImage
  let captured = region
  if let single, let region {
    // The window's own picture, cut the way a crop of the screen would be: the same region, the same geometry.
    let source = CGRect(x: region.x - single.box.x, y: region.y - single.box.y, width: region.width, height: region.height)
    let number = single.number
    if #available(macOS 14.0, *) {
      raw = try blocking(timeout: captureTimeoutSeconds) { try await captureWindowWithScreenCaptureKit(number: number, source: source, pixels: physical) }
    } else {
      raw = try captureWindowWithWindowServer(number: number, region: region)
    }
    return (raw, size, region, window)
  }
  if #available(macOS 14.0, *) {
    raw = try blocking(timeout: captureTimeoutSeconds) { try await captureWithScreenCaptureKit(display, region: captured, pixels: physical, hidden: hidden) }
  } else {
    raw = try captureWithWindowServer(display, region: region, hidden: hidden)
  }
  return (raw, size, region, window)
}

/// `screenshot`: `{ maxWidth?, windowId?, windowOnly?, excludePids?, excludeWindows? }` →
/// `{ mimeType: "image/jpeg", data (base64), width, height, region?, window? }`.
/// Without `windowId` the main display; with it, the part of the display that window covers (`region`,
/// in points, which is what a later click is converted with), or `window_not_visible` when it has none.
func handleScreenshot(_ args: JSON) throws -> JSON {
  let maxWidth = try args.clampedInteger("maxWidth", default: defaultMaxWidth, 1...hardMaxWidth)
  let hidden = try exclusions(args)
  let marks = try parseMarks(args["marks"])
  let windowOnly = (args["windowOnly"] as? Bool) ?? false
  let (raw, size, region, window) = try captureRaw(maxWidth: maxWidth, windowId: args["windowId"], hidden: hidden, windowOnly: windowOnly)
  guard var image = resized(raw, to: size) else { throw HelperError("capture_failed", "The capture could not be encoded.") }
  var drawMs = 0
  if let marks {
    let started = Date()
    let display = primaryDisplay()
    let area = region ?? Region(x: 0, y: 0, width: display.width, height: display.height)
    guard let drawn = annotated(image, marks: marks, area: area) else { throw HelperError("capture_failed", "The capture could not be annotated.") }
    image = drawn
    drawMs = Int(Date().timeIntervalSince(started) * 1000)
  }
  guard let data = jpeg(image, quality: jpegQuality) else { throw HelperError("capture_failed", "The capture could not be encoded.") }
  log("screenshot \(size.width)x\(size.height) bytes=\(data.count)" + (windowOnly ? " windowOnly" : "") + (marks.map { " marks=\($0.count) drawMs=\(drawMs)" } ?? ""))
  var result: JSON = ["mimeType": "image/jpeg", "data": data.base64EncodedString(), "width": size.width, "height": size.height]
  if let region { result["region"] = ["x": region.x, "y": region.y, "width": region.width, "height": region.height] }
  if let window { result["window"] = window }
  // Tells the caller the numbers are on the picture: an older helper ignores `marks` and answers without it.
  if let marks { result["marksDrawn"] = marks.count }
  return result
}

// ── Numbered marks ─────────────────────────────────────────────────────────

/// The most marks one capture carries: the caller's cap is 200.
private let maxMarks = 200

/// A rectangle to number on the capture, in screen points of the global display space (as the tree's bounds).
struct Mark {
  var n: Int
  var x: Double, y: Double, w: Double, h: Double
}

/// `marks`: absent, or an array of at most 200 `{n, x, y, w, h}`; `n` from 1 to 999. Refused as a whole when one is bad.
func parseMarks(_ value: Any?) throws -> [Mark]? {
  guard let value else { return nil }
  guard let list = value as? [Any], list.count <= maxMarks else { throw HelperError("invalid_args", "\"marks\" must be an array of at most \(maxMarks) marks.") }
  return try list.map { entry in
    guard let mark = entry as? JSON else { throw HelperError("invalid_args", "A mark is an object {n, x, y, w, h}.") }
    let n = try mark.integer("n")
    let x = try mark.number("x"), y = try mark.number("y"), w = try mark.number("w"), h = try mark.number("h")
    guard (1...999).contains(n), w > 0, h > 0, [x, y, w, h].allSatisfy({ abs($0) <= 100_000 }) else {
      throw HelperError("invalid_args", "A mark has a number from 1 to 999 and a non-empty rectangle on the screen.")
    }
    return Mark(n: n, x: x, y: y, w: w, h: h)
  }
}

/// The capture with a thin frame and a small number on each mark. The frame is drawn twice (dark and wide,
/// then bright and narrow) and the number is white on a dark tag: both read on a light and a dark background.
/// `area` is the rectangle of the display the image shows, in points.
func annotated(_ image: CGImage, marks: [Mark], area: Region) -> CGImage? {
  let width = image.width, height = image.height
  guard area.width > 0, area.height > 0, let context = CGContext(
    data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
  context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
  let sx = Double(width) / area.width, sy = Double(height) / area.height
  // Sizes follow the image a little: a 1024 px capture gets an 11 px number, a 2048 px one a 15 px number.
  let fontSize = CGFloat(min(16, max(10, Double(width) / 1024 * 11)))
  let font = CTFontCreateWithName("Helvetica-Bold" as CFString, fontSize, nil)
  let dark = CGColor(srgbRed: 0.05, green: 0.05, blue: 0.08, alpha: 0.9)
  let bright = CGColor(srgbRed: 1.0, green: 0.82, blue: 0.0, alpha: 1)
  let white = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)
  for mark in marks {
    // Image pixels, top-left origin, then flipped: Core Graphics counts from the bottom.
    let left = (mark.x - area.x) * sx, top = (mark.y - area.y) * sy
    let box = CGRect(x: left, y: Double(height) - top - mark.h * sy, width: mark.w * sx, height: mark.h * sy).insetBy(dx: 0.5, dy: 0.5)
    context.setStrokeColor(dark)
    context.setLineWidth(3)
    context.stroke(box)
    context.setStrokeColor(bright)
    context.setLineWidth(1.5)
    context.stroke(box)

    let text = NSAttributedString(string: String(mark.n), attributes: [
      NSAttributedString.Key(kCTFontAttributeName as String): font, NSAttributedString.Key(kCTForegroundColorAttributeName as String): white,
    ])
    let line = CTLineCreateWithAttributedString(text)
    let bounds = CTLineGetImageBounds(line, context)
    let tagWidth = max(bounds.width + 6, fontSize), tagHeight = fontSize + 3
    // At the top-left corner, inside the frame; kept inside the picture.
    let tagX = min(max(0, box.minX), Double(width) - tagWidth)
    let tagY = min(max(0, box.maxY - tagHeight), Double(height) - tagHeight)
    context.setFillColor(dark)
    context.fill(CGRect(x: tagX, y: tagY, width: tagWidth, height: tagHeight))
    context.textPosition = CGPoint(x: tagX + (tagWidth - bounds.width) / 2 - bounds.minX, y: tagY + (tagHeight - bounds.height) / 2 - bounds.minY)
    CTLineDraw(line, context)
  }
  return context.makeImage()
}

/// A coarse picture of the screen (or of one window) for `wait_for` `stable`: 32 columns of at most 18 rows
/// of gray levels, read from a capture drawn at that size. Never sent to the model; two of them are compared
/// with `fingerprintDistance`. `excludePids` / `excludeWindows` are those of a screenshot.
func captureFingerprint(windowId: Any?, hidden: Exclusions, windowOnly: Bool = false) throws -> [UInt8] {
  let (raw, _, _, _) = try captureRaw(maxWidth: fingerprintColumns, windowId: windowId, hidden: hidden, windowOnly: windowOnly)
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

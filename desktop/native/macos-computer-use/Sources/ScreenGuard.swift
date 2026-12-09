// The screen guardian: whether the screen can be used right now, and the assertion that keeps it awake
// while an agent works. Nothing here unlocks anything or types anything: when the session is locked
// the helper refuses what needs the screen, and the caller tells the person.
import AppKit
import CoreGraphics
import Foundation
import IOKit.pwr_mgt

/// What the session looks like to this process.
struct ScreenState {
  /// The session is locked, or the screen saver is running (it asks for the password as soon as it ends).
  let locked: Bool
  /// The main display is asleep.
  let asleep: Bool
  /// This user's session is the one on the console: false after a fast user switch.
  let onConsole: Bool

  var usable: Bool { !locked && !asleep && onConsole }

  var json: JSON { ["locked": locked, "asleep": asleep, "onConsole": onConsole] }
}

enum ScreenGuard {
  /// The screen saver engine's bundle identifier.
  private static let screenSaverBundle = "com.apple.ScreenSaver.Engine"

  static func state() -> ScreenState {
    // The literals of CGSessionCopyCurrentDictionary's keys: `CGSSessionScreenIsLocked` is only present
    // while the session is locked, `kCGSSessionOnConsoleKey` is false when another user is switched in.
    let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
    let locked = (session["CGSSessionScreenIsLocked"] as? Bool) ?? false
    let onConsole = (session["kCGSSessionOnConsoleKey"] as? Bool) ?? true
    let saver = NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == screenSaverBundle }
    let asleep = CGDisplayIsAsleep(CGMainDisplayID()) != 0
    return ScreenState(locked: locked || saver, asleep: asleep, onConsole: onConsole)
  }

  /// The refusal for a command that needs the screen, or nothing when it is usable.
  static func requireUsable() throws {
    let screen = state()
    if screen.usable { return }
    let why = !screen.onConsole ? "another user's session is in front" : screen.asleep ? "the display is asleep" : "the screen is locked or the screen saver is running"
    log("screen refused: locked=\(screen.locked) asleep=\(screen.asleep) onConsole=\(screen.onConsole)")
    throw HelperError("screen_locked", "The screen cannot be used: \(why). Stop and tell the person; never try to unlock it or type a password.", extra: ["screen": screen.json])
  }

  // MARK: Keeping the display awake

  private static let lock = NSLock()
  private static var assertion: IOPMAssertionID = 0
  private static var held = false
  private static var release: DispatchWorkItem?

  /// Takes (or renews) the assertion, and lets it go by itself after `ttl` seconds: a caller that dies
  /// must not keep the display lit for good.
  static func keepAwake(_ on: Bool, ttl: Double) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    release?.cancel()
    release = nil
    if !on {
      dropLocked()
      return held
    }
    if !held {
      var id: IOPMAssertionID = 0
      let status = IOPMAssertionCreateWithName(
        kIOPMAssertPreventUserIdleDisplaySleep as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
        "Timon: an agent is working on this computer" as CFString, &id)
      if status == kIOReturnSuccess { assertion = id; held = true } else { log("keep awake: the assertion failed (\(status))") }
    }
    if held {
      let item = DispatchWorkItem { lock.lock(); dropLocked(); release = nil; lock.unlock() }
      release = item
      DispatchQueue.global().asyncAfter(deadline: .now() + ttl, execute: item)
    }
    return held
  }

  private static func dropLocked() {
    guard held else { return }
    IOPMAssertionRelease(assertion)
    assertion = 0
    held = false
  }
}

private let maxKeepAwakeSeconds = 600

/// `{ on, ttlSeconds? }` → `{ held }`. `ttlSeconds` (5 to 600, default 60) bounds the assertion if nobody renews it.
func handleKeepAwake(_ args: JSON) throws -> JSON {
  guard let on = args["on"] as? Bool else { throw HelperError("invalid_args", "\"on\" must be a boolean.") }
  let ttl = try args.clampedInteger("ttlSeconds", default: 60, 5...maxKeepAwakeSeconds)
  return ["held": ScreenGuard.keepAwake(on, ttl: Double(ttl))]
}

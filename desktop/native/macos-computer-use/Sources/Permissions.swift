// The two grants this process carries on its own: Accessibility (posting events, reading windows)
// and Screen Recording (window titles from the window server, captures in a later step).
import ApplicationServices
import CoreGraphics
import Foundation

let helperProtocolVersion = 1
/// What this helper can do beyond protocol 1: a caller asks for a feature only when it is listed here.
let helperFeatures = ["virtual_input"]

enum Permissions {
  static func accessibilityTrusted() -> Bool { AXIsProcessTrusted() }

  static func status() -> JSON {
    [
      "accessibility": AXIsProcessTrusted(),
      "screenRecording": CGPreflightScreenCaptureAccess(),
      "screen": ScreenGuard.state().json,
      "version": appVersion(),
      "protocol": helperProtocolVersion,
      "features": helperFeatures,
      "pid": Int(ProcessInfo.processInfo.processIdentifier),
    ]
  }

  /// Asks the system to show its own prompts. Returns the state afterwards, which stays false until the
  /// person has ticked the box (and, for Screen Recording, restarted the process).
  static func request() -> JSON {
    onMain {
      // The literal of kAXTrustedCheckOptionPrompt.
      _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
      _ = CGRequestScreenCaptureAccess()
    }
    return status()
  }
}

func appVersion() -> String {
  (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "0.0.0"
}

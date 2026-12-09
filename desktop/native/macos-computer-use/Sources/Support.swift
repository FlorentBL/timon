// Shared helpers: the error type of a command, typed access to JSON arguments, the main-thread hop
// and the log. Nothing typed, clicked or read from a window is ever logged: only names and lengths.
import Foundation

struct HelperError: Error {
  let code: String
  let message: String
  /// Fields added to the error object of the answer (the actions an element accepts, a system code).
  let extra: [String: Any]
  init(_ code: String, _ message: String, extra: [String: Any] = [:]) { self.code = code; self.message = message; self.extra = extra }
}

typealias JSON = [String: Any]

/// A log line on stderr. Callers pass names and lengths, never a value.
func log(_ line: String) {
  FileHandle.standardError.write(Data("timon-computer-use: \(line)\n".utf8))
}

/// AppKit, the keyboard layout services and the permission prompts belong to the main thread, which
/// runs the application loop while the server threads wait on it.
func onMain<T>(_ body: () -> T) -> T {
  if Thread.isMainThread { return body() }
  return DispatchQueue.main.sync(execute: body)
}

/// The largest magnitude an integer argument may have. Far beyond any real use, and far below where
/// `Int(Double)` traps: a number from the wire never reaches a conversion that can crash.
let maxIntegerArgument = 1_000_000_000.0

/// JavaScript's Math.round: halves go up, so a negative half rounds toward zero, as the JXA scripts did.
/// Saturating: a huge value gives a huge Int, never a crash.
func jsRound(_ value: Double) -> Int {
  guard value.isFinite else { return 0 }
  return Int(min(max((value + 0.5).rounded(.down), -1e12), 1e12))
}

func isFiniteNumber(_ value: Any?) -> Bool {
  guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return false }
  return number.doubleValue.isFinite
}

extension Dictionary where Key == String, Value == Any {
  func number(_ key: String) throws -> Double {
    guard isFiniteNumber(self[key]), let value = self[key] as? Double else { throw HelperError("invalid_args", "\"\(key)\" must be a finite number.") }
    return value
  }

  func number(_ key: String, default fallback: Double) throws -> Double {
    if self[key] == nil { return fallback }
    return try number(key)
  }

  /// An integer argument: the number cut toward zero, `bad_request` beyond ±1e9 (never a trap).
  func integer(_ key: String, default fallback: Int? = nil) throws -> Int {
    if self[key] == nil, let fallback { return fallback }
    let value = try number(key)
    guard abs(value) <= maxIntegerArgument else { throw HelperError("bad_request", "\"\(key)\" is out of range.") }
    return Int(value)
  }

  /// An integer that is brought back into `range` instead of refused: limits such as maxDepth.
  func clampedInteger(_ key: String, default fallback: Int, _ range: ClosedRange<Int>) throws -> Int {
    if self[key] == nil { return fallback }
    let value = try number(key)
    return Int(Swift.min(Swift.max(value.rounded(.towardZero), Double(range.lowerBound)), Double(range.upperBound)))
  }

  func string(_ key: String) throws -> String {
    guard let value = self[key] as? String else { throw HelperError("invalid_args", "\"\(key)\" must be a string.") }
    return value
  }

  func object(_ key: String) -> JSON? { self[key] as? JSON }
}

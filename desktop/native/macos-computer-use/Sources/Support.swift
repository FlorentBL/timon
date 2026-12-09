// Shared helpers: the error type of a command, typed access to JSON arguments, the main-thread hop
// and the log. Nothing typed, clicked or read from a window is ever logged: only names and lengths.
import Foundation

struct HelperError: Error {
  let code: String
  let message: String
  init(_ code: String, _ message: String) { self.code = code; self.message = message }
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

/// JavaScript's Math.round: halves go up, so a negative half rounds toward zero, as the JXA scripts did.
func jsRound(_ value: Double) -> Int { Int((value + 0.5).rounded(.down)) }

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

  func string(_ key: String) throws -> String {
    guard let value = self[key] as? String else { throw HelperError("invalid_args", "\"\(key)\" must be a string.") }
    return value
  }

  func object(_ key: String) -> JSON? { self[key] as? JSON }
}

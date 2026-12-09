// Timon Computer Use: a persistent, UI-less helper that carries the macOS grants (Accessibility, Screen
// Recording) on its own, so that Timon's updates never make them stale.
//
//   timon-computer-use --socket <path> [--token-file <path>] [--idle-timeout <seconds>]
//
// The token comes from TIMON_CU_TOKEN or, better, a 0600 file. See PROTOCOL.md.
import AppKit
import Foundation

func fail(_ message: String) -> Never {
  log(message)
  exit(2)
}

var socketPath: String?
var tokenFile: String?
var idleSeconds = 600.0
var index = 1
let arguments = CommandLine.arguments
while index < arguments.count {
  let flag = arguments[index]
  func value() -> String {
    index += 1
    guard index < arguments.count else { fail("\(flag) needs a value.") }
    return arguments[index]
  }
  switch flag {
  case "--socket": socketPath = value()
  case "--token-file": tokenFile = value()
  case "--idle-timeout":
    guard let seconds = Double(value()), seconds >= 0, seconds.isFinite else { fail("--idle-timeout is a number of seconds (0 = never).") }
    idleSeconds = seconds
  case "--version": print(appVersion()); exit(0)
  default: fail("Unknown option \(flag).")
  }
  index += 1
}
guard let socketPath else { fail("--socket <path> is required.") }

// The token never travels on a command line, which any process of the machine can read.
var token = ProcessInfo.processInfo.environment["TIMON_CU_TOKEN"] ?? ""
unsetenv("TIMON_CU_TOKEN")
if let tokenFile {
  var info = stat()
  guard stat(tokenFile, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { fail("The token file cannot be read.") }
  guard info.st_uid == geteuid(), (info.st_mode & 0o077) == 0 else { fail("The token file must belong to this user and be mode 0600.") }
  guard let text = try? String(contentsOfFile: tokenFile, encoding: .utf8) else { fail("The token file cannot be read.") }
  token = text.trimmingCharacters(in: .whitespacesAndNewlines)
}
guard token.utf8.count >= 16 else { fail("A token of at least 16 characters is required (TIMON_CU_TOKEN or --token-file).") }

signal(SIGPIPE, SIG_IGN)
let server = Server(path: socketPath, token: token, idleSeconds: idleSeconds)
do { try server.start() } catch let error as HelperError { fail(error.message) } catch { fail("The server could not start.") }

var signalSources: [DispatchSourceSignal] = []
for number in [SIGTERM, SIGINT, SIGHUP] {
  signal(number, SIG_IGN)
  let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
  source.setEventHandler { server.cleanup(); exit(0) }
  source.resume()
  signalSources.append(source)
}

// The application loop runs on the main thread: AppKit and the permission prompts need it.
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
application.run()

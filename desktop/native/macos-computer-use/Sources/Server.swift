// The Unix socket: one JSON request per line, one JSON answer per line (PROTOCOL.md). The socket file
// is 0600, the peer must be the same user, and a connection must prove the shared token before any
// other command. Idle for too long, the process exits by itself.
import ApplicationServices
import Foundation

private let maxLineBytes = 4 * 1024 * 1024

final class Server {
  private let path: String
  private let token: [UInt8]
  private let idleSeconds: Double
  private var listener: Int32 = -1
  private let state = NSLock()
  private var lastActivity = Date()
  private var inFlight = 0

  init(path: String, token: String, idleSeconds: Double) {
    self.path = path
    self.token = Array(token.utf8)
    self.idleSeconds = idleSeconds
  }

  func start() throws {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8CString)
    guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { throw HelperError("bad_socket", "The socket path is too long (\(bytes.count - 1) bytes).") }
    // A stale socket of a process that died is replaced; anything else at that path is left alone.
    var info = stat()
    if lstat(path, &info) == 0 {
      guard (info.st_mode & S_IFMT) == S_IFSOCK else { throw HelperError("bad_socket", "The socket path exists and is not a socket.") }
      unlink(path)
    }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw HelperError("bad_socket", "socket() failed (errno \(errno)).") }
    withUnsafeMutablePointer(to: &address.sun_path) { pointer in
      pointer.withMemoryRebound(to: CChar.self, capacity: bytes.count) { target in
        for i in 0..<bytes.count { target[i] = bytes[i] }
      }
    }
    // Created 0600 from the start: no window where another user could connect.
    let previousMask = umask(0o177)
    let bound = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    umask(previousMask)
    guard bound == 0 else { close(fd); throw HelperError("bad_socket", "bind() failed (errno \(errno)).") }
    chmod(path, 0o600)
    guard listen(fd, 8) == 0 else { close(fd); unlink(path); throw HelperError("bad_socket", "listen() failed (errno \(errno)).") }
    listener = fd
    Thread.detachNewThread { [self] in acceptLoop() }
    if idleSeconds > 0 { Thread.detachNewThread { [self] in idleLoop() } }
    log("listening, idle timeout \(Int(idleSeconds)) s")
  }

  /// Removes the socket file: called on every way out.
  func cleanup() {
    if listener >= 0 { close(listener); listener = -1 }
    unlink(path)
  }

  private func touch(_ delta: Int) {
    state.lock()
    inFlight += delta
    lastActivity = Date()
    state.unlock()
  }

  private func idleLoop() {
    while true {
      sleep(1)
      state.lock()
      let expired = inFlight == 0 && Date().timeIntervalSince(lastActivity) >= idleSeconds
      state.unlock()
      if expired {
        log("idle, exiting")
        cleanup()
        exit(0)
      }
    }
  }

  private func acceptLoop() {
    while true {
      let client = accept(listener, nil, nil)
      if client < 0 {
        if errno == EINTR { continue }
        return
      }
      var uid: uid_t = 0, gid: gid_t = 0
      guard getpeereid(client, &uid, &gid) == 0, uid == geteuid() else { close(client); continue }
      var noSigPipe: Int32 = 1
      setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
      touch(0)
      Thread.detachNewThread { [self] in serve(client) }
    }
  }

  private func serve(_ client: Int32) {
    defer { close(client) }
    var buffer = Data()
    var authenticated = false
    var chunk = [UInt8](repeating: 0, count: 65536)
    while true {
      let count = read(client, &chunk, chunk.count)
      if count <= 0 { return }
      buffer.append(chunk, count: count)
      while let newline = buffer.firstIndex(of: 0x0A) {
        let line = Data(buffer[buffer.startIndex..<newline])
        buffer.removeSubrange(buffer.startIndex...newline)
        if line.isEmpty { continue }
        touch(1)
        let (reply, keepOpen) = respond(to: line, authenticated: &authenticated)
        touch(-1)
        if !write(client, reply) || !keepOpen { return }
      }
      if buffer.count > maxLineBytes {
        _ = write(client, encode(["id": NSNull(), "ok": false, "error": ["code": "too_large", "message": "A request line is too large."]]))
        return
      }
    }
  }

  private func write(_ client: Int32, _ data: Data) -> Bool {
    var out = data
    out.append(0x0A)
    return out.withUnsafeBytes { raw in
      var offset = 0
      while offset < raw.count {
        let written = Darwin.write(client, raw.baseAddress! + offset, raw.count - offset)
        if written <= 0 { return false }
        offset += written
      }
      return true
    }
  }

  private func encode(_ object: JSON) -> Data {
    (try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]))
      ?? Data(#"{"id":null,"ok":false,"error":{"code":"internal","message":"The answer could not be encoded."}}"#.utf8)
  }

  /// A comparison whose time does not depend on where the tokens differ.
  private func tokenMatches(_ candidate: String) -> Bool {
    let given = Array(candidate.utf8)
    var difference = given.count ^ token.count
    for i in 0..<token.count { difference |= Int(token[i] ^ (i < given.count ? given[i] : 0)) }
    return difference == 0
  }

  private func respond(to line: Data, authenticated: inout Bool) -> (Data, Bool) {
    guard let request = (try? JSONSerialization.jsonObject(with: line)) as? JSON, let command = request["cmd"] as? String else {
      return (encode(["id": NSNull(), "ok": false, "error": ["code": "bad_request", "message": "A request is a JSON object with a \"cmd\"."]]), authenticated)
    }
    let id: Any = request["id"] ?? NSNull()
    func failure(_ code: String, _ message: String, _ extra: [String: Any] = [:]) -> JSON {
      ["id": id, "ok": false, "error": ["code": code, "message": message].merging(extra) { current, _ in current }]
    }
    if command == "auth" {
      guard let given = request["token"] as? String, tokenMatches(given) else {
        log("auth refused")
        return (encode(failure("unauthorized", "The token is wrong.")), false)
      }
      authenticated = true
      return (encode(["id": id, "ok": true, "result": ["version": appVersion(), "protocol": helperProtocolVersion, "pid": Int(ProcessInfo.processInfo.processIdentifier)]]), true)
    }
    guard authenticated else { return (encode(failure("unauthorized", "Send \"auth\" with the token first.")), false) }
    do {
      let result = try dispatch(command, (request["args"] as? JSON) ?? [:])
      return (encode(["id": id, "ok": true, "result": result]), true)
    } catch let error as HelperError {
      return (encode(failure(error.code, error.message, error.extra)), true)
    } catch {
      return (encode(failure("internal", "The command failed.")), true)
    }
  }

  /// What needs the screen: refused with `screen_locked` while the session is locked, the screen saver runs,
  /// the display sleeps or another user is switched in. Reads through accessibility are not in this list.
  private func requiresScreen(_ command: String, _ args: JSON) -> Bool {
    switch command {
    case "input", "screenshot", "focus_window", "open_app": return true
    case "wait_for": return (args["kind"] as? String) == "stable"
    default: return false
    }
  }

  private func dispatch(_ command: String, _ args: JSON) throws -> Any {
    if requiresScreen(command, args) { try ScreenGuard.requireUsable() }
    // What changes the interface drops the kept tree, then reads the window in front again (TreeCache).
    // Even after a failure: part of an input may have run.
    let changesInterface = ["input", "a11y_action", "focus_window", "open_app"].contains(command)
    if changesInterface { TreeCache.shared.invalidate() }
    defer { if changesInterface { TreeCache.shared.actionDone() } }
    switch command {
    case "status": return Permissions.status()
    case "keep_awake": return try handleKeepAwake(args)
    case "request_permissions": return Permissions.request()
    case "input": return try handleInput(args)
    case "foreground": return try handleForeground()
    case "window_at": return try handleWindowAt(args)
    case "list_windows": return handleListWindows()
    case "focus_window": return try handleFocusWindow(args)
    case "resolve_app": return try handleResolveApp(args)
    case "open_app": return try handleOpenApp(args)
    case "screenshot": return try handleScreenshot(args)
    case "a11y_tree": return try handleA11yTree(args)
    case "a11y_action": return try handleA11yAction(args)
    case "a11y_probe": return handleA11yProbe()
    case "wait_for": return try handleWaitFor(args)
    case "trust": return ["trusted": AXIsProcessTrusted()]
    case "quit":
      // Answer first, leave after: the caller must read "ok".
      DispatchQueue.global().asyncAfter(deadline: .now() + 0.1) { [self] in _ = ScreenGuard.keepAwake(false, ttl: 0); cleanup(); exit(0) }
      return ["quitting": true]
    default: throw HelperError("unknown_command", "Unknown command \"\(command.prefix(40))\".")
    }
  }
}

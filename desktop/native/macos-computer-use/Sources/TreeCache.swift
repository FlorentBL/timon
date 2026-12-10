// The accessibility tree of the window in front, kept between requests: an annotated capture and the
// a11y_tree that follows an action read it from memory instead of walking the application again.
//
// One window at a time. The kept reading is dropped by every action (input, a11y_action, focus_window,
// open_app), by an accessibility notification of its application (something was created, destroyed,
// moved, resized, changed value or focus), and after `maxAge` whatever happens, for the changes an
// application does not announce. After an action, the window then in front is read again in the
// background (`prefetch`), so the next request finds it ready. Nothing read is logged.
import AppKit
import ApplicationServices
import Foundation

/// A reading older than this is read again: some applications do not announce every change.
private let maxAge = 5.0
/// The prefetch waits this long after an action: the interface has started to react, and a burst of steps reads once.
private let prefetchDelay = 0.25

/// The notifications that change what a reading holds. Registered on the application element, they cover
/// its windows and their descendants; a name the application does not post is simply never received.
private let notifications = [
  kAXCreatedNotification, kAXUIElementDestroyedNotification, kAXValueChangedNotification, kAXFocusedUIElementChangedNotification,
  kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification, kAXWindowCreatedNotification, kAXWindowMovedNotification,
  kAXWindowResizedNotification, kAXWindowMiniaturizedNotification, kAXMovedNotification, kAXResizedNotification, kAXTitleChangedNotification,
  kAXSelectedChildrenChangedNotification, kAXRowCountChangedNotification, kAXLayoutChangedNotification, kAXMenuOpenedNotification,
  kAXMenuClosedNotification, kAXRowExpandedNotification, kAXRowCollapsedNotification,
]

/// The C callback of the observer: any notification of the observed application drops the kept reading.
private func treeChanged(_ observer: AXObserver, _ element: AXUIElement, _ name: CFString, _ refcon: UnsafeMutableRawPointer?) {
  TreeCache.shared.invalidate()
}

final class TreeCache {
  static let shared = TreeCache()

  private let lock = NSLock()
  private var entry: (windowId: String, read: TreeRead, at: Date)?
  /// Bumped by every invalidation: a reading that started before one is not kept.
  private var counter = 0
  private var observer: AXObserver?
  private var observedPid: pid_t = 0
  private let queue = DispatchQueue(label: "com.timon.computer-use.tree-prefetch", qos: .utility)
  private var prefetchQueued = false

  var generation: Int { lock.lock(); defer { lock.unlock() }; return counter }

  /// The kept reading of `windowId`, when there is one younger than `maxAge`.
  func lookup(_ windowId: String) -> TreeRead? {
    lock.lock(); defer { lock.unlock() }
    guard let entry, entry.windowId == windowId, Date().timeIntervalSince(entry.at) <= maxAge, !entry.read.timedOut else { return nil }
    return entry.read
  }

  /// Keeps a complete reading, unless something changed since it started (`generation` read before it).
  func store(_ windowId: String, pid: pid_t, _ read: TreeRead, generation: Int) {
    guard !read.timedOut else { return }
    lock.lock()
    let current = counter == generation
    if current { entry = (windowId, read, Date()) }
    lock.unlock()
    if current { observe(pid) }
  }

  func invalidate() {
    lock.lock()
    counter += 1
    entry = nil
    lock.unlock()
  }

  /// After an action: drop what was kept, then read the window in front again a moment later.
  func actionDone() {
    invalidate()
    lock.lock()
    let queued = prefetchQueued
    prefetchQueued = true
    lock.unlock()
    if queued { return }
    queue.asyncAfter(deadline: .now() + prefetchDelay) { [self] in
      lock.lock(); prefetchQueued = false; lock.unlock()
      prefetch()
    }
  }

  /// Reads the front window's tree into the cache. Silent: a failure only means the next request reads it itself.
  private func prefetch() {
    guard AXIsProcessTrusted(), ScreenGuard.state().usable, let front = frontWindowId() else { return }
    let generation = self.generation
    let started = Date()
    guard let read = try? readTree(windowId: front.id, pid: front.pid, number: front.number, maxDepth: hardMaxDepth, readLimit: hardMaxNodes) else { return }
    store(front.id, pid: pid_t(front.pid), read, generation: generation)
    log("tree prefetch nodes=\(read.nodes.count) ms=\(Int(Date().timeIntervalSince(started) * 1000))")
  }

  /// Watches the application of the kept reading, and only that one. Set up on the main run loop, which
  /// delivers the notifications.
  private func observe(_ pid: pid_t) {
    DispatchQueue.main.async { [self] in
      if observedPid == pid, observer != nil { return }
      if let previous = observer {
        CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(previous), .defaultMode)
      }
      observer = nil
      observedPid = pid
      var created: AXObserver?
      guard AXObserverCreate(pid, treeChanged, &created) == .success, let created else { return }
      let app = AXUIElementCreateApplication(pid)
      for name in notifications { AXObserverAddNotification(created, app, name as CFString, nil) }
      CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(created), .defaultMode)
      observer = created
    }
  }
}

/// The window in front: the first normal window, front to back, of the application in front.
func frontWindowId() -> (id: String, pid: Int, number: Int)? {
  let frontPid: Int = onMain { Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1) }
  guard frontPid > 0 else { return nil }
  for info in windowInfos([.optionOnScreenOnly, .excludeDesktopElements]) where layer(info) == 0 && ownerPid(info) == frontPid {
    let number = intOf(info[kCGWindowNumber as String]) ?? 0
    return ("\(frontPid):\(number)", frontPid, number)
  }
  return nil
}

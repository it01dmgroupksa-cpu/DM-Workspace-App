import Foundation

// Chat pushes the notification extension kept (ios/DurarNotify/NotificationService.swift,
// NotifyInbox: same file and rules), read by Messenger when it opens
// (src/messenger/notify.ts seedInbox), forgotten once the panel's own copy is in its chat
// (settleInbox), emptied on sign-out. Reads and writes are coordinated with the extension,
// which runs in its own process.
enum PushInbox {
  // Each kept push's data as JSON ({type, m}), oldest first.
  static func pushes() -> [String] {
    guard let url = file() else { return [] }
    var out: [String] = []
    var failure: NSError?
    NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &failure) { url in
      out = read(url).compactMap { $0["push"] as? String }
    }
    return out
  }

  static func drop(_ ids: [String]) {
    let gone = Set(ids)
    guard !gone.isEmpty, let url = file() else { return }
    var failure: NSError?
    NSFileCoordinator().coordinate(writingItemAt: url, options: .forMerging, error: &failure) { url in
      let all = read(url)
      let kept = all.filter { !gone.contains(($0["id"] as? String) ?? "") }
      if kept.count != all.count { write(kept, to: url) }
    }
  }

  static func clear() {
    guard let url = file() else { return }
    var failure: NSError?
    NSFileCoordinator().coordinate(writingItemAt: url, options: .forDeleting, error: &failure) { url in
      try? FileManager.default.removeItem(at: url)
    }
  }

  private static func file() -> URL? {
    let fm = FileManager.default
    guard let dir = fm.containerURL(forSecurityApplicationGroupIdentifier: SharedInbox.group)?
      .appendingPathComponent("push-inbox", isDirectory: true)
    else { return nil }
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("inbox.json")
  }

  private static func read(_ url: URL) -> [[String: Any]] {
    guard let data = try? Data(contentsOf: url),
          let list = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]]
    else { return [] }
    return list
  }

  private static func write(_ list: [[String: Any]], to url: URL) {
    guard let data = try? JSONSerialization.data(withJSONObject: list) else { return }
    try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}

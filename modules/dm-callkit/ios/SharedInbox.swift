import Foundation

// "Share to Durar": what the share extension (ios/DurarShare) left in the app group, moved
// into the app's caches and handed to JavaScript once (src/messenger/share/inbox.ts).
enum SharedInbox {
  static let group = "group.com.dmworkspaceapp"

  static func take() -> [String: Any]? {
    let fm = FileManager.default
    guard
      let shared = fm.containerURL(forSecurityApplicationGroupIdentifier: group)?
        .appendingPathComponent("shared", isDirectory: true)
    else { return nil }
    let inbox = shared.appendingPathComponent("inbox.json")
    guard let data = try? Data(contentsOf: inbox) else { return nil }
    // Taken: the next share starts a new list.
    try? fm.removeItem(at: inbox)
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }

    let caches = fm.urls(for: .cachesDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("shared", isDirectory: true)
    try? fm.createDirectory(at: caches, withIntermediateDirectories: true)
    var files: [[String: Any]] = []
    for item in json["files"] as? [[String: Any]] ?? [] {
      // Only a plain file name of the extension's own, inside its folder.
      guard let stored = item["file"] as? String, !stored.contains("/"), !stored.hasPrefix(".") else { continue }
      let from = shared.appendingPathComponent(stored)
      let to = caches.appendingPathComponent(stored)
      try? fm.removeItem(at: to)
      do {
        try fm.moveItem(at: from, to: to)
      } catch {
        continue
      }
      files.append([
        "path": to.path,
        "name": item["name"] as? String ?? stored,
        "mime": item["mime"] as? String ?? "application/octet-stream",
        "size": item["size"] as? Int ?? 0,
      ])
    }
    // Files left behind by a share that never finished.
    if let rest = try? fm.contentsOfDirectory(at: shared, includingPropertiesForKeys: [.contentModificationDateKey]) {
      let old = Date().addingTimeInterval(-24 * 60 * 60)
      for url in rest where url.lastPathComponent != "inbox.json" {
        let date = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
        if let date, date < old { try? fm.removeItem(at: url) }
      }
    }
    let text = json["text"] as? String ?? ""
    if files.isEmpty && text.isEmpty { return nil }
    return ["files": files, "text": text]
  }
}

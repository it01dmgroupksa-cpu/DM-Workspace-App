import Foundation
import UserNotifications

// Chat pushes from the panel carry mutable-content, so iOS hands them here before showing
// them. The message (the push's m) is kept in the app group for Messenger, which shows it
// when it opens, also when the notification was cleared or the phone is offline then
// (modules/dm-callkit/ios/PushInbox.swift reads it; src/messenger/notify.ts seedInbox).
// The notification itself is shown unchanged, at once.
final class NotificationService: UNNotificationServiceExtension {
  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    NotifyInbox.save(request.content.userInfo)
    contentHandler(request.content)
  }
}

// The same file and rules as the app's PushInbox.swift: inbox.json in the app group's
// "push-inbox" folder, a list of {id, at (ms), push (the push's data as JSON: type and m)},
// one per message, at most 500, none older than 7 days. Only the message is kept, never the
// rest of the push. Protected until the phone is first unlocked after a restart.
enum NotifyInbox {
  static let group = "group.com.dmworkspaceapp"
  static let limit = 500
  static let keepMs: Double = 7 * 24 * 60 * 60 * 1000

  static func save(_ userInfo: [AnyHashable: Any]) {
    guard let entry = entry(userInfo), let url = file() else { return }
    let id = entry["id"] as? String
    let now = Date().timeIntervalSince1970 * 1000
    var failure: NSError?
    // The app may be reading or forgetting entries at the same moment.
    NSFileCoordinator().coordinate(writingItemAt: url, options: .forMerging, error: &failure) { url in
      var list = read(url).filter {
        ($0["id"] as? String) != id && now - (($0["at"] as? Double) ?? 0) < keepMs
      }
      list.append(entry)
      if list.count > limit { list.removeFirst(list.count - limit) }
      write(list, to: url)
    }
  }

  // Expo puts the push's data under "body": an object, or JSON text. Only a chat message
  // carrying its message (m, an object or JSON text) with an id counts.
  static func entry(_ userInfo: [AnyHashable: Any]) -> [String: Any]? {
    guard let body = object(userInfo["body"]), body["type"] as? String == "message",
          let m = object(body["m"]), let id = m["id"] as? String, !id.isEmpty
    else { return nil }
    let push: [String: Any] = ["type": "message", "m": m]
    guard JSONSerialization.isValidJSONObject(push),
          let data = try? JSONSerialization.data(withJSONObject: push),
          let text = String(data: data, encoding: .utf8)
    else { return nil }
    return ["id": id, "at": Date().timeIntervalSince1970 * 1000, "push": text]
  }

  static func object(_ value: Any?) -> [String: Any]? {
    if let dict = value as? [String: Any] { return dict }
    guard let text = value as? String, let data = text.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  static func file() -> URL? {
    let fm = FileManager.default
    guard let dir = fm.containerURL(forSecurityApplicationGroupIdentifier: group)?
      .appendingPathComponent("push-inbox", isDirectory: true)
    else { return nil }
    try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("inbox.json")
  }

  static func read(_ url: URL) -> [[String: Any]] {
    guard let data = try? Data(contentsOf: url),
          let list = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]]
    else { return [] }
    return list
  }

  static func write(_ list: [[String: Any]], to url: URL) {
    guard let data = try? JSONSerialization.data(withJSONObject: list) else { return }
    try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}

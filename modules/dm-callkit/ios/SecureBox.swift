import CryptoKit
import Foundation
import Security

/**
 Encrypts what Messenger keeps on the phone (chats, recent messages, drafts, the outgoing
 queue: src/messenger/box.ts) with AES-GCM. The key is made on first use and lives only in
 this phone's Keychain (after first unlock, this device only), so a backup or a copied
 app folder can't be read without the phone.
 */
enum SecureBox {
  private static let service = "com.dmworkspaceapp.securebox"
  private static let account = "messenger-cache-key"
  private static let prefix = "dmbox1:"
  private static var cached: SymmetricKey?
  private static let lock = NSLock()

  private static func key() -> SymmetricKey? {
    lock.lock()
    defer { lock.unlock() }
    if let cached = cached { return cached }
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
    ]
    var item: CFTypeRef?
    if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data {
      cached = SymmetricKey(data: data)
      return cached
    }
    let fresh = SymmetricKey(size: .bits256)
    let data = fresh.withUnsafeBytes { Data($0) }
    let add: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      kSecValueData as String: data,
    ]
    guard SecItemAdd(add as CFDictionary, nil) == errSecSuccess else { return nil }
    cached = fresh
    return fresh
  }

  // nil when it can't be sealed (no key yet: the phone was never unlocked since starting).
  static func seal(_ text: String) -> String? {
    guard let key = key(), let box = try? AES.GCM.seal(Data(text.utf8), using: key),
      let combined = box.combined
    else { return nil }
    return prefix + combined.base64EncodedString()
  }

  // Text that was never sealed (saved by an older app) comes back as it is.
  static func open(_ text: String) -> String? {
    guard text.hasPrefix(prefix) else { return text }
    guard let key = key(),
      let data = Data(base64Encoded: String(text.dropFirst(prefix.count))),
      let box = try? AES.GCM.SealedBox(combined: data),
      let plain = try? AES.GCM.open(box, using: key)
    else { return nil }
    return String(data: plain, encoding: .utf8)
  }

  // Messenger's saved chats and queued files stay out of iCloud and computer backups.
  static func excludeFromBackup() {
    let fm = FileManager.default
    var dirs: [URL] = []
    if let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
      let bundle = Bundle.main.bundleIdentifier ?? ""
      dirs.append(support.appendingPathComponent(bundle).appendingPathComponent("RCTAsyncLocalStorage_V1"))
      dirs.append(support.appendingPathComponent("RCTAsyncLocalStorage_V1"))
    }
    if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
      dirs.append(docs.appendingPathComponent("messenger-outbox"))
      // expo-sqlite's folder: Messenger's own store (src/messenger/kvStore.ts) from the next build.
      dirs.append(docs.appendingPathComponent("SQLite"))
    }
    for var dir in dirs where fm.fileExists(atPath: dir.path) {
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? dir.setResourceValues(values)
    }
  }
}

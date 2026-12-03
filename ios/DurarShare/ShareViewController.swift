import UIKit
import UniformTypeIdentifiers

// "Share to Durar" from other apps. The extension copies what was shared into the app
// group's "shared" folder, lists it in inbox.json, and opens Durar, where the person picks
// the chat (DmCallKitModule.takeShared, src/messenger/share). If Durar cannot be opened
// from here, the share waits there until Durar is next opened.
final class ShareViewController: UIViewController {
  static let group = "group.com.dmworkspaceapp"
  private let label = UILabel()
  private var started = false

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor.black.withAlphaComponent(0.35)
    label.text = "Opening Durar…"
    label.textColor = .white
    label.font = .preferredFont(forTextStyle: .headline)
    label.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(label)
    NSLayoutConstraint.activate([
      label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
    ])
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if started { return }
    started = true
    collect { [weak self] files, text in
      guard let self else { return }
      if files.isEmpty && text.isEmpty {
        self.finish("Nothing here can be sent with Durar.")
        return
      }
      do {
        try Self.addToInbox(files: files, text: text)
      } catch {
        self.finish("Durar could not take this. Please try again.")
        return
      }
      self.openDurar()
      self.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
  }

  private func finish(_ message: String) {
    label.text = message
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { [weak self] in
      self?.extensionContext?.completeRequest(returningItems: nil, completionHandler: nil)
    }
  }

  // MARK: reading what was shared

  private func collect(_ done: @escaping ([[String: Any]], String) -> Void) {
    let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? [])
      .flatMap { $0.attachments ?? [] }
    var files: [[String: Any]] = []
    var texts: [String] = []
    let lock = NSLock()
    let all = DispatchGroup()
    for provider in providers.prefix(30) {
      all.enter()
      read(provider) { file, text in
        lock.lock()
        if let file { files.append(file) }
        if let text, !text.isEmpty { texts.append(text) }
        lock.unlock()
        all.leave()
      }
    }
    all.notify(queue: .main) {
      done(files, texts.joined(separator: "\n"))
    }
  }

  private func read(_ provider: NSItemProvider, _ done: @escaping ([String: Any]?, String?) -> Void) {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
    // A file, photo or video: anything with data that is not just a link or text.
    if let type = types.first(where: { $0.conforms(to: .data) && !$0.conforms(to: .url) && !$0.conforms(to: .text) })
      ?? types.first(where: { $0.conforms(to: .fileURL) }) {
      provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        // The file is only there during this callback: copy it now.
        guard let url, let file = Self.keep(url, type: type, suggested: provider.suggestedName) else {
          return done(nil, nil)
        }
        done(file, nil)
      }
      return
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
      provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
        done(nil, (item as? URL)?.absoluteString ?? (item as? String))
      }
      return
    }
    if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
      provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
        done(nil, item as? String)
      }
      return
    }
    done(nil, nil)
  }

  // MARK: the app group inbox

  static func folder() -> URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
      .appendingPathComponent("shared", isDirectory: true)
  }

  private static func keep(_ url: URL, type: UTType, suggested: String?) -> [String: Any]? {
    guard let dir = folder() else { return nil }
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let fileType = UTType(filenameExtension: url.pathExtension) ?? type
    let ext = url.pathExtension.isEmpty ? (type.preferredFilenameExtension ?? "bin") : url.pathExtension
    // Stored under a plain name of ours; the original name travels in inbox.json.
    let stored = "\(UUID().uuidString).\(ext.lowercased())"
    do {
      try FileManager.default.copyItem(at: url, to: dir.appendingPathComponent(stored))
    } catch {
      return nil
    }
    var name = url.lastPathComponent
    if let suggested, !suggested.isEmpty {
      name = (suggested as NSString).pathExtension.isEmpty ? "\(suggested).\(ext)" : suggested
    }
    let size = (try? FileManager.default.attributesOfItem(atPath: dir.appendingPathComponent(stored).path)[.size] as? NSNumber)??.intValue ?? 0
    return [
      "file": stored,
      "name": name,
      "mime": fileType.preferredMIMEType ?? type.preferredMIMEType ?? "application/octet-stream",
      "size": size,
    ]
  }

  // Added to what is already waiting, so two quick shares are both kept.
  static func addToInbox(files: [[String: Any]], text: String) throws {
    guard let dir = folder() else { throw CocoaError(.fileNoSuchFile) }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let inbox = dir.appendingPathComponent("inbox.json")
    var current: [String: Any] = [:]
    if let data = try? Data(contentsOf: inbox),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
      current = json
    }
    let oldFiles = current["files"] as? [[String: Any]] ?? []
    let oldText = current["text"] as? String ?? ""
    current["files"] = oldFiles + files
    current["text"] = [oldText, text].filter { !$0.isEmpty }.joined(separator: "\n")
    let data = try JSONSerialization.data(withJSONObject: current)
    try data.write(to: inbox, options: .atomic)
  }

  // MARK: opening Durar

  // Extensions may not open other apps directly; the share sheet's own application object,
  // found up the responder chain, can. Called through the runtime (the method is marked
  // unavailable to extensions), with its three arguments: URL, options, no completion.
  private typealias OpenURL = @convention(c) (AnyObject, Selector, NSURL, NSDictionary, AnyObject?) -> Void

  private func openDurar() {
    guard let url = NSURL(string: "dmworkspace://share") else { return }
    let selector = NSSelectorFromString("openURL:options:completionHandler:")
    var responder: UIResponder? = self
    while let current = responder {
      if let app = current as? UIApplication, app.responds(to: selector) {
        let open = unsafeBitCast(app.method(for: selector), to: OpenURL.self)
        open(app, selector, url, NSDictionary(), nil)
        return
      }
      responder = current.next
    }
  }
}

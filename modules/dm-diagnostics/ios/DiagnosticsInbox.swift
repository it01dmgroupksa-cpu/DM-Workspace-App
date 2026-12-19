import Foundation
import MetricKit

// MetricKit's crash and hang reports for this app (no third-party service). From iOS 15 a crash's
// report arrives at the next launch. Each is kept in a small file (Application Support/
// DmDiagnostics/inbox.json, the newest 20) until JavaScript has sent it to the panel
// (deviceHealth.ts), so one that arrives before JavaScript runs, or while the phone is offline, is
// not lost. MetricKit can hand a report out again (pastDiagnosticPayloads at launch): one seen
// before (the same times, signal and stack) is not kept twice.
final class DiagnosticsInbox: NSObject, MXMetricManagerSubscriber {
  static let shared = DiagnosticsInbox()

  weak var module: DmDiagnosticsModule?

  private let queue = DispatchQueue(label: "com.dmworkspaceapp.diagnostics")
  private var started = false
  private let maxKept = 20
  private let maxSeen = 100
  private let seenKey = "dm.diagnostics.seen"
  private let summaryKey = "dm.diagnostics.summary"
  // What the run before this one was (setSummary: the app update it ran).
  private var lastRun: String?

  private lazy var fileURL: URL? = {
    guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
    else { return nil }
    let dir = support.appendingPathComponent("DmDiagnostics", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("inbox.json")
  }()

  func start() {
    let first: Bool = queue.sync {
      if started { return false }
      started = true
      lastRun = UserDefaults.standard.string(forKey: summaryKey)
      return true
    }
    guard first else { return }
    MXMetricManager.shared.add(self)
    let past = MXMetricManager.shared.pastDiagnosticPayloads
    if !past.isEmpty { keep(past) }
  }

  // MXMetricManagerSubscriber: diagnostics (crashes, hangs) for this app.
  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    keep(payloads)
  }

  // MARK: JavaScript

  func list() -> [[String: Any]] {
    queue.sync { read() }
  }

  func drop(_ ids: [String]) {
    queue.sync {
      let gone = Set(ids)
      write(read().filter { !gone.contains(($0["id"] as? String) ?? "") })
    }
  }

  func setSummary(_ text: String) {
    UserDefaults.standard.set(String(text.prefix(128)), forKey: summaryKey)
  }

  // MARK: Keeping

  private func keep(_ payloads: [MXDiagnosticPayload]) {
    var entries: [[String: Any]] = []
    for payload in payloads {
      for crash in payload.crashDiagnostics ?? [] { entries.append(crashEntry(crash, payload)) }
      for hang in payload.hangDiagnostics ?? [] { entries.append(hangEntry(hang, payload)) }
    }
    guard !entries.isEmpty else { return }
    var added = 0
    queue.sync {
      var seen = UserDefaults.standard.stringArray(forKey: seenKey) ?? []
      var kept = read()
      for entry in entries {
        guard let id = entry["id"] as? String, !seen.contains(id) else { continue }
        seen.append(id)
        kept.append(entry)
        added += 1
      }
      guard added > 0 else { return }
      if kept.count > maxKept { kept.removeFirst(kept.count - maxKept) }
      if seen.count > maxSeen { seen.removeFirst(seen.count - maxSeen) }
      UserDefaults.standard.set(seen, forKey: seenKey)
      write(kept)
    }
    if added > 0 {
      let count = added
      DispatchQueue.main.async { self.module?.emit("DmDiagnosticsReceived", ["count": count]) }
    }
  }

  private func base(
    _ diagnostic: MXDiagnostic, type: String, payload: MXDiagnosticPayload, stack: String, sign: String
  ) -> [String: Any] {
    let begin = payload.timeStampBegin.timeIntervalSince1970 * 1000
    let end = payload.timeStampEnd.timeIntervalSince1970 * 1000
    var entry: [String: Any] = [
      "id": "\(type)-\(Int64(begin))-\(Int64(end))-\(DiagnosticsInbox.hash(sign + "\n" + stack))",
      "type": type,
      "at": end,
      "begin": begin,
      "appVersion": diagnostic.applicationVersion,
      "build": diagnostic.metaData.applicationBuildVersion,
      "os": diagnostic.metaData.osVersion,
      "device": diagnostic.metaData.deviceType,
      "stack": stack,
    ]
    if let lastRun = lastRun { entry["lastRun"] = lastRun }
    return entry
  }

  private func crashEntry(_ crash: MXCrashDiagnostic, _ payload: MXDiagnosticPayload) -> [String: Any] {
    var extra: [String: Any] = [:]
    if let v = crash.exceptionType { extra["exceptionType"] = v.intValue }
    if let v = crash.exceptionCode { extra["exceptionCode"] = v.doubleValue }
    if let v = crash.signal { extra["signal"] = v.intValue }
    if let v = crash.terminationReason { extra["terminationReason"] = String(v.prefix(500)) }
    if let v = crash.virtualMemoryRegionInfo { extra["vmRegion"] = String(v.prefix(300)) }
    if #available(iOS 17.0, *), let reason = crash.exceptionReason {
      extra["objcException"] = String("\(reason.exceptionName): \(reason.composedMessage)".prefix(500))
    }
    let sign = extra.keys.sorted().map { "\($0)=\(extra[$0]!)" }.joined(separator: ";")
    var entry = base(
      crash, type: "crash", payload: payload, stack: DiagnosticsInbox.frames(crash.callStackTree), sign: sign)
    entry.merge(extra) { _, new in new }
    return entry
  }

  private func hangEntry(_ hang: MXHangDiagnostic, _ payload: MXDiagnosticPayload) -> [String: Any] {
    let ms = hang.hangDuration.converted(to: .milliseconds).value
    var entry = base(
      hang, type: "hang", payload: payload, stack: DiagnosticsInbox.frames(hang.callStackTree),
      sign: "hang=\(Int64(ms))")
    entry["hangMs"] = ms
    return entry
  }

  // The attributed thread's frames, innermost first: "binary + offset" (symbolicated elsewhere).
  static func frames(_ tree: MXCallStackTree, limit: Int = 40) -> String {
    guard
      let json = try? JSONSerialization.jsonObject(with: tree.jsonRepresentation()) as? [String: Any],
      let stacks = json["callStacks"] as? [[String: Any]]
    else { return "" }
    let stack = stacks.first(where: { ($0["threadAttributed"] as? Bool) == true }) ?? stacks.first
    var lines: [String] = []
    var frame = (stack?["callStackRootFrames"] as? [[String: Any]])?.first
    while let f = frame, lines.count < limit {
      let binary = f["binaryName"] as? String ?? "?"
      let offset = (f["offsetIntoBinaryTextSegment"] as? NSNumber)?.int64Value ?? 0
      lines.append("\(binary) + \(offset)")
      frame = (f["subFrames"] as? [[String: Any]])?.first
    }
    return lines.joined(separator: "\n")
  }

  // FNV-1a: a short, stable fingerprint.
  static func hash(_ text: String) -> String {
    var h: UInt64 = 0xcbf2_9ce4_8422_2325
    for byte in text.utf8 {
      h ^= UInt64(byte)
      h = h &* 0x0000_0100_0000_01b3
    }
    return String(h, radix: 16)
  }

  // MARK: The file (only on `queue`)

  private func read() -> [[String: Any]] {
    guard let url = fileURL, let data = try? Data(contentsOf: url),
      let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    else { return [] }
    return list
  }

  private func write(_ list: [[String: Any]]) {
    guard let url = fileURL, let data = try? JSONSerialization.data(withJSONObject: list) else { return }
    try? data.write(to: url, options: .atomic)
  }
}

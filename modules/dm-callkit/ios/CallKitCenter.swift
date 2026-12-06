import AVFoundation
import CallKit
import Foundation
import Intents
import LiveKitWebRTC
import PushKit

/**
 Rings Messenger calls on iPhone the way a phone call rings: the full CallKit screen,
 even on the lock screen and with the app closed, woken by a VoIP push from the panel
 (lib/messenger/apns.ts). The call itself (LiveKit) and its screen stay in JavaScript.

 Apple's rule: every VoIP push must report a call to CallKit at once, or iOS stops
 delivering them. So a "stop ringing" push reports the call and ends it straight away
 (it is usually the call that is already ringing).
 */
final class CallKitCenter: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = CallKitCenter()
  static let blockedKey = "DmCallKit.blockedConversations"
  // The panel's clock minus this phone's (ms), learned from the server's replies, so a
  // phone whose clock is wrong doesn't take every ring for a late one.
  static let clockOffsetKey = "DmCallKit.clockOffset"

  weak var module: DmCallKitModule? {
    didSet {
      if let token = voipToken { module?.emit("DmCallKitToken", ["token": token]) }
    }
  }
  private(set) var voipToken: String?

  private struct Info {
    let callId: String
    let conversationId: String
    let video: Bool
    let outgoing: Bool
    var answered: Bool
    // The panel's signed link to decline without the app (lib/messenger/push.ts).
    var declineUrl: String = ""
  }

  // POSTs one of the panel's signed call links (ring confirmation, decline). Best effort.
  private func post(_ link: String?) {
    guard let link = link, link.hasPrefix("https://"), let url = URL(string: link) else { return }
    var request = URLRequest(url: url, timeoutInterval: 8)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = Data("{}".utf8)
    URLSession.shared.dataTask(with: request).resume()
  }

  private var registry: PKPushRegistry?
  private var calls: [UUID: Info] = [:]
  private var pending: [[String: Any]] = []
  // Changes the app asked for itself: CallKit confirms them, JavaScript already knows.
  private var fromApp = Set<UUID>()
  private var muteFromApp = Set<UUID>()
  private let controller = CXCallController()

  private lazy var provider: CXProvider = {
    let config = CXProviderConfiguration()
    config.supportsVideo = true
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    // Calls show in the Phone app's Recents; tapping one calls back through the app
    // (INStartCallIntent, handled by DmCallKitAppDelegate).
    config.includesCallsInRecents = true
    let provider = CXProvider(configuration: config)
    provider.setDelegate(self, queue: nil)
    return provider
  }()

  func start() {
    guard registry == nil else { return }
    let registry = PKPushRegistry(queue: .main)
    registry.delegate = self
    registry.desiredPushTypes = [.voIP]
    self.registry = registry
    _ = provider
  }

  // MARK: PushKit

  func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
    let token = pushCredentials.token.map { String(format: "%02x", $0) }.joined()
    voipToken = token
    module?.emit("DmCallKitToken", ["token": token])
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    voipToken = nil
  }

  func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    let data = payload.dictionaryPayload
    let callId = data["callId"] as? String ?? ""
    let uuid = UUID(uuidString: callId) ?? UUID()
    let caller = data["caller"] as? String ?? "DM Workspace"
    let video = data["video"] as? Bool ?? false
    let conversationId = data["conversationId"] as? String ?? ""
    let update = CXCallUpdate()
    // The handle is the chat, so a call back from Recents knows where to call.
    update.remoteHandle = CXHandle(type: .generic, value: conversationId.isEmpty ? caller : conversationId)
    update.localizedCallerName = caller
    update.hasVideo = video
    // Hold: another call (a phone call, WhatsApp) can be answered with "Hold & Accept".
    update.supportsHolding = true
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    // A ring that arrived after the caller gave up (sentAt is the panel's clock, in ms):
    // Apple still requires it to be reported, so report it and end it at once.
    // The panel's clock is corrected by the offset learned from its replies; without one, only
    // a ring far too old to be real counts as late (a wrong phone clock must not end calls).
    let sentAt = (data["sentAt"] as? NSNumber)?.doubleValue ?? 0
    let offset = UserDefaults.standard.object(forKey: CallKitCenter.clockOffsetKey) as? Double
    let age = Date().timeIntervalSince1970 * 1000 + (offset ?? 0) - sentAt
    let late = sentAt > 0 && age > (offset == nil ? 600_000 : 45_000)
    // A call from someone this employee blocked: report it (Apple's rule) and end it at
    // once. It isn't declined, so the caller sees "No answer", not that they are blocked.
    let blocked = (UserDefaults.standard.stringArray(forKey: CallKitCenter.blockedKey) ?? [])
      .contains(conversationId)
    if (data["type"] as? String) == "call" && !late && calls[uuid] == nil && blocked && !conversationId.isEmpty {
      provider.reportNewIncomingCall(with: uuid, update: update) { _ in
        self.provider.reportCall(with: uuid, endedAt: Date(), reason: .declinedElsewhere)
        completion()
      }
      return
    }
    if (data["type"] as? String) == "call" && !late && calls[uuid] == nil {
      calls[uuid] = Info(
        callId: callId,
        conversationId: data["conversationId"] as? String ?? "",
        video: video,
        outgoing: false,
        answered: false,
        declineUrl: data["declineUrl"] as? String ?? ""
      )
      provider.reportNewIncomingCall(with: uuid, update: update) { error in
        if error != nil {
          self.calls[uuid] = nil
        } else {
          // It is ringing: the caller sees "Ringing", and the panel stops re-sending.
          self.post(data["ackUrl"] as? String)
        }
        completion()
      }
      return
    }
    // The same call pushed again while it rings: nothing new to show.
    if (data["type"] as? String) == "call" && calls[uuid] != nil {
      completion()
      return
    }
    // Stop ringing: the caller hung up, it was answered elsewhere, or nobody answered.
    let reason: CXCallEndedReason = (data["missed"] as? Bool) == true ? .unanswered : .remoteEnded
    // Answered here: the push was meant for this person's other phones. Never end it.
    if calls[uuid]?.answered == true {
      completion()
      return
    }
    if calls.removeValue(forKey: uuid) != nil {
      provider.reportCall(with: uuid, endedAt: Date(), reason: reason)
      completion()
      return
    }
    provider.reportNewIncomingCall(with: uuid, update: update) { _ in
      self.provider.reportCall(with: uuid, endedAt: Date(), reason: reason)
      completion()
    }
  }

  // MARK: CallKit

  func providerDidReset(_ provider: CXProvider) {
    calls.removeAll()
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard var info = calls[action.callUUID] else {
      action.fail()
      return
    }
    info.answered = true
    calls[action.callUUID] = info
    if fromApp.remove(action.callUUID) == nil {
      send("DmCallKitAnswer", info)
    }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    if let info = calls.removeValue(forKey: action.callUUID), fromApp.remove(action.callUUID) == nil {
      // Declined on the lock screen: tell the panel straight away, without waiting for the
      // app to start. JavaScript declines again through the relay when it runs; the panel
      // treats a repeat as nothing new.
      if !info.outgoing && !info.answered { post(info.declineUrl) }
      send("DmCallKitEnd", info)
    }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
    provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: Date())
    action.fulfill()
  }

  // Mute from CallKit's screen, the lock screen, AirPods or a car: the app's call follows.
  func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
    if muteFromApp.remove(action.callUUID) == nil, let info = calls[action.callUUID] {
      emitState("DmCallKitMute", info, ["muted": action.isMuted])
    }
    action.fulfill()
  }

  // Hold: another call was answered with "Hold & Accept" (or taken off hold). The app's
  // call stops sending its microphone and camera while held.
  func provider(_ provider: CXProvider, perform action: CXSetHeldCallAction) {
    if let info = calls[action.callUUID] {
      emitState("DmCallKitHold", info, ["held": action.isOnHold])
    }
    action.fulfill()
  }

  // CallKit owns the audio session during a call; hand it to WebRTC when it is ready.
  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    LKRTCAudioSession.sharedInstance().audioSessionDidActivate(audioSession)
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    LKRTCAudioSession.sharedInstance().audioSessionDidDeactivate(audioSession)
  }

  // MARK: From JavaScript

  func takePending() -> [[String: Any]] {
    let out = pending
    pending.removeAll()
    return out
  }

  // Kept in UserDefaults so a VoIP push that wakes a closed app already knows them.
  func setBlockedConversations(_ ids: [String]) {
    UserDefaults.standard.set(ids, forKey: CallKitCenter.blockedKey)
  }

  func has(callId: String) -> Bool {
    guard let uuid = UUID(uuidString: callId) else { return false }
    return calls[uuid] != nil
  }

  func startOutgoing(callId: String, conversationId: String = "", name: String, video: Bool) {
    guard let uuid = UUID(uuidString: callId), calls[uuid] == nil else { return }
    calls[uuid] = Info(callId: callId, conversationId: conversationId, video: video, outgoing: true, answered: true)
    let handle = CXHandle(type: .generic, value: conversationId.isEmpty ? name : conversationId)
    let action = CXStartCallAction(call: uuid, handle: handle)
    action.isVideo = video
    controller.request(CXTransaction(action: action)) { error in
      guard error == nil else { return }
      // The name shown on the lock screen and in Recents (the handle is the chat's id).
      let update = CXCallUpdate()
      update.remoteHandle = handle
      update.localizedCallerName = name
      update.hasVideo = video
      update.supportsHolding = true
      update.supportsGrouping = false
      update.supportsUngrouping = false
      update.supportsDTMF = false
      self.provider.reportCall(with: uuid, updated: update)
    }
  }

  // Muted or unmuted in the app's own screen: CallKit's screen shows the same.
  func setMuted(callId: String, muted: Bool) {
    guard let uuid = UUID(uuidString: callId), calls[uuid] != nil else { return }
    muteFromApp.insert(uuid)
    controller.request(CXTransaction(action: CXSetMutedCallAction(call: uuid, muted: muted))) { error in
      if error != nil { self.muteFromApp.remove(uuid) }
    }
  }

  // A call back from the Phone app's Recents (or Siri): the chat to call, kept for
  // JavaScript that starts later as well as sent live.
  func callBack(conversationId: String, video: Bool) {
    guard !conversationId.isEmpty else { return }
    let stamp = Int(Date().timeIntervalSince1970 * 1000)
    send("DmCallKitStart", Info(
      callId: "start:\(conversationId):\(stamp)",
      conversationId: conversationId,
      video: video,
      outgoing: true,
      answered: false
    ))
  }

  func setClockOffset(_ ms: Double) {
    UserDefaults.standard.set(ms, forKey: CallKitCenter.clockOffsetKey)
  }

  func answeredInApp(callId: String) {
    guard let uuid = UUID(uuidString: callId), let info = calls[uuid], !info.answered else { return }
    fromApp.insert(uuid)
    controller.request(CXTransaction(action: CXAnswerCallAction(call: uuid))) { error in
      if error != nil { self.fromApp.remove(uuid) }
    }
  }

  func reportConnected(callId: String) {
    guard let uuid = UUID(uuidString: callId), let info = calls[uuid], info.outgoing else { return }
    provider.reportOutgoingCall(with: uuid, connectedAt: Date())
  }

  func endFromApp(callId: String) {
    guard let uuid = UUID(uuidString: callId), calls[uuid] != nil else { return }
    fromApp.insert(uuid)
    controller.request(CXTransaction(action: CXEndCallAction(call: uuid))) { error in
      if error != nil {
        self.fromApp.remove(uuid)
        self.calls[uuid] = nil
        self.provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
      }
    }
  }

  // Mute and hold: live only (they mean nothing to an app that starts later).
  private func emitState(_ event: String, _ info: Info, _ extra: [String: Any]) {
    var body: [String: Any] = ["callId": info.callId, "conversationId": info.conversationId]
    extra.forEach { body[$0.key] = $0.value }
    module?.emit(event, body)
  }

  // Delivered live, and also kept for JavaScript that starts later (a cold start from
  // the lock screen). JavaScript ignores the copy it has already handled.
  private func send(_ event: String, _ info: Info) {
    let body: [String: Any] = [
      "event": event,
      "callId": info.callId,
      "conversationId": info.conversationId,
      "video": info.video,
    ]
    pending.append(body)
    if pending.count > 20 { pending.removeFirst(pending.count - 20) }
    module?.emit(event, body)
  }
}

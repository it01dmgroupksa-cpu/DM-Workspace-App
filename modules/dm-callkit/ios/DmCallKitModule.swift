import ExpoModulesCore
import Intents
import UIKit

// JavaScript's handle on CallKit (src/messenger/callKit.ts).
// Events: DmCallKitToken { token }, DmCallKitAnswer / DmCallKitEnd / DmCallKitStart
// { callId, conversationId, video }, DmCallKitMute { callId, muted }, DmCallKitHold
// { callId, held }, DmAudioRoute { output, external }, DmProximity { near }.
public class DmCallKitModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DmCallKit")

    Events(
      "DmCallKitToken", "DmCallKitAnswer", "DmCallKitEnd", "DmCallKitStart",
      "DmCallKitMute", "DmCallKitHold", "DmAudioRoute", "DmProximity")

    OnCreate {
      CallKitCenter.shared.module = self
      PhoneAudio.shared.module = self
      PhoneAudio.shared.start()
    }

    OnDestroy {
      if CallKitCenter.shared.module === self { CallKitCenter.shared.module = nil }
      if PhoneAudio.shared.module === self { PhoneAudio.shared.module = nil }
    }

    // The VoIP token, once Apple has given one (also sent as DmCallKitToken).
    Function("voipToken") { () -> String? in
      CallKitCenter.shared.voipToken
    }

    // Answers and hang-ups that happened before JavaScript was listening (the push woke
    // the app, the person answered on the lock screen). Each is handed out once.
    Function("pendingActions") { () -> [[String: Any]] in
      CallKitCenter.shared.takePending()
    }

    // CallKit is already ringing this call (so the app need not ring too).
    Function("has") { (callId: String) -> Bool in
      CallKitCenter.shared.has(callId: callId)
    }

    Function("startOutgoing") { (callId: String, name: String, video: Bool) in
      CallKitCenter.shared.startOutgoing(callId: callId, name: name, video: video)
    }

    // An outgoing call under its chat's id, so it can be called back from Recents.
    Function("startOutgoingCall") { (callId: String, conversationId: String, name: String, video: Bool) in
      CallKitCenter.shared.startOutgoing(callId: callId, conversationId: conversationId, name: name, video: video)
    }

    // Muted in the app's own screen: CallKit's screen shows the same.
    Function("setMuted") { (callId: String, muted: Bool) in
      CallKitCenter.shared.setMuted(callId: callId, muted: muted)
    }

    // The panel's clock minus this phone's (ms), to judge late rings.
    Function("setClockOffset") { (ms: Double) in
      CallKitCenter.shared.setClockOffset(ms)
    }

    // Where sound goes now, and whether AirPods, a headset or a car are connected.
    Function("audioRoute") { () -> [String: Any] in
      PhoneAudio.shared.route()
    }

    // The screen dark at the ear (calls on the earpiece, voice notes held to the ear).
    Function("setProximity") { (on: Bool) in
      PhoneAudio.shared.setProximity(on)
    }

    // Messenger's saved chats, encrypted with a key only this phone has (box.ts).
    Function("seal") { (text: String) -> String? in
      SecureBox.seal(text)
    }

    Function("open") { (text: String) -> String? in
      SecureBox.open(text)
    }

    Function("excludeFromBackup") {
      SecureBox.excludeFromBackup()
    }

    // Answered in the app's own screen (not CallKit's): tell CallKit so it stops ringing.
    Function("answered") { (callId: String) in
      CallKitCenter.shared.answeredInApp(callId: callId)
    }

    Function("reportConnected") { (callId: String) in
      CallKitCenter.shared.reportConnected(callId: callId)
    }

    // Direct chats with people this employee blocked: their calls end without ringing.
    Function("setBlockedConversations") { (ids: [String]) in
      CallKitCenter.shared.setBlockedConversations(ids)
    }

    Function("endCall") { (callId: String) in
      CallKitCenter.shared.endFromApp(callId: callId)
    }

    // Video calls' "Touch up" (DmBeautyProcessor.m), which reads this switch.
    // "Share to Durar": what was shared from another app and not yet sent, or nil.
    Function("takeShared") { () -> [String: Any]? in
      SharedInbox.take()
    }

    // Chat pushes the notification extension kept (PushInbox.swift), off the JS thread.
    AsyncFunction("pushInbox") { () -> [String] in
      PushInbox.pushes()
    }

    Function("dropPushInbox") { (ids: [String]) in
      PushInbox.drop(ids)
    }

    Function("clearPushInbox") {
      PushInbox.clear()
    }

    Function("setBeauty") { (on: Bool) in
      UserDefaults.standard.set(on, forKey: "dm.beauty")
    }
  }

  func emit(_ name: String, _ body: [String: Any]) {
    sendEvent(name, body)
  }
}

// Starts PushKit at launch, so a VoIP push that wakes the app finds it ready.
public class DmCallKitAppDelegate: BaseExpoAppDelegateSubscriber, ExpoAppDelegateSubscriberProtocol {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    CallKitCenter.shared.start()
    return true
  }

  // A Messenger call tapped in the Phone app's Recents (or asked of Siri): call back.
  public func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    guard let intent = userActivity.interaction?.intent as? INStartCallIntent,
      let handle = intent.contacts?.first?.personHandle?.value
    else { return false }
    CallKitCenter.shared.callBack(
      conversationId: handle, video: intent.callCapability == .videoCall)
    return true
  }
}

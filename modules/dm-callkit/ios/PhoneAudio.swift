import AVFoundation
import UIKit

/**
 The phone's audio route and proximity sensor, for JavaScript (src/messenger/callKit.ts).

 - route(): where sound goes now (speaker, receiver, bluetooth, headphones, car, airplay)
   and whether anything besides the phone itself is connected, so the call screen's
   Speaker button can show the truth and offer the system's route picker for AirPods.
 - Proximity: the screen goes dark at the ear; DmProximity { near } tells voice notes to
   move to the earpiece while the phone is held up (raise to listen).
 */
final class PhoneAudio: NSObject {
  static let shared = PhoneAudio()

  weak var module: DmCallKitModule?
  private var observing = false

  func start() {
    guard !observing else { return }
    observing = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(routeChanged),
      name: AVAudioSession.routeChangeNotification, object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(proximityChanged),
      name: UIDevice.proximityStateDidChangeNotification, object: nil)
  }

  func route() -> [String: Any] {
    let session = AVAudioSession.sharedInstance()
    let output = session.currentRoute.outputs.first?.portType
    let name: String
    switch output {
    case .builtInSpeaker?: name = "speaker"
    case .builtInReceiver?: name = "receiver"
    case .bluetoothA2DP?, .bluetoothHFP?, .bluetoothLE?: name = "bluetooth"
    case .headphones?, .usbAudio?: name = "headphones"
    case .carAudio?: name = "car"
    case .airPlay?: name = "airplay"
    default: name = "other"
    }
    let externalOutputs: [AVAudioSession.Port] = [
      .bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .headphones, .usbAudio, .carAudio, .airPlay,
    ]
    let externalInputs: [AVAudioSession.Port] = [.bluetoothHFP, .headsetMic, .usbAudio, .carAudio]
    let external =
      session.currentRoute.outputs.contains { externalOutputs.contains($0.portType) }
      || (session.availableInputs ?? []).contains { externalInputs.contains($0.portType) }
    return ["output": name, "external": external]
  }

  @objc private func routeChanged(_ note: Notification) {
    let body = route()
    DispatchQueue.main.async { self.module?.emit("DmAudioRoute", body) }
  }

  func setProximity(_ on: Bool) {
    DispatchQueue.main.async {
      UIDevice.current.isProximityMonitoringEnabled = on
    }
  }

  @objc private func proximityChanged(_ note: Notification) {
    module?.emit("DmProximity", ["near": UIDevice.current.proximityState])
  }
}

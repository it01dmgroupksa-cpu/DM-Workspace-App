import ExpoModulesCore
import UIKit

// The app's own health checks on iPhone (src/messenger/deviceHealth.ts): MetricKit's crash and
// hang reports (DiagnosticsInbox.swift), kept until JavaScript has sent them to the panel's app
// error log. Event: DmDiagnosticsReceived { count } when new ones arrive while the app runs.
// The battery check is Android's: here it always says there is nothing to change.
public class DmDiagnosticsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DmDiagnostics")

    Events("DmDiagnosticsReceived")

    OnCreate {
      DiagnosticsInbox.shared.module = self
      DiagnosticsInbox.shared.start()
    }

    OnDestroy {
      if DiagnosticsInbox.shared.module === self { DiagnosticsInbox.shared.module = nil }
    }

    // The reports kept, oldest first.
    AsyncFunction("takeDiagnostics") { () -> [[String: Any]] in
      DiagnosticsInbox.shared.list()
    }

    // Sent: they go.
    Function("dropDiagnostics") { (ids: [String]) in
      DiagnosticsInbox.shared.drop(ids)
    }

    // Android only (ActivityManager's exit reasons).
    AsyncFunction("previousExits") { (since: Double, max: Int) -> [[String: Any]] in
      []
    }

    // What this run is (the app update), attached to reports that arrive at the next start.
    Function("setStateSummary") { (text: String) in
      DiagnosticsInbox.shared.setSummary(text)
    }

    Function("isIgnoringBatteryOptimizations") { () -> Bool in
      true
    }

    Function("batteryStatus") { () -> [String: Any] in
      [
        "ignoring": true,
        "restricted": false,
        "powerSave": ProcessInfo.processInfo.isLowPowerModeEnabled,
        "canAsk": false,
      ]
    }

    Function("openBatteryOptimizationSettings") { () -> String in
      "none"
    }
  }

  func emit(_ name: String, _ body: [String: Any]) {
    sendEvent(name, body)
  }
}

// Subscribes to MetricKit at launch, so a report delivered then is kept even before JavaScript runs.
public class DmDiagnosticsAppDelegate: BaseExpoAppDelegateSubscriber, ExpoAppDelegateSubscriberProtocol {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    DiagnosticsInbox.shared.start()
    return true
  }
}

package com.dmworkspaceapp.diagnostics

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The app's own health checks, without third-party services (src/messenger/deviceHealth.ts):
 * - why the app's earlier runs ended (Android 11+: a crash, "isn't responding", killed for memory),
 *   with the main thread's trace for "isn't responding" and the Java stack for a crash
 *   (ExitReasons.kt, CrashFile.kt); JavaScript sends them to the panel's app error log;
 * - this app's battery optimisation, and its exact settings screen (Battery.kt).
 */
class DmDiagnosticsModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("DmDiagnostics")

    OnCreate {
      appContext.reactContext?.let { CrashFile.install(it.applicationContext) }
    }

    // The earlier runs that ended after `since` (ms since 1970), oldest first, at most `max`.
    AsyncFunction("previousExits") { since: Double, max: Int ->
      ExitReasons.read(context, since.toLong(), max)
    }

    // Up to 128 bytes about this run (the app update it runs), handed back with its exit.
    Function("setStateSummary") { text: String ->
      ExitReasons.setSummary(context, text)
    }

    Function("isIgnoringBatteryOptimizations") {
      Battery.ignoring(context)
    }

    Function("batteryStatus") {
      Battery.status(context)
    }

    // Opens the screen where this app's battery optimisation is changed; says which one.
    Function("openBatteryOptimizationSettings") {
      Battery.open(context, appContext.currentActivity)
    }
  }
}

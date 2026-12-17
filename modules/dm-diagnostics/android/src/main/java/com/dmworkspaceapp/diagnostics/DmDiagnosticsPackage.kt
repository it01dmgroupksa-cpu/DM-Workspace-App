package com.dmworkspaceapp.diagnostics

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/**
 * Writes down Java crashes from the moment the app starts (Application.onCreate, through
 * MainApplication's ApplicationLifecycleDispatcher), before React Native and the module itself
 * are up: a crash while the app opens gets its stack reported too (CrashFile.kt).
 * The module installs the same handler again when it is created (a no-op after this).
 */
class DmDiagnosticsPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(
      object : ApplicationLifecycleListener {
        override fun onCreate(application: Application) {
          try {
            CrashFile.install(application)
          } catch (e: Throwable) {
            // Never in the way of the app's start.
          }
        }
      },
    )
}

package com.dmworkspaceapp.diagnostics

import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings

/**
 * This app's battery optimisation (the call check, callCheck.ts): phones that save battery hard
 * hold back call pushes and background work. Android 12+ has three choices per app:
 * Unrestricted (= ignoring optimisations), Optimised, and Restricted (= background restricted).
 */
object Battery {
  private const val ASK = "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"

  fun ignoring(context: Context): Boolean = try {
    (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
      .isIgnoringBatteryOptimizations(context.packageName)
  } catch (e: Exception) {
    true // can't tell: don't nag
  }

  fun restricted(context: Context): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && try {
      (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).isBackgroundRestricted
    } catch (e: Exception) {
      false
    }

  // Builds that may show Android's own "Let the app always run in the background?" question
  // (the direct APK; Google Play builds don't hold the permission).
  @Suppress("DEPRECATION")
  fun canAsk(context: Context): Boolean = try {
    context.packageManager
      .getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
      .requestedPermissions?.contains(ASK) == true
  } catch (e: Exception) {
    false
  }

  fun status(context: Context): Map<String, Any> = mapOf(
    "ignoring" to ignoring(context),
    "restricted" to restricted(context),
    "powerSave" to try {
      (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isPowerSaveMode
    } catch (e: Exception) {
      false
    },
    "canAsk" to canAsk(context),
    "sdk" to Build.VERSION.SDK_INT,
  )

  /**
   * The exact screen for this app:
   * - Restricted: the app's own page in Settings, the only place it is lifted (Battery >
   *   Unrestricted from Android 12, "Background restriction" before); Android's question below
   *   would only add the app to the unoptimised list and leave it restricted;
   * - still optimised, and the build may ask: Android's own question (one tap, no Settings);
   * - else the app's page (Android 12+: Battery > Unrestricted lives there), then the battery
   *   optimisation list (older Android, or a phone without that page).
   * Returns which one opened: "request", "app", "list", or "none".
   */
  fun open(context: Context, activity: Activity?): String {
    val pkg = Uri.parse("package:${context.packageName}")
    val appPage = { Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkg) }
    val tries = mutableListOf<Pair<String, Intent>>()
    if (restricted(context)) tries += "app" to appPage()
    if (!ignoring(context) && canAsk(context))
      tries += "request" to Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, pkg)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) tries += "app" to appPage()
    tries += "list" to Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
    tries += "app" to appPage()
    for ((name, intent) in tries) {
      try {
        if (activity != null) activity.startActivity(intent)
        else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        return name
      } catch (e: Exception) {
        // That screen isn't on this phone: the next one.
      }
    }
    return "none"
  }
}

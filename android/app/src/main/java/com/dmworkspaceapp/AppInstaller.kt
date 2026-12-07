package com.dmworkspaceapp

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import java.io.File

/**
 * The in-app updater (src/messenger/appInstaller.ts). The JavaScript side downloads the newest
 * APK the panel offers into the cache "updates" folder and checks its SHA-256; this side checks
 * that the APK is this app, newer, and signed with the same key, then opens Android's installer,
 * which asks the person once and replaces the app (chats and sign-in stay).
 */
object AppInstaller {
  private const val APK = "application/vnd.android.package-archive"

  @Suppress("DEPRECATION")
  private fun versionCode(info: PackageInfo): Long =
    if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

  fun installed(context: Context): PackageInfo =
    context.packageManager.getPackageInfo(context.packageName, signingFlags())

  @Suppress("DEPRECATION")
  private fun signingFlags() =
    if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

  @Suppress("DEPRECATION")
  private fun signers(info: PackageInfo): Set<String> {
    val list =
      if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners
      else info.signatures
    return list?.map { it.toCharsString() }?.toSet() ?: emptySet()
  }

  fun version(context: Context): Pair<Long, String> {
    val info = installed(context)
    return versionCode(info) to (info.versionName ?: "")
  }

  fun canInstall(context: Context): Boolean =
    Build.VERSION.SDK_INT < 26 || context.packageManager.canRequestPackageInstalls()

  // Android's "Install unknown apps" switch for this app.
  fun openInstallSettings(context: Context) {
    val intent =
      if (Build.VERSION.SDK_INT >= 26)
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}"))
      else Intent(Settings.ACTION_SECURITY_SETTINGS)
    context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  /** Why this APK can't replace the app, or null when it can. */
  fun problem(context: Context, path: String): String? {
    // Google Play installs are updated by Play only (Play policy).
    if (BuildConfig.PLAY_STORE) return "This app is updated from Google Play."
    val file = File(path)
    val folder = File(context.cacheDir, "updates").canonicalFile
    if (file.canonicalFile.parentFile != folder || !file.isFile) return "The update file is missing. It will download again."
    @Suppress("DEPRECATION")
    val apk = context.packageManager.getPackageArchiveInfo(file.path, signingFlags())
      ?: return "The downloaded update is damaged. It will download again."
    if (apk.packageName != context.packageName) return "The downloaded file is not this app."
    val mine = installed(context)
    if (versionCode(apk) <= versionCode(mine)) return "This version is already installed."
    // Signatures of an archive are only read on Android 9+ with the apk's path set.
    if (Build.VERSION.SDK_INT >= 28) {
      val theirs = signers(apk)
      if (theirs.isNotEmpty() && theirs != signers(mine))
        return "This update is signed with a different key than the installed app, so Android would refuse it. Ask IT to build it with the app's own keystore."
    }
    return null
  }

  fun install(context: Context, path: String) {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.share", File(path))
    val intent = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, APK)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
  }
}

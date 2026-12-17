package com.dmworkspaceapp.diagnostics

import android.content.Context
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * A Java crash's stack, written to a small file as the app goes down (Android's own exit record
 * says only "crash"), so the next start can report it (ExitReasons.kt). The handler before it
 * (Crashlytics when configured, then Android's) still runs. Only the newest 5 are kept, 7 days.
 */
object CrashFile {
  data class Crash(val at: Long, val type: String, val message: String, val stack: String)

  private const val KEEP = 5
  private const val DAYS_7 = 7L * 24 * 3600 * 1000

  @Volatile
  private var installed = false

  private fun dir(context: Context) = File(context.filesDir, "dm-diagnostics")

  fun install(context: Context) {
    if (installed) return
    installed = true
    val dir = dir(context)
    val previous = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { thread, error ->
      try {
        write(dir, thread, error)
      } catch (t: Throwable) {
        // Never in the way of the crash itself.
      }
      if (previous != null) {
        previous.uncaughtException(thread, error)
      } else {
        android.os.Process.killProcess(android.os.Process.myPid())
        System.exit(10)
      }
    }
  }

  private fun write(dir: File, thread: Thread, error: Throwable) {
    dir.mkdirs()
    val now = System.currentTimeMillis()
    val text = JSONObject()
      .put("at", now)
      .put("thread", thread.name)
      .put("type", error.javaClass.name)
      .put("message", (error.message ?: "").take(1000))
      .put("stack", Log.getStackTraceString(error).take(8000))
      .toString()
    File(dir, "crash-$now.json").writeText(text)
    dir.listFiles { f -> f.name.startsWith("crash-") }
      ?.sortedByDescending { it.name }
      ?.drop(KEEP)
      ?.forEach { it.delete() }
  }

  // The crashes written after `since`, oldest first; those older than 7 days are removed.
  fun recent(context: Context, since: Long): List<Crash> {
    val files = dir(context).listFiles { f -> f.name.startsWith("crash-") } ?: return emptyList()
    val now = System.currentTimeMillis()
    val out = mutableListOf<Crash>()
    for (file in files) {
      try {
        val json = JSONObject(file.readText())
        val at = json.optLong("at", 0L)
        if (now - at > DAYS_7) {
          file.delete()
          continue
        }
        if (at <= since) continue
        out += Crash(at, json.optString("type"), json.optString("message"), json.optString("stack"))
      } catch (e: Exception) {
        file.delete()
      }
    }
    return out.sortedBy { it.at }
  }
}

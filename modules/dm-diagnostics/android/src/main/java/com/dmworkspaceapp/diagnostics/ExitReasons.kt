package com.dmworkspaceapp.diagnostics

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.annotation.TargetApi
import java.io.InputStream

/**
 * Why the app's earlier runs ended, from Android's own record (ActivityManager
 * .getHistoricalProcessExitReasons, Android 11+). JavaScript decides what is worth reporting
 * (deviceHealth.ts): a crash, "isn't responding" or a kill while in use, not a normal close.
 * Before Android 11 only the Java crashes CrashFile.kt wrote are known.
 */
object ExitReasons {
  // How much of an "isn't responding" trace is read (the main thread comes first) and kept.
  private const val TRACE_READ = 256 * 1024
  private const val TRACE_KEEP = 6000

  fun read(context: Context, since: Long, max: Int): List<Map<String, Any?>> {
    val crashes = CrashFile.recent(context, since)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      // Older Android: the Java crashes alone.
      return crashes.takeLast(max.coerceIn(1, 32)).map { crash ->
        mapOf(
          "reason" to "crash",
          "timestamp" to crash.at.toDouble(),
          "description" to "${crash.type}: ${crash.message}",
          "importance" to null,
          "crashType" to crash.type,
          "crashMessage" to crash.message,
          "trace" to crash.stack,
        )
      }
    }
    return exits(context, since, max, crashes)
  }

  @TargetApi(Build.VERSION_CODES.R)
  private fun exits(context: Context, since: Long, max: Int, crashes: List<CrashFile.Crash>): List<Map<String, Any?>> {
    val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager ?: return emptyList()
    val list = try {
      am.getHistoricalProcessExitReasons(context.packageName, 0, max.coerceIn(1, 32))
    } catch (e: Exception) {
      return emptyList()
    }
    return list
      .filter { it.timestamp > since }
      .sortedBy { it.timestamp }
      .map { describe(it, crashes) }
  }

  @TargetApi(Build.VERSION_CODES.R)
  private fun describe(info: ApplicationExitInfo, crashes: List<CrashFile.Crash>): Map<String, Any?> {
    val reason = reasonName(info.reason)
    // The Java crash CrashFile.kt wrote just before this one ended.
    val crash = if (info.reason == ApplicationExitInfo.REASON_CRASH)
      crashes.minByOrNull { kotlin.math.abs(it.at - info.timestamp) }
        ?.takeIf { kotlin.math.abs(it.at - info.timestamp) < 60_000 }
    else null
    // An "isn't responding" trace starts with what Android was waiting for ("Subject: Input
    // dispatching timed out (…)", "executing service …", "Broadcast of Intent …").
    val anr = if (info.reason == ApplicationExitInfo.REASON_ANR) readTrace(info) else null
    val trace = when (info.reason) {
      ApplicationExitInfo.REASON_ANR -> anr?.let { mainThread(it) }
      ApplicationExitInfo.REASON_CRASH -> crash?.stack
      else -> null
    }
    return mapOf(
      "reason" to reason,
      "timestamp" to info.timestamp.toDouble(),
      "description" to (info.description ?: ""),
      "importance" to info.importance,
      "status" to info.status,
      "pss" to info.pss.toDouble(),
      "rss" to info.rss.toDouble(),
      "process" to info.processName,
      "summary" to info.processStateSummary?.let { String(it, Charsets.UTF_8) },
      "crashType" to crash?.type,
      "crashMessage" to crash?.message,
      "trace" to trace,
      "subject" to anr?.let { subject(it) },
    )
  }

  // Numbers rather than constants: some came with later Android versions.
  private fun reasonName(reason: Int) = when (reason) {
    1 -> "exit-self"
    2 -> "signaled"
    3 -> "low-memory"
    4 -> "crash"
    5 -> "crash-native"
    6 -> "anr"
    7 -> "init-failure"
    8 -> "permission-change"
    9 -> "excessive-resource-usage"
    10 -> "user-requested"
    11 -> "user-stopped"
    12 -> "dependency-died"
    13 -> "other"
    14 -> "freezer"
    15 -> "package-state-change"
    16 -> "package-updated"
    else -> "unknown"
  }

  @TargetApi(Build.VERSION_CODES.R)
  private fun readTrace(info: ApplicationExitInfo): String? = try {
    info.traceInputStream?.use { stream -> String(readUpTo(stream, TRACE_READ), Charsets.UTF_8) }
  } catch (e: Exception) {
    null
  }

  private fun readUpTo(stream: InputStream, limit: Int): ByteArray {
    val buffer = ByteArray(limit)
    var total = 0
    while (total < limit) {
      val n = stream.read(buffer, total, limit - total)
      if (n < 0) break
      total += n
    }
    return buffer.copyOf(total)
  }

  // An "isn't responding" trace dumps every thread; the main thread's part says what it was stuck on.
  fun mainThread(trace: String): String {
    val start = trace.indexOf("\"main\"")
    if (start < 0) return trace.take(TRACE_KEEP)
    val end = trace.indexOf("\n\n", start).let { if (it < 0) trace.length else it }
    return trace.substring(start, end).take(TRACE_KEEP)
  }

  // The header's "Subject:" line: why Android decided the app wasn't responding.
  fun subject(trace: String): String? =
    trace.take(4096).lineSequence()
      .firstOrNull { it.startsWith("Subject:") }
      ?.removePrefix("Subject:")?.trim()?.take(300)
      ?.takeIf { it.isNotEmpty() }

  fun setSummary(context: Context, text: String) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
    try {
      val am = context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
      val bytes = text.toByteArray(Charsets.UTF_8)
      am.setProcessStateSummary(if (bytes.size > 128) bytes.copyOf(128) else bytes)
    } catch (e: Exception) {
      // Not essential.
    }
  }
}

package com.dmworkspaceapp

import android.content.Context

/**
 * The panel's clock against this phone's (src/messenger/session.tsx learns it from a reply's
 * Date header), so a late call push is judged by the server's time: a phone whose clock is
 * wrong still rings. Kept across restarts, because pushes arrive with the app closed.
 */
object ServerClock {
  private const val PREFS = "dm_clock"
  private const val KEY = "offset_ms"
  // An offset older than this is not trusted any more (the phone's clock may have been fixed).
  private const val MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000

  fun set(context: Context, offsetMs: Long) {
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putLong(KEY, offsetMs)
      .putLong("at", System.currentTimeMillis())
      .apply()
  }

  fun now(context: Context): Long {
    val local = System.currentTimeMillis()
    return try {
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val at = prefs.getLong("at", 0L)
      if (at == 0L || Math.abs(local - at) > MAX_AGE_MS) local else local + prefs.getLong(KEY, 0L)
    } catch (e: Exception) {
      local
    }
  }
}

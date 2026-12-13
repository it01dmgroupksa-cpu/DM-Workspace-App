package com.dmworkspaceapp

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Chat messages that arrived by push while the app was not on screen, kept on the phone so
 * Messenger shows them when it opens, also when the notification was swiped away or the phone
 * is offline then (src/messenger/notify.ts seedInbox). An entry goes once the app has the
 * panel's own copy of its message (dropPushInbox), else after DAYS days; at most MAX are kept.
 *
 * Only the message itself (the push's m) is kept, never the push's signed Reply/Read links.
 * The whole inbox is one sealed text (SecureBox): two Keystore operations per push, one per
 * read. Without the Keystore nothing is kept rather than plain text. Emptied on sign-out.
 */
object PushInbox {
  private const val PREFS = "dm-push-inbox"
  private const val KEY = "inbox"
  private const val MAX = 500
  private const val DAYS = 7L
  private const val DAY_MS = 86_400_000L

  // The entry for a push: a chat message carrying its message (m, an object or JSON text)
  // with an id. Null for anything else.
  fun entryOf(data: Map<String, String>, now: Long = System.currentTimeMillis()): JSONObject? {
    val body = try {
      JSONObject(data["body"] ?: return null)
    } catch (e: Exception) {
      return null
    }
    if (body.optString("type") != "message") return null
    val m = when (val raw = body.opt("m")) {
      is JSONObject -> raw
      is String -> try { JSONObject(raw) } catch (e: Exception) { null }
      else -> null
    } ?: return null
    val id = m.optString("id").takeIf { it.isNotEmpty() } ?: return null
    val push = JSONObject().put("type", "message").put("m", m)
    return JSONObject().put("id", id).put("at", now).put("push", push.toString())
  }

  @Synchronized
  fun save(context: Context, data: Map<String, String>) {
    val entry = entryOf(data) ?: return
    val now = entry.optLong("at")
    val kept = read(context).filter {
      it.optString("id") != entry.optString("id") && now - it.optLong("at") < DAYS * DAY_MS
    }
    write(context, (kept + entry).takeLast(MAX))
  }

  // The kept pushes, oldest first, each as the push's data in JSON.
  @Synchronized
  fun pushes(context: Context): List<String> =
    read(context).map { it.optString("push") }.filter { it.isNotEmpty() }

  @Synchronized
  fun drop(context: Context, ids: Set<String>) {
    if (ids.isEmpty()) return
    val all = read(context)
    val kept = all.filter { it.optString("id") !in ids }
    if (kept.size != all.size) write(context, kept)
  }

  @Synchronized
  fun clear(context: Context) {
    prefs(context).edit().remove(KEY).commit()
  }

  private fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun read(context: Context): List<JSONObject> {
    val stored = prefs(context).getString(KEY, null) ?: return emptyList()
    val text = SecureBox.open(stored) ?: return emptyList()
    return try {
      val array = JSONArray(text)
      (0 until array.length()).mapNotNull { array.optJSONObject(it) }
    } catch (e: Exception) {
      emptyList()
    }
  }

  // commit, not apply: the push service may be stopped right after a push is handled.
  private fun write(context: Context, entries: List<JSONObject>) {
    if (entries.isEmpty()) {
      prefs(context).edit().remove(KEY).commit()
      return
    }
    val sealed = SecureBox.seal(JSONArray(entries).toString()) ?: return
    prefs(context).edit().putString(KEY, sealed).commit()
  }
}

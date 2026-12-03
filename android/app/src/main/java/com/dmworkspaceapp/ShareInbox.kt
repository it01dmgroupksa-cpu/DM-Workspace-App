package com.dmworkspaceapp

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit

/**
 * "Share to Durar" from other apps (the SEND / SEND_MULTIPLE filters on MainActivity).
 *
 * The shared files are copied into the app's cache straight away, while Android still lets
 * the app read them, and JavaScript takes them with DmCalls.takeShared()
 * (src/messenger/share/inbox.ts) to pick the chat they go to.
 *
 * Only content:// links from other apps are read. A file:// path, or a link into this app's
 * own files, would let another app make Durar send its private files to a chat.
 */
object ShareInbox {
  private const val MAX_FILES = 30
  private val copier = Executors.newSingleThreadExecutor()

  @Volatile
  private var pending: Future<Shared?>? = null

  private class Item(val path: String, val name: String, val mime: String, val size: Long)
  private class Shared(val files: List<Item>, val text: String)

  fun receive(context: Context, intent: Intent?) {
    if (intent == null) return
    val action = intent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return
    // Reopened from Recents: Android hands back the old share, which was already taken.
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
    val uris = linkedSetOf<Uri>()
    uris.addAll(streams(intent, action == Intent.ACTION_SEND))
    if (uris.isEmpty()) {
      val clip = intent.clipData
      if (clip != null) for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris.add(it) }
    }
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim().orEmpty()
    val type = intent.type
    // Handled once: the same intent object comes back if the screen is recreated.
    intent.action = Intent.ACTION_MAIN
    val app = context.applicationContext
    pending = copier.submit<Shared?> { copy(app, uris.take(MAX_FILES), text, type) }
  }

  @Suppress("DEPRECATION")
  private fun streams(intent: Intent, single: Boolean): List<Uri> =
    if (single) listOfNotNull(intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))
    else intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.filterNotNull().orEmpty()

  /** The share waiting for a chat, or null; each share is given out once. */
  fun take(promise: Promise) {
    val job = pending ?: return promise.resolve(null)
    Thread {
      try {
        val shared = job.get(2, TimeUnit.MINUTES)
        if (pending === job) pending = null
        promise.resolve(shared?.let(::toMap))
      } catch (e: Exception) {
        if (pending === job) pending = null
        Telemetry.problem("could not take a shared file", e)
        promise.resolve(null)
      }
    }.start()
  }

  private fun toMap(shared: Shared): WritableMap {
    val files = Arguments.createArray()
    for (f in shared.files) {
      val m = Arguments.createMap()
      m.putString("path", f.path)
      m.putString("name", f.name)
      m.putString("mime", f.mime)
      m.putDouble("size", f.size.toDouble())
      files.pushMap(m)
    }
    val map = Arguments.createMap()
    map.putArray("files", files)
    map.putString("text", shared.text)
    return map
  }

  private fun copy(context: Context, uris: List<Uri>, text: String, type: String?): Shared? {
    val dir = File(context.cacheDir, "shared")
    dir.mkdirs()
    // Shares nobody sent: gone after a day.
    val old = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
    dir.listFiles()?.forEach { if (it.lastModified() < old) it.delete() }

    val resolver = context.contentResolver
    val files = mutableListOf<Item>()
    for (uri in uris) {
      if (uri.scheme != ContentResolver.SCHEME_CONTENT) continue
      if (ownAuthority(context, uri)) continue
      try {
        var name: String? = null
        var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
          if (c.moveToFirst()) {
            val n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val s = c.getColumnIndex(OpenableColumns.SIZE)
            if (n >= 0 && !c.isNull(n)) name = c.getString(n)
            if (s >= 0 && !c.isNull(s)) size = c.getLong(s)
          }
        }
        val mime = resolver.getType(uri)
          ?: type?.takeIf { !it.contains('*') }
          ?: extensionOf(name)?.let { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it) }
          ?: "application/octet-stream"
        val ext = extensionOf(name) ?: MimeTypeMap.getSingleton().getExtensionFromMimeType(mime) ?: "bin"
        // Stored under a plain name of ours; the sender's name travels separately.
        val target = File(dir, "${UUID.randomUUID()}.${ext.filter { it.isLetterOrDigit() }.take(8).ifEmpty { "bin" }}")
        val input = resolver.openInputStream(uri) ?: continue
        input.use { src -> target.outputStream().use { src.copyTo(it) } }
        val display = name?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "file.$ext"
        files.add(Item(target.absolutePath, display, mime, if (size >= 0) size else target.length()))
      } catch (e: Exception) {
        Telemetry.problem("could not copy a shared file", e)
      }
    }
    if (files.isEmpty() && text.isEmpty()) return null
    return Shared(files, text)
  }

  private fun ownAuthority(context: Context, uri: Uri): Boolean {
    val authority = uri.authority ?: return true
    return authority == context.packageName || authority.startsWith("${context.packageName}.")
  }

  private fun extensionOf(name: String?): String? =
    name?.substringAfterLast('.', "")?.lowercase()?.takeIf { it.isNotEmpty() && it.length <= 8 && it != name.lowercase() }
}

package com.dmworkspaceapp

import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.os.Build
import android.os.Bundle
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.model.Notification as ExpoNotification
import expo.modules.notifications.notifications.model.NotificationAction
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.notifications.model.RemoteNotificationContent
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.NotificationsService
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.Date

/**
 * Chat messages as Android conversation notifications, like WhatsApp: one notification per
 * chat, each message under its sender's name, in the shade's Conversations section (above
 * ordinary app notifications), with Reply and Mark as read that work while the app is closed.
 *
 * Used only while the app is not on screen, and only for pushes that carry the panel's links
 * (apps/ceopanel/lib/messenger/push.ts, pushMessage):
 *
 *   data.body  JSON: { type: "message", conversationId, messageId, sender, senderName,
 *                      text, chat?, mention?, sentAt, replyUrl, readUrl }
 *
 * Reply and Mark as read go straight to the panel with those signed links (one chat, one
 * employee, this phone); the app doesn't have to start. Anything else (an older panel, the app
 * open on screen) goes to Expo as before, where the app decides what to show.
 *
 * Each notification carries `type` and `conversationId` in its extras: Expo reports them as
 * the notification's data, so the app's own clean-up (src/messenger/notify.ts) clears a chat's
 * notification once it is read, as it always has.
 */
object ChatNotifications {
  private const val CHANNEL = "messages" // the app's own channel (src/messenger/push.tsx)
  private const val ID = 7100 // one per chat: the tag tells the chats apart
  private const val KEEP = 8 // messages shown per chat
  private const val IDS = "dmMessageIds"
  private const val TAG_PREFIX = "chat:"
  const val REPLY_KEY = "dmReply"
  const val ACTION_REPLY = "com.dmworkspaceapp.CHAT_REPLY"
  const val ACTION_READ = "com.dmworkspaceapp.CHAT_READ"

  data class Push(
    val conversationId: String,
    val messageId: String,
    val sender: String,
    val senderName: String,
    val text: String,
    val chat: String?,
    val sentAt: Long,
    val badge: Int?,
    val replyUrl: String,
    val readUrl: String,
  ) {
    val title get() = chat ?: senderName
  }

  private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

  // Null for anything that isn't a chat message with the panel's links.
  fun parse(data: Map<String, String>): Push? {
    val body = try {
      JSONObject(data["body"] ?: return null)
    } catch (e: Exception) {
      return null
    }
    if (body.optString("type") != "message") return null
    val link = { name: String -> body.optString(name).takeIf { it.startsWith("https://") } }
    val conversationId = body.optString("conversationId").takeIf { UUID.matches(it) } ?: return null
    val replyUrl = link("replyUrl") ?: return null
    val readUrl = link("readUrl") ?: return null
    val senderName = body.optString("senderName").trim().take(80).ifEmpty { data["title"].orEmpty().trim().take(80) }
    var text = body.optString("text").ifEmpty { data["message"].orEmpty() }.trim().take(400)
    if (body.optBoolean("mention", false)) text = "🔔 $text"
    return Push(
      conversationId = conversationId,
      messageId = body.optString("messageId"),
      sender = body.optString("sender").ifEmpty { senderName },
      senderName = senderName.ifEmpty { "Durar" },
      text = text,
      chat = body.optString("chat").trim().take(80).ifEmpty { null },
      sentAt = body.optLong("sentAt", 0L).takeIf { it > 0 } ?: System.currentTimeMillis(),
      badge = data["badge"]?.toIntOrNull(),
      replyUrl = replyUrl,
      readUrl = readUrl,
    )
  }

  // The app on screen decides itself (the chat open, someone blocked): Expo hands it the push.
  fun appInFront(): Boolean {
    val state = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(state)
    return state.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }

  private fun tag(conversationId: String) = TAG_PREFIX + conversationId

  private fun manager(context: Context) =
    context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  private fun active(context: Context, conversationId: String): StatusBarNotification? =
    try {
      manager(context).activeNotifications.firstOrNull { it.tag == tag(conversationId) && it.id == ID }
    } catch (e: Exception) {
      null
    }

  fun show(context: Context, push: Push, remoteMessage: RemoteMessage) {
    ensureChannel(context)
    val me = Person.Builder().setName("You").setKey("me").build()
    val previous = active(context, push.conversationId)
    val seen = previous?.notification?.extras?.getStringArray(IDS)?.toList().orEmpty()
    if (push.messageId.isNotEmpty() && push.messageId in seen) return // the same push twice
    val style = previous?.notification?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
      ?: NotificationCompat.MessagingStyle(me)
    // A message the app showed through Expo for this chat (while it was open) joins this one.
    foldExpoNotifications(context, push.conversationId, style)
    val from = person(context, push.sender, push.senderName)
    style.addMessage(NotificationCompat.MessagingStyle.Message(push.text, push.sentAt, from))
    trim(style)
    if (push.chat != null) {
      style.setConversationTitle(push.chat)
      style.setGroupConversation(true)
    }
    val ids = (seen + push.messageId).filter { it.isNotEmpty() }.takeLast(KEEP * 2).toTypedArray()
    post(context, push, style, ids, expoTap(context, remoteMessage), alert = true)
  }

  private fun post(
    context: Context,
    push: Push,
    style: NotificationCompat.MessagingStyle,
    ids: Array<String>,
    tap: PendingIntent?,
    alert: Boolean,
  ) {
    val shortcut = shortcut(context, push)
    val extras = Bundle().apply {
      // What Expo reports as this notification's data (src/messenger/notify.ts).
      putString("type", "message")
      putString("conversationId", push.conversationId)
      putStringArray(IDS, ids)
      putString("dmPush", encode(push))
    }
    val builder = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_notification)
      .setColor(context.getColor(R.color.notification_color))
      .setStyle(style)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setShortcutId(shortcut)
      .setLocusId(LocusIdCompat(shortcut))
      .setAutoCancel(true)
      .setOnlyAlertOnce(!alert)
      .setWhen(push.sentAt)
      .setShowWhen(true)
      .addExtras(extras)
      .addAction(replyAction(context, push))
      .addAction(readAction(context, push))
    if (tap != null) builder.setContentIntent(tap)
    else previousTap(context, push.conversationId)?.let { builder.setContentIntent(it) }
    push.badge?.let { builder.setNumber(it) }
    try {
      NotificationManagerCompat.from(context).notify(tag(push.conversationId), ID, builder.build())
    } catch (e: SecurityException) {
      Telemetry.problem("chat notification not allowed", e)
    }
  }

  // Tapping opens the chat exactly as an Expo notification does: Expo hands the app the tap
  // with this push's data, and the app opens that chat (push.tsx, PushBridge).
  private fun expoTap(context: Context, remoteMessage: RemoteMessage): PendingIntent? =
    try {
      val id = remoteMessage.data["tag"] ?: remoteMessage.messageId ?: java.util.UUID.randomUUID().toString()
      val request = NotificationRequest(id, RemoteNotificationContent(remoteMessage), FirebaseNotificationTrigger(remoteMessage))
      val notification = ExpoNotification(request, Date(remoteMessage.sentTime))
      NotificationsService.createNotificationResponseIntent(
        context,
        notification,
        NotificationAction(NotificationResponse.DEFAULT_ACTION_IDENTIFIER, null, true),
      )
    } catch (e: Throwable) {
      Telemetry.problem("chat notification tap", e)
      null
    }

  private fun previousTap(context: Context, conversationId: String): PendingIntent? =
    active(context, conversationId)?.notification?.contentIntent

  private fun replyAction(context: Context, push: Push): NotificationCompat.Action {
    val input = RemoteInput.Builder(REPLY_KEY).setLabel("Message").build()
    // Mutable: Android puts the typed text into it.
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
    val intent = PendingIntent.getBroadcast(context, push.conversationId.hashCode(), actionIntent(context, ACTION_REPLY, push), flags)
    return NotificationCompat.Action.Builder(R.drawable.ic_notification, "Reply", intent)
      .addRemoteInput(input)
      .setAllowGeneratedReplies(true)
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
      .setShowsUserInterface(false)
      .build()
  }

  private fun readAction(context: Context, push: Push): NotificationCompat.Action {
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val intent = PendingIntent.getBroadcast(context, push.conversationId.hashCode() + 1, actionIntent(context, ACTION_READ, push), flags)
    return NotificationCompat.Action.Builder(R.drawable.ic_notification, "Mark as read", intent)
      .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
      .setShowsUserInterface(false)
      .build()
  }

  private fun actionIntent(context: Context, action: String, push: Push) =
    Intent(context, ChatActionReceiver::class.java)
      .setAction(action)
      .putExtra("conversationId", push.conversationId)

  // Android files conversation notifications under a long-lived sharing shortcut for the chat
  // (what makes it a "conversation"). Long-pressing the app icon also lists recent chats.
  private fun shortcut(context: Context, push: Push): String {
    val id = "chat_${push.conversationId}"
    try {
      val person = if (push.chat == null) person(context, push.sender, push.senderName) else null
      val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
        ?.setAction(Intent.ACTION_MAIN)
        ?: return id
      val builder = ShortcutInfoCompat.Builder(context, id)
        .setShortLabel(push.title)
        .setLongLived(true)
        .setIntent(open)
        .setLocusId(LocusIdCompat(id))
        .setIcon(avatar(context, push.title))
        .setCategories(setOf("com.dmworkspaceapp.category.CHAT"))
      if (person != null) builder.setPerson(person)
      ShortcutManagerCompat.pushDynamicShortcut(context, builder.build())
    } catch (e: Exception) {
      Telemetry.problem("chat shortcut", e)
    }
    return id
  }

  private fun person(context: Context, key: String, name: String) =
    Person.Builder().setKey(key).setName(name).setIcon(avatar(context, name)).build()

  // A round picture with the person's (or group's) first letter, in a colour of its own.
  private val COLORS = intArrayOf(0xFF103BA9.toInt(), 0xFF00897B.toInt(), 0xFF6D4C41.toInt(), 0xFF8E24AA.toInt(), 0xFFD81B60.toInt(), 0xFF3949AB.toInt(), 0xFF43A047.toInt(), 0xFFF4511E.toInt())
  private fun avatar(context: Context, name: String): IconCompat {
    val size = (48 * context.resources.displayMetrics.density).toInt().coerceIn(48, 192)
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = COLORS[Math.floorMod(name.hashCode(), COLORS.size)]
    canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
    paint.color = 0xFFFFFFFF.toInt()
    paint.textSize = size * 0.45f
    paint.textAlign = Paint.Align.CENTER
    paint.isFakeBoldText = true
    val letter = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercase() ?: "•"
    canvas.drawText(letter, size / 2f, size / 2f - (paint.descent() + paint.ascent()) / 2, paint)
    return IconCompat.createWithBitmap(bitmap)
  }

  private fun trim(style: NotificationCompat.MessagingStyle) {
    val messages = style.messages
    while (messages.size > KEEP) messages.removeAt(0)
  }

  // Expo's own notification for this chat (shown while the app was open) becomes part of the
  // conversation, so the chat has a single notification.
  private fun foldExpoNotifications(context: Context, conversationId: String, style: NotificationCompat.MessagingStyle) {
    try {
      val nm = manager(context)
      for (sbn in nm.activeNotifications) {
        if (sbn.tag?.startsWith(TAG_PREFIX) == true) continue
        val extras = sbn.notification.extras
        val body = extras.getString("body") ?: continue
        val data = try { JSONObject(body) } catch (e: Exception) { continue }
        if (data.optString("type") != "message" || data.optString("conversationId") != conversationId) continue
        val title = extras.getCharSequence(NotificationCompat.EXTRA_TITLE)?.toString().orEmpty()
        val text = extras.getCharSequence(NotificationCompat.EXTRA_TEXT)?.toString().orEmpty()
        if (text.isNotEmpty()) {
          val name = title.substringBefore(" @ ").ifEmpty { "Durar" }
          style.addMessage(NotificationCompat.MessagingStyle.Message(text, sbn.postTime, person(context, name, name)))
        }
        nm.cancel(sbn.tag, sbn.id)
      }
      style.messages.sortBy { it.timestamp }
    } catch (e: Exception) {
      Telemetry.problem("folding chat notifications", e)
    }
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = manager(context)
    if (nm.getNotificationChannel(CHANNEL) != null) return
    // Normally the app made it already (push.tsx); the same settings if it hasn't yet.
    val channel = NotificationChannel(CHANNEL, "Messages", NotificationManager.IMPORTANCE_HIGH)
    channel.vibrationPattern = longArrayOf(0, 250)
    channel.enableVibration(true)
    nm.createNotificationChannel(channel)
  }

  // The push a notification was made from, for its buttons (links stay inside the app).
  private fun encode(push: Push) = JSONObject()
    .put("conversationId", push.conversationId)
    .put("messageId", push.messageId)
    .put("sender", push.sender)
    .put("senderName", push.senderName)
    .put("chat", push.chat ?: "")
    .put("replyUrl", push.replyUrl)
    .put("readUrl", push.readUrl)
    .toString()

  fun stored(context: Context, conversationId: String): Pair<StatusBarNotification, Push>? {
    val sbn = active(context, conversationId) ?: return null
    val json = try {
      JSONObject(sbn.notification.extras.getString("dmPush") ?: return null)
    } catch (e: Exception) {
      return null
    }
    return sbn to Push(
      conversationId = conversationId,
      messageId = json.optString("messageId"),
      sender = json.optString("sender"),
      senderName = json.optString("senderName"),
      text = "",
      chat = json.optString("chat").ifEmpty { null },
      sentAt = System.currentTimeMillis(),
      badge = null,
      replyUrl = json.optString("replyUrl"),
      readUrl = json.optString("readUrl"),
    )
  }

  fun dismiss(context: Context, conversationId: String) {
    NotificationManagerCompat.from(context).cancel(tag(conversationId), ID)
  }

  // After Reply: the typed text shows in the conversation (Android stops its spinner when the
  // notification is posted again). `note`: why it wasn't sent, if it wasn't.
  fun showReply(context: Context, conversationId: String, text: String, note: String?) {
    val (sbn, push) = stored(context, conversationId) ?: return
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(sbn.notification) ?: return
    val shown = if (note == null) text else "⚠️ $note\n$text"
    style.addMessage(NotificationCompat.MessagingStyle.Message(shown, System.currentTimeMillis(), null as Person?))
    trim(style)
    val ids = sbn.notification.extras.getStringArray(IDS) ?: emptyArray()
    post(context, push, style, ids, sbn.notification.contentIntent, alert = false)
  }

  fun refresh(context: Context, conversationId: String) {
    val sbn = active(context, conversationId) ?: return
    sbn.notification.flags = sbn.notification.flags or android.app.Notification.FLAG_ONLY_ALERT_ONCE
    try {
      NotificationManagerCompat.from(context).notify(sbn.tag, sbn.id, sbn.notification)
    } catch (e: SecurityException) {
      Telemetry.problem("chat notification not allowed", e)
    }
  }

  // Signed out: no chat names left behind in the shade or on the app icon's shortcuts.
  fun signedOut(context: Context) {
    try {
      for (sbn in manager(context).activeNotifications)
        if (sbn.tag?.startsWith(TAG_PREFIX) == true) manager(context).cancel(sbn.tag, sbn.id)
      ShortcutManagerCompat.removeAllDynamicShortcuts(context)
      val chats = ShortcutManagerCompat.getShortcuts(context, ShortcutManagerCompat.FLAG_MATCH_CACHED)
        .map { it.id }.filter { it.startsWith("chat_") }
      if (chats.isNotEmpty()) ShortcutManagerCompat.removeLongLivedShortcuts(context, chats)
    } catch (e: Exception) {
      Telemetry.problem("clearing chat notifications", e)
    }
  }

  // The same reply to the same notification always gets the same id, so a retry (or a tap
  // delivered twice) never sends it twice; the panel sends each id once.
  fun clientId(messageId: String, conversationId: String, text: String): String {
    val digest = MessageDigest.getInstance("SHA-256")
      .digest("$conversationId\n$messageId\n$text".toByteArray())
    return "nn" + digest.take(15).joinToString("") { "%02x".format(it) }
  }

  // POSTs to one of the panel's signed links; the HTTP status, or 0 without an answer.
  fun post(url: String, json: String?): Int {
    if (!url.startsWith("https://")) return 0
    return try {
      val c = URL(url).openConnection() as HttpURLConnection
      c.requestMethod = "POST"
      c.connectTimeout = 10_000
      c.readTimeout = 15_000
      c.doOutput = true
      c.setRequestProperty("Content-Type", "application/json")
      c.outputStream.use { it.write((json ?: "{}").toByteArray()) }
      val status = c.responseCode
      c.disconnect()
      status
    } catch (e: Exception) {
      0
    }
  }
}

// Reply and Mark as read on a chat notification: sent to the panel by the phone itself, so it
// works while the app is closed.
class ChatActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val conversationId = intent.getStringExtra("conversationId") ?: return
    val app = context.applicationContext
    when (intent.action) {
      ChatNotifications.ACTION_READ -> {
        val push = ChatNotifications.stored(app, conversationId)?.second
        ChatNotifications.dismiss(app, conversationId)
        if (push == null) return
        val pending = goAsync()
        Thread {
          try {
            val status = ChatNotifications.post(push.readUrl, null)
            Telemetry.event("chat_mark_read ${if (status in 200..299) "ok" else "failed $status"}")
          } finally {
            pending.finish()
          }
        }.start()
      }
      ChatNotifications.ACTION_REPLY -> {
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(ChatNotifications.REPLY_KEY)?.toString()?.trim().orEmpty()
        val push = ChatNotifications.stored(app, conversationId)?.second
        if (push == null) return
        // Nothing typed: the notification as it was (posting it again stops Android's spinner).
        if (text.isEmpty()) return ChatNotifications.refresh(app, conversationId)
        val pending = goAsync()
        Thread {
          try {
            val body = JSONObject()
              .put("clientId", ChatNotifications.clientId(push.messageId, conversationId, text))
              .put("body", text)
              .toString()
            var status = ChatNotifications.post(push.replyUrl, body)
            // No answer (a moment without signal): once more, with the same id.
            if (status == 0 || status >= 500) {
              Thread.sleep(2_000)
              status = ChatNotifications.post(push.replyUrl, body)
            }
            Telemetry.event("chat_reply ${if (status in 200..299) "sent" else "failed $status"}")
            when {
              status in 200..299 -> ChatNotifications.dismiss(app, conversationId)
              status == 401 -> ChatNotifications.showReply(app, conversationId, text, "Not sent: open Durar to reply")
              status == 0 || status >= 500 -> ChatNotifications.showReply(app, conversationId, text, "Not sent: no connection. Open Durar to reply")
              else -> ChatNotifications.showReply(app, conversationId, text, "Not sent: open Durar to reply")
            }
          } finally {
            pending.finish()
          }
        }.start()
      }
    }
  }
}

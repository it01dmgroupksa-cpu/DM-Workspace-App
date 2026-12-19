package com.dmworkspaceapp

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.telecom.DisconnectCause
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Runs for the whole of a call, the way WhatsApp's "Ongoing call" notification does.
 * Android only lets an app keep using the microphone and camera while it is out of sight
 * (screen locked, another app in front) if a foreground service of the right type is
 * running; without this a call goes silent the moment the phone is put in a pocket.
 *
 * Its notification has a Hang up button, which tells the JavaScript call screen.
 */
class OngoingCallService : Service() {
  private val handler = Handler(Looper.getMainLooper())

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_HANG_UP) {
      val id = intent.getStringExtra(EXTRA_CALL_ID)
      // The call screen (JavaScript) hangs up and then stops this service. If it is gone,
      // there is no call to keep alive.
      if (!DmCallsModule.emit("DmCallsHangup", id)) {
        endStale("hang up with no app to hear it")
        return START_NOT_STICKY
      }
      // It heard, but a call screen that lost the call does nothing: the notification must
      // still go (a staff phone, 2026-12-15: "Ongoing voice call" stayed until a reinstall).
      handler.postDelayed({
        if (running && (id.isNullOrEmpty() || id == callId)) endStale("hang up not handled by the app")
      }, HANG_UP_GRACE_MS)
      return START_NOT_STICKY
    }
    running = true
    callId = intent?.getStringExtra(EXTRA_CALL_ID) ?: ""
    // The JavaScript that started this call. If it is replaced (the app reloaded) or gone,
    // the call's audio went with it: nothing is left to keep alive.
    owner = DmCallsModule.instance
    watch()
    show(
      callId = callId ?: "",
      title = intent?.getStringExtra(EXTRA_TITLE) ?: "Call",
      video = intent?.getBooleanExtra(EXTRA_VIDEO, false) ?: false,
    )
    return START_NOT_STICKY
  }

  private fun watch() {
    handler.removeCallbacks(check)
    handler.postDelayed(check, CHECK_MS)
  }

  private val check = object : Runnable {
    override fun run() {
      if (!running) return
      if (owner != null && DmCallsModule.instance !== owner) return endStale("the app's JavaScript restarted")
      handler.postDelayed(this, CHECK_MS)
    }
  }

  // The call screen can no longer end this call: end it here, Telecom's side too.
  private fun endStale(why: String) {
    Telemetry.event("ongoing call ${callId ?: ""} ended by the phone: $why")
    callId?.takeIf { it.isNotEmpty() }?.let { CallTelecom.end(it, DisconnectCause.LOCAL) }
    CallFeedback.ringback(false)
    stopSelf()
  }

  private fun show(callId: String, title: String, video: Boolean) {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
      // Quiet: the call itself is the sound.
      val channel = NotificationChannel(CHANNEL, "Ongoing calls", NotificationManager.IMPORTANCE_LOW)
      channel.setSound(null, null)
      nm.createNotificationChannel(channel)
    }
    val open = PendingIntent.getActivity(
      this,
      10,
      Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val hangUp = PendingIntent.getService(
      this,
      11,
      Intent(this, OngoingCallService::class.java).setAction(ACTION_HANG_UP).putExtra(EXTRA_CALL_ID, callId),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val person = Person.Builder().setName(title).setImportant(true).build()
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(R.drawable.ic_notification)
      .setContentTitle(title)
      .setContentText(if (video) "Ongoing video call" else "Ongoing voice call")
      .setStyle(NotificationCompat.CallStyle.forOngoingCall(person, hangUp))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setUsesChronometer(true)
      .setWhen(System.currentTimeMillis())
      .setContentIntent(open)
      .build()
    // A phone call that uses the microphone (and the camera on a video call). The camera
    // type is only allowed once the camera permission is granted.
    var types = 0
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) types = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      if (video && granted(Manifest.permission.CAMERA)) types = types or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
    }
    try {
      ServiceCompat.startForeground(this, ID, notification, types)
    } catch (e: Exception) {
      // Some phones refuse one of the types; the microphone matters most.
      try {
        val mic = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        ServiceCompat.startForeground(this, ID, notification, mic)
      } catch (e2: Exception) {
        stopSelf() // the call goes on; it may just pause when the screen locks
      }
    }
  }

  private fun granted(permission: String) =
    ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

  override fun onDestroy() {
    running = false
    callId = null
    owner = null
    handler.removeCallbacksAndMessages(null)
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  companion object {
    const val CHANNEL = "ongoing_calls"
    const val ID = 7002
    const val ACTION_HANG_UP = "com.dmworkspaceapp.HANG_UP"
    const val EXTRA_CALL_ID = "callId"
    const val EXTRA_TITLE = "title"
    const val EXTRA_VIDEO = "video"

    private const val HANG_UP_GRACE_MS = 3_000L
    private const val CHECK_MS = 10_000L

    // True while a call is under way (Ringer must not touch the audio mode then).
    @Volatile
    var running = false

    // The call this service keeps alive, and the JavaScript (DmCallsModule) that started it.
    @Volatile
    var callId: String? = null
      private set

    @Volatile
    private var owner: DmCallsModule? = null

    fun start(context: Context, callId: String, title: String, video: Boolean) {
      val intent = Intent(context, OngoingCallService::class.java)
        .putExtra(EXTRA_CALL_ID, callId)
        .putExtra(EXTRA_TITLE, title)
        .putExtra(EXTRA_VIDEO, video)
      ContextCompat.startForegroundService(context, intent)
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, OngoingCallService::class.java))
    }

    // The panel says this call is over: stop, if it is the call being kept alive.
    fun stopIf(context: Context, id: String) {
      if (running && callId == id) stop(context)
    }
  }
}

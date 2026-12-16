package com.dmworkspaceapp

import android.content.Context
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager

/**
 * The sounds and vibrations of a call, as a phone's own dialer makes them: the ring-back
 * tone the caller hears, a chime when the call connects, three beeps when it ends, a click
 * for Mute / Speaker, and short vibrations with them.
 *
 * Tones play on the voice-call stream (ToneGenerator), the way the phone's own dialer does:
 * they follow the call's route (earpiece, speaker, headset) and its volume, never take
 * audio focus from the call, and are heard even with media muted. The expo-audio ring-back
 * played as media, which many phones quieten or drop once the call's audio starts.
 */
object CallFeedback {
  private val main = Handler(Looper.getMainLooper())
  private var tones: ToneGenerator? = null
  private var ringback = false

  private fun generator(): ToneGenerator? {
    tones?.let { return it }
    return try {
      ToneGenerator(AudioManager.STREAM_VOICE_CALL, 70).also { tones = it }
    } catch (e: Exception) {
      Telemetry.problem("call tones unavailable", e)
      null
    }
  }

  // What became of a tone, for the call's trail (callTrail.ts): "ok 4/7" (started, at that
  // call volume out of the most), "volume 0/7" (started but silent), "refused", "failed",
  // "no tones". The panel can then show that the sounds really played on each call.
  private fun heard(context: Context?, started: Boolean): String {
    if (!started) return "refused"
    val am = context?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return "ok"
    val now = am.getStreamVolume(AudioManager.STREAM_VOICE_CALL)
    val most = am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
    return if (now == 0) "volume 0/$most" else "ok $now/$most"
  }

  // The caller's ring-back: 425 Hz, 1 s on, 4 s off (Saudi Arabia and Europe), until stopped.
  fun ringback(on: Boolean, context: Context? = null, done: ((String) -> Unit)? = null) = main.post {
    if (on == ringback) run { done?.invoke("unchanged"); return@post }
    ringback = on
    val g = generator() ?: run { done?.invoke("no tones"); return@post }
    try {
      if (on) done?.invoke(heard(context, g.startTone(ToneGenerator.TONE_SUP_RINGTONE)))
      else {
        g.stopTone()
        done?.invoke("stopped")
      }
    } catch (e: Exception) {
      Telemetry.problem("ring-back tone failed", e)
      done?.invoke("failed")
    }
  }

  // One short sound. A ring-back still playing is stopped first: the call moved on.
  fun tone(kind: String, context: Context? = null, done: ((String) -> Unit)? = null) = main.post {
    val g = generator() ?: run { done?.invoke("no tones"); return@post }
    val (tone, ms) = when (kind) {
      "connected" -> ToneGenerator.TONE_PROP_ACK to 300
      "ended" -> ToneGenerator.TONE_CDMA_CALLDROP_LITE to 900
      "busy" -> ToneGenerator.TONE_SUP_BUSY to 2500
      "reconnecting" -> ToneGenerator.TONE_SUP_CALL_WAITING to 600
      "reconnected" -> ToneGenerator.TONE_PROP_ACK to 200
      "mute" -> ToneGenerator.TONE_PROP_BEEP to 80
      "unmute" -> ToneGenerator.TONE_PROP_BEEP2 to 120
      "click" -> ToneGenerator.TONE_PROP_BEEP to 40
      else -> run { done?.invoke("unknown"); return@post }
    }
    try {
      ringback = false
      g.stopTone()
      done?.invoke(heard(context, g.startTone(tone, ms)))
    } catch (e: Exception) {
      Telemetry.problem("call tone $kind failed", e)
      done?.invoke("failed")
    }
  }

  // A vibration: "tick" for a button, "connected" a firm double tap, "ended" one longer pulse,
  // "warning" for a lost connection. Silent mode still gives button ticks (they are touch
  // feedback, not alerts), but never the alerts.
  fun haptic(context: Context, kind: String) {
    val vibrator = vibrator(context) ?: return
    if (!vibrator.hasVibrator()) return
    val silent = (context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.ringerMode == AudioManager.RINGER_MODE_SILENT
    if (silent && kind != "tick") return
    try {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
        @Suppress("DEPRECATION")
        vibrator.vibrate(if (kind == "tick") 15L else 100L)
        return
      }
      val effect = when {
        kind == "tick" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ->
          VibrationEffect.createPredefined(VibrationEffect.EFFECT_CLICK)
        kind == "tick" -> VibrationEffect.createOneShot(15, VibrationEffect.DEFAULT_AMPLITUDE)
        kind == "connected" -> VibrationEffect.createWaveform(longArrayOf(0, 40, 80, 40), -1)
        kind == "ended" -> VibrationEffect.createOneShot(120, VibrationEffect.DEFAULT_AMPLITUDE)
        kind == "warning" -> VibrationEffect.createWaveform(longArrayOf(0, 80, 120, 80, 120, 80), -1)
        else -> return
      }
      vibrator.vibrate(effect)
    } catch (e: Exception) {
      Telemetry.problem("call vibration $kind failed", e)
    }
  }

  @Suppress("DEPRECATION")
  private fun vibrator(context: Context): Vibrator? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S)
      (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    else context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
}

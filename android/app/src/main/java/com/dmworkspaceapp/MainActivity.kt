package com.dmworkspaceapp

import android.app.KeyguardManager
import android.app.PictureInPictureParams
import android.content.res.Configuration
import android.util.Rational
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.SystemClock

import androidx.lifecycle.Lifecycle

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(R.style.AppTheme)
    super.onCreate(null)
    showOverLockScreenForCall(intent)
    ShareInbox.receive(this, intent)
    // Permissions calls need (notifications, full-screen calls, battery) are explained and
    // asked for in the app's Call check screen, only when the person taps a button there.
    // System settings are never opened by themselves.
  }

  override fun onResume() {
    super.onResume()
    resumed = true
  }

  override fun onPause() {
    resumed = false
    super.onPause()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    showOverLockScreenForCall(intent)
    ShareInbox.receive(this, intent)
  }

  // Opened from the incoming call alert: appear over the lock screen and wake the screen.
  private fun showOverLockScreenForCall(i: Intent?) {
    if (i?.getBooleanExtra(EXTRA_CALL, false) != true) return
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
      overLockScreen = true
      shownAt = SystemClock.elapsedRealtime()
    }
  }

  // The call is over: the app stops showing over the lock screen, and if the phone is still locked it
  // goes behind it, so the chats can't be read or used without unlocking. The intent forgets the call,
  // or Android making this screen again would show it over the lock screen once more.
  private fun leaveLockScreen() {
    if (!overLockScreen) return
    overLockScreen = false
    intent?.removeExtra(EXTRA_CALL)
    if (Build.VERSION.SDK_INT < 27) return
    setShowWhenLocked(false)
    setTurnScreenOn(false)
    val keyguard = getSystemService(KEYGUARD_SERVICE) as? KeyguardManager
    if (keyguard?.isKeyguardLocked == true) moveTaskToBack(true)
  }

  private var overLockScreen = false
  private var shownAt = 0L

  // A moment later, unless another call took over: answered since, or already running.
  fun callEnded() {
    val endedAt = SystemClock.elapsedRealtime()
    window.decorView.postDelayed({
      if (!OngoingCallService.running && shownAt <= endedAt) leaveLockScreen()
    }, 3_000)
  }

  // The screen went dark or another app came up with no call running (one that never connected, say).
  // A moment later: Android may stop and start this screen again while it opens over the lock screen.
  override fun onStop() {
    super.onStop()
    if (!overLockScreen) return
    window.decorView.postDelayed({
      if (!OngoingCallService.running && !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) leaveLockScreen()
    }, 3_000)
  }

  // The ring is not stopped when the app comes to the front: it has one owner, the native
  // RingService, until the call is answered, declined or over.

  // Video calls: leaving the app (Home, another app) shrinks the call into a floating
  // window instead of hiding it. The call screen turns this on only during a video call.
  fun updatePip() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    try {
      setPictureInPictureParams(pipParams().setAutoEnterEnabled(pipWanted).build())
    } catch (e: Exception) {
    }
  }

  private fun pipParams() = PictureInPictureParams.Builder().setAspectRatio(Rational(9, 16))

  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    // Android 12+ enters by itself (auto-enter); older versions are asked here.
    if (!pipWanted || Build.VERSION.SDK_INT < Build.VERSION_CODES.O || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return
    try {
      enterPictureInPictureMode(pipParams().build())
    } catch (e: Exception) {
    }
  }

  override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    DmCallsModule.emit("DmCallsPip", if (isInPictureInPictureMode) "1" else "0")
  }

  companion object {
    const val EXTRA_CALL = "dm_call"

    @Volatile
    var pipWanted = false

    // The app is on screen: an incoming call opens its call screen directly, no pop-up.
    @Volatile
    var resumed = false
      private set
  }

  override fun getMainComponentName(): String = "main"

  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
      this,
      BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
      object : DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled) {},
    )
  }

  override fun invokeDefaultOnBackPressed() {
    if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
      if (!moveTaskToBack(false)) {
        super.invokeDefaultOnBackPressed()
      }
      return
    }
    super.invokeDefaultOnBackPressed()
  }
}

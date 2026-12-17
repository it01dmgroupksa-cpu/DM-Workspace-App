import {useEffect, useState} from 'react';
import {DeviceEventEmitter, NativeModules, Platform} from 'react-native';
import {callKit} from './callKit';
import {batteryOk, batteryStatus, openBatterySettings} from './deviceHealth';

// Android's calling features, from DmCallsModule.kt: the ongoing-call service (so a call
// keeps its microphone and camera with the screen locked), Telecom (headset, car and
// watch buttons), the proximity sensor, picture-in-picture and the battery exemption.
// On iPhone the same calls go to CallKit (callKit.ts). If the native side is missing,
// every call quietly does nothing: these features make a call better, never possible.
type Native = {
  callStarted(
    callId: string,
    conversationId: string,
    title: string,
    video: boolean,
    incoming: boolean,
  ): void;
  callConnected(callId: string): void;
  callEnded(callId: string): void;
  presentIncoming(
    callId: string,
    conversationId: string,
    title: string,
    video: boolean,
  ): void;
  stopRinging(callId: string): void;
  deviceId(): Promise<string>;
  callEvents(): Promise<string>;
  setSpeaker(on: boolean): void;
  setBeauty?(on: boolean): void;
  setProximity(on: boolean): void;
  setPip(on: boolean): void;
  batteryExempt(): Promise<boolean>;
  requestBatteryExemption(): void;
  diagnostics(): Promise<Diagnostics>;
  fix(kind: string): void;
  testRingtone(on: boolean): void;
  testCallScreen(): void;
  shareToWhatsApp(
    path: string | null,
    mime: string | null,
    text: string | null,
  ): Promise<number>;
  reportError(message: string, stack: string, fatal: boolean): void;
  reportEvent(message: string): void;
  setUser(id: string | null): void;
  // From versionCode 4 ("1.3"): each is missing from older builds.
  setClockOffset?(ms: number): void;
  setMuted?(callId: string, muted: boolean): void;
  watchProximity?(on: boolean): void;
  // From versionCode 4 builds made after 2026-12-10: chat notifications drawn by the app itself (ChatNotifications.kt).
  signedOut?(): void;
  sealText?(text: string): Promise<string | null>;
  openText?(stored: string): Promise<string | null>;
  // From versionCode 4 builds made after 2026-12-13: chat pushes kept while the app wasn't on screen (PushInbox.kt).
  pushInbox?(): Promise<string[] | null>;
  dropPushInbox?(ids: string[]): void;
  // From versionCode 5 ("1.4"): the call's tones and vibrations (CallFeedback.kt).
  // Resolve with what became of the tone ("ok 4/7", "volume 0/7", "refused"…).
  ringback?(on: boolean): Promise<string> | void;
  tone?(kind: string): Promise<string> | void;
  haptic?(kind: string): void;
};

// What the call check (DiagnosticsScreen) shows, from DmCallsModule.diagnostics.
export type Diagnostics = {
  notifications: boolean;
  callAlerts: boolean;
  fullScreen: boolean;
  microphone: boolean;
  camera: boolean;
  battery: boolean;
  // Builds with DmDiagnostics (deviceHealth.ts): "Restricted" in the app's battery settings.
  batteryRestricted?: boolean;
  ringer: 'normal' | 'vibrate' | 'silent';
  ringVolume: number;
  ringVolumeMax: number;
  dnd: boolean;
  device: string;
  android: string;
  is64bit: boolean;
  lastRing: string;
  appVersion: string;
};
const native: Native | null =
  Platform.OS === 'android' ? NativeModules.DmCalls ?? null : null;

// Android builds from versionCode 4 ("1.3"): the voice-note recording service, a larger
// chat store (AsyncStorage_db_size_in_MB) and the methods above all arrived together.
export const androidBuild4 = typeof native?.setClockOffset === 'function';
// Android builds from versionCode 5 ("1.4"): native call tones and vibrations, the
// ongoing-call service that ends itself when the app loses the call, Decline with a message.
export const androidBuild5 = typeof native?.ringback === 'function';

// "<callId>:1" / "<callId>:0" from CallTelecom.kt.
function onCallFlag(event: string, listener: (callId: string, on: boolean) => void) {
  if (!native) return () => {};
  const sub = DeviceEventEmitter.addListener(event, (value: string) => {
    const at = String(value ?? '').lastIndexOf(':');
    if (at < 0) return;
    listener(value.slice(0, at), value.slice(at + 1) === '1');
  });
  return () => sub.remove();
}

// A native tone's result for the call trail; undefined when the build has none.
async function heard(run: () => Promise<string> | void): Promise<string | undefined> {
  try {
    const result = await run();
    return typeof result === 'string' ? result : undefined;
  } catch {
    return 'failed';
  }
}

function safely(run: (n: Native) => void) {
  if (!native) return;
  try {
    run(native);
  } catch {
    /* a missing phone feature must never end a call */
  }
}

export const nativeCalls = {
  started: (
    callId: string,
    conversationId: string,
    title: string,
    video: boolean,
    incoming: boolean,
  ) => {
    safely(n => n.callStarted(callId, conversationId, title, video, incoming));
    // iPhone: an outgoing call is shown by CallKit; an incoming one is already there.
    if (incoming) callKit.answered(callId);
    else callKit.startOutgoing(callId, title, video, conversationId);
  },
  connected: (callId: string) => {
    safely(n => n.callConnected(callId));
    callKit.reportConnected(callId);
  },
  ended: (callId: string) => {
    safely(n => n.callEnded(callId));
    callKit.endCall(callId);
  },
  // Android: incoming calls ring and show natively (RingService, IncomingCallActivity),
  // whether the push or the live stream saw them first; one ring per call. JavaScript
  // then keeps the call's state but shows no ringing screen of its own.
  nativeIncoming: typeof native?.presentIncoming === 'function',
  presentIncoming: (
    callId: string,
    conversationId: string,
    title: string,
    video: boolean,
  ) =>
    safely(n => n.presentIncoming(callId, conversationId, title, video)),
  // The call stopped ringing for this phone: ringtone, alert and call screen go.
  stopRinging: (callId: string) => safely(n => n.stopRinging(callId)),
  deviceId: async (): Promise<string | null> => {
    try {
      return native?.deviceId ? await native.deviceId() : null;
    } catch {
      return null;
    }
  },
  // This phone's own trail of call steps (Telemetry.kt), newest last.
  callEvents: async (): Promise<string> => {
    try {
      return native?.callEvents ? await native.callEvents() : '';
    } catch {
      return '';
    }
  },
  setSpeaker: (on: boolean) => safely(n => n.setSpeaker(on)),
  // Video calls' "Touch up" skin smoothing (BeautyProcessor.kt / DmBeautyProcessor.m), a
  // camera effect named "dm-beauty". Missing from builds made before it: no button then.
  beautyAvailable:
    typeof native?.setBeauty === 'function' || callKit.beautyAvailable,
  setBeauty: (on: boolean) => {
    safely(n => n.setBeauty?.(on));
    callKit.setBeauty(on);
  },
  // The screen dark at the ear: Android's wake lock, iPhone's proximity sensor.
  setProximity: (on: boolean) => {
    safely(n => n.setProximity(on));
    callKit.setProximity(on);
  },
  setPip: (on: boolean) => safely(n => n.setPip(on)),
  // Voice notes' raise to listen: the proximity sensor's near / far while watched. iPhone:
  // CallKit's sensor (its screen goes dark by itself); Android: DmCalls.watchProximity (the
  // screen goes dark through setProximity once the note moves to the earpiece). Missing
  // where there is none (an older build).
  onProximity: callKit.available
    ? (listener: (near: boolean) => void) => callKit.onProximity(listener)
    : typeof native?.watchProximity === 'function'
    ? (listener: (near: boolean) => void) => {
        const sub = DeviceEventEmitter.addListener('DmCallsProximity', (v: string) =>
          listener(v === '1'),
        );
        return () => sub.remove();
      }
    : undefined,
  watchProximity: (on: boolean) => {
    if (callKit.available) callKit.setProximity(on);
    else safely(n => n.watchProximity?.(on));
  },
  // Signed out: the app's own chat notifications and the chats' shortcuts go too.
  signedOut: () => {
    if (Platform.OS === 'ios') callKit.clearPushInbox(); // the kept chat pushes (PushInbox.swift)
    safely(n => n.signedOut?.());
  },
  // The server's clock minus this phone's: late call rings are judged by it.
  setClockOffset: (ms: number) => {
    safely(n => n.setClockOffset?.(ms));
    callKit.setClockOffset(ms);
  },
  // The app's Mute, mirrored to the system (CallKit; Android lifts a headset's phone-wide mute).
  setMuted: (callId: string, muted: boolean) => {
    safely(n => n.setMuted?.(callId, muted));
    callKit.setMuted(callId, muted);
  },
  // Mute and hold from the system: CallKit's screen, the lock screen, a headset, a car, or
  // "Hold & Accept" on another call.
  onMute: (listener: (callId: string, muted: boolean) => void) => {
    const a = callKit.onMute(listener);
    const b = onCallFlag('DmCallsMute', listener);
    return () => {
      a();
      b();
    };
  },
  onHold: (listener: (callId: string, held: boolean) => void) => {
    const a = callKit.onHold(listener);
    const b = onCallFlag('DmCallsHold', listener);
    return () => {
      a();
      b();
    };
  },
  // Android's encrypted chat cache (SecureBox.kt); missing from older builds.
  canSeal: typeof native?.sealText === 'function',
  sealText: async (text: string): Promise<string | null> => {
    try {
      return native?.sealText ? await native.sealText(text) : null;
    } catch {
      return null;
    }
  },
  openText: async (stored: string): Promise<string | null> => {
    try {
      return native?.openText ? await native.openText(stored) : null;
    } catch {
      return null;
    }
  },
  // Chat pushes kept while the app wasn't on screen: Android's push service (PushInbox.kt) or
  // the iPhone's notification extension (PushInbox.swift). null on builds without them.
  pushInbox: async (): Promise<string[] | null> => {
    if (Platform.OS === 'ios') return callKit.pushInbox();
    try {
      return native?.pushInbox ? await native.pushInbox() : null;
    } catch {
      return null;
    }
  },
  dropPushInbox: (ids: string[]) => {
    if (Platform.OS === 'ios') return callKit.dropPushInbox(ids);
    try {
      native?.dropPushInbox?.(ids);
    } catch {
      /* kept: dropped after 7 days anyway */
    }
  },
  // Builds with DmDiagnostics (deviceHealth.ts) also know "Restricted", and open the exact screen.
  batteryExempt: async () => {
    const status = batteryStatus();
    if (status) return batteryOk(status);
    try {
      return native ? await native.batteryExempt() : true;
    } catch {
      return true; // can't tell: don't nag
    }
  },
  requestBatteryExemption: () => {
    if (openBatterySettings() === null) safely(n => n.requestBatteryExemption());
  },
  // The call check. null where there is no native side (iPhone, or an old build).
  diagnostics: async (): Promise<Diagnostics | null> => {
    try {
      const d = native?.diagnostics ? await native.diagnostics() : null;
      const status = d && batteryStatus();
      return d && status
        ? {...d, battery: batteryOk(status), batteryRestricted: status.restricted}
        : d;
    } catch {
      return null;
    }
  },
  fix: (kind: string) => {
    if (kind === 'battery' && openBatterySettings() !== null) return;
    safely(n => n.fix(kind));
  },
  testRingtone: (on: boolean) => safely(n => n.testRingtone(on)),
  testCallScreen: () => safely(n => n.testCallScreen()),
  // Forward to WhatsApp (whatsapp.ts). Missing from an app built before it (the update
  // reached an older install): files can't be forwarded there, text still can.
  canShareToWhatsApp: typeof native?.shareToWhatsApp === 'function',
  // How many WhatsApp apps were offered; 0 when none is installed.
  shareToWhatsApp: (
    path: string | null,
    mime: string | null,
    text: string | null,
  ): Promise<number> =>
    native ? native.shareToWhatsApp(path, mime, text) : Promise.resolve(0),
  // Reports to Crashlytics (telemetry.ts).
  reportError: (message: string, stack: string, fatal: boolean) =>
    safely(n => n.reportError(message, stack, fatal)),
  reportEvent: (message: string) => safely(n => n.reportEvent(message)),
  setUser: (id: string | null) => safely(n => n.setUser(id)),
  // The call's tones and vibrations, played natively on the voice-call stream (1.4+).
  nativeFeedback: androidBuild5,
  ringback: (on: boolean) => heard(() => native?.ringback?.(on)),
  tone: (kind: string) => heard(() => native?.tone?.(kind)),
  haptic: (kind: string) => safely(n => n.haptic?.(kind)),
};

// Hang up from the ongoing-call notification, a headset, a car or a watch.
export function onNativeHangUp(handler: (callId: string | null) => void) {
  const sub = DeviceEventEmitter.addListener('DmCallsHangup', handler);
  return () => sub.remove();
}

// True while a video call is shrunk into the floating picture-in-picture window.
export function usePictureInPicture() {
  const [pip, setPip] = useState(false);
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('DmCallsPip', (value: string) =>
      setPip(value === '1'),
    );
    return () => sub.remove();
  }, []);
  return pip;
}

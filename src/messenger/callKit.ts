import {Platform} from 'react-native';
import {requireOptionalNativeModule} from 'expo';

// iPhone calls through CallKit (modules/dm-callkit): the phone rings like a phone call,
// woken by a VoIP push from the panel. Missing on Android, and when the iOS app was built
// without the module: then every call quietly does nothing and the app rings itself.
export type CallKitAction = {
  // DmCallKitStart: a call back from the Phone app's Recents (callId is only a marker).
  event: 'DmCallKitAnswer' | 'DmCallKitEnd' | 'DmCallKitStart';
  callId: string;
  conversationId: string;
  video: boolean;
};
type Module = {
  voipToken(): string | null;
  pendingActions(): CallKitAction[];
  has(callId: string): boolean;
  startOutgoing(callId: string, name: string, video: boolean): void;
  answered(callId: string): void;
  reportConnected(callId: string): void;
  endCall(callId: string): void;
  // Missing from builds before 2026111404: `safely` turns that into a no-op.
  setBlockedConversations(ids: string[]): void;
  // Video calls' "Touch up"; missing from builds before it.
  setBeauty?(on: boolean): void;
  // Missing from builds before 2026120601: each is optional.
  startOutgoingCall?(callId: string, conversationId: string, name: string, video: boolean): void;
  setMuted?(callId: string, muted: boolean): void;
  setClockOffset?(ms: number): void;
  audioRoute?(): AudioRoute;
  setProximity?(on: boolean): void;
  seal?(text: string): string | null;
  open?(text: string): string | null;
  excludeFromBackup?(): void;
  // Builds with the notification extension (ios/DurarNotify): chat pushes it kept (PushInbox.swift).
  pushInbox?(): Promise<string[]>;
  dropPushInbox?(ids: string[]): void;
  clearPushInbox?(): void;
  addListener(
    event: string,
    listener: (body: any) => void,
  ): {remove: () => void};
};
// Where the phone's sound goes now; external: AirPods, a headset or a car is connected.
export type AudioRoute = {
  output: 'speaker' | 'receiver' | 'bluetooth' | 'headphones' | 'car' | 'airplay' | 'other';
  external: boolean;
};
const native: Module | null =
  Platform.OS === 'ios'
    ? requireOptionalNativeModule<Module>('DmCallKit')
    : null;

function safely<T>(run: (m: Module) => T, fallback: T): T {
  if (!native) return fallback;
  try {
    return run(native);
  } catch {
    return fallback;
  }
}

export const callKit = {
  available: !!native,
  voipToken: () => safely(m => m.voipToken(), null),
  pendingActions: () => safely(m => m.pendingActions(), [] as CallKitAction[]),
  has: (callId: string) => safely(m => m.has(callId), false),
  startOutgoing: (
    callId: string,
    name: string,
    video: boolean,
    conversationId?: string,
  ) =>
    safely(
      m =>
        conversationId && m.startOutgoingCall
          ? m.startOutgoingCall(callId, conversationId, name, video)
          : m.startOutgoing(callId, name, video),
      undefined,
    ),
  setMuted: (callId: string, muted: boolean) =>
    safely(m => m.setMuted?.(callId, muted), undefined),
  setClockOffset: (ms: number) => safely(m => m.setClockOffset?.(ms), undefined),
  audioRoute: (): AudioRoute | null => safely(m => m.audioRoute?.() ?? null, null),
  setProximity: (on: boolean) => safely(m => m.setProximity?.(on), undefined),
  // The encrypted cache (box.ts): null when this build can't, or the key isn't there.
  canSeal: typeof native?.seal === 'function',
  seal: (text: string) => safely(m => m.seal?.(text) ?? null, null),
  open: (text: string) => safely(m => m.open?.(text) ?? null, null),
  excludeFromBackup: () => safely(m => m.excludeFromBackup?.(), undefined),
  // Chat pushes the notification extension kept: null on builds without it.
  pushInbox: async (): Promise<string[] | null> => {
    try {
      return native?.pushInbox ? await native.pushInbox() : null;
    } catch {
      return null;
    }
  },
  dropPushInbox: (ids: string[]) => safely(m => m.dropPushInbox?.(ids), undefined),
  clearPushInbox: () => safely(m => m.clearPushInbox?.(), undefined),
  answered: (callId: string) => safely(m => m.answered(callId), undefined),
  reportConnected: (callId: string) =>
    safely(m => m.reportConnected(callId), undefined),
  endCall: (callId: string) => safely(m => m.endCall(callId), undefined),
  setBlockedConversations: (ids: string[]) =>
    safely(m => m.setBlockedConversations(ids), undefined),
  beautyAvailable: typeof native?.setBeauty === 'function',
  setBeauty: (on: boolean) => safely(m => m.setBeauty?.(on), undefined),
  onToken: (listener: (token: string) => void) =>
    safely(
      m => m.addListener('DmCallKitToken', body => listener(body.token)),
      null,
    ),
  onAction: (listener: (action: CallKitAction) => void) => {
    if (!native) return () => {};
    try {
      const subs = (
        ['DmCallKitAnswer', 'DmCallKitEnd', 'DmCallKitStart'] as const
      ).map(event =>
        native.addListener(event, body => listener({...body, event})),
      );
      return () => subs.forEach(s => s.remove());
    } catch {
      return () => {};
    }
  },
  // Mute and hold from CallKit's screen, the lock screen, AirPods or a car.
  onMute: (listener: (callId: string, muted: boolean) => void) =>
    listen('DmCallKitMute', b => listener(b.callId, !!b.muted)),
  onHold: (listener: (callId: string, held: boolean) => void) =>
    listen('DmCallKitHold', b => listener(b.callId, !!b.held)),
  onAudioRoute: (listener: (route: AudioRoute) => void) =>
    listen('DmAudioRoute', b => listener(b)),
  onProximity: (listener: (near: boolean) => void) =>
    listen('DmProximity', b => listener(!!b.near)),
};

function listen(event: string, listener: (body: any) => void) {
  if (!native) return () => {};
  try {
    const sub = native.addListener(event, listener);
    return () => sub.remove();
  } catch {
    return () => {};
  }
}

import type {callKit as CallKit} from './callKit';
import type {nativeCalls as NativeCalls} from './nativeCalls';

// What Messenger keeps on the phone (outbox.ts: chats, recent messages, drafts, the
// outgoing queue, the directory) is encrypted with a key only this phone holds: the
// iPhone's Keychain (modules/dm-callkit/ios/SecureBox.swift, kept out of backups) or
// Android's Keystore (SecureBox.kt, Android builds from versionCode 4; the app has no
// backups). In builds without it, text is stored as before.

type Sealer = {
  seal(text: string): Promise<string | null>;
  open(text: string): Promise<string | null>;
};

// Loaded on first use, so code that only stores text never needs the native side.
let native: Sealer | null | undefined;
function sealer(): Sealer | null {
  if (native === undefined) {
    native = null;
    try {
      const {callKit} = require('./callKit') as {callKit: typeof CallKit};
      if (callKit.canSeal) {
        callKit.excludeFromBackup();
        native = {
          seal: async text => callKit.seal(text),
          open: async text => callKit.open(text),
        };
      }
    } catch {
      /* no CallKit module */
    }
    if (!native) {
      try {
        const {nativeCalls} = require('./nativeCalls') as {
          nativeCalls: typeof NativeCalls;
        };
        if (nativeCalls.canSeal)
          native = {seal: nativeCalls.sealText, open: nativeCalls.openText};
      } catch {
        /* no Android module */
      }
    }
  }
  return native;
}

// Text to store: encrypted when this phone can, as it is otherwise.
export async function seal(text: string): Promise<string> {
  const box = sealer();
  if (!box) return text;
  return (await box.seal(text)) ?? text;
}

// Stored text back: null when it can't be read (then it loads from the server again).
// Text saved before encryption reads as it is.
export async function unseal(raw: string | null): Promise<string | null> {
  const box = sealer();
  if (raw === null || !box) return raw;
  return box.open(raw);
}

import type {callKit as CallKit} from './callKit';

// What Messenger keeps on the phone (outbox.ts: chats, recent messages, drafts, the
// outgoing queue, the directory) is encrypted on iPhone with a key only this phone's
// Keychain holds (modules/dm-callkit/ios/SecureBox.swift), and kept out of backups.
// Elsewhere, and in builds without it, text is stored as before.

// Loaded on first use, so code that only stores text never needs the native side.
let native: typeof CallKit | null | undefined;
function sealer() {
  if (native === undefined) {
    try {
      const {callKit} = require('./callKit') as {callKit: typeof CallKit};
      native = callKit.canSeal ? callKit : null;
      native?.excludeFromBackup();
    } catch {
      native = null;
    }
  }
  return native;
}

// Text to store: encrypted when this phone can, as it is otherwise.
export function seal(text: string): string {
  const box = sealer();
  if (!box) return text;
  return box.seal(text) ?? text;
}

// Stored text back: null when it can't be read (then it loads from the server again).
// Text saved before encryption reads as it is.
export function unseal(raw: string | null): string | null {
  const box = sealer();
  if (raw === null || !box) return raw;
  return box.open(raw);
}

import {callKit, type CallKitAction} from './callKit';

// Answering a call from outside the app (Android's call screen and call alert, iPhone's
// CallKit) must end in the call, wherever the app was. The handlers are Messenger's
// (PushBridge), and Messenger isn't mounted while the app shows the ERP sign-in or a
// workspace screen: an Answer then went nowhere, and opening Messenger later found the
// call still ringing and asked again. This inbox, running from the app's start, keeps
// every call link and CallKit action until PushBridge takes them, and names the chat the
// app should open so Messenger (and with it the call) comes up at once.

const links: string[] = [];
const actions: CallKitAction[] = [];
const seen = new Set<string>();

// The chat of a dmworkspace://call?... link (Android's call alert: tap, Answer, Decline).
export function callChat(url: string | null | undefined): string | null {
  const m = url && /^dmworkspace:\/\/call\?(.*)$/.exec(url);
  if (!m) return null;
  for (const pair of m[1].split('&')) {
    const [k, v = ''] = pair.split('=');
    if (k !== 'conversationId') continue;
    try {
      return decodeURIComponent(v.replace(/\+/g, ' ')) || null;
    } catch {
      return null;
    }
  }
  return null;
}

// A call link the app was opened with: kept for PushBridge. Returns the chat to open the
// first time a link is seen (Android hands the same start link out again on reopening).
export function keepLink(url: string | null | undefined): string | null {
  const chat = callChat(url);
  if (!chat || !url || seen.has(url)) return null;
  seen.add(url);
  links.push(url);
  return chat;
}

// CallKit's Answer / hang-up / call-back actions: kept for PushBridge. Returns the chat of
// a newly answered or called-back call (a hang-up opens nothing).
export function keepActions(list: CallKitAction[]): string | null {
  let chat: string | null = null;
  for (const a of list) {
    const key = `${a.event}:${a.callId}`;
    if (!a?.callId || seen.has(key)) continue;
    seen.add(key);
    actions.push(a);
    if (
      (a.event === 'DmCallKitAnswer' || a.event === 'DmCallKitStart') &&
      a.conversationId
    )
      chat = a.conversationId;
  }
  return chat;
}

// iPhone: actions from before JavaScript was listening (answered on the lock screen).
export const collectCallKit = () => keepActions(callKit.pendingActions());

// For PushBridge: everything kept so far, each handed out once. It also ignores any it
// already handled itself (its live listeners get the same links and actions).
export const takeCallLinks = () => links.splice(0);
export const takeCallKitActions = () => {
  collectCallKit();
  return actions.splice(0);
};

// Test only.
export function resetCallEntry() {
  links.length = 0;
  actions.length = 0;
  seen.clear();
}
